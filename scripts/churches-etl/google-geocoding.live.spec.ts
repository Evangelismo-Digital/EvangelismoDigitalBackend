import 'dotenv/config'
import { describe, expect, it } from 'vitest'
import { haversineKm } from './brazil-geo-bounds'
import { createGoogleMapsFetcher, buildGoogleGeocodeQuery, evaluateGeocodeQuality } from './geocoder'
import { CleanedChurchRecord } from './types'

const apiKey = process.env.GOOGLE_MAPS_API_KEY?.trim() ?? ''

const GROUND_TRUTH_CHURCHES: Array<{
  church: CleanedChurchRecord
  expectedLat: number
  expectedLon: number
  maxErrorKm: number
}> = [
  {
    church: {
      publicId: '0197fa4a-02c1-7b21-8f3d-1a2b3c4d5e01',
      name: 'Igreja Presbiteriana do Rio de Janeiro (Catedral)',
      denomination: 'IPB',
      address: 'Rua Silva Jardim, 23 - Centro, Rio de Janeiro - RJ',
      street: 'Rua Silva Jardim',
      houseNumber: '23',
      neighborhood: 'Centro',
      city: 'Rio de Janeiro',
      uf: 'RJ',
      cep: '20050060',
      phone: null,
      email: null,
      website: null,
      sourceUrl: 'https://www.icalvinus.app/consulta_ipb/anuario_igrejas.html',
      sourceId: 'gt-rj-catedral',
    },
    expectedLat: -22.90796,
    expectedLon: -43.18136,
    maxErrorKm: 0.3,
  },
  {
    church: {
      publicId: '11111111-1111-8111-8111-111111111112',
      name: '1ª Igreja Presbiteriana de Barretos',
      denomination: 'IPB',
      address: 'Rua 22, 631 - Centro, Barretos - SP',
      street: 'Rua 22',
      houseNumber: '631',
      neighborhood: 'Centro',
      city: 'Barretos',
      uf: 'SP',
      cep: '14780080',
      phone: '1733222729',
      email: null,
      website: null,
      sourceUrl: 'https://www.icalvinus.app/consulta_ipb/anuario_igrejas.html',
      sourceId: 'gt-sp-barretos',
    },
    expectedLat: -20.55802,
    expectedLon: -48.57034,
    maxErrorKm: 0.3,
  },
  {
    church: {
      publicId: '019c0bb8-05ad-7ad7-971b-0f892bd20bb2',
      name: 'Primeira Igreja Batista Tanguá',
      denomination: 'CBN',
      address: 'Rua Manoel João Gonçalves, 1140 - Centro, Tanguá - RJ',
      street: 'Rua Manoel João Gonçalves',
      houseNumber: '1140',
      neighborhood: 'Centro',
      city: 'Tanguá',
      uf: 'RJ',
      cep: null,
      phone: null,
      email: null,
      website: null,
      sourceUrl: 'https://www.membrosweb.com.br/SBN/form.jsp?sys=SBN&formID=464570337',
      sourceId: 'gt-rj-tangua',
    },
    expectedLat: -22.72978,
    expectedLon: -42.71025,
    maxErrorKm: 0.5,
  },
  {
    church: {
      publicId: '11111111-1111-8111-8111-111111111114',
      name: 'Igreja Batista Nacional Nova Aliança',
      denomination: 'CBN',
      address: 'Rua José de Araújo, 183 - Chico Mendes, Rio Branco - AC',
      street: 'Rua José de Araújo',
      houseNumber: '183',
      neighborhood: 'Chico Mendes',
      city: 'Rio Branco',
      uf: 'AC',
      cep: '69902696',
      phone: '6832233623',
      email: null,
      website: null,
      sourceUrl: 'https://www.membrosweb.com.br/SBN/form.jsp?sys=SBN&formID=464570337',
      sourceId: 'gt-ac-riobranco',
    },
    expectedLat: -9.974,
    expectedLon: -67.81,
    maxErrorKm: 10,
  },
]

describe.skipIf(!apiKey)('Google Maps Geocoding API (live ground-truth integration)', () => {
  const fetcher = createGoogleMapsFetcher(apiKey)

  it.each(GROUND_TRUTH_CHURCHES)(
    'geocodes $church.name ($church.uf) accurately within $maxErrorKm km',
    async ({ church, expectedLat, expectedLon, maxErrorKm }) => {
      const query = buildGoogleGeocodeQuery(church)
      const response = await fetcher(query, church.uf)
      const verdict = evaluateGeocodeQuality(church, response)

      expect(verdict.accepted).toBe(true)
      if (!verdict.accepted) return

      expect(['ROOFTOP', 'RANGE_INTERPOLATED', 'GEOMETRIC_CENTER']).toContain(verdict.locationType)
      const errorKm = haversineKm(verdict.lat, verdict.lon, expectedLat, expectedLon)
      expect(errorKm).toBeLessThanOrEqual(maxErrorKm)
    },
  )
})
