import { useEffect, useMemo, useState } from 'react'
import { countCoveredDays, HISTORY_START, loadParque, loadParqueHotspots, shiftDate, validDate,
  type Hotspots, type ParqueProduct, type ParqueYear, type Scope, type Zone } from '../../data/parque'
import { RISK_DISPLAY_CLASSES } from '../../data/riskDisplayPalette'
import type { RiskV6Model, RiskV6Pixel } from '../../types/riskV6'
import { ParqueMap } from './ParqueMap'
import { EMPTY } from './parqueMapSettings'

const INPE = 'https://www.terrabrasilis.dpi.inpe.br/queimadas/portal/pages/secao_downloads/dados-abertos/index.html'
const MODELS = { random_forest: 'Random Forest', xgboost: 'XGBoost' } as const
const ZONES = { park: 'Interior do parque', surroundings: 'Entorno fora do parque' } as const
const dateLabel = (date: string) => date.split('-').reverse().join('/')
const number = (value: number, digits = 0) => value.toLocaleString('pt-BR', { maximumFractionDigits: digits })
const valuePercent = (value: number) => value > 0 && value < 0.000001 ? '<0,000001%' : `${number(value, 6)}%`

export function Parque() {
  const [product, setProduct] = useState<ParqueProduct | null>(null)
  const [hotspots, setHotspots] = useState<Hotspots | null>(null)
  const [productError, setProductError] = useState(false)
  const [hotspotError, setHotspotError] = useState(false)
  const [productAttempt, setProductAttempt] = useState(0)
  const [hotspotAttempt, setHotspotAttempt] = useState(0)
  const [year, setYear] = useState<ParqueYear>(2026)
  const [model, setModel] = useState<RiskV6Model>('random_forest')
  const [scope, setScope] = useState<Scope>('park')
  const [showRisk, setShowRisk] = useState(true)
  const [showHotspots, setShowHotspots] = useState(true)
  const [overlays, setOverlays] = useState({ rivers: false, roads: false })
  const [pixel, setPixel] = useState<RiskV6Pixel | null>(null)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const yesterday = shiftDate(new Date().toISOString().slice(0, 10), -1)
  const latest = hotspots ? Object.keys(hotspots.coverage).sort().at(-1) : undefined

  useEffect(() => {
    const request = new AbortController()
    void loadParque(request.signal).then((data) => {
      if (!request.signal.aborted) setProduct(data)
    }).catch(() => { if (!request.signal.aborted) setProductError(true) })
    return () => request.abort()
  }, [productAttempt])
  useEffect(() => {
    const request = new AbortController()
    void loadParqueHotspots(request.signal).then((data) => {
      if (!request.signal.aborted) setHotspots(data)
    }).catch(() => { if (!request.signal.aborted) setHotspotError(true) })
    return () => request.abort()
  }, [hotspotAttempt])

  const endDate = end || latest || yesterday
  const defaultStart = shiftDate(endDate, -29)
  const startDate = start || (defaultStart > HISTORY_START ? defaultStart : HISTORY_START)
  const validRange = validDate(startDate) && validDate(endDate) && startDate >= HISTORY_START && endDate <= yesterday && startDate <= endDate
  const coverage = validRange && hotspots ? countCoveredDays(hotspots.coverage, startDate, endDate) : null
  const points = useMemo(() => !validRange || !hotspots ? EMPTY : {
    type: 'FeatureCollection' as const,
    features: hotspots.features.filter(({ properties: p }) =>
      p.date >= startDate && p.date <= endDate && (scope === 'study' || p.zone === 'park')),
  }, [hotspots, scope, startDate, endDate, validRange])
  const parkCount = points.features.filter(({ properties }) => properties.zone === 'park').length
  const zones: Zone[] = scope === 'park' ? ['park'] : ['park', 'surroundings']

  return <section className="pz-section" aria-labelledby="pz-title">
    <header className="pz-heading">
      <span className="eyebrow">Estudo local · Rio Branco, Acre</span>
      <h2 id="pz-title">Parque Zoobotânico</h2>
      <p>Risco anual em pixels de aproximadamente 30 m e focos de calor no interior do parque.</p>
      <a href="?view=pz">Link direto para o estudo</a>
    </header>
    {product ? <>
      <div className="pz-controls">
        <fieldset>
          <legend>Área do mapa</legend>
          <label><input type="checkbox" checked={scope === 'study'} onChange={(e) => setScope(e.target.checked ? 'study' : 'park')} /> Incluir entorno de 2 km</label>
          <small>Parque: {number(product.park_area_km2 * 100, 1)} ha. Recorte com entorno: {number(product.study_area_km2, 1)} km².</small>
        </fieldset>
        <fieldset>
          <legend>Risco anual experimental</legend>
          <label><input type="checkbox" checked={showRisk} onChange={(e) => setShowRisk(e.target.checked)} /> Mostrar risco</label>
          <div className="pz-selects">
            <div>
              <label htmlFor="pz-risk-year">Ano</label>
              <select id="pz-risk-year" value={year} onChange={(e) => setYear(e.target.value === '2025' ? 2025 : 2026)}>
                <option>2026</option><option>2025</option>
              </select>
            </div>
            <div>
              <label htmlFor="pz-risk-model">Modelo</label>
              <select id="pz-risk-model" value={model} onChange={(e) => setModel(e.target.value === 'xgboost' ? 'xgboost' : 'random_forest')}>
                <option value="random_forest">Random Forest</option><option value="xgboost">XGBoost</option>
              </select>
            </div>
          </div>
        </fieldset>
        <fieldset>
          <legend>Camadas de referência</legend>
          {(['rivers', 'roads'] as const).map((kind) => <label key={kind}>
            <input type="checkbox" checked={overlays[kind]} onChange={(e) => setOverlays({ ...overlays, [kind]: e.target.checked })} /> {kind === 'rivers' ? 'Rios' : 'Estradas'}
          </label>)}
          <small>OpenStreetMap / OpenFreeMap</small>
        </fieldset>
        <fieldset className="pz-focus-controls">
          <legend>Focos de calor do INPE</legend>
          <label><input type="checkbox" checked={showHotspots} onChange={(e) => setShowHotspots(e.target.checked)} /> Mostrar focos</label>
          <div className="pz-selects">
            <label>De <input type="date" value={startDate} min={HISTORY_START} max={yesterday} onChange={(e) => setStart(e.target.value)} /></label>
            <label>Até <input type="date" value={endDate} min={HISTORY_START} max={yesterday} onChange={(e) => setEnd(e.target.value)} /></label>
          </div>
          {!validRange && <small role="alert">Escolha um intervalo válido entre {dateLabel(HISTORY_START)} e {dateLabel(yesterday)}.</small>}
        </fieldset>
      </div>
      <div className="pz-workspace">
        <ParqueMap product={product} settings={{ year, model, scope, showRisk, showHotspots, overlays, points }} onPixel={setPixel} />
        <aside className="pz-info" aria-label="Análise do Parque Zoobotânico">
          <section>
            <h3>Focos de calor</h3>
            {hotspotError ? <p role="status">Histórico indisponível.{' '}
              <button type="button" onClick={() => { setHotspotError(false); setHotspotAttempt((n) => n + 1) }}>Tentar novamente</button>
            </p> : !hotspots ? <p role="status">Carregando histórico…</p> : <>
              <p>Última data coberta: <strong>{latest ? dateLabel(latest) : 'sem cobertura'}</strong> (UTC).</p>
              {(!latest || latest < shiftDate(yesterday, -2)) && <p role="status">A atualização dos focos está atrasada.</p>}
              {coverage && <>
                <p><strong>{parkCount} no interior</strong>{scope === 'study' && <> · {points.features.length - parkCount} no entorno</>}</p>
                <p>{dateLabel(startDate)} a {dateLabel(endDate)} · {coverage.covered} de {coverage.total} dias consultados.</p>
                {coverage.covered === 0 ? <p>Dados indisponíveis para este período.</p> :
                  coverage.covered < coverage.total && <p>Dados indisponíveis para parte do período.</p>}
                {points.features.length === 0 && coverage.covered > 0 && <p>Nenhuma detecção nos dias consultados.</p>}
              </>}
            </>}
            <small>Detecções de vários satélites. O mesmo evento pode aparecer mais de uma vez. <a href={INPE}>Fonte: Programa Queimadas/INPE</a>.</small>
          </section>
          {showRisk && <section>
            <h3>Risco anual de {year}</h3>
            <p>{MODELS[model]} · F30C · 30 m. Percentil estadual de 0 a 100 indica posição no ranking.</p>
            {validRange && (startDate.slice(0, 4) !== String(year) || endDate.slice(0, 4) !== String(year)) &&
              <p>O período dos focos inclui datas fora do ano do mapa de risco.</p>}
            {pixel ? <div className="pz-pixel">
              <strong>Pixel selecionado · {number(pixel[`percentile_${model}`], 2)} de percentil</strong>
              <p>{model === 'random_forest' ? 'Estimativa anual calibrada' : 'Escore não calibrado, corrigido por amostragem'}: {valuePercent(pixel[`value_${model}`])}</p>
              <small>Linha {pixel.row}, coluna {pixel.column} · {pixel.centroid[1].toFixed(6)}, {pixel.centroid[0].toFixed(6)}</small>
            </div> : <p>Clique em um pixel colorido para consultar seu valor original.</p>}
            <table>
              <caption>Pixels válidos por classe</caption>
              <thead><tr><th scope="col">Classe</th>{zones.map((zone) => <th key={zone} scope="col">{ZONES[zone]}</th>)}</tr></thead>
              <tbody>{RISK_DISPLAY_CLASSES.map((item, index) => <tr key={item.id}>
                <th scope="row"><span aria-hidden="true" style={{ background: item.color }} />{item.label}</th>
                {zones.map((zone) => <td key={zone}>{number(product.years[year].zones[zone][model][index])}</td>)}
              </tr>)}
              <tr><th scope="row">Total</th>{zones.map((zone) => <td key={zone}>{number(product.years[year].zones[zone].pixels)}</td>)}</tr></tbody>
            </table>
          </section>}
        </aside>
      </div>
      <p className="pz-method">A linha verde delimita o parque. Ao ativar o entorno, a linha tracejada indica a distância de 2 km usada no estudo. A contagem de pixels usa o centro de cada pixel para definir se está dentro do parque.</p>
    </> : <div className="control-group" role="status">
      {productError ? <>Não foi possível carregar o recorte do Parque Zoobotânico.{' '}
        <button type="button" onClick={() => { setProductError(false); setProductAttempt((n) => n + 1) }}>Tentar novamente</button>
      </> : 'Carregando o recorte do Parque Zoobotânico…'}
    </div>}
  </section>
}
