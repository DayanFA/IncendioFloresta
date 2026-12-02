# Estudo do Parque Zoobotânico de Rio Branco

A aba navega diretamente em `?view=pz`. Abre no interior do parque com o mapa
experimental v6 de 2026, Random Forest e pixels nativos de aproximadamente 30 m.
O entorno de 2 km amplia opcionalmente a análise, com contagens separadas.
Os percentis preservam o ranking estadual e não estimam chance de incêndio.
O valor da banda 1 mantém a semântica de cada modelo conforme a entrega v6.

## Limite e risco

`Limites_PZ` é a fonte do perímetro. O exportador lê o CRS do shapefile
(SAD69 / UTM 19S), transforma para SIRGAS 2000 / UTM 19S e calcula 2.000 m a
partir do perímetro. Este buffer é um recorte metodológico, não um limite legal.
O pixel é incluído se seu centro estiver na geometria e o GeoTIFF original
contiver valor. Os valores das quatro bandas, grade e linha/coluna são
preservados. Por ano são 1.299 pixels no parque e 25.103 no entorno fora dele.

```bash
incendio/.venv/bin/pip install -r incendio/risco_anual_v6/requirements.txt -r incendio/pz/requirements.txt
incendio/.venv/bin/python incendio/pz/exportar_risco.py
```

O produto canônico em `incendio/produtos/pz/v1` inclui manifesto, contornos,
índices e COGs recortados, menores que os setores estaduais. O build os inclui
mesmo no modo estadual `aggregated`. O manifesto registra hashes dos insumos.
Se a geometria publicada mudar, reimporte os focos para um novo arquivo e
verifique a cobertura antes de substituir `hotspots.geojson`.

## Focos e publicação

```bash
incendio/.venv/bin/python incendio/pz/atualizar_focos.py
```

A fonte é o [Programa Queimadas/INPE](https://www.terrabrasilis.dpi.inpe.br/queimadas/portal/pages/secao_downloads/dados-abertos/index.html).
O importador usa os CSVs mensais nacionais para meses fechados e os diários
para o mês corrente e lacunas recentes. Reconsulta os diários dos três últimos
dias e consolida pelo produto mensal quando disponível. As datas são
UTC, começando em 01/01/2025 e sem incluir o dia UTC corrente, ainda parcial.
O mapa informa a última data processada e a cobertura do intervalo escolhido.
Cobertura indica que o arquivo do INPE foi validado, e não que o parque foi
imageado continuamente. Os pontos são detecções por satélite; sua posição
estimada pode ter incerteza, especialmente perto do perímetro.
Os arquivos nacionais são temporários e não são publicados.

A carga inicial validou 700 datas até 01/12/2026 UTC. Encontrou zero
detecções com coordenadas no interior e 14 no entorno. Isso descreve as
detecções publicadas no intervalo, não a ocorrência de todos os incêndios.

O workflow **Atualizar focos do Parque Zoobotânico** roda em `main` às 07h17
de Rio Branco e também aceita execução manual. Se o GeoJSON mudar, o job
publica somente esse arquivo no Git, pelo fluxo de deploy existente.
Uma falha de leitura preserva os dados anteriormente validados da fonte
afetada. O workflow precisa de permissão para gravar na branch e horários
agendados podem sofrer atrasos.

Na primeira execução com alterações, confira o deploy da Vercel e compare a
última data na aba com a do arquivo publicado. Se o GitHub publicar o commit
mas a integração da Vercel não gerar um deploy, configure
`PZ_VERCEL_DEPLOY_HOOK` como segredo com o hook de produção e
`PZ_USE_VERCEL_DEPLOY_HOOK=true` como variável no GitHub Actions.
Ative essa opção somente se o deploy por commit não estiver acontecendo.
