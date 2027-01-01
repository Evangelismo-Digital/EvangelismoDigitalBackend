import { describe, expect, it } from 'vitest'
import { cleanAndStandardizeChurch, cleanBatch, deduplicateCleanedChurches } from './cleaner'
import { RawChurchRecord } from './types'

function makeRaw(overrides: Partial<RawChurchRecord> = {}): RawChurchRecord {
  return {
    denomination: 'IPB',
    sourceUrl: 'https://www.icalvinus.app/consulta_ipb/anuario_igrejas.html',
    sourceId: 'abc123',
    rawName: 'PRIMEIRA IGREJA PRESBITERIANA DE BARRETOS',
    rawStreetAndNumber: 'RUA 22, 631',
    rawNeighborhood: 'CENTRO',
    rawCity: 'BARRETOS',
    rawState: 'SP',
    rawCep: '14.780-080',
    rawPhone: '(17) 3322-2729',
    rawEmail: 'Contato@IPBarretos.COM.BR ',
    rawWebsite: 'www.ipbarretos.com.br',
    ...overrides,
  }
}

describe('cleanAndStandardizeChurch', () => {
  it('standardizes casing, address format, digits-only phone, email, website, and deterministic publicId', () => {
    const res = cleanAndStandardizeChurch(makeRaw())

    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(res.record.name).toBe('Primeira Igreja Presbiteriana de Barretos')
    expect(res.record.address).toBe('Rua 22, 631 - Centro, Barretos - SP')
    expect(res.record.phone).toBe('1733222729')
    expect(res.record.email).toBe('contato@ipbarretos.com.br')
    expect(res.record.website).toBe('https://www.ipbarretos.com.br')
    expect(res.record.cep).toBe('14780080')
    expect(res.record.publicId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it('handles real-world Brazilian formats: double commas, n. prefix, trailing complement, and no-comma numbers', () => {
    const cases: Array<[string, string, string]> = [
      ['Av. Ceará,, 3604', 'Av. Ceará', '3604'],
      ['Rua São Francisco, n. 61, Sala 2', 'Rua São Francisco', '61'],
      ['Avenida Formosa,685, são marcos', 'Avenida Formosa', '685'],
      ['Av. Nossa Sra. de Lourdes 1006', 'Av. Nossa Sra. de Lourdes', '1006'],
      ['R. Rio Surubim Nº 33', 'R. Rio Surubim', '33'],
      ['Lot. Sta. Maria Madalena, Qd. D, 35', 'Lot. Sta. Maria Madalena Qd. D', '35'],
      ['Rua Antonino coelho, número 790', 'Rua Antonino Coelho', '790'],
      ['Rua 5, Número 128', 'Rua 5', '128'],
      ['R. José Mascarenhas, Qd. 16, Lt. 10', 'R. José Mascarenhas', 'Qd. 16 Lt. 10'],
      ['Rua da Carobinha, lote 22', 'Rua da Carobinha', 'Lote 22'],
      ['Av. Tocantins, Qd.18 Lt. 29', 'Av. Tocantins', 'Qd. 18 Lt. 29'],
      ['Rua 100, Qd55', 'Rua 100', 'Qd. 55'],
      ['Avenida Brasil, 30.951', 'Avenida Brasil', '30951'],
      ['Estrada do Engenho, 920 lote 33', 'Estrada do Engenho', '920'],
      ['Rua José Pedro da Silva nº 89 térreo', 'Rua José Pedro da Silva', '89'],
    ]

    for (const [input, expectedStreet, expectedNum] of cases) {
      const res = cleanAndStandardizeChurch(makeRaw({ rawStreetAndNumber: input }))
      expect(res.ok, `Expected valid for "${input}"`).toBe(true)
      if (res.ok) {
        expect(res.record.street).toBe(expectedStreet)
        expect(res.record.houseNumber).toBe(expectedNum)
      }
    }
  })

  it('rejects emails mistakenly placed in website while preserving valid YouTube @handles and strips glued neighborhood digits', () => {
    const badWeb = cleanAndStandardizeChurch(
      makeRaw({
        rawWebsite: 'pastorniltondemoura@gmail.com',
        rawNeighborhood: 'VIGARIO GERAL1',
      }),
    )
    expect(badWeb.ok).toBe(true)
    if (badWeb.ok) {
      expect(badWeb.record.website).toBeNull()
      expect(badWeb.record.neighborhood).toBe('Vigario Geral')
    }

    const yt = cleanAndStandardizeChurch(makeRaw({ rawWebsite: 'https://www.youtube.com/@ippetrolina' }))
    expect(yt.ok).toBe(true)
    if (yt.ok) {
      expect(yt.record.website).toBe('https://www.youtube.com/@ippetrolina')
    }
  })

  it('accepts alphanumeric house number suffixes like 123A and 123-B and handles missing neighborhood', () => {
    const res = cleanAndStandardizeChurch(
      makeRaw({
        rawStreetAndNumber: 'Av. Brasil, 123-B Sala 2',
        rawNeighborhood: '',
      }),
    )

    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.record.houseNumber).toBe('123-B')
    expect(res.record.address).toBe('Av. Brasil, 123-B - Barretos - SP')
  })

  it.each([
    ['junk name APAGAR', { rawName: 'APAGAR' }],
    ['missing street', { rawStreetAndNumber: '' }],
    ['S/N house number', { rawStreetAndNumber: 'Rua das Flores, S/N' }],
    ['zero house number', { rawStreetAndNumber: 'Rua das Flores, 0' }],
    ['triple-zero house number', { rawStreetAndNumber: 'Rua das Flores, 000' }],
    ['no house number at all', { rawStreetAndNumber: 'Rua das Flores' }],
    ['bare Loteamento without number', { rawStreetAndNumber: 'Rua 1, Loteamento' }],
    ['bare Conjunto without number', { rawStreetAndNumber: 'Shis Qi 9, Conjunto' }],
    ['missing city', { rawCity: '' }],
    ['invalid UF', { rawState: 'XX' }],
  ])('rejects invalid record: %s', (_, overrides) => {
    const res = cleanAndStandardizeChurch(makeRaw(overrides))
    expect(res.ok).toBe(false)
  })

  it('preserves common acronyms like IPB, CBN, PIB, IEC, IMC, AD, ABC and Roman numerals in Title Case', () => {
    const ipb = cleanAndStandardizeChurch(makeRaw({ rawName: 'IPB DA VILA NOVA II' }))
    expect(ipb.ok).toBe(true)
    if (ipb.ok) expect(ipb.record.name).toBe('IPB da Vila Nova II')

    const uiecb = cleanAndStandardizeChurch(
      makeRaw({ denomination: 'UIECB', rawName: '1ª IEC DA AVENIDA BRASIL' }),
    )
    expect(uiecb.ok).toBe(true)
    if (uiecb.ok) expect(uiecb.record.name).toBe('1ª IEC da Avenida Brasil')

    const imc = cleanAndStandardizeChurch(makeRaw({ denomination: 'UIECB', rawName: 'IMC ÁGAPE' }))
    expect(imc.ok).toBe(true)
    if (imc.ok) expect(imc.record.name).toBe('IMC Ágape')

    const cieadespel = cleanAndStandardizeChurch(
      makeRaw({ denomination: 'CIEADESPEL', rawName: 'Assembleia de Deus - ABC BATISTINI' }),
    )
    expect(cieadespel.ok).toBe(true)
    if (cieadespel.ok) expect(cieadespel.record.name).toBe('Assembleia de Deus - ABC Batistini')
  })

  it('normalizes Brazilian phones with +55 or leading 0 and drops invalid phones/emails/websites', () => {
    const res = cleanAndStandardizeChurch(
      makeRaw({
        rawPhone: '+55 (11) 9.8725-6345',
        rawEmail: 'not-an-email',
        rawWebsite: 'sem site',
      }),
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.record.phone).toBe('11987256345')
    expect(res.record.email).toBeNull()
    expect(res.record.website).toBeNull()
  })
})

describe('deduplicateCleanedChurches', () => {
  it('removes duplicate (name, address) within a denomination while keeping same name in different cities', () => {
    const a = cleanAndStandardizeChurch(makeRaw({ sourceId: '1' }))
    const aDup = cleanAndStandardizeChurch(makeRaw({ sourceId: '2' }))
    const otherCity = cleanAndStandardizeChurch(
      makeRaw({ sourceId: '3', rawCity: 'Campinas', rawStreetAndNumber: 'Rua A, 50' }),
    )
    if (!a.ok || !aDup.ok || !otherCity.ok) throw new Error('Expected valid fixtures')

    const { unique, duplicates } = deduplicateCleanedChurches([a.record, aDup.record, otherCity.record])
    expect(unique).toHaveLength(2)
    expect(duplicates).toHaveLength(1)
  })

  it('standardizes AD BELÉM records with deterministic UUIDv8, normalized phone/email, and exact em-dash naming', () => {
    const batch = cleanBatch([
      makeRaw({
        denomination: 'AD BELÉM',
        sourceUrl: 'https://ad.org.br/locations/1-belem/',
        sourceId: 'post-2902',
        rawName: 'Assembleia de Deus Ministério do Belém — Belém',
        rawStreetAndNumber: 'Rua Dr. Fomm, 140',
        rawNeighborhood: 'Belenzinho',
        rawCity: 'São Paulo',
        rawState: 'SP',
        rawCep: '03163-030',
        rawPhone: '(11)2796-9122',
        rawEmail: 'secretaria@ad.org.br',
        rawWebsite: '',
      }),
      makeRaw({
        denomination: 'AD BELÉM',
        sourceUrl: 'https://ad.org.br/locations/setor-46-embu-guacu/',
        sourceId: 'post-2960',
        rawName: 'Assembleia de Deus Ministério do Belém — Embu-Guaçu',
        rawStreetAndNumber: 'Rua Boa Vista, 99',
        rawNeighborhood: 'Centro',
        rawCity: 'Embu-Guaçu',
        rawState: 'SP',
        rawCep: '06900-000',
        rawPhone: '',
        rawEmail: '',
        rawWebsite: '',
      }),
    ])

    expect(batch.rejected).toEqual([])
    expect(batch.duplicates).toEqual([])
    expect(batch.cleaned).toHaveLength(2)
    expect(batch.cleaned[0]).toMatchObject({
      denomination: 'AD BELÉM',
      name: 'Assembleia de Deus Ministério do Belém — Belém',
      address: 'Rua Dr. Fomm, 140 - Belenzinho, São Paulo - SP',
      cep: '03163030',
      phone: '1127969122',
      email: 'secretaria@ad.org.br',
      website: null,
    })
    expect(batch.cleaned[0].publicId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(batch.cleaned[1]).toMatchObject({
      denomination: 'AD BELÉM',
      name: 'Assembleia de Deus Ministério do Belém — Embu-Guaçu',
      address: 'Rua Boa Vista, 99 - Centro, Embu-Guaçu - SP',
    })
  })
})
