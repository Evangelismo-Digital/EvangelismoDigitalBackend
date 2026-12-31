import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { isWithinStateBounds } from './brazil-geo-bounds'
import { deduplicateGeocodedChurches, evaluateGeocodeQuality, geocodeChurchesWithCache } from './geocoder'
import { CleanedChurchRecord, GoogleGeocodeApiResponse } from './types'

const SAMPLE_CHURCH: CleanedChurchRecord = {
  publicId: '11111111-1111-8111-8111-111111111111',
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
  sourceId: 'barretos-1',
}

function googleOkResponse(
  overrides: {
    lat?: number
    lng?: number
    locationType?: string
    types?: string[]
    uf?: string
    country?: string
    city?: string | null
    route?: string | null
    streetNumber?: string | null
    sublocality?: string | null
    postalCode?: string | null
    formattedAddress?: string
    partialMatch?: boolean
  } = {},
): GoogleGeocodeApiResponse {
  const address_components = [
    { short_name: overrides.uf ?? 'SP', long_name: 'São Paulo', types: ['administrative_area_level_1', 'political'] },
    { short_name: overrides.country ?? 'BR', long_name: 'Brasil', types: ['country', 'political'] },
  ]
  const city = overrides.city === undefined ? 'Barretos' : overrides.city
  const route = overrides.route === undefined ? 'Rua Vinte e Dois' : overrides.route
  const streetNumber = overrides.streetNumber === undefined ? '631' : overrides.streetNumber
  const sublocality = overrides.sublocality === undefined ? 'Centro' : overrides.sublocality
  const postalCode = overrides.postalCode === undefined ? '14780-080' : overrides.postalCode

  if (streetNumber) {
    address_components.unshift({ short_name: streetNumber, long_name: streetNumber, types: ['street_number'] })
  }
  if (route) {
    address_components.push({ short_name: route, long_name: route, types: ['route'] })
  }
  if (sublocality) {
    address_components.push({ short_name: sublocality, long_name: sublocality, types: ['sublocality_level_1', 'sublocality', 'political'] })
  }
  if (city) {
    address_components.push({ short_name: city, long_name: city, types: ['administrative_area_level_2', 'political'] })
  }
  if (postalCode) {
    address_components.push({ short_name: postalCode, long_name: postalCode, types: ['postal_code'] })
  }

  return {
    status: 'OK',
    results: [
      {
        formatted_address: overrides.formattedAddress ?? 'R. Vinte e Dois, 631 - Centro, Barretos - SP, 14780-080, Brasil',
        types: overrides.types ?? ['street_address'],
        partial_match: overrides.partialMatch ?? false,
        geometry: {
          location: { lat: overrides.lat ?? -20.5580218, lng: overrides.lng ?? -48.5703365 },
          location_type: overrides.locationType ?? 'ROOFTOP',
        },
        address_components,
      },
    ],
  }
}

describe('brazil-geo-bounds', () => {
  it('validates coordinates against tight per-state bounding boxes for all 27 UFs', () => {
    expect(isWithinStateBounds('SP', -20.558, -48.57)).toBe(true)
    expect(isWithinStateBounds('RJ', -22.9068, -43.1729)).toBe(true)
    expect(isWithinStateBounds('AC', -9.974, -67.81)).toBe(true)
    // São Paulo coordinates are NOT inside Acre
    expect(isWithinStateBounds('AC', -23.5505, -46.6333)).toBe(false)
    // Rio coordinates are NOT inside São Paulo
    expect(isWithinStateBounds('SP', -22.9068, -43.1729)).toBe(false)
  })
})

describe('evaluateGeocodeQuality', () => {
  it('accepts ROOFTOP and RANGE_INTERPOLATED matches whose city, street, house number, and CEP region agree', () => {
    expect(evaluateGeocodeQuality(SAMPLE_CHURCH, googleOkResponse({ locationType: 'ROOFTOP' })).accepted).toBe(true)
    expect(
      evaluateGeocodeQuality(SAMPLE_CHURCH, googleOkResponse({ locationType: 'RANGE_INTERPOLATED', streetNumber: '0631' })).accepted,
    ).toBe(true)
    // Tolerates minor city preposition spelling differences like "Cachoeiro do Itapemirim" vs "Cachoeiro de Itapemirim"
    const esChurch: CleanedChurchRecord = {
      ...SAMPLE_CHURCH,
      street: 'R. Moreira',
      houseNumber: '41',
      neighborhood: 'Independância',
      city: 'Cachoeiro do Itapemirim',
      uf: 'ES',
      cep: '29306320',
      address: 'R. Moreira, 41 - Independância, Cachoeiro do Itapemirim - ES',
    }
    expect(
      evaluateGeocodeQuality(
        esChurch,
        googleOkResponse({
          lat: -20.8489,
          lng: -41.1128,
          uf: 'ES',
          city: 'Cachoeiro de Itapemirim',
          route: 'Rua Moreira',
          streetNumber: '41',
          sublocality: 'Independência',
          postalCode: '29306-017',
          locationType: 'ROOFTOP',
        }),
      ).accepted,
    ).toBe(true)
  })

  it('quarantines APPROXIMATE, GEOMETRIC_CENTER, UF mismatch, and out-of-state coordinates', () => {
    expect(evaluateGeocodeQuality(SAMPLE_CHURCH, googleOkResponse({ locationType: 'APPROXIMATE' })).accepted).toBe(false)
    expect(
      evaluateGeocodeQuality(
        SAMPLE_CHURCH,
        googleOkResponse({ locationType: 'GEOMETRIC_CENTER', types: ['route'] }),
      ).accepted,
    ).toBe(false)
    expect(evaluateGeocodeQuality(SAMPLE_CHURCH, googleOkResponse({ uf: 'MG' })).accepted).toBe(false)
    expect(
      evaluateGeocodeQuality(SAMPLE_CHURCH, googleOkResponse({ lat: -9.974, lng: -67.81, uf: 'SP' })).accepted,
    ).toBe(false)
  })

  it('quarantines semantic mismatches: Jacarezinho/Rua Vigar->Vigário Geral, different city, different street, single-surname trap, different house number, and CEP region conflict', () => {
    // Regression: Missão Batista da Libertação no Jacarezinho (Rua Vigar, 732 / CEP Duque de Caxias -> Estr. do Vigário Geral, 732)
    const jacarezinho: CleanedChurchRecord = {
      ...SAMPLE_CHURCH,
      denomination: 'CBN',
      name: 'Missão Batista da Libertação no Jacarezinho',
      street: 'Rua Vigar',
      houseNumber: '732',
      neighborhood: 'Jardim da Primavera',
      city: 'Rio de Janeiro',
      uf: 'RJ',
      cep: '25223510',
      address: 'Rua Vigar, 732 - Jardim da Primavera, Rio de Janeiro - RJ',
    }
    const jacVerdict = evaluateGeocodeQuality(
      jacarezinho,
      googleOkResponse({
        lat: -22.8115,
        lng: -43.3119,
        uf: 'RJ',
        city: 'Rio de Janeiro',
        route: 'Estrada do Vigário Geral',
        streetNumber: '732',
        sublocality: 'Vigário Geral',
        postalCode: '21241-100',
        locationType: 'RANGE_INTERPOLATED',
        partialMatch: true,
      }),
    )
    expect(jacVerdict.accepted).toBe(false)

    // Different city in same UF
    const diffCity = evaluateGeocodeQuality(
      SAMPLE_CHURCH,
      googleOkResponse({ city: 'Ribeirão Preto', locationType: 'ROOFTOP' }),
    )
    expect(diffCity.accepted).toBe(false)
    if (!diffCity.accepted) expect(diffCity.reason).toBe('city_mismatch')

    // Single-surname false positive: "R. Firmina M Ribeiro" -> "Av. Manoel Albuquerque Ribeiro"
    const aruja: CleanedChurchRecord = {
      ...SAMPLE_CHURCH,
      street: 'R. Firmina M Ribeiro',
      houseNumber: '212',
      neighborhood: 'Pilar',
      city: 'Arujá',
      uf: 'SP',
      cep: '07400000',
      address: 'R. Firmina M Ribeiro, 212 - Pilar, Arujá - SP',
    }
    const surnameTrap = evaluateGeocodeQuality(
      aruja,
      googleOkResponse({
        lat: -23.396,
        lng: -46.321,
        uf: 'SP',
        city: 'Arujá',
        route: 'Avenida Manoel Albuquerque Ribeiro',
        streetNumber: '212',
        sublocality: 'Pilar',
        postalCode: '07400-000',
        locationType: 'RANGE_INTERPOLATED',
        partialMatch: true,
      }),
    )
    expect(surnameTrap.accepted).toBe(false)
    if (!surnameTrap.accepted) expect(surnameTrap.reason).toBe('street_mismatch')

    // Different house number (168 -> 102)
    const wrongNum = evaluateGeocodeQuality(
      SAMPLE_CHURCH,
      googleOkResponse({ streetNumber: '102', locationType: 'ROOFTOP' }),
    )
    expect(wrongNum.accepted).toBe(false)
    if (!wrongNum.accepted) expect(wrongNum.reason).toBe('house_number_mismatch')

    // Missing street_number on numeric address with partial_match
    const missingNum = evaluateGeocodeQuality(
      SAMPLE_CHURCH,
      googleOkResponse({ streetNumber: null, locationType: 'ROOFTOP', partialMatch: true }),
    )
    expect(missingNum.accepted).toBe(false)
    if (!missingNum.accepted) expect(missingNum.reason).toBe('missing_street_number')

    // Severe CEP region mismatch (3-digit prefix differs)
    const badCep3 = evaluateGeocodeQuality(
      SAMPLE_CHURCH,
      googleOkResponse({ postalCode: '01310-100', locationType: 'ROOFTOP', partialMatch: true }),
    )
    expect(badCep3.accepted).toBe(false)
    if (!badCep3.accepted) expect(badCep3.reason).toBe('cep_region_mismatch')

    // Partial match with non-generic CEP5 mismatch + neighborhood mismatch
    const badCep5Sub = evaluateGeocodeQuality(
      SAMPLE_CHURCH,
      googleOkResponse({
        postalCode: '14785-100',
        sublocality: 'Jardim Botânico',
        locationType: 'ROOFTOP',
        partialMatch: true,
      }),
    )
    expect(badCep5Sub.accepted).toBe(false)
    if (!badCep5Sub.accepted) expect(badCep5Sub.reason).toBe('cep_and_neighborhood_mismatch')
  })

  it('canonicalizes street, neighborhood, and city from verified Google address_components and strips placeholder neighborhoods', () => {
    const cbnUnaccented: CleanedChurchRecord = {
      ...SAMPLE_CHURCH,
      denomination: 'CBN',
      name: '1ª Igreja Batista Nacional de Jardim América',
      street: 'Rua Atilio Vivacqua',
      houseNumber: '101',
      neighborhood: 'Jardim America',
      city: 'Rio de Janeiro',
      uf: 'RJ',
      cep: '21240440',
      address: 'Rua Atilio Vivacqua, 101 - Jardim America, Rio de Janeiro - RJ',
    }
    const verdict = evaluateGeocodeQuality(
      cbnUnaccented,
      googleOkResponse({
        lat: -22.8057115,
        lng: -43.3244558,
        uf: 'RJ',
        city: 'Rio de Janeiro',
        route: 'Rua Atílio Vivacqua',
        streetNumber: '101',
        sublocality: 'Jardim América',
        postalCode: '21240-440',
        locationType: 'ROOFTOP',
      }),
    )
    expect(verdict.accepted).toBe(true)
    if (verdict.accepted) {
      expect(verdict.canonicalAddress).toBe('Rua Atílio Vivacqua, 101 - Jardim América, Rio de Janeiro - RJ')
    }

    // When Google omits sublocality and source neighborhood is "Nao Consta", omit neighborhood cleanly
    const noSubPlaceholder: CleanedChurchRecord = {
      ...SAMPLE_CHURCH,
      neighborhood: 'Nao Consta',
      address: 'Rua 22, 631 - Nao Consta, Barretos - SP',
    }
    const placeholderVerdict = evaluateGeocodeQuality(
      noSubPlaceholder,
      googleOkResponse({ sublocality: null, route: 'Rua Vinte e Dois', city: 'Barretos', locationType: 'ROOFTOP' }),
    )
    expect(placeholderVerdict.accepted).toBe(true)
    if (placeholderVerdict.accepted) {
      expect(placeholderVerdict.canonicalAddress).toBe('Rua Vinte e Dois, 631 - Barretos - SP')
    }
  })

  it('rescues known Brazilian false negatives: Bauru hyphenated numbers, Google n° prefix, renumbered generic CEPs, and renamed/shortened municipalities', () => {
    // 1. Bauru-SP quadra-lote house number: "732" <-> "7-32"
    const bauru: CleanedChurchRecord = {
      ...SAMPLE_CHURCH,
      street: 'R. Ezequiel Ramos',
      houseNumber: '732',
      neighborhood: 'Centro',
      city: 'Bauru',
      uf: 'SP',
      cep: '17010020',
      address: 'R. Ezequiel Ramos, 732 - Centro, Bauru - SP',
    }
    expect(
      evaluateGeocodeQuality(
        bauru,
        googleOkResponse({
          lat: -22.323,
          lng: -49.071,
          uf: 'SP',
          city: 'Bauru',
          route: 'Rua Ezequiel Ramos',
          streetNumber: '7-32',
          sublocality: 'Centro',
          postalCode: '17010-020',
          locationType: 'ROOFTOP',
        }),
      ).accepted,
    ).toBe(true)

    // 2. Google street_number with "n° " / "N:" / "Número " prefix
    const ourilandia: CleanedChurchRecord = {
      ...SAMPLE_CHURCH,
      street: 'Av. Goiás',
      houseNumber: '1832',
      neighborhood: 'Bela Vista',
      city: 'Ourilândia do Norte',
      uf: 'PA',
      cep: '68390000',
      address: 'Av. Goiás, 1832 - Bela Vista, Ourilândia do Norte - PA',
    }
    expect(
      evaluateGeocodeQuality(
        ourilandia,
        googleOkResponse({
          lat: -6.752,
          lng: -51.084,
          uf: 'PA',
          city: 'Ourilândia do Norte',
          route: 'Avenida Goiás',
          streetNumber: 'n° 1832',
          sublocality: 'Centro',
          postalCode: '68390-000',
          locationType: 'ROOFTOP',
          partialMatch: true,
        }),
      ).accepted,
    ).toBe(true)

    // 3. Old generic city CEP (xxx00-000) renumbered by Correios (Rondônia 789xx -> 769xx) on ROOFTOP exact match
    const rondonia: CleanedChurchRecord = {
      ...SAMPLE_CHURCH,
      street: 'R. Princesa Isabel',
      houseNumber: '83',
      neighborhood: 'Jardim Liberdade',
      city: 'Ouro Preto do Oeste',
      uf: 'RO',
      cep: '78950000',
      address: 'R. Princesa Isabel, 83 - Jardim Liberdade, Ouro Preto do Oeste - RO',
    }
    expect(
      evaluateGeocodeQuality(
        rondonia,
        googleOkResponse({
          lat: -10.725,
          lng: -62.253,
          uf: 'RO',
          city: 'Ouro Preto do Oeste',
          route: 'Rua Princesa Isabel',
          streetNumber: '83',
          sublocality: 'Jardim Tropical',
          postalCode: '76920-000',
          locationType: 'ROOFTOP',
          partialMatch: true,
        }),
      ).accepted,
    ).toBe(true)

    // 4. Renamed / shortened municipality ("Embu" -> "Embu das Artes") and district entered as city ("Jaci Paraná" -> Porto Velho)
    const embu: CleanedChurchRecord = {
      ...SAMPLE_CHURCH,
      street: 'R. Santa Catarina',
      houseNumber: '715',
      neighborhood: 'Jardim Silvia',
      city: 'Embu',
      uf: 'SP',
      cep: '06804280',
      address: 'R. Santa Catarina, 715 - Jardim Silvia, Embu - SP',
    }
    expect(
      evaluateGeocodeQuality(
        embu,
        googleOkResponse({
          lat: -23.648,
          lng: -46.852,
          uf: 'SP',
          city: 'Embu das Artes',
          route: 'Rua Santa Catarina',
          streetNumber: '715',
          sublocality: 'Jardim Silvia',
          postalCode: '06710-405',
          locationType: 'ROOFTOP',
        }),
      ).accepted,
    ).toBe(true)

    const jaciParana: CleanedChurchRecord = {
      ...SAMPLE_CHURCH,
      street: 'R. Izaque Martins',
      houseNumber: '853',
      neighborhood: 'Centro',
      city: 'Jaci Paraná',
      uf: 'RO',
      cep: '76840000',
      address: 'R. Izaque Martins, 853 - Centro, Jaci Paraná - RO',
    }
    expect(
      evaluateGeocodeQuality(
        jaciParana,
        googleOkResponse({
          lat: -9.255,
          lng: -64.405,
          uf: 'RO',
          city: 'Porto Velho',
          route: 'Rua Izaque Martins',
          streetNumber: '853',
          sublocality: 'Jaci Paraná',
          postalCode: '76840-000',
          locationType: 'RANGE_INTERPOLATED',
        }),
      ).accepted,
    ).toBe(true)
  })
})

describe('geocodeChurchesWithCache', () => {
  it('persists responses to JSONL cache so re-runs make zero API calls and enforces maxRequests', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'geo-cache-test-'))
    const cacheFile = path.join(dir, 'geocode-cache.jsonl')
    const fetcher = vi.fn().mockResolvedValue(googleOkResponse())

    try {
      const first = await geocodeChurchesWithCache([SAMPLE_CHURCH], {
        cacheFile,
        fetcher,
        maxRequests: 10,
        concurrency: 1,
      })
      expect(first.accepted).toHaveLength(1)
      expect(first.stats.apiCalls).toBe(1)
      expect(first.stats.cacheHits).toBe(0)
      expect(fetcher).toHaveBeenCalledTimes(1)

      // Second run must hit disk cache with zero API calls
      const second = await geocodeChurchesWithCache([SAMPLE_CHURCH], {
        cacheFile,
        fetcher,
        maxRequests: 10,
        concurrency: 1,
      })
      expect(second.accepted).toHaveLength(1)
      expect(second.stats.apiCalls).toBe(0)
      expect(second.stats.cacheHits).toBe(1)
      expect(fetcher).toHaveBeenCalledTimes(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('stops fetching once maxRequests budget is reached', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'geo-budget-test-'))
    const cacheFile = path.join(dir, 'geocode-cache.jsonl')
    const fetcher = vi.fn().mockResolvedValue(googleOkResponse())
    const two = [SAMPLE_CHURCH, { ...SAMPLE_CHURCH, publicId: '22222222-2222-8222-8222-222222222222', sourceId: 'b2', address: 'Rua 23, 100 - Centro, Barretos - SP' }]

    try {
      const res = await geocodeChurchesWithCache(two, {
        cacheFile,
        fetcher,
        maxRequests: 1,
        concurrency: 1,
      })
      expect(res.stats.apiCalls).toBe(1)
      expect(res.stats.budgetSkipped).toBe(1)
      expect(res.accepted).toHaveLength(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('deduplicateGeocodedChurches', () => {
  it('collapses same-denomination duplicates within 25m, preferring organized Igreja + cleaner address and merging missing contacts', () => {
    const typoDup = {
      publicId: 'aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa',
      name: 'Igreja Batista Nacional Monte Hermom em Vigário Geral',
      denomination: 'CBN',
      address: 'Rua Fernandes da Cunha, 1013 - Vigario Geral, Rio de Janeiro - RJ',
      phone: '2134484602',
      email: 'lourenco.braga@hotmail.com',
      website: null,
      sourceUrl: 'https://www.membrosweb.com.br/SBN/form.jsp?sys=SBN&formID=464570337',
      sourceId: '1168',
      lat: -22.8123742,
      lon: -43.312078,
    }
    const cleanDup = {
      publicId: 'bbbbbbbb-bbbb-8bbb-8bbb-bbbbbbbbbbbb',
      name: 'Igreja Batista Monte Hermon de Vigário Geral',
      denomination: 'CBN',
      address: 'Rua Fernandes da Cunha, 1013 - Vigário Geral, Rio de Janeiro - RJ',
      phone: '21997610195',
      email: null,
      website: 'https://ibmh.org.br',
      sourceUrl: 'https://www.membrosweb.com.br/SBN/form.jsp?sys=SBN&formID=464570337',
      sourceId: '3648',
      lat: -22.8123742,
      lon: -43.312078,
    }
    const congregacao = {
      ...typoDup,
      publicId: 'cccccccc-cccc-8ccc-8ccc-cccccccccccc',
      name: 'Congregação Batista Monte Hermon',
      denomination: 'CBN',
      phone: null,
      email: null,
      website: null,
      sourceId: '9999',
    }

    const result = deduplicateGeocodedChurches([congregacao, typoDup, cleanDup])
    expect(result.unique).toHaveLength(1)
    expect(result.collapsed).toBe(2)
    expect(result.unique[0].publicId).toBe(cleanDup.publicId)
    expect(result.unique[0].email).toBe('lourenco.braga@hotmail.com')
    expect(result.unique[0].website).toBe('https://ibmh.org.br')
  })
})
