import { rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

// Vite copies public/ wholesale. Remove only this generated build copy;
// scientific files and local public/data/danger remain untouched.
for (const name of ['danger', 'inpe', 'susceptibility']) {
  const generated = fileURLToPath(
    new URL(`../dist/data/${name}/`, import.meta.url),
  )
  await rm(generated, { recursive: true, force: true })
}
console.log(
  'Build limitado ao Risco v6 de 2025/2026, Clima de 2025 e Parque Zoobotânico; arquivos locais de Perigo preservados.',
)
