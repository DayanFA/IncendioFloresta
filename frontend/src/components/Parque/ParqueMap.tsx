import { useEffect, useRef, useState } from 'react'
import { addProtocol, Map, NavigationControl, Popup, removeProtocol, type GeoJSONSource, type RasterTileSource } from 'maplibre-gl'
import { EMPTY, type MapSettings } from './parqueMapSettings'
import { addReferenceOverlays, setReferenceOverlayVisibility } from '../../data/referenceOverlays'
import { loadParqueIndex, PZ_BASE, type HotspotProperties, type ParqueProduct, type ParqueYear, type Scope } from '../../data/parque'
import { RiskRasterClient } from '../../data/riskRaster'
import type { RiskV6Model, RiskV6Pixel } from '../../types/riskV6'

let serial = 0

export function ParqueMap({ product, settings, onPixel }: {
  product: ParqueProduct
  settings: MapSettings
  onPixel: (pixel: RiskV6Pixel | null) => void
}) {
  const container = useRef<HTMLDivElement>(null)
  const updateRef = useRef<(() => void) | null>(null)
  const fitRef = useRef<(() => void) | null>(null)
  const state = useRef(settings)
  const reportPixel = useRef(onPixel)
  state.current = settings
  reportPixel.current = onPixel
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const protocol = `pz-risk-${++serial}`
    const abort = new AbortController()
    const clients = new globalThis.Map<string, Promise<RiskRasterClient>>()
    let query: AbortController | null = null
    let popup: Popup | null = null
    let configured = false
    let riskKey = ''
    let previousPoints: MapSettings['points'] | null = null
    let previousScope: Scope | null = null
    const resetQuery = () => {
      query?.abort()
      popup?.remove()
      const source = map.getSource('pz-selected') as GeoJSONSource | undefined
      source?.setData(EMPTY)
      reportPixel.current(null)
    }
    const client = (year: ParqueYear, scope: Scope) => {
      const key = `${year}/${scope}`
      let pending = clients.get(key)
      if (!pending) {
        pending = loadParqueIndex(year, scope, abort.signal).then((index) => {
          abort.signal.throwIfAborted()
          return new RiskRasterClient(index, PZ_BASE + key + '/')
        })
        clients.set(key, pending)
        void pending.catch(() => clients.delete(key))
      }
      return pending
    }
    addProtocol(protocol, async (request, control) => {
      const match = /^pz-risk-\d+:\/\/(2025|2026)\/(park|study)\/(random_forest|xgboost)\/(\d+)\/(\d+)\/(\d+)$/.exec(request.url)
      if (!match) throw new Error('Endereço raster do parque inválido.')
      try {
        const reader = await client(Number(match[1]) as ParqueYear, match[2] as Scope)
        return { data: await reader.tile(match[3] as RiskV6Model, +match[4], +match[5], +match[6], control.signal) }
      } catch (reason) {
        const current = state.current
        if (!abort.signal.aborted && !control.signal.aborted && current.showRisk &&
            current.year === +match[1] && current.scope === match[2] && current.model === match[3]) {
          setError('Não foi possível carregar o raster do parque.')
        }
        throw reason
      }
    })
    const map = new Map({
      container: container.current!,
      style: 'https://tiles.openfreemap.org/styles/positron',
      center: [-67.876, -9.953],
      zoom: 14,
      maxZoom: 19,
    })
    map.addControl(new NavigationControl(), 'top-right')
    const tiles = () => [`${protocol}://${state.current.year}/${state.current.scope}/${state.current.model}/{z}/{x}/{y}`]
    const fit = () => {
      const [west, south, east, north] = product.bounds[state.current.scope]
      map.fitBounds([[west, south], [east, north]], { padding: 45, duration: 0, maxZoom: 17 })
    }
    fitRef.current = fit
    const update = () => {
      if (!configured) return
      const current = state.current
      const key = `${current.year}/${current.scope}/${current.model}/${current.showRisk}`
      if (key !== riskKey) {
        riskKey = key
        resetQuery()
        setError('')
        ;(map.getSource('pz-risk') as RasterTileSource).setTiles(tiles())
        map.setLayoutProperty('pz-risk', 'visibility', current.showRisk ? 'visible' : 'none')
      }
      if (previousScope !== current.scope) {
        previousScope = current.scope
        map.setLayoutProperty('pz-study', 'visibility', current.scope === 'study' ? 'visible' : 'none')
        fit()
      }
      if (previousPoints !== current.points) {
        previousPoints = current.points
        popup?.remove()
        ;(map.getSource('pz-focos') as GeoJSONSource).setData(current.points)
      }
      map.setLayoutProperty('pz-focos', 'visibility', current.showHotspots ? 'visible' : 'none')
      if (!current.showHotspots) popup?.remove()
      setReferenceOverlayVisibility(map, current.overlays)
    }
    updateRef.current = update
    map.on('style.load', () => {
      const labels = map.getStyle().layers.find((layer) => layer.type === 'symbol')?.id
      map.addSource('pz-risk', { type: 'raster', tiles: tiles(), tileSize: 256, minzoom: 8, maxzoom: 16, bounds: product.bounds.study })
      map.addLayer({ id: 'pz-risk', type: 'raster', source: 'pz-risk',
        paint: { 'raster-resampling': 'nearest', 'raster-opacity': 0.85, 'raster-fade-duration': 0 } }, labels)
      addReferenceOverlays(map, state.current.overlays, labels)
      map.addSource('pz-boundaries', { type: 'geojson', data: product.boundary })
      map.addLayer({ id: 'pz-study', type: 'line', source: 'pz-boundaries', filter: ['==', ['get', 'zone'], 'study'],
        paint: { 'line-color': '#75532b', 'line-width': 2.5, 'line-dasharray': [3, 2] } })
      map.addLayer({ id: 'pz-park-halo', type: 'line', source: 'pz-boundaries', filter: ['==', ['get', 'zone'], 'park'],
        paint: { 'line-color': '#fff', 'line-width': 5 } })
      map.addLayer({ id: 'pz-park', type: 'line', source: 'pz-boundaries', filter: ['==', ['get', 'zone'], 'park'],
        paint: { 'line-color': '#153c30', 'line-width': 2.7 } })
      map.addSource('pz-selected', { type: 'geojson', data: EMPTY })
      map.addLayer({ id: 'pz-selected', type: 'line', source: 'pz-selected',
        paint: { 'line-color': '#112f46', 'line-width': 2.4 } })
      map.addSource('pz-focos', { type: 'geojson', data: EMPTY })
      map.addLayer({ id: 'pz-focos', type: 'circle', source: 'pz-focos', paint: {
        'circle-radius': 6, 'circle-color': '#b32b75', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.6,
      } })
      configured = true
      update()
      setReady(true)
    })
    map.on('error', () => {
      if (!configured) setError('Não foi possível carregar o mapa-base.')
    })
    map.on('click', async (event) => {
      if (!configured) return
      resetQuery()
      const [feature] = map.queryRenderedFeatures(event.point, { layers: ['pz-focos'] })
      if (state.current.showHotspots && feature?.geometry.type === 'Point') {
        const p = feature.properties as HotspotProperties
        const body = document.createElement('div')
        const title = document.createElement('strong')
        title.textContent = 'Foco de calor · INPE'
        body.append(title)
        const [lon, lat] = feature.geometry.coordinates
        for (const text of [
          p.utc.replace('T', ' ').replace('Z', ' UTC'),
          `${p.satellite} · ${p.zone === 'park' ? 'Interior do PZ' : 'Entorno'}`,
          `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
          p.municipality,
          p.frp != null ? `FRP: ${p.frp} MW` : null,
        ]) {
          if (!text) continue
          const line = document.createElement('div')
          line.textContent = text
          body.append(line)
        }
        popup = new Popup({ maxWidth: '260px' }).setLngLat([lon, lat]).setDOMContent(body).addTo(map)
        return
      }
      if (!state.current.showRisk) return
      const controller = new AbortController()
      query = controller
      try {
        const reader = await client(state.current.year, state.current.scope)
        const pixel = await reader.query(event.lngLat.lng, event.lngLat.lat, controller.signal)
        if (controller.signal.aborted || !pixel) return
        const [w, s, e, n] = pixel.bbox
        ;(map.getSource('pz-selected') as GeoJSONSource).setData({
          type: 'Feature',
          properties: {},
          geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] },
        })
        reportPixel.current(pixel)
      } catch {
        if (!controller.signal.aborted) setError('Não foi possível consultar esse pixel.')
      }
    })
    map.on('movestart', () => query?.abort())
    const observer = new ResizeObserver(() => map.resize())
    observer.observe(container.current!)
    return () => {
      abort.abort()
      query?.abort()
      observer.disconnect()
      popup?.remove()
      map.remove()
      removeProtocol(protocol)
      for (const pending of clients.values()) void pending.then((reader) => reader.destroy(), () => undefined)
      updateRef.current = null
      fitRef.current = null
    }
  }, [product, attempt])

  useEffect(() => updateRef.current?.(), [settings])

  return <div className="map-shell pz-map-shell">
    <div ref={container} className="map-container" aria-label="Mapa do Parque Zoobotânico" />
    <button className="pz-recenter" type="button" disabled={!ready} onClick={() => fitRef.current?.()}>
      {settings.scope === 'park' ? 'Recentrar no parque' : 'Recentrar no recorte'}
    </button>
    {error && <div className="pz-map-status" role="status">{error}{' '}
      <button type="button" onClick={() => { setError(''); setReady(false); setAttempt((value) => value + 1) }}>Tentar novamente</button>
    </div>}
  </div>
}
