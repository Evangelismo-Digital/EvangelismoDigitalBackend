#!/usr/bin/env node
/**
 * Provisions the SonarQube instance with the DEFAULT analysis: the built-in
 * "Sonar way" quality profiles and the built-in "Sonar way" quality gate, the
 * standard for a TypeScript project. Local runs and CI use the same defaults, so
 * a local result predicts the CI gate.
 *
 * Provisioning lives in code because a SonarQube volume is disposable —
 * `npm run sonar:reset` throws it away and CI starts from an empty one. Every
 * call is idempotent. A volume provisioned before the switch (custom
 * "Evangelismo Way" profiles as default, "Evangelismo Strict" gate) is put back
 * on the built-ins.
 *
 * Usage: node scripts/sonar-configure.mjs
 * Env:   SONAR_URL (default http://localhost:9000)
 *        credentials read from .sonar/admin-password
 */
import { readFileSync } from 'node:fs'

const SONAR_URL = process.env.SONAR_URL ?? 'http://localhost:9000'
const PROJECT_KEY = 'evangelismo-digital-backend'
const PROJECT_NAME = 'Evangelismo Digital Backend'
const BUILT_IN = 'Sonar way'

/** Languages the project contains: the source, and the Dockerfile and YAML (compose, workflows). */
const LANGUAGES = ['ts', 'js', 'docker', 'yaml']

const password = readFileSync('.sonar/admin-password', 'utf8').trim()
const auth = 'Basic ' + Buffer.from(`admin:${password}`).toString('base64')

/**
 * One retry on a transport-level failure.
 *
 * SonarQube's web server drops a connection now and then while the Compute
 * Engine is busy — a truncated response mid-scan is not a configuration error,
 * and failing the whole pipeline over it would train people to re-run the gate
 * until it passes, which is how a real failure gets ignored.
 */
async function fetchWithRetry(url, options) {
  try {
    return await fetch(url, options)
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    return await fetch(url, options)
  }
}

async function api(path, { method = 'GET', form } = {}) {
  const options = { method, headers: { Authorization: auth } }

  if (form) {
    options.body = new URLSearchParams(form)
    options.headers['Content-Type'] = 'application/x-www-form-urlencoded'
  }

  const response = await fetchWithRetry(`${SONAR_URL}${path}`, options)
  const text = await response.text()

  if (!response.ok) {
    throw new Error(`${method} ${path} -> ${response.status}: ${text.slice(0, 400)}`)
  }

  return text ? JSON.parse(text) : {}
}

/** POSTs that are expected to fail when the thing already exists. */
async function apiTolerant(path, options) {
  try {
    return { ok: true, body: await api(path, options) }
  } catch (error) {
    return { ok: false, error }
  }
}

async function ensureProject() {
  const found = await api(`/api/projects/search?projects=${PROJECT_KEY}`)

  if (found.components.length > 0) {
    return 'já existia'
  }

  await api('/api/projects/create', {
    method: 'POST',
    form: { project: PROJECT_KEY, name: PROJECT_NAME, mainBranch: 'main' },
  })

  return 'criado'
}

async function useBuiltInProfiles() {
  for (const language of LANGUAGES) {
    const result = await apiTolerant('/api/qualityprofiles/set_default', {
      method: 'POST',
      form: { language, qualityProfile: BUILT_IN },
    })
    console.log(`  perfil ${language}: ${result.ok ? BUILT_IN : `indisponível (${result.error.message.slice(0, 80)})`}`)
  }
}

async function useBuiltInGate() {
  await api('/api/qualitygates/select', { method: 'POST', form: { gateName: BUILT_IN, projectKey: PROJECT_KEY } })
  console.log(`  quality gate: ${BUILT_IN}`)
}

async function main() {
  console.log(`configurando SonarQube em ${SONAR_URL}`)
  console.log(`  projeto: ${await ensureProject()}`)
  await useBuiltInProfiles()
  await useBuiltInGate()
}

await main()
