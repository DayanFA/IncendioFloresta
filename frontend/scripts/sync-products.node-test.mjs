import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtemp,
  mkdir,
  cp,
  writeFile,
  readFile,
  stat,
  rm,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

async function fixture(t, { sectors = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'risk-sync-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = path.join(root, 'frontend/scripts/sync-products.mjs')
  await mkdir(path.dirname(script), { recursive: true })
  await cp(new URL('./sync-products.mjs', import.meta.url), script)
  for (const year of [2025, 2026]) {
    const dir = path.join(root, `incendio/produtos/risco/v6/${year}`)
    await mkdir(dir, { recursive: true })
    await writeFile(
      path.join(dir, 'manifest.json'),
      JSON.stringify({ schema_version: '6.0', year, models: [{ id: 'random_forest' }, { id: 'xgboost' }], provenance: { identity: `fixture-${year}` } }),
    )
    await writeFile(
      path.join(dir, 'index.json'),
      JSON.stringify({
        year,
        valid_pixels: 1,
        bands: ['value_random_forest', 'percentile_random_forest', 'value_xgboost', 'percentile_xgboost'],
        sectors: [
          { id: 'AC-V6-R000C000', url: 'sectors/AC-V6-R000C000.tif', bytes: 4 },
        ],
      }),
    )
    await writeFile(path.join(dir, 'grid.geojson'), JSON.stringify({type:'FeatureCollection',features:[{properties:{id:'sample',n_source_pixels:1}}]}))
    const hashes = {}
    for (const name of ['manifest.json','index.json','grid.geojson']) hashes[name] = createHash('sha256').update(await readFile(path.join(dir,name))).digest('hex')
    await writeFile(path.join(dir,'aggregation-stats.json'),JSON.stringify({schema_version:'1.0',product:'risk_v6_aggregation_stats',year,source_identity:`fixture-${year}`,input_sha256:hashes,counts:{groups:1,source_pixels:1},groups:{sample:{n_source_pixels:1,models:{random_forest:{},xgboost:{}}}}}))
    if (sectors) {
      await mkdir(path.join(dir, 'sectors'))
      await writeFile(path.join(dir, 'sectors/AC-V6-R000C000.tif'), 'COG!')
    }
  }
  await mkdir(path.join(root, 'incendio/produtos/clima/v1/2025'), {
    recursive: true,
  })
  const pz = path.join(root, 'incendio/produtos/pz/v1')
  await mkdir(pz, { recursive: true })
  const boundary = '{"type":"FeatureCollection","features":[]}'
  await writeFile(path.join(pz, 'boundary.geojson'), boundary)
  await writeFile(path.join(pz, 'manifest.json'), JSON.stringify({ schema_version: '1.0', buffer_m: 2000 }))
  await writeFile(path.join(pz, 'hotspots.geojson'), JSON.stringify({
    type: 'FeatureCollection', schema_version: '1.0',
    boundary_sha256: createHash('sha256').update(boundary).digest('hex'),
  }))
  for (const year of [2025, 2026]) {
    for (const scope of ['park', 'study']) {
      const dir = path.join(pz, String(year), scope)
      await mkdir(path.join(dir, 'sectors'), { recursive: true })
      await writeFile(path.join(dir, 'index.json'), JSON.stringify({
        schema_version: '6.0', year,
        sectors: [{ id: 'AC-V6-R000C000', url: 'sectors/AC-V6-R000C000.tif', bytes: 4 }],
      }))
      await writeFile(path.join(dir, 'sectors/AC-V6-R000C000.tif'), 'COG!')
    }
  }
  return {
    root,
    run(env = {}) {
      const clean = { ...process.env }
      for (const key of ['RISK_RASTER_MODE', 'RISK_RASTER_BASE_URL', 'VERCEL'])
        delete clean[key]
      return execFileSync(process.execPath, [script], {
        env: { ...clean, ...env },
        encoding: 'utf8',
        stdio: 'pipe',
      })
    },
    deployment: (year) =>
      readFile(
        path.join(root, `frontend/public/data/risk/v6/${year}/deployment.json`),
        'utf8',
      ).then(JSON.parse),
    sector: (year) =>
      path.join(
        root,
        `frontend/public/data/risk/v6/${year}/sectors/AC-V6-R000C000.tif`,
      ),
  }
}

test('explicit aggregate mode does not require TIFFs on Vercel', async (t) => {
  const f = await fixture(t)
  f.run({ VERCEL: '1', RISK_RASTER_MODE: 'aggregated' })
  for (const year of [2025, 2026]) {
    assert.deepEqual(await f.deployment(year), {
      schema_version: '1.0',
      year,
      raster_mode: 'aggregated',
      raster_base_url: null,
    })
    await assert.rejects(stat(f.sector(year)), { code: 'ENOENT' })
  }
})

test('remote mode excludes even locally available sectors and preserves year paths', async (t) => {
  const f = await fixture(t, { sectors: true })
  f.run({ VERCEL: '1', RISK_RASTER_BASE_URL: 'https://assets.example/risk/v6' })
  for (const year of [2025, 2026]) {
    assert.equal(
      (await f.deployment(year)).raster_base_url,
      `https://assets.example/risk/v6/${year}/`,
    )
    assert.equal((await f.deployment(year)).raster_mode, 'remote')
    await assert.rejects(stat(f.sector(year)), { code: 'ENOENT' })
  }
})

test('local mode still requires every COG', async (t) => {
  const f = await fixture(t)
  assert.throws(() => f.run(), /Produto v6 ausente/)
})

test('missing or stale summary product fails preflight in aggregate mode too', async (t) => {
  const f = await fixture(t)
  const file = path.join(f.root, 'incendio/produtos/risco/v6/2025/aggregation-stats.json')
  const original = await readFile(file, 'utf8')
  await rm(file)
  assert.throws(() => f.run({ RISK_RASTER_MODE: 'aggregated' }), /exportar_resumos/)
  const invalid = JSON.parse(original)
  invalid.year = 2026
  await writeFile(file, JSON.stringify(invalid))
  assert.throws(() => f.run({ RISK_RASTER_MODE: 'aggregated' }), /Produto v6 ausente/)
  await writeFile(file, original)
  await writeFile(path.join(f.root, 'incendio/produtos/risco/v6/2025/grid.geojson'), '{}')
  assert.throws(() => f.run({ RISK_RASTER_MODE: 'aggregated' }), /Produto v6 ausente/)
})

test('local mode copies and validates sectors', async (t) => {
  const f = await fixture(t, { sectors: true })
  f.run()
  for (const year of [2025, 2026]) {
    assert.equal(await readFile(f.sector(year), 'utf8'), 'COG!')
    assert.equal((await f.deployment(year)).raster_base_url, `/data/risk/v6/${year}/`)
    assert.equal((await f.deployment(year)).raster_mode, 'local')
  }
})

test('Vercel defaults to local sectors for both years', async (t) => {
  const f = await fixture(t, { sectors: true })
  f.run({ VERCEL: '1' })
  for (const year of [2025, 2026]) {
    assert.equal((await f.deployment(year)).raster_mode, 'local')
    assert.equal(await readFile(f.sector(year), 'utf8'), 'COG!')
  }
})

test('missing 2025 sector fails before replacing generated copies', async (t) => {
  const f = await fixture(t, { sectors: true })
  f.run()
  await rm(path.join(f.root, 'incendio/produtos/risco/v6/2025/sectors'), { recursive: true })
  assert.throws(() => f.run({ VERCEL: '1' }), /Produto v6 ausente/)
  for (const year of [2025, 2026]) {
    assert.equal(await readFile(f.sector(year), 'utf8'), 'COG!')
    assert.equal((await f.deployment(year)).raster_mode, 'local')
  }
})

test('invalid mode and credentials fail before synchronizing', async (t) => {
  const f = await fixture(t)
  assert.throws(() => f.run({ RISK_RASTER_MODE: 'typo' }), /RISK_RASTER_MODE/)
  assert.throws(
    () =>
      f.run({
        RISK_RASTER_BASE_URL: 'https://secret:password@assets.example/',
      }),
    /sem credenciais/,
  )
  assert.throws(
    () => f.run({ RISK_RASTER_MODE: 'remote' }),
    /RISK_RASTER_BASE_URL/,
  )
})

test('switching from local to aggregated removes only generated raster copies', async (t) => {
  const f = await fixture(t, { sectors: true })
  f.run()
  for (const year of [2025, 2026])
    assert.equal((await stat(f.sector(year))).size, 4)
  f.run({ RISK_RASTER_MODE: 'aggregated' })
  for (const year of [2025, 2026]) {
    await assert.rejects(stat(f.sector(year)), { code: 'ENOENT' })
    assert.equal(
      (
        await stat(
          path.join(
            f.root,
            `incendio/produtos/risco/v6/${year}/sectors/AC-V6-R000C000.tif`,
          ),
        )
      ).size,
      4,
    )
  }
})

test('PZ keeps native pixels even when the statewide product is aggregate-only', async (t) => {
  const f = await fixture(t)
  const folder = 'data/pz/v1/2026/park/sectors/AC-V6-R000C000.tif'
  f.run({ RISK_RASTER_MODE: 'aggregated' })
  assert.equal(await readFile(path.join(f.root, 'frontend/public', folder), 'utf8'), 'COG!')
  await writeFile(path.join(f.root, 'incendio/produtos/pz/v1/boundary.geojson'), '{}')
  assert.throws(() => f.run({ RISK_RASTER_MODE: 'aggregated' }), /Produto PZ incompatível/)
})
