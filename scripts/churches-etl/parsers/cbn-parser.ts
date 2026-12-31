import https from 'node:https'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isValidBrazilianUf } from '../brazil-geo-bounds'
import { RawChurchRecord } from '../types'

export const CBN_SOURCE_URL = 'https://www.membrosweb.com.br/SBN/form.jsp?sys=SBN&formID=464570337'
const CBN_HOST = 'www.membrosweb.com.br'
const USER_AGENT = 'EvangelismoDigitalBackend-ETL/1.0 (contact@findhope.digital)'

export interface CbnStateOption {
  id: string
  uf: string
  label: string
}

export interface CbnGridPage {
  rows: RawChurchRecord[]
  totalRows: number
  isLastPage: boolean
}

const XML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  apos: "'",
}

function decodeXmlEntities(input: string): string {
  return input.replaceAll(/&(amp|lt|gt|quot|#39|apos);/g, (match, key: string) => XML_ENTITIES[key] ?? match)
}

export function parseCbnStatesXml(xml: string): CbnStateOption[] {
  const states: CbnStateOption[] = []
  const regex = /<d\s+v="([^"]+)">([^<]+)<\/d>/g
  let match: RegExpExecArray | null

  while ((match = regex.exec(xml)) !== null) {
    const id = match[1].trim()
    const label = decodeXmlEntities(match[2]).trim()
    const ufMatch = /^([A-Z]{2})\s*-/.exec(label)
    if (!ufMatch) continue

    const uf = ufMatch[1]
    if (!isValidBrazilianUf(uf)) continue
    states.push({ id, uf, label })
  }

  return states
}

/**
 * Extracts single-quoted field values from a Softwell Webrun JS object literal
 * row inside `data_953157 = [...]`.
 */
function extractJsField(rowChunk: string, fieldName: string): string {
  const pattern = new RegExp(`['"]${fieldName}['"]\\s*:\\s*'((?:\\\\'|[^'])*)'`)
  const match = pattern.exec(rowChunk)
  if (!match) return ''
  return match[1]
    .replaceAll("\\'", "'")
    .replaceAll('\\"', '"')
    .replaceAll('\\\\', '\\')
    .trim()
}

function cleanCbnChurchName(rawName: string, igId: string): string {
  let name = rawName.trim()
  if (igId) {
    const prefixRegex = new RegExp(`^${igId}\\s*[-–:]\\s*`)
    name = name.replace(prefixRegex, '')
    const suffixRegex = new RegExp(`\\s+${igId}$`)
    name = name.replace(suffixRegex, '')
  }
  return name.trim()
}

export function parseCbnGridJs(js: string, uf: string): CbnGridPage {
  const totalMatch = /setTotalRows\(\s*(\d+)\s*\)/.exec(js)
  const totalRows = totalMatch ? Number(totalMatch[1]) : 0

  const lastPageMatch = /isLastPage\s*=\s*(true|false)/.exec(js)
  const isLastPage = lastPageMatch ? lastPageMatch[1] === 'true' : true

  const rows: RawChurchRecord[] = []
  // Each row object ends with `,'field953148':...,'field1036498':'<IG_ID>',...,row:<N>}`
  const rowRegex = /['"]field953148['"]\s*:[\s\S]*?,\s*row\s*:\s*\d+\s*\}/g
  let m: RegExpExecArray | null

  while ((m = rowRegex.exec(js)) !== null) {
    const chunk = m[0]
    const sourceId = extractJsField(chunk, 'field1036498')
    if (!sourceId) continue

    const rawName = cleanCbnChurchName(extractJsField(chunk, 'field953148'), sourceId)
    const rawStreetAndNumber = extractJsField(chunk, 'field953149')
    const rawNeighborhood = extractJsField(chunk, 'field1040395')
    const rawCity = extractJsField(chunk, 'field953150')
    const rawCep = extractJsField(chunk, 'field953151')
    const rawPhone = extractJsField(chunk, 'field953152')
    const rawEmail = extractJsField(chunk, 'field953153')
    const rawWebsite = extractJsField(chunk, 'field953154')

    rows.push({
      denomination: 'CBN',
      sourceUrl: CBN_SOURCE_URL,
      sourceId,
      rawName,
      rawStreetAndNumber,
      rawNeighborhood,
      rawCity,
      rawState: uf.toUpperCase(),
      rawCep,
      rawPhone,
      rawEmail,
      rawWebsite,
    })
  }

  return { rows, totalRows, isLastPage }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Uses raw `node:https` so the non-standard `content-encoding: ISO-8859-1`
 * header sent by `form.jsp` does not crash strict HTTP auto-decompressors, and
 * decodes every payload strictly as ISO-8859-1 (latin1) -> UTF-8.
 */
function rawHttpsGet(
  urlPath: string,
  cookies: Map<string, string>,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const cookieHeader = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
    const req = https.request(
      {
        hostname: CBN_HOST,
        port: 443,
        path: urlPath,
        method: 'GET',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: '*/*',
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
      },
      (res) => {
        const setCookies = res.headers['set-cookie'] ?? []
        for (const sc of setCookies) {
          const [pair] = sc.split(';')
          const eq = pair.indexOf('=')
          if (eq > 0) {
            cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
          }
        }

        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('latin1')
          resolve({ status: res.statusCode ?? 0, body })
        })
      },
    )
    req.setTimeout(30_000, () => {
      req.destroy(new Error(`Timeout requesting ${urlPath}`))
    })
    req.on('error', reject)
    req.end()
  })
}

export async function collectCbnChurches(rawDir: string): Promise<RawChurchRecord[]> {
  await mkdir(rawDir, { recursive: true })
  const cookies = new Map<string, string>()

  // Step 1: Bootstrap Tomcat session (JSESSIONID + SRV)
  const formRes = await rawHttpsGet('/SBN/form.jsp?sys=SBN&formID=464570337', cookies)
  if (formRes.status !== 200) throw new Error(`CBN form.jsp failed: HTTP ${formRes.status}`)

  const openRes = await rawHttpsGet('/SBN/openform.do?sys=SBN&formID=464570337', cookies)
  if (openRes.status !== 200) throw new Error(`CBN openform.do failed: HTTP ${openRes.status}`)

  // Step 2: Fetch states XML (27 Brazilian UFs)
  const statesRes = await rawHttpsGet(
    '/SBN/search.do?inputRetornoName=WFRInput953144Show&sys=SBN&action=search&formID=464570337&componentID=953144&xml=true&type=1&q=',
    cookies,
  )
  if (statesRes.status !== 200) throw new Error(`CBN states XML failed: HTTP ${statesRes.status}`)
  await writeFile(path.join(rawDir, 'cbn-states.xml'), statesRes.body, 'utf8')

  const states = parseCbnStatesXml(statesRes.body)
  console.log(`[CBN] Found ${states.length} Brazilian states`)

  const all: RawChurchRecord[] = []
  const seenIds = new Set<string>()

  for (const state of states) {
    let pageNum = 1
    let pageRes = await rawHttpsGet(
      `/SBN/gridEdit.do?sys=SBN&action=gridEdit&param=refresh&formID=464570337&comID=953157&gridComID=-1&gt=-1&WFRInput1040389=&WFRInput953146=&WFRInput953144=${encodeURIComponent(state.id)}`,
      cookies,
    )
    if (pageRes.status !== 200) {
      throw new Error(`CBN gridEdit failed for ${state.uf}: HTTP ${pageRes.status}`)
    }

    let stateCount = 0
    while (true) {
      await writeFile(path.join(rawDir, `cbn-${state.uf}-p${pageNum}.js`), pageRes.body, 'utf8')
      const parsed = parseCbnGridJs(pageRes.body, state.uf)

      for (const row of parsed.rows) {
        if (!seenIds.has(row.sourceId)) {
          seenIds.add(row.sourceId)
          all.push(row)
          stateCount++
        }
      }

      if (parsed.isLastPage || parsed.rows.length === 0 || pageNum >= 50) break

      pageNum++
      await sleep(350)
      pageRes = await rawHttpsGet(
        '/SBN/navigate.do?sys=SBN&formID=464570337&componentID=953157&action=navigate&param=next&inner=true&gt=0',
        cookies,
      )
      if (pageRes.status !== 200) {
        throw new Error(`CBN navigate failed for ${state.uf} page ${pageNum}: HTTP ${pageRes.status}`)
      }
    }

    console.log(`[CBN] ${state.uf}: ${stateCount} churches (${pageNum} page(s))`)
    await sleep(350)
  }

  return all
}
