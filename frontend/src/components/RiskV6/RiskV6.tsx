import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  Map as MapLibreMap,
  NavigationControl,
  addProtocol,
  removeProtocol,
  type GeoJSONSource,
  type RasterTileSource,
} from 'maplibre-gl'
import type { FeatureCollection } from 'geojson'
import { loadRiskV6 } from '../../data/riskV6'
import { RISK_DISPLAY_CLASSES } from '../../data/riskDisplayPalette'
import { RiskRasterClient } from '../../data/riskRaster'
import { loadScarProduct } from '../../data/climate'
import {
  type RiskV6Model,
  type RiskV6Product,
  type RiskV6Selection,
  type RiskV6Values,
} from '../../types/riskV6'
import type { ScarCollection } from '../../types/climate'
import { MapLegend } from '../Legend/MapLegend'
import { RiskYearComparison } from './RiskYearComparison'
import { AggregationControl, Calculation, Composition, SummaryValue, summaryNumber } from './Aggregation'
import { COVERAGE_STOPS, displayGrid, loadAggregationStats, needsStats, parseSummaryMethod, summaryDefinition, type AggregationStats, type SummaryMethod } from '../../data/riskAggregation'
import { ACRE_MUNICIPALITY_SEATS } from '../../data/acreMunicipalities'
import { addMunicipalBoundaryLayer, setMunicipalBoundaryVisibility } from '../../data/municipalBoundaries'
import { addReferenceOverlays, setReferenceOverlayVisibility, type ReferenceOverlays } from '../../data/referenceOverlays'

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] }
const decimal = (value: number, digits = 1) =>
  value.toLocaleString('pt-BR', { maximumFractionDigits: digits })
const pct = (value: number) =>
  value > 0 && value < 0.000001 ? '<0,000001%' : `${decimal(value, 6)}%`
const percentile = (values: RiskV6Values, model: RiskV6Model) =>
  values[`percentile_${model}`]
const modelValue = (values: RiskV6Values, model: RiskV6Model) =>
  values[`value_${model}`]
let mapSerial = 0

function RiskMap({
  product,
  model,
  selected,
  onSelect,
  scars,
  showScars,
  highlightClass,
  onHighlightClassChange,
  focusPoint,
  showMunicipalBoundaries,
  referenceOverlays,
  method,
  stats,
  onNativeChange,
}: {
  product: RiskV6Product
  model: RiskV6Model
  selected: RiskV6Selection | null
  onSelect: (selection: RiskV6Selection | null) => void
  scars: ScarCollection | null
  showScars: boolean
  highlightClass: string | null
  onHighlightClassChange: (id: string | null) => void
  focusPoint: [number, number] | null
  showMunicipalBoundaries: boolean
  referenceOverlays: ReferenceOverlays
  method: SummaryMethod
  stats: AggregationStats | null
  onNativeChange: (native: boolean) => void
}) {
  const grid = useMemo(() => displayGrid(product, model, method, stats), [product, model, method, stats])
  const gridRef = useRef(grid), methodRef = useRef(method)
  gridRef.current = grid
  methodRef.current = method
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | null>(null)
  const updateRef = useRef<(() => void) | null>(null)
  const selectedRef = useRef(selected),
    modelRef = useRef(model),
    scarsRef = useRef(scars),
    showScarsRef = useRef(showScars),
    highlightRef = useRef(highlightClass),
    boundariesRef = useRef(showMunicipalBoundaries)
  selectedRef.current = selected
  modelRef.current = model
  scarsRef.current = scars
  showScarsRef.current = showScars
  highlightRef.current = highlightClass
  boundariesRef.current = showMunicipalBoundaries
  const overlaysRef = useRef(referenceOverlays)
  overlaysRef.current = referenceOverlays
  const [mapReady, setMapReady] = useState(false)
  const [copyState, setCopyState] = useState('')
  const [zoom, setZoom] = useState(5)
  const [status, setStatus] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const clientRef = useRef<RiskRasterClient | null>(null)

  useEffect(() => {
    const client =
      product.rasterBase === null
        ? null
        : new RiskRasterClient(product.index, product.rasterBase)
    clientRef.current = client
    const protocol = `risk-v6-${++mapSerial}`
    if (client)
      addProtocol(protocol, async (request, controller) => {
        const match = request.url.match(
          /:\/\/(random_forest|xgboost)\/(\d+)\/(\d+)\/(\d+)/,
        )
        if (!match) throw new Error('Endereço raster inválido.')
        return {
          data: await client.tile(
            match[1] as RiskV6Model,
            Number(match[2]),
            Number(match[3]),
            Number(match[4]),
            controller.signal,
          ),
        }
      })
    const map = new MapLibreMap({
      container: container.current!,
      style: 'https://tiles.openfreemap.org/styles/positron',
      center: [-70.3, -9.3],
      zoom: 5.2,
    })
    mapRef.current = map
    map.addControl(new NavigationControl(), 'top-right')
    let query: AbortController | null = null
    const tiles = (id: RiskV6Model) => [`${protocol}://${id}/{z}/{x}/{y}`]
    let lastScars: ScarCollection | null = null
    let lastGrid: typeof grid | null = null
    const update = () => {
      if (!map.getSource('risk-v6-grid')) return
      const native = client !== null && map.getZoom() >= 8.5
      onNativeChange(native)
      if (lastGrid !== gridRef.current) {
        lastGrid = gridRef.current
        ;(map.getSource('risk-v6-grid') as GeoJSONSource).setData(lastGrid)
      }
      for (const layer of ['risk-v6-fill', 'risk-v6-lines'])
        map.setLayoutProperty(layer, 'visibility', native ? 'none' : 'visible')
      if (client)
        for (const id of ['random_forest', 'xgboost'] as const)
          map.setLayoutProperty(
            `risk-v6-${id}`,
            'visibility',
            native && id === modelRef.current ? 'visible' : 'none',
          )
      map.setPaintProperty(
        'risk-v6-fill',
        'fill-color',
        methodRef.current === 'concentration' ? [
          'interpolate', ['linear'], ['get', 'display_value'],
          ...COVERAGE_STOPS.flatMap((stop) => [stop.value, stop.color]),
        ] as never : [
          'step',
          ['get', 'display_class'],
          RISK_DISPLAY_CLASSES[0].color,
          1, RISK_DISPLAY_CLASSES[1].color,
          2, RISK_DISPLAY_CLASSES[2].color,
          3, RISK_DISPLAY_CLASSES[3].color,
          4, RISK_DISPLAY_CLASSES[4].color,
        ],
      )
      const spotlight = methodRef.current === 'concentration'
        ? undefined
        : RISK_DISPLAY_CLASSES.find((item) => item.id === highlightRef.current)
      map.setPaintProperty('risk-v6-fill', 'fill-opacity', spotlight ? [
        'case',
        ['==', ['get', 'display_class'], RISK_DISPLAY_CLASSES.indexOf(spotlight)],
        0.91, 0.16,
      ] as never : 0.85)
      const choice = selectedRef.current
      const selection =
        choice?.kind === 'pixel'
          ? (() => {
              const [w, s, e, n] = choice.properties.bbox
              return {
                type: 'FeatureCollection' as const,
                features: [
                  {
                    type: 'Feature' as const,
                    properties: {},
                    geometry: {
                      type: 'Polygon' as const,
                      coordinates: [
                        [
                          [w, s],
                          [e, s],
                          [e, n],
                          [w, n],
                          [w, s],
                        ],
                      ],
                    },
                  },
                ],
              }
            })()
          : choice
            ? {
                type: 'FeatureCollection' as const,
                features: product.cells.features.filter(
                  (feature) => feature.properties.id === choice.properties.id,
                ),
              }
            : EMPTY
      ;(map.getSource('risk-v6-selected') as GeoJSONSource).setData(selection)
      // Só publica o conjunto de cicatrizes quando ele muda, não a cada zoom.
      if (scarsRef.current !== lastScars) {
        lastScars = scarsRef.current
        const observed = scarsRef.current ?? EMPTY
        ;(map.getSource('risk-v6-scars') as GeoJSONSource).setData(observed)
        ;(map.getSource('risk-v6-scar-points') as GeoJSONSource).setData({
          type: 'FeatureCollection',
          features:
            scarsRef.current?.features.map((feature) => ({
              type: 'Feature',
              properties: feature.properties,
              geometry: { type: 'Point', coordinates: feature.properties.center },
            })) ?? [],
        })
      }
      for (const layer of [
        'risk-v6-scar-fill',
        'risk-v6-scar-line',
        'risk-v6-scar-markers',
      ])
        map.setLayoutProperty(
          layer,
          'visibility',
          showScarsRef.current ? 'visible' : 'none',
        )
    }
    updateRef.current = update
    map.on('style.load', () => {
      map.addSource('risk-v6-grid', { type: 'geojson', data: gridRef.current })
      map.addSource('risk-v6-boundary', {
        type: 'geojson',
        data: product.boundary,
      })
      map.addSource('risk-v6-selected', { type: 'geojson', data: EMPTY })
      map.addSource('risk-v6-scars', { type: 'geojson', data: EMPTY })
      map.addSource('risk-v6-scar-points', { type: 'geojson', data: EMPTY })
      // Os rótulos do mapa-base devem permanecer legíveis sobre o risco.
      const labelLayerId = map.getStyle().layers.find((layer) => layer.type === 'symbol')?.id
      map.addLayer({
        id: 'risk-v6-fill',
        type: 'fill',
        source: 'risk-v6-grid',
        paint: { 'fill-color': '#f1de84', 'fill-opacity': 0.85 },
      }, labelLayerId)
      map.addLayer({
        id: 'risk-v6-lines',
        type: 'line',
        source: 'risk-v6-grid',
        minzoom: 7.5,
        paint: { 'line-color': 'rgba(255,255,255,.28)', 'line-width': 0.4 },
      }, labelLayerId)
      if (client)
        for (const id of ['random_forest', 'xgboost'] as const) {
          map.addSource(`risk-v6-${id}`, {
            type: 'raster',
            tiles: tiles(id),
            tileSize: 256,
            minzoom: 8,
            maxzoom: 14,
            bounds: product.manifest.bounds,
          })
          map.addLayer({
            id: `risk-v6-${id}`,
            type: 'raster',
            source: `risk-v6-${id}`,
            minzoom: 8.5,
            layout: { visibility: 'none' },
            paint: {
              'raster-opacity': 0.9,
              'raster-resampling': 'nearest',
              'raster-fade-duration': 0,
            },
          }, labelLayerId)
        }
      // Traçados municipais sobre as cores do risco, abaixo dos rótulos do mapa-base.
      addMunicipalBoundaryLayer(map, boundariesRef.current, labelLayerId)
      addReferenceOverlays(map, overlaysRef.current, labelLayerId)
      map.addLayer({
        id: 'risk-v6-outline',
        type: 'line',
        source: 'risk-v6-boundary',
        paint: { 'line-color': '#173f32', 'line-width': 2.2 },
      })
      map.addLayer({
        id: 'risk-v6-selected-line',
        type: 'line',
        source: 'risk-v6-selected',
        paint: { 'line-color': '#102a43', 'line-width': 3 },
      })
      map.addLayer({
        id: 'risk-v6-scar-fill',
        type: 'fill',
        source: 'risk-v6-scars',
        minzoom: 8.5,
        paint: { 'fill-color': '#8e2b92', 'fill-opacity': 0.72 },
      })
      map.addLayer({
        id: 'risk-v6-scar-line',
        type: 'line',
        source: 'risk-v6-scars',
        minzoom: 8.5,
        paint: { 'line-color': '#48194e', 'line-width': 1.2 },
      })
      map.addLayer({
        id: 'risk-v6-scar-markers',
        type: 'circle',
        source: 'risk-v6-scar-points',
        maxzoom: 8.5,
        paint: {
          'circle-color': '#8e2b92',
          'circle-radius': 4.5,
          'circle-stroke-color': '#fff',
          'circle-stroke-width': 1.2,
        },
      })
      const [w, s, e, n] = product.manifest.bounds
      const urlParams = new URLSearchParams(window.location.search)
      const savedLon = urlParams.get('lon')
      const savedLat = urlParams.get('lat')
      const savedZoom = urlParams.get('zoom')
      const lon = Number(savedLon)
      const lat = Number(savedLat)
      const zoomValue = Number(savedZoom)
      if (urlParams.get('view') === 'risk' &&
          urlParams.get('year') === String(product.manifest.year) &&
          savedLon !== null && savedLat !== null && savedZoom !== null &&
          Number.isFinite(lon) && Number.isFinite(lat) && Number.isFinite(zoomValue) &&
          lon >= w && lon <= e && lat >= s && lat <= n && zoomValue >= 4 && zoomValue <= 14) {
        map.jumpTo({ center: [lon, lat], zoom: zoomValue })
      } else {
        map.fitBounds([[w, s], [e, n]], { padding: 44, duration: 0 })
      }
      update()
      setZoom(map.getZoom())
      setMapReady(true)
    })
    map.on('zoom', () => {
      setZoom(map.getZoom())
      update()
    })
    map.on('movestart', () => {
      query?.abort()
      setStatus('')
      setError(null)
    })
    map.on('click', (event) => {
      query?.abort()
      setError(null)
      const show = (selection: RiskV6Selection) => onSelect(selection)
      if (!client || map.getZoom() < 8.5) {
        const id = map.queryRenderedFeatures(event.point, {
          layers: ['risk-v6-fill'],
        })[0]?.properties?.id
        const feature = product.cells.features.find(
          (item) => item.properties.id === id,
        )
        if (feature)
          show({ kind: 'aggregated', properties: feature.properties })
        return
      }
      const controller = new AbortController()
      query = controller
      setStatus('Consultando o pixel original de 30 m…')
      void client
        .query(event.lngLat.lng, event.lngLat.lat, controller.signal)
        .then((pixel) => {
          if (controller.signal.aborted) return
          setStatus(pixel ? '' : 'Sem dados válidos neste local.')
          if (pixel) show({ kind: 'pixel', properties: pixel })
          else onSelect(null)
        })
        .catch((reason: unknown) => {
          if (!controller.signal.aborted) {
            setStatus('')
            setError(
              reason instanceof Error
                ? reason.message
                : 'Falha ao consultar o pixel.',
            )
          }
        })
    })
    map.on('error', (event) => {
      const sourceId = (event as unknown as { sourceId?: string }).sourceId
      if (
        sourceId?.startsWith('risk-v6-') ||
        event.error.message.includes('setor')
      )
        setError(event.error.message)
    })
    map.on('mouseenter', 'risk-v6-fill', () => {
      map.getCanvas().style.cursor = 'pointer'
    })
    map.on('mouseleave', 'risk-v6-fill', () => {
      map.getCanvas().style.cursor = ''
    })
    const observer = new ResizeObserver(() => {
      if (container.current?.clientWidth) map.resize()
    })
    observer.observe(container.current!)
    return () => {
      observer.disconnect()
      query?.abort()
      map.remove()
      if (client) removeProtocol(protocol)
      client?.destroy()
      updateRef.current = null
      mapRef.current = null
      clientRef.current = null
      onNativeChange(false)
    }
  }, [product, onSelect, onNativeChange])

  useEffect(() => {
    updateRef.current?.()
  }, [model, selected, scars, showScars, highlightClass, grid])
  useEffect(() => {
    setMunicipalBoundaryVisibility(mapRef.current, showMunicipalBoundaries)
  }, [showMunicipalBoundaries])
  useEffect(() => {
    setReferenceOverlayVisibility(mapRef.current, referenceOverlays)
  }, [referenceOverlays])
  useEffect(() => {
    const map = mapRef.current
    if (!map || !focusPoint || !mapReady) return
    map.flyTo({ center: focusPoint, zoom: product.rasterBase === null ? 8.2 : 10, essential: true })
  }, [focusPoint, mapReady, product.rasterBase])
  useEffect(() => {
    if (!retry) return
    setError(null)
    for (const id of ['random_forest', 'xgboost'] as const) {
      const source = mapRef.current?.getSource(`risk-v6-${id}`) as
        | RasterTileSource
        | undefined
      if (source) source.setTiles(source.tiles!)
    }
  }, [retry])
  async function shareMap() {
    const map = mapRef.current
    if (!map) return
    const { lng, lat } = map.getCenter()
    const link = new URL(window.location.href)
    link.searchParams.set('year', String(product.manifest.year))
    link.searchParams.set('model', model)
    link.searchParams.set('lon', lng.toFixed(5))
    link.searchParams.set('lat', lat.toFixed(5))
    link.searchParams.set('zoom', map.getZoom().toFixed(2))
    link.searchParams.set('view', 'risk')
    link.searchParams.delete('mode')
    link.searchParams.set('summary', method)
    try {
      await navigator.clipboard.writeText(link.toString())
      setCopyState('Link copiado')
    } catch {
      setCopyState('O navegador não permitiu copiar o link.')
    }
  }
  return (
    <div className="map-shell">
      <div ref={container} className="map-container" />
      <MapLegend
        modelLabel={
          product.manifest.models.find((item) => item.id === model)!.label
        }
        aggregated={product.rasterBase === null || zoom < 8.5}
        rasterReduced={product.rasterBase !== null && zoom >= 8.5 && zoom < 12}
        showScars={showScars && scars !== null}
        highlightClass={highlightClass}
        onHighlightClassChange={onHighlightClassChange}

        summaryMethod={method}
      />
      <div className="risk-map-share">
        <button type="button" onClick={() => void shareMap()} disabled={!mapReady}>Compartilhar mapa</button>
        {copyState && <span role="status">{copyState}</span>}
      </div>
      {!mapReady && <div className="risk-map-loading" role="status">Preparando o mapa…</div>}
      <div className="map-prototype-note" role="status" aria-live="polite">
        {error ? (
          <>
            <span>Falha no raster: {error}</span>{' '}
            <button
              type="button"
              className="clear-selection"
              onClick={() => setRetry((v) => v + 1)}
            >
              Tentar novamente
            </button>
          </>
        ) : product.rasterBase === null ? (
          `Grupos de 5 km · ${summaryDefinition(method).label}`
        ) : (
          status ||
          (zoom < 8.5
            ? `Grupos de 5 km · ${summaryDefinition(method).label}`
            : zoom < 12
              ? 'Raster reduzido · consulta a 30 m'
              : 'Resolução original · aproximadamente 30 m')
        )}
      </div>
    </div>
  )
}

function CellPanel({
  selection,
  product,
  model,
  onClear,
  method,
  stats,
}: {
  selection: RiskV6Selection | null
  product: RiskV6Product
  model: RiskV6Model
  onClear: () => void
  method: SummaryMethod
  stats: AggregationStats | null
}) {
  if (!selection)
    return (
      <aside id="risk-cell-details" className="cell-details cell-details-empty" aria-label="Análise da localização">
        <div className="risk-panel-placeholder">
          <span className="eyebrow">Análise da localização</span>
          <h2>Selecione uma área do mapa</h2>
          <p>
            Clique em uma área colorida para ver seu índice, sua composição e como o resumo foi calculado.
          </p>
          <div className="risk-panel-placeholder-guide">
            <strong>Como explorar</strong>
            <span>1. Escolha o ano e o resumo acima.</span>
            <span>2. Clique em um quadrado colorido.</span>
            <span>3. Veja os resultados aqui, sem sair do mapa.</span>
          </div>
          <small>
            {product.rasterBase === null
              ? 'Nesta publicação, cada quadrado reúne informações de uma área de 5 km.'
              : 'Ao aproximar, também é possível consultar dados em resolução de aproximadamente 30 m.'}
          </small>
        </div>
      </aside>
    )
  const p = selection.properties,
    aggregate = selection.kind === 'aggregated'
  const active = product.manifest.models.find((item) => item.id === model)!
  const currentPercentile = percentile(p, model)
  // Mesmos limites científicos do mapa: classificação apenas visual.
  const currentClass = RISK_DISPLAY_CLASSES.find(
    (item) => currentPercentile >= item.lower && (
      currentPercentile < item.upper || item.upper === 100
    ),
  ) ?? RISK_DISPLAY_CLASSES[RISK_DISPLAY_CLASSES.length - 1]
  return (
    <aside id="risk-cell-details" className="cell-details">
      <div className="cell-details-header">
        <div>
          <span className="eyebrow">Área selecionada</span>
          <h2>{aggregate ? 'Grupo de 5 km' : 'Pixel de 30 m'}</h2>
          <span className="risk-cell-id">{p.id}</span>
        </div>
        <div className="cell-details-actions">
          <button type="button" className="clear-selection" onClick={onClear} aria-label="Limpar seleção atual">Limpar</button>
        </div>
      </div>
      <div className="active-score">
        <span className="risk-score-caption">{active.label} · mapa de {product.manifest.year}</span>
        {selection.kind === 'aggregated' ? <>
          <small>{method === 'mean' ? 'Percentil médio dos pixels' : summaryDefinition(method).label}</small>
          <SummaryValue cell={selection.properties} model={model} method={method} stats={stats} />
        </> : <><span className="risk-score-topline">
          <strong>{summaryNumber(currentPercentile)}</strong>
          <span className="risk-score-unit">posição<br/>no ranking</span>
        </span>
        <span className="risk-score-class">Classificação nesta área: <b>{currentClass.label}</b></span>
        <small>O percentil indica a posição do pixel perante o estado, não a chance de um incêndio.</small></>}
        <details className="risk-score-technical">
          <summary>Valor calculado pelo modelo</summary>
          <p>{active.value_label}: {pct(modelValue(p, model))}. {aggregate ? 'Média dos pixels do grupo.' : 'Valor do pixel consultado.'} {active.calibrated ? 'A calibração temporal foi recebida da equipe científica e pode errar a frequência de anos atípicos.' : 'O XGBoost não tem calibração temporal; seu escore percentual não é uma probabilidade calibrada.'}</p>
        </details>
      </div>
      <dl className="model-score-list" aria-label="Resultados dos dois modelos">
        {product.manifest.models.map((item) => <div key={item.id} className={item.id === model ? 'active' : undefined}>
          <dt>{item.label}</dt><dd>
            {selection.kind === 'aggregated'
              ? <SummaryValue cell={selection.properties} model={item.id} method={method} stats={stats} />
              : <strong>{summaryNumber(percentile(p, item.id))} · índice percentil</strong>}
            <small>{item.value_label}: {pct(modelValue(p, item.id))}</small>
          </dd>
        </div>)}
      </dl>
      {selection.kind === 'aggregated' && <>
        <Composition cell={selection.properties} model={model} />
        <Calculation cell={selection.properties} model={model} method={method} stats={stats} year={product.manifest.year} />
      </>}
      <RiskYearComparison
          year={product.manifest.year}
          selection={selection}
          model={model}
      />
      <details className="risk-panel-extra">
        <summary>Informações técnicas desta área</summary>
      <dl className="cell-metrics">
        <div>
          <dt>Treino</dt>
          <dd>{product.manifest.training.years.join('–')}</dd>
        </div>
        <div>
          <dt>Clima do modelo</dt>
          <dd>Não utilizado · F30C</dd>
        </div>
        <div>
          <dt>Histórico e rótulo</dt>
          <dd>MapBiomas Fogo · F30C</dd>
        </div>
        {selection.kind === 'pixel' ? (
          <>
            <div>
              <dt>Linha original</dt>
              <dd>{selection.properties.row}</dd>
            </div>
            <div>
              <dt>Coluna original</dt>
              <dd>{selection.properties.column}</dd>
            </div>
          </>
        ) : (
          <div>
            <dt>Pixels científicos</dt>
            <dd>{decimal(selection.properties.n_source_pixels, 0)}</dd>
          </div>
        )}
        <div>
          <dt>Latitude</dt>
          <dd>{p.centroid[1].toFixed(6)}</dd>
        </div>
        <div>
          <dt>Longitude</dt>
          <dd>{p.centroid[0].toFixed(6)}</dd>
        </div>
        <div>
          <dt>Resolução original</dt>
          <dd>aproximadamente 30 m</dd>
        </div>
      </dl>
      <p className="cell-details-note">
        {aggregate
          ? 'A cor representa o resumo escolhido dos pixels originais. A comparação entre anos usa exclusivamente médias dos percentis.'
          : 'Consulta feita na resolução original, mesmo quando o raster desenhado usa uma versão reduzida.'}{' '}
        Os percentis estaduais do professor são preservados.
      </p>
      </details>
    </aside>
  )
}

function Evaluation({
  product,
  model,
}: {
  product: RiskV6Product
  model: RiskV6Model
}) {
  const active = product.manifest.models.find((item) => item.id === model)!
  return (
    <details className="risk-evaluation" id="risk-evaluation">
      <summary className="risk-evaluation-summary">
        <span>
          <span className="eyebrow">Resultados da pesquisa</span>
          <strong>Como o modelo se saiu nos anos anteriores?</strong>
        </span>
        <span className="risk-disclosure-hint">Ver análise</span>
      </summary>
      <div className="risk-evaluation-content">
        <p>
          Estes números mostram o desempenho do {active.label} em mapas de
          2023 a 2025, comparando suas estimativas com áreas identificadas
          depois como queimadas no MapBiomas Fogo. Isso ajuda a avaliar o
          método, mas não garante acertos no futuro.
          {!product.manifest.evaluation.target_year_available &&
            ` Ainda não há avaliação observada do mapa de ${product.manifest.year} nesta entrega.`}
        </p>
        <div className="evaluation-table-wrapper">
          <table className="evaluation-priority-table">
            <caption>Mapas completos · cobertura válida v6 · MapBiomas Fogo 30 m</caption>
            <thead>
              <tr>
                <th>Ano</th>
                <th title="Período usado para treinar o modelo">Anos usados no treino</th>
                <th title="Pixels identificados como queimados">Pixels queimados</th>
                <th title="Capacidade de ordenar áreas queimadas acima de não queimadas">AUC-ROC</th>
                <th title="Resumo da precisão ao priorizar áreas queimadas">Precisão média (AP)</th>
                <th title="Percentual dos pixels queimados situado nos 5% do território com maior prioridade">Encontrados no topo de 5%</th>
              </tr>
            </thead>
            <tbody>
              {product.manifest.evaluation.historical[model].map((row) => (
                <tr key={row.year}>
                  <th scope="row">{row.year}</th>
                  <td>{row.training}</td>
                  <td>{decimal(row.metrics.positivos, 0)}</td>
                  <td>{decimal(row.metrics.roc_auc, 3)}</td>
                  <td>{decimal(row.metrics.pr_auc, 4)}</td>
                  <td>{pct(row.metrics['captura_5%'] * 100)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <details className="risk-metrics-explanation">
          <summary>O que significa cada medida?</summary>
          <p><strong>Pixels queimados:</strong> pequenas partes do território identificadas como queimadas no histórico. Não correspondem à quantidade de incêndios.</p>
          <p><strong>AUC-ROC:</strong> mede a capacidade de posicionar áreas queimadas acima de áreas não queimadas em uma classificação. Valores mais próximos de 1 são melhores.</p>
          <p><strong>Precisão média (AP):</strong> resume o desempenho na identificação das áreas queimadas quando elas são priorizadas. Também depende da frequência das áreas queimadas.</p>
          <p><strong>Encontrados no topo de 5%:</strong> indica quantos dos pixels queimados estavam entre os 5% do território que o modelo colocou mais alto na classificação.</p>
        </details>
        <p className="risk-evaluation-limit">
          Resultados dos mapas completos recebidos da equipe de pesquisa, sem recálculo neste site; não são as métricas da amostra de validação.
          Áreas queimadas mapeadas não são incêndios individuais confirmados.
        </p>
      </div>
    </details>
  )
}

export function RiskV6({
  year,
  onYearChange,
  showMunicipalBoundaries,
  onMunicipalBoundariesChange,
  referenceOverlays,
  onReferenceOverlaysChange,
}: {
  year: 2025 | 2026
  onYearChange: (year: 2025 | 2026) => void
  showMunicipalBoundaries: boolean
  onMunicipalBoundariesChange: (next: boolean) => void
  referenceOverlays: ReferenceOverlays
  onReferenceOverlaysChange: (next: ReferenceOverlays) => void
}) {
  const cache = useRef(new Map<number, RiskV6Product>())
  const statsCache = useRef(new Map<number, AggregationStats>())
  const [method, setMethod] = useState<SummaryMethod>(() => parseSummaryMethod(new URLSearchParams(window.location.search).get('summary')))
  const [stats, setStats] = useState<AggregationStats | null>(null)
  const [statsLoading, setStatsLoading] = useState(false)
  const [statsError, setStatsError] = useState('')
  const [statsAttempt, setStatsAttempt] = useState(0)
  const [summaryNotice, setSummaryNotice] = useState('')
  const [native, setNative] = useState(false)
  const methodRef = useRef(method)
  methodRef.current = method
  const [product, setProduct] = useState<RiskV6Product | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [model, setModel] = useState<RiskV6Model>(() => new URLSearchParams(window.location.search).get('model') === 'xgboost' ? 'xgboost' : 'random_forest')
  const [selection, setSelection] = useState<RiskV6Selection | null>(null)
  // Callback estável: não reinicializa o mapa a cada seleção.
  const handleMapSelection = useCallback((next: RiskV6Selection | null) => {
    setSelection(next)
  }, [])
  const [highlightClass, setHighlightClass] = useState<string | null>(null)
  const [coordinateText, setCoordinateText] = useState('')
  const [selectedMunicipality, setSelectedMunicipality] = useState('')
  const [coordinateError, setCoordinateError] = useState('')
  const [focusPoint, setFocusPoint] = useState<[number, number] | null>(null)
  const [showScars, setShowScars] = useState(false)
  const [scars, setScars] = useState<ScarCollection | null>(null)
  const [scarError, setScarError] = useState<string | null>(null)
  const [scarAttempt, setScarAttempt] = useState(0)
  useEffect(() => {
    setHighlightClass(null)
  }, [method, model])
  useEffect(() => {
    if (!product || product.manifest.year !== year) return
    const controller = new AbortController()
    setStatsError('')
    const cached = statsCache.current.get(year)
    if (cached && cached.source_identity === product.manifest.provenance.identity) {
      setStats(cached)
      setStatsLoading(false)
      return () => controller.abort()
    }
    setStats(null)
    setStatsLoading(true)
    void loadAggregationStats(product, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      statsCache.current.set(year, result)
      setStats(result)
      setSummaryNotice('')
    }).catch((reason: unknown) => {
      if (controller.signal.aborted) return
      setStatsError(reason instanceof Error ? reason.message : 'Falha nas estatísticas adicionais.')
      if (needsStats(methodRef.current)) {
        setSummaryNotice(`${summaryDefinition(methodRef.current).label} indisponível neste ano. Exibindo média dos percentis.`)
        setMethod('mean')
      }
    }).finally(() => { if (!controller.signal.aborted) setStatsLoading(false) })
    return () => controller.abort()
  }, [product, year, statsAttempt])
  useEffect(() => {
    const controller = new AbortController()
    setError(null)
    setSelection(null)
    setProduct(cache.current.get(year) ?? null)
    if (cache.current.has(year)) return () => controller.abort()
    void loadRiskV6(year, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        cache.current.set(year, result)
        setProduct(result)
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : 'Falha ao carregar o Risco v6.',
          )
      })
    return () => controller.abort()
  }, [attempt, year])
  useEffect(() => {
    if (!showScars || scars) return
    const controller = new AbortController()
    setScarError(null)
    void loadScarProduct(controller.signal)
      .then((result) => setScars(result.scars))
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setScarError(
            reason instanceof Error
              ? reason.message
              : 'Falha ao carregar as cicatrizes de 2025.',
          )
      })
    return () => controller.abort()
  }, [showScars, scars, scarAttempt])
  function goToCoordinates(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const pieces = coordinateText.trim().split(/[,;]/).map((value) => value.trim())
    if (pieces.length !== 2 || pieces.some(
      (value) => value === '' || !Number.isFinite(Number(value)),
    )) {
      setCoordinateError('Digite latitude e longitude. Exemplo: -9.97, -67.81')
      return
    }
    const [latitude, longitude] = pieces.map(Number)
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      setCoordinateError('Coordenadas inválidas.')
      return
    }
    const [west, south, east, north] = product?.manifest.bounds ?? [-75, -13, -66, -6]
    if (latitude < south || latitude > north || longitude < west || longitude > east) {
      setCoordinateError('O ponto informado está fora da área coberta pelo mapa do Acre.')
      return
    }
    setCoordinateError('')
    setSelectedMunicipality('')
    setFocusPoint([longitude, latitude])
  }
  const yearControl = (
    <section className="control-group risk-year-control">
      <label className="control-label" htmlFor="risk-year">
        Ano do risco
      </label>
      <select
        className="model-selector"
        id="risk-year"
        value={year}
        onChange={(event) =>
          onYearChange(Number(event.target.value) as 2025 | 2026)
        }
      >
        <option value={2026}>2026</option>
        <option value={2025}>2025</option>
      </select>
    </section>
  )
  if (!product || product.manifest.year !== year)
    return (
      <section className="map-section">
        {yearControl}
        <div className="map-shell map-status" role="status">
          <strong>
            {error
              ? 'Não foi possível carregar o mapa de risco.'
              : `Preparando o mapa de risco para ${year}…`}
          </strong>
          {error && (
            <>
              <span>{error}</span>
              <button type="button" onClick={() => setAttempt((v) => v + 1)}>
                Tentar novamente
              </button>
            </>
          )}
        </div>
      </section>
    )
  const active = product.manifest.models.find((item) => item.id === model)!
  const activeStats = stats?.year === year && stats.source_identity === product.manifest.provenance.identity ? stats : null
  const effectiveMethod = needsStats(method) && !activeStats ? 'mean' : method
  return (
    <>
      <div className="risk-v6-toolbar" aria-label="Configuração do mapa de risco">
        <div className="risk-toolbar-primary">
          {yearControl}
          <section className="control-group risk-model-control">
            <span className="control-label">Modelo de risco</span>
            <div className="layer-selector" role="group" aria-label="Modelo de risco">
              {product.manifest.models.map((item) => <button type="button" key={item.id}
                className={model === item.id ? 'active' : undefined} aria-pressed={model === item.id}
                onClick={() => setModel(item.id)}>{item.label}</button>)}
            </div>
            <small>Modelo sem clima · entrega v6</small>
          </section>
          <section className="control-group risk-scar-control">
            <span className="control-label">Camadas adicionais</span>
            <label>
              <input
                type="checkbox"
                checked={showScars}
                onChange={(event) => setShowScars(event.target.checked)}
              />
              <i className="scar-swatch risk-scar-swatch" aria-hidden="true" />
              Áreas queimadas · 2025
            </label>
            <label className="risk-boundaries-toggle">
              <input
                type="checkbox"
                checked={showMunicipalBoundaries}
                onChange={(event) => onMunicipalBoundariesChange(event.target.checked)}
              />
              Divisas municipais
            </label>
            {(['rivers', 'roads'] as const).map((kind) => <label className="risk-boundaries-toggle" key={kind}>
              <input type="checkbox" checked={referenceOverlays[kind]} onChange={(event) => onReferenceOverlaysChange({ ...referenceOverlays, [kind]: event.target.checked })} />
              {kind === 'rivers' ? 'Rios' : 'Estradas'}
            </label>)}
            <small>Referência cartográfica: OpenStreetMap / OpenFreeMap.</small>
            {scarError && (
              <div className="overlay-error" role="alert">
                Não foi possível carregar as áreas queimadas.{' '}
                <button type="button" onClick={() => setScarAttempt((v) => v + 1)}>
                  Tentar novamente
                </button>
              </div>
            )}
          </section>
        </div>
        <details className="risk-toolbar-tools">
          <summary>
            <span>Explorar o território</span>
            <small>Municípios e busca por coordenadas</small>
          </summary>
          <div className="risk-toolbar-secondary">
            <div className="risk-municipality-control">
              <label htmlFor="risk-municipality-select">Ir para município</label>
              <select
                id="risk-municipality-select"
                value={selectedMunicipality}
                onChange={(event) => {
                  const id = event.target.value
                  setSelectedMunicipality(id)
                  const place = ACRE_MUNICIPALITY_SEATS.find((item) => item.id === id)
                  if (place) setFocusPoint([place.longitude, place.latitude])
                }}
              >
                <option value="">Selecione um município</option>
                {ACRE_MUNICIPALITY_SEATS.map((item) => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              </select>
              <small>O mapa centraliza na sede municipal</small>
            </div>
            <details className="risk-coordinate-panel">
              <summary>Buscar por coordenadas</summary>
              <form className="risk-coordinate-form" onSubmit={goToCoordinates}>
                <label htmlFor="risk-coordinate-search">Latitude, longitude</label>
                <input
                  id="risk-coordinate-search"
                  type="text"
                  value={coordinateText}
                  onChange={(event) => setCoordinateText(event.target.value)}
                  placeholder="-9.97, -67.81"
                  aria-describedby={coordinateError ? 'risk-coordinate-error' : undefined}
                />
                <button type="submit">Localizar</button>
                {coordinateError && <small id="risk-coordinate-error" role="alert">{coordinateError}</small>}
              </form>
            </details>
            <details className="risk-toolbar-context">
              <summary>Sobre os dados</summary>
              <p>
                O mapa reúne informações ambientais e o histórico de áreas queimadas
                para estimar o risco anual. São resultados de pesquisa, não
                registros de incêndios em andamento.
              </p>
            </details>
          </div>
        </details>
      </div>
      <AggregationControl method={method} onChange={(next) => { setMethod(next); setSummaryNotice('') }}
        native={native} available={activeStats !== null}
        loading={statsLoading} error={statsError} retry={() => setStatsAttempt((v) => v + 1)}
        notice={needsStats(method) && !activeStats ? 'Carregando o resumo escolhido; exibindo a média provisoriamente.' : summaryNotice} />
      {showScars && year !== 2025 && (
        <p className="risk-year-note" role="status">
          <strong>Atenção às datas:</strong> o mapa mostra o risco estimado para 2026;
          os pontos roxos mostram áreas queimadas mapeadas em 2025.
          Essas observações não comprovam se a estimativa para 2026 acertou.
          {!scars && !scarError ? ' Carregando as observações…' : ''}
        </p>
      )}
      <section className="map-workspace risk-v6-workspace" aria-label="Mapa e análise do local selecionado">
        <div className="map-section risk-map-section">
          <RiskMap
            key={year}
            product={product}
            model={model}
            selected={selection}
            onSelect={handleMapSelection}
            scars={scars}
            showScars={showScars}
            highlightClass={highlightClass}
            onHighlightClassChange={setHighlightClass}
            focusPoint={focusPoint}

            showMunicipalBoundaries={showMunicipalBoundaries}
            referenceOverlays={referenceOverlays}
            method={effectiveMethod}
            stats={activeStats}
            onNativeChange={setNative}
          />
        </div>
        <CellPanel
          product={product}
          model={model}
          selection={selection}

          onClear={() => setSelection(null)}
          method={effectiveMethod}
          stats={activeStats}
        />
      </section>
      <Evaluation product={product} model={model} />
      <section className="risk-science-summary" aria-label="Sobre este mapa">
        <div className="risk-science-intro">
          <span className="eyebrow">Sobre este mapa</span>
          <strong>O que as cores mostram?</strong>
          <p>
            {!native && effectiveMethod === 'concentration'
                ? 'As cores mostram a fração dos pixels válidos em Alto ou Muito alto. A porcentagem aproxima a cobertura da área, sem representar a chance de um incêndio.'
                : 'Na visão de 5 km, as cores mostram o resumo espacial escolhido. Ao aproximar, mostram os índices dos pixels recebidos. Tons quentes indicam classes mais altas; não significam que um incêndio acontecerá.'}
          </p>
        </div>
        <details className="risk-methodology">
          <summary>Como esse mapa foi produzido?</summary>
          <p>
            Pesquisadores analisaram dados ambientais e o histórico de áreas
            queimadas para estimar o risco anual. O modelo {active.label} usou
            informações de {product.manifest.training.years.join(' a ')}. O cenário F30C usa 11 preditores de paisagem e histórico de fogo, sem variáveis climáticas.
          </p>
          <p>
            O estudo reúne {decimal(product.manifest.counts.source_pixels, 0)}
            pequenos pixels, de aproximadamente 30 metros. Nesta visão afastada,
            {decimal(product.manifest.counts.features, 0)} grupos de 5 km resumem
            os dados para facilitar a leitura.
            {product.rasterBase === null
              ? ' A consulta dos pixels individuais ainda não está disponível nesta publicação.'
              : ' Ao aproximar, é possível consultar um pixel específico.'}
          </p>
          <details className="risk-technical-method">
            <summary>Informações técnicas para aprofundar</summary>
            <p>
              Os arquivos GeoTIFF finais foram publicados sem recalcular as
              estimativas nem os percentis. O Random Forest recebeu calibração
              temporal da equipe científica. O XGBoost tem correção de amostragem e não é calibrado. O cenário é F30C, sem clima, com cobertura pelo limite do IBGE de 2024. Este produto é experimental e não
              oferece alertas operacionais de incêndio.
            </p>
          </details>
        </details>
      </section>
    </>
  )
}
