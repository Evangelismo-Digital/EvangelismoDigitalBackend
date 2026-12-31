export interface GeoBounds {
  minLat: number
  maxLat: number
  minLon: number
  maxLon: number
}

/**
 * Per-state bounding boxes for all 27 Brazilian federative units (with a small
 * ~0.25° buffer along borders so border-town rooftops are never falsely rejected).
 */
export const BRAZIL_STATE_BOUNDS: Record<string, GeoBounds> = {
  AC: { minLat: -11.4, maxLat: -6.8, minLon: -74.2, maxLon: -66.4 },
  AL: { minLat: -10.7, maxLat: -8.6, minLon: -38.4, maxLon: -34.9 },
  AM: { minLat: -10.1, maxLat: 2.5, minLon: -74.0, maxLon: -55.8 },
  AP: { minLat: -1.5, maxLat: 4.7, minLon: -55.1, maxLon: -49.6 },
  BA: { minLat: -18.6, maxLat: -8.3, minLon: -46.9, maxLon: -37.1 },
  CE: { minLat: -8.1, maxLat: -2.5, minLon: -41.6, maxLon: -37.0 },
  DF: { minLat: -16.3, maxLat: -15.3, minLon: -48.5, maxLon: -47.1 },
  ES: { minLat: -21.5, maxLat: -17.7, minLon: -42.1, maxLon: -39.4 },
  GO: { minLat: -19.7, maxLat: -12.1, minLon: -53.5, maxLon: -45.7 },
  MA: { minLat: -10.5, maxLat: -0.8, minLon: -48.9, maxLon: -41.6 },
  MG: { minLat: -23.1, maxLat: -14.0, minLon: -51.3, maxLon: -39.6 },
  MS: { minLat: -24.3, maxLat: -17.0, minLon: -58.4, maxLon: -50.7 },
  MT: { minLat: -18.3, maxLat: -7.1, minLon: -61.9, maxLon: -50.0 },
  PA: { minLat: -10.1, maxLat: 2.8, minLon: -59.1, maxLon: -45.8 },
  PB: { minLat: -8.5, maxLat: -5.8, minLon: -39.0, maxLon: -34.5 },
  PE: { minLat: -9.7, maxLat: -7.0, minLon: -41.6, maxLon: -34.5 },
  PI: { minLat: -11.2, maxLat: -2.5, minLon: -46.2, maxLon: -40.1 },
  PR: { minLat: -26.9, maxLat: -22.3, minLon: -54.9, maxLon: -47.8 },
  RJ: { minLat: -23.6, maxLat: -20.5, minLon: -45.1, maxLon: -40.7 },
  RN: { minLat: -7.2, maxLat: -4.6, minLon: -38.8, maxLon: -34.7 },
  RO: { minLat: -13.9, maxLat: -7.7, minLon: -67.0, maxLon: -59.5 },
  RR: { minLat: -1.8, maxLat: 5.5, minLon: -65.0, maxLon: -58.6 },
  RS: { minLat: -34.0, maxLat: -26.8, minLon: -57.9, maxLon: -49.4 },
  SC: { minLat: -29.6, maxLat: -25.7, minLon: -54.1, maxLon: -48.1 },
  SE: { minLat: -11.8, maxLat: -9.3, minLon: -38.4, maxLon: -36.1 },
  SP: { minLat: -25.5, maxLat: -19.5, minLon: -53.4, maxLon: -43.9 },
  TO: { minLat: -13.7, maxLat: -4.9, minLon: -50.9, maxLon: -45.5 },
}

export const BRAZILIAN_UFS = new Set(Object.keys(BRAZIL_STATE_BOUNDS))

export function isValidBrazilianUf(uf: string): boolean {
  return BRAZILIAN_UFS.has(uf.trim().toUpperCase())
}

export function isWithinStateBounds(uf: string, lat: number, lon: number): boolean {
  const box = BRAZIL_STATE_BOUNDS[uf.trim().toUpperCase()]
  if (!box || !Number.isFinite(lat) || !Number.isFinite(lon)) return false
  return lat >= box.minLat && lat <= box.maxLat && lon >= box.minLon && lon <= box.maxLon
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180
  const dLat = (lat2 - lat1) * toRad
  const dLon = (lon2 - lon1) * toRad
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}
