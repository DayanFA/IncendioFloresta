import type { Map as MapLibreMap } from 'maplibre-gl'

export interface ReferenceOverlays {
  rivers: boolean
  roads: boolean
}

// A base Positron usa dados OpenStreetMap via OpenFreeMap. As linhas são
// desenhadas novamente acima dos produtos científicos, sem modificar a base.
export function addReferenceOverlays(map: MapLibreMap, visible: ReferenceOverlays, beforeId?: string) {
  const layers = map.getStyle().layers
  for (const [kind, sourceLayer] of [['rivers', 'waterway'], ['roads', 'transportation']] as const) {
    const reference = layers.find((layer) => 'source-layer' in layer && layer['source-layer'] === sourceLayer && 'source' in layer)
    if (!reference || !('source' in reference) || typeof reference.source !== 'string') continue
    map.addLayer({
      id: `reference-${kind}`,
      type: 'line',
      source: reference.source,
      'source-layer': sourceLayer,
      ...(kind === 'roads' ? { filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'track']]] as never } : {}),
      layout: { visibility: visible[kind] ? 'visible' : 'none', 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': kind === 'rivers' ? '#146ca0' : '#533f33',
        'line-opacity': 0.9,
        'line-width': ['interpolate', ['linear'], ['zoom'], 5, kind === 'rivers' ? 0.8 : 0.7, 10, 1.6, 14, 2.5],
      },
    }, beforeId)
  }
}

export function setReferenceOverlayVisibility(map: MapLibreMap | null, visible: ReferenceOverlays) {
  for (const kind of ['rivers', 'roads'] as const) {
    const id = `reference-${kind}`
    if (map?.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible[kind] ? 'visible' : 'none')
  }
}
