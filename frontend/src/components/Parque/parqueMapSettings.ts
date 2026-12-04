import type { FeatureCollection, Point } from 'geojson'
import type { HotspotProperties, ParqueYear, Scope } from '../../data/parque'
import type { RiskV6Model } from '../../types/riskV6'
import type { ReferenceOverlays } from '../../data/referenceOverlays'

export const EMPTY: FeatureCollection<Point, HotspotProperties> = { type: 'FeatureCollection', features: [] }

export type MapSettings = {
  year: ParqueYear
  model: RiskV6Model
  scope: Scope
  showRisk: boolean
  showHotspots: boolean
  overlays: ReferenceOverlays
  points: typeof EMPTY
}
