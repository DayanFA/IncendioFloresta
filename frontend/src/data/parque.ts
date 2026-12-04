import type { FeatureCollection, MultiPolygon, Point, Polygon } from 'geojson'
import type { RiskV6Index, RiskV6Model } from '../types/riskV6'

export const PZ_BASE = '/data/pz/v1/'
export const HISTORY_START = '2025-01-01'
export type ParqueYear = 2025 | 2026
export type Scope = 'park' | 'study'
export type Zone = 'park' | 'surroundings'
export type Bounds = [number, number, number, number]
export type ParqueBoundary = FeatureCollection<Polygon | MultiPolygon, { zone: Scope }>
export type HotspotProperties = {
  date: string
  utc: string
  satellite: string
  zone: Zone
  frp: number | null
  municipality: string | null
}
export type Hotspots = FeatureCollection<Point, HotspotProperties> & {
  coverage: Record<string, string>
}
type ZoneSummary = { pixels: number } & Record<RiskV6Model, number[]>
export type ParqueProduct = {
  bounds: Record<Scope, Bounds>
  park_area_km2: number
  study_area_km2: number
  boundary: ParqueBoundary
  years: Record<ParqueYear, { zones: Record<Zone, ZoneSummary> }>
}

export async function parqueFile<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(PZ_BASE + path, { signal })
  if (!response.ok) throw new Error(`Falha HTTP ${response.status} em ${path}.`)
  return response.json() as Promise<T>
}

export async function loadParque(signal: AbortSignal): Promise<ParqueProduct> {
  const [manifest, boundary] = await Promise.all([
    parqueFile<ParqueProduct & { schema_version: string; buffer_m: number }>('manifest.json', signal),
    parqueFile<ParqueBoundary>('boundary.geojson', signal),
  ])
  if (manifest.schema_version !== '1.0' || manifest.buffer_m !== 2000 ||
      boundary.type !== 'FeatureCollection' || boundary.features.length !== 2 ||
      !(['park', 'study'] as const).every((scope) =>
        manifest.bounds?.[scope]?.length === 4 && manifest.bounds[scope].every(Number.isFinite) &&
        boundary.features.some((feature) => feature.properties.zone === scope &&
          ['Polygon', 'MultiPolygon'].includes(feature.geometry.type))) ||
      !([2025, 2026] as const).every((year) => (['park', 'surroundings'] as const).every((zone) => {
        const s = manifest.years?.[year]?.zones?.[zone]
        return s && Number.isInteger(s.pixels) && s.pixels > 0 &&
          [s.random_forest, s.xgboost].every((counts) => counts?.length === 5 &&
            counts.every((count) => Number.isInteger(count) && count >= 0) &&
            counts.reduce((a, b) => a + b, 0) === s.pixels)
      }))) {
    throw new Error('Produto do Parque Zoobotânico inválido.')
  }
  return { ...manifest, boundary }
}

export async function loadParqueIndex(year: ParqueYear, scope: Scope, signal: AbortSignal) {
  const index = await parqueFile<RiskV6Index>(`${year}/${scope}/index.json`, signal)
  if (index.schema_version !== '6.0' || index.year !== year || index.crs !== 'EPSG:4326' ||
      index.sector_size !== 1024 || !index.sectors?.length ||
      index.transform?.length !== 6 || !index.transform.every(Number.isFinite) ||
      index.bands?.join(',') !== 'value_random_forest,percentile_random_forest,value_xgboost,percentile_xgboost' ||
      !index.sectors.every((s) => /^AC-V6-R\d{3}C\d{3}$/.test(s.id) && s.url === `sectors/${s.id}.tif`)) {
    throw new Error('Índice raster do parque inválido.')
  }
  return index
}

export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(+date) && date.toISOString().startsWith(value)
}

export async function loadParqueHotspots(signal: AbortSignal): Promise<Hotspots> {
  const data = await parqueFile<Hotspots & { schema_version: string; day_timezone: string; satellites: string }>('hotspots.geojson', signal)
  if (data.schema_version !== '1.0' || data.day_timezone !== 'UTC' || data.satellites !== 'all' ||
      data.type !== 'FeatureCollection' || !data.coverage || !Array.isArray(data.features) ||
      !Object.keys(data.coverage).every(validDate) || !data.features.every((feature) => {
        const p = feature.properties
        return feature.type === 'Feature' && feature.geometry.type === 'Point' &&
          feature.geometry.coordinates.length === 2 && feature.geometry.coordinates.every(Number.isFinite) &&
          p && Object.hasOwn(data.coverage, p.date) && ['park', 'surroundings'].includes(p.zone) &&
          typeof p.satellite === 'string' && typeof p.utc === 'string' && p.utc.startsWith(p.date)
      })) {
    throw new Error('Produto de focos do parque inválido.')
  }
  return data
}

export function shiftDate(date: string, days: number) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10)
}

export function countCoveredDays(coverage: Hotspots['coverage'], start: string, end: string) {
  if (!validDate(start) || !validDate(end) || end < start) return { covered: 0, total: 0 }
  return {
    covered: Object.keys(coverage).filter((day) => day >= start && day <= end).length,
    total: Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1,
  }
}
