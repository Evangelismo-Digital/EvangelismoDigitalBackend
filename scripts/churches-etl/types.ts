import { ChurchSeedRecord } from '../../src/modules/churches/seed/church-seed-loader'

export type ChurchDenominationCode = 'IPB' | 'CBN' | 'UIECB' | 'CIEADESPEL' | 'HOLINESS' | 'AD BELÉM'

export interface RawChurchRecord {
  denomination: ChurchDenominationCode
  sourceUrl: string
  sourceId: string
  rawName: string
  rawStreetAndNumber: string
  rawNeighborhood: string
  rawCity: string
  rawState: string
  rawCep: string
  rawPhone: string
  rawEmail: string
  rawWebsite: string
  churchType?: string
  presbytery?: string
}

export interface CleanedChurchRecord {
  publicId: string
  name: string
  denomination: ChurchDenominationCode
  address: string
  street: string
  houseNumber: string
  neighborhood: string | null
  city: string
  uf: string
  cep: string | null
  phone: string | null
  email: string | null
  website: string | null
  sourceUrl: string
  sourceId: string
}

export interface RejectedChurchRecord {
  reason: string
  raw: RawChurchRecord
}

export interface GoogleAddressComponent {
  short_name: string
  long_name: string
  types: string[]
}

export interface GoogleGeocodeResultItem {
  formatted_address: string
  types: string[]
  partial_match?: boolean
  geometry: {
    location: { lat: number; lng: number }
    location_type: string
  }
  address_components: GoogleAddressComponent[]
}

export interface GoogleGeocodeApiResponse {
  status: string
  error_message?: string
  results: GoogleGeocodeResultItem[]
}

export interface QuarantinedGeocodeRecord {
  church: CleanedChurchRecord
  reason: string
  query: string
  status: string
  locationType: string | null
  types: string[]
  formattedAddress: string | null
  lat: number | null
  lon: number | null
}

export interface GeocodeAuditEntry {
  publicId: string
  denomination: ChurchDenominationCode
  name: string
  address: string
  uf: string
  cep: string | null
  lat: number
  lon: number
  locationType: string
  types: string[]
  partialMatch: boolean
  formattedAddress: string
}

export type FinalChurchSeedRecord = ChurchSeedRecord
