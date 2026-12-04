import { describe, expect, it, vi } from 'vitest'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { addReferenceOverlays, setReferenceOverlayVisibility } from './referenceOverlays'

describe('referências cartográficas', () => {
  it('usa as fontes da base e controla as camadas independentemente', () => {
    const addLayer = vi.fn()
    const setLayoutProperty = vi.fn()
    const map = {
      getStyle: () => ({ layers: [
        { id: 'waterway', type: 'line', source: 'base', 'source-layer': 'waterway' },
        { id: 'road', type: 'line', source: 'base', 'source-layer': 'transportation' },
      ] }),
      addLayer,
      getLayer: () => ({}),
      setLayoutProperty,
    } as unknown as MapLibreMap
    addReferenceOverlays(map, { rivers: true, roads: false }, 'labels')
    expect(addLayer).toHaveBeenCalledWith(expect.objectContaining({ id: 'reference-rivers', source: 'base', layout: expect.objectContaining({ visibility: 'visible' }) }), 'labels')
    expect(addLayer).toHaveBeenCalledWith(expect.objectContaining({ id: 'reference-roads', 'source-layer': 'transportation', layout: expect.objectContaining({ visibility: 'none' }) }), 'labels')
    setReferenceOverlayVisibility(map, { rivers: false, roads: true })
    expect(setLayoutProperty).toHaveBeenCalledWith('reference-rivers', 'visibility', 'none')
    expect(setLayoutProperty).toHaveBeenCalledWith('reference-roads', 'visibility', 'visible')
  })
})
