/**
 * Regression — people were told "no church nearby" while the route provider was
 * answering garbage.
 *
 * What broke: any 2xx answer without a readable distance row (a maintenance page, an
 * empty body, a changed format) was read as "every church is unreachable". The chain
 * took it for a real answer: it never asked the second provider, and the search said
 * 404 and cached it.
 *
 * Defect: ROUTING-01 (caught by nearest-churches-provider-outages, 2026-12-26).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { post } = vi.hoisted(() => ({ post: vi.fn() }))
vi.mock('@infra/http/axios', () => ({ createHttpClient: () => ({ post }) }))

import { ProviderFailureError } from '@common/errors/infrastructure/provider-failure-error'
import { GeoapifyChurchRoutingProvider } from './geoapify-church-routing-provider'
import { OpenRouteServiceChurchRoutingProvider } from './openrouteservice-church-routing-provider'

const config = { matrixApiUrl: 'https://matrix.test', apiToken: 'key' }
const HERE = { lat: -22.9, lon: -43.1 }
const providers = [
  { name: 'Geoapify', provider: new GeoapifyChurchRoutingProvider(config), field: 'sources_to_targets' },
  { name: 'OpenRouteService', provider: new OpenRouteServiceChurchRoutingProvider(config), field: 'distances' },
]

describe.each(providers)('$name', ({ name, provider, field }) => {
  const distances = () => provider.fetchRawDistances(HERE, [HERE, HERE])
  const entry = (distance: unknown) => (name === 'Geoapify' ? { distance } : distance)

  beforeEach(() => {
    post.mockReset()
  })

  it.each([
    ['an HTML page', '<html></html>'],
    ['nothing', ''],
    ['null', null],
    ['an empty object', {}],
    ['a table with no row', { [field]: [] }],
    ['a row that is not a list', { [field]: ['x'] }],
    ['a table that is not a list', { [field]: 'x' }],
    ['a distance that is not a number', { [field]: [[entry(1), entry('far')]] }],
    ['an empty text as distance', { [field]: [[entry(1), entry('')]] }],
  ])('fails, so the next provider is asked, on %s', async (_, data) => {
    post.mockResolvedValue({ status: 200, data })

    await expect(distances()).rejects.toBeInstanceOf(ProviderFailureError)
  })

  // Counterweight: what the provider does say about reachability is still believed.
  it('still reads a 404 as "nothing reachable"', async () => {
    post.mockResolvedValue({ status: 404, data: '<html></html>' })

    expect(await distances()).toEqual([
      { distance: null, status: 404 },
      { distance: null, status: 404 },
    ])
  })

  it('still reads a null or missing distance as one unreachable church', async () => {
    post.mockResolvedValue({ status: 200, data: { [field]: [[entry(null)]] } })

    expect(await distances()).toEqual([
      { distance: null, status: 0 },
      { distance: null, status: 0 },
    ])
  })
})
