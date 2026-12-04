import { useEffect, useState } from 'react'
import { ClimateSeries } from './components/Chart/ClimateSeries'
import { ClimateDetails } from './components/ClimateDetails/ClimateDetails'
import { ClimateMap } from './components/Map/ClimateMap'
import { TimeSlider } from './components/Timeline/TimeSlider'
import { Parque } from './components/Parque/Parque'
import { RiskV6 } from './components/RiskV6/RiskV6'
import { loadClimateProduct } from './data/climate'
import type { ClimateProduct, ClimateVariable } from './types/climate'
import type { ReferenceOverlays } from './data/referenceOverlays'

function formatPtDate(value: string) {
  return value.split('-').reverse().join('/')
}

export default function App() {
  const [showMunicipalBoundaries, setShowMunicipalBoundaries] = useState(true)
  const [referenceOverlays, setReferenceOverlays] = useState<ReferenceOverlays>({ rivers: false, roads: false })
  const [riskYear, setRiskYear] = useState<2025 | 2026>(() =>
    new URLSearchParams(window.location.search).get('year') === '2025' ? 2025 : 2026
  )
  const [section, setSection] = useState<'risk' | 'climate' | 'pz'>(() =>
    new URLSearchParams(window.location.search).get('view') === 'pz' ? 'pz' : 'risk',
  )
  const [riskVisited, setRiskVisited] = useState(section === 'risk')
  const [climate, setClimate] = useState<ClimateProduct | null>(null)
  const [climateError, setClimateError] = useState<string | null>(null)
  const [climateAttempt, setClimateAttempt] = useState(0)
  const [climateVariable, setClimateVariable] =
    useState<ClimateVariable>('humidity')
  const [climateDate, setClimateDate] = useState('2025-08-25')
  const [showScars, setShowScars] = useState(true)
  const [selectedClimateCell, setSelectedClimateCell] = useState<string | null>(
    null,
  )

  useEffect(() => {
    if (section !== 'climate' || climate) return
    const controller = new AbortController()
    setClimateError(null)
    void loadClimateProduct(controller.signal)
      .then(setClimate)
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setClimateError(
            error instanceof Error
              ? error.message
              : 'Erro ao carregar clima histórico.',
          )
      })
    return () => controller.abort()
  }, [section, climate, climateAttempt])

  const dailyScars =
    climate?.scars.features.filter(
      (feature) => feature.properties.date === climateDate,
    ).length ?? 0
  return (
    <main className="app-shell">
      <header className="app-header">
        <div className="app-brand">
          <span className="brand-symbol" aria-hidden="true"><span /></span>
          <div className="app-header-copy">
            <span className="eyebrow">Atlas geoespacial <span aria-hidden="true">/</span> Acre</span>
            <h1>Incêndios Florestais</h1>
            <p>Mapas anuais de risco e dados históricos do território acreano.</p>
          </div>
        </div>
        <div className="app-header-meta">
          <span className="atlas-research-status">Estudo científico experimental</span>
          <span className="header-meta-detail">Mapas de 2025 e 2026 · Não é um sistema de alertas</span>
        </div>
      </header>
      <nav className="product-tabs" aria-label="Seção do mapa">
        <button
          type="button"
          className={section === 'risk' ? 'active' : undefined}
          aria-pressed={section === 'risk'}
          onClick={() => { setRiskVisited(true); setSection('risk') }}
        >
          <span className="product-tab-title">Risco anual <span className="tab-year">{riskYear}</span></span>
          <span className="product-tab-description">
            Random Forest e XGBoost · cenário F30C
          </span>
        </button>
        <button
          type="button"
          className={section === 'climate' ? 'active' : undefined}
          aria-pressed={section === 'climate'}
          onClick={() => setSection('climate')}
        >
          <span className="product-tab-title">Clima e cicatrizes <span className="tab-year">2025</span></span>
          <span className="product-tab-description">
            Dados históricos · calendário diário
          </span>
        </button>
        <button
          type="button"
          className={section === 'pz' ? 'active' : undefined}
          aria-pressed={section === 'pz'}
          onClick={() => setSection('pz')}
        >
          <span className="product-tab-title">Parque Zoobotânico</span>
          <span className="product-tab-description">Estudo local · 30 m e focos INPE</span>
        </button>
      </nav>
      {section === 'pz' && <Parque />}
      {riskVisited && <div hidden={section !== 'risk'}>
        <RiskV6
          year={riskYear}
          onYearChange={setRiskYear}
          showMunicipalBoundaries={showMunicipalBoundaries}
          onMunicipalBoundariesChange={setShowMunicipalBoundaries}
          referenceOverlays={referenceOverlays}
          onReferenceOverlaysChange={setReferenceOverlays}
        />
      </div>}
      {section === 'climate' && (
        <>
          <div className="map-controls climate-controls">
            <section className="control-group">
              <span className="control-label">Variável climática</span>
              <div className="layer-selector">
                <button
                  type="button"
                  className={
                    climateVariable === 'humidity' ? 'active' : undefined
                  }
                  onClick={() => setClimateVariable('humidity')}
                >
                  Umidade relativa
                </button>
                <button
                  type="button"
                  className={
                    climateVariable === 'precipitation' ? 'active' : undefined
                  }
                  onClick={() => setClimateVariable('precipitation')}
                >
                  Precipitação
                </button>
              </div>
            </section>
            <section className="control-group climate-scar-control">
              <span className="control-label">Observações</span>
              <label>
                <input
                  type="checkbox"
                  checked={showScars}
                  onChange={(event) => setShowScars(event.target.checked)}
                />{' '}
                Cicatrizes observadas no dia
              </label>
              <small>
                {dailyScars} pixels classificados em {formatPtDate(climateDate)}
              </small>
            </section>
            <section className="control-group climate-boundaries-control">
              <span className="control-label">Referências do mapa</span>
              <label>
                <input
                  type="checkbox"
                  checked={showMunicipalBoundaries}
                  onChange={(event) => setShowMunicipalBoundaries(event.target.checked)}
                />{' '}
                Divisas municipais
              </label>
              {(['rivers', 'roads'] as const).map((kind) => <label key={kind}>
                <input type="checkbox" checked={referenceOverlays[kind]} onChange={(event) => setReferenceOverlays((current) => ({ ...current, [kind]: event.target.checked }))} />{' '}
                {kind === 'rivers' ? 'Rios' : 'Estradas'}
              </label>)}
              <small>Referência cartográfica: OpenStreetMap / OpenFreeMap.</small>
            </section>
          </div>
          {climate ? (
            <>
              <TimeSlider
                dates={climate.manifest.dates}
                selectedDate={climateDate}
                onChange={setClimateDate}
              />
              <section className="map-workspace climate-workspace" aria-label="Mapa histórico do clima e análise local">
                <ClimateMap
                  product={climate}
                  variable={climateVariable}
                  date={climateDate}
                  showScars={showScars}
                  selectedCellId={selectedClimateCell}
                  onCellSelect={setSelectedClimateCell}
                  showMunicipalBoundaries={showMunicipalBoundaries}
                  referenceOverlays={referenceOverlays}
                />
                <ClimateDetails
                  product={climate}
                  variable={climateVariable}
                  date={climateDate}
                  cellId={selectedClimateCell}
                  onClear={() => setSelectedClimateCell(null)}
                />
              </section>
              <ClimateSeries
                product={climate}
                variable={climateVariable}
                date={climateDate}
                cellId={selectedClimateCell}
              />
              <section className="scientific-product-note">
                <div>
                  <span className="eyebrow">Dados observados · 2025</span>
                  <strong>Clima e cicatrizes históricos</strong>
                </div>
                <div>
                  <p>
                    Umidade, precipitação e cicatrizes observadas em 2025. As
                    cicatrizes são pixels classificados, não uma contagem de
                    incêndios confirmados. O inventário é limitado. Estes dados
                    não representam as condições observadas de 2026.
                  </p>
                  <details className="scientific-note-details">
                    <summary>Como ler as observações</summary>
                    <p>
                      As cores mostram a média espacial diária. Mínimo, média e
                      máximo descrevem os pixels climáticos de aproximadamente
                      0,1° que intersectam cada célula visual de 0,28°, não
                      extremos ao longo do dia. A duração de acumulação da
                      precipitação em 24 horas não está comprovada. Marcadores
                      vermelhos localizam cicatrizes; ao aproximar, seu contorno
                      aparece. Um dia sem registro não comprova ausência de
                      fogo. O risco anual de {riskYear} utiliza clima de{' '}
                      {riskYear - 1}.
                    </p>
                  </details>
                </div>
              </section>
            </>
          ) : (
            <section className="map-section">
              <div className="map-shell map-status" role="status">
                <strong>
                  {climateError
                    ? 'Não foi possível carregar o clima histórico.'
                    : 'Carregando clima e cicatrizes de 2025…'}
                </strong>
                {climateError && (
                  <>
                    <span>{climateError}</span>
                    <button
                      type="button"
                      onClick={() => setClimateAttempt((v) => v + 1)}
                    >
                      Tentar novamente
                    </button>
                  </>
                )}
              </div>
            </section>
          )}
        </>
      )}
    </main>
  )
}
