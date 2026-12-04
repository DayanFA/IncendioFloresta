"""Importa detecções orbitais do INPE para o recorte do Parque Zoobotânico."""
import argparse
import csv
import hashlib
import json
import math
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from io import TextIOWrapper
from pathlib import Path
from urllib.request import Request, urlopen

from shapely.geometry import Point, shape

ROOT = Path(__file__).resolve().parents[2]
PRODUCT = ROOT / "incendio/produtos/pz/v1"
BASE_URL = "https://dataserver-coids.inpe.br/queimadas/queimadas/focos/csv/"
START = date(2025, 1, 1)
DAY = timedelta(days=1)


@dataclass(frozen=True)
class Source:
    start: date
    end: date
    path: str


def days(start, end):
    return (start + i * DAY for i in range((end - start).days + 1))


def monthly(through, coverage):
    first = START
    while first <= through:
        following = (first.replace(day=28) + 4 * DAY).replace(day=1)
        last = following - DAY
        if last <= through and not all(
            coverage.get(d.isoformat(), "").startswith(("anual/", "mensal/")) for d in days(first, last)
        ):
            yield Source(first, last, f"mensal/Brasil/focos_mensal_br_{first:%Y%m}.csv")
        first = following


def daily(through, coverage):
    # Arquivos diários recentes cobrem o mês em andamento e atrasos do mês
    # anterior. Lacunas antigas continuam elegíveis na próxima carga histórica.
    for d in days(max(START, through - 44 * DAY), through):
        previous = coverage.get(d.isoformat(), "")
        path = f"diario/Brasil/focos_diario_br_{d:%Y%m%d}.csv"
        if not previous or (previous == path and d >= through - 2 * DAY):
            yield Source(d, d, path)


def parse_csv(stream, source, park, study):
    bounds = study.bounds
    reader = csv.DictReader(stream, strict=True)
    columns = {name.strip().lower(): name for name in (reader.fieldnames or [])}
    time_col = next((c for c in ("data_hora_gmt", "data_pas") if c in columns), None)
    if not time_col or not {"lon", "lat", "satelite"} <= columns.keys():
        raise ValueError("cabeçalho CSV incompatível")
    features = {}
    parsed = 0
    for row in reader:
        if None in row or any(value is None for value in row.values()):
            raise ValueError(f"linha CSV incompleta: {reader.line_num}")
        def field(name):
            return row.get(columns.get(name, ""), "").strip()
        raw_time = field(time_col).replace("/", "-")
        day = date.fromisoformat(raw_time[:10])
        if not source.start <= day <= source.end:
            raise ValueError(f"data {day} fora do período do arquivo")
        parsed += 1
        lon, lat = float(field("lon")), float(field("lat"))
        if not (-180 <= lon <= 180 and -90 <= lat <= 90):
            raise ValueError(f"coordenadas inválidas na linha {reader.line_num}")
        if not (bounds[0] <= lon <= bounds[2] and bounds[1] <= lat <= bounds[3]):
            continue
        point = Point(lon, lat)
        if not study.covers(point):
            continue
        timestamp = datetime.fromisoformat(raw_time)
        timestamp = (timestamp.replace(tzinfo=timezone.utc) if timestamp.tzinfo is None
                     else timestamp.astimezone(timezone.utc))
        if timestamp.date() != day or len(raw_time) < 16:
            raise ValueError("timestamp UTC inválido")
        satellite = field("satelite")
        if not satellite:
            raise ValueError("satélite ausente em detecção no recorte")
        stamp = timestamp.isoformat().replace("+00:00", "Z")
        key = natural_key(satellite, stamp, lon, lat)
        identity = field("id") or f"derived-{key}"
        try:
            frp = float(field("frp"))
        except ValueError:
            frp = None
        if frp is not None and (not math.isfinite(frp) or frp < 0):
            frp = None
        features[identity] = {
            "type": "Feature", "id": identity,
            "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": {"date": day.isoformat(), "utc": stamp, "satellite": satellite,
                           "zone": "park" if park.covers(point) else "surroundings",
                           "frp": frp, "municipality": field("municipio") or None},
        }
    # Arquivos nacionais vazios são tratados como indisponíveis, não como
    # evidência de ausência de focos no parque.
    if not parsed:
        raise ValueError("arquivo nacional sem registros")
    return list(features.values())


def natural_key(satellite, stamp, lon, lat):
    material = f"{satellite.upper()}|{stamp}|{lon:.6f}|{lat:.6f}"
    return hashlib.sha256(material.encode()).hexdigest()


def fetch(source, park, study):
    # Transferência em disco para limitar o uso de memória dos CSVs nacionais.
    with tempfile.TemporaryFile() as file:
        request = Request(BASE_URL + source.path, headers={"User-Agent": "IncendioFloresta-PZ/1.0"})
        with urlopen(request, timeout=45) as response:
            if not response.url.startswith(BASE_URL):
                raise ValueError("redirecionamento fora do diretório de focos")
            expected = response.headers.get("Content-Length")
            size = 0
            while chunk := response.read(1 << 20):
                size += len(chunk)
                if size > 1 << 30:
                    raise ValueError("arquivo excede 1 GiB")
                file.write(chunk)
            if expected is not None and int(expected) != size:
                raise ValueError("transferência incompleta")
        file.seek(0)
        with TextIOWrapper(file, encoding="utf-8-sig") as stream:
            return parse_csv(stream, source, park, study)


def deduplicate(features):
    """IDs oficiais têm prioridade sobre registros com chave derivada."""
    by_id = {f["id"]: f for f in features}
    official_keys = set()
    for identity, feature in by_id.items():
        if not identity.startswith("derived-"):
            p = feature["properties"]
            official_keys.add(natural_key(p["satellite"], p["utc"], *feature["geometry"]["coordinates"]))
    return sorted(
        (f for key, f in by_id.items() if not key.startswith("derived-") or key[8:] not in official_keys),
        key=lambda f: (f["properties"]["utc"], f["id"]),
    )


def merge(coverage, features, source, fetched):
    """Substitui somente o período validado e preserva as outras datas."""
    dates = {d.isoformat() for d in days(source.start, source.end)}
    coverage.update(dict.fromkeys(dates, source.path))
    return deduplicate([f for f in features if f["properties"]["date"] not in dates] + fetched)


def update(output, boundary, through, download=fetch):
    previous = json.loads(output.read_text()) if output.exists() else None
    boundary_hash = hashlib.sha256(boundary.read_bytes()).hexdigest()
    if previous is not None and previous["boundary_sha256"] != boundary_hash:
        raise ValueError("O limite mudou. Reimporte o histórico em uma nova saída antes de substituir o produto.")
    shapes = {f["properties"]["zone"]: shape(f["geometry"])
              for f in json.loads(boundary.read_text())["features"]}
    coverage = dict(previous["coverage"]) if previous else {}
    features = list(previous["features"]) if previous else []
    failures = []
    with ThreadPoolExecutor(max_workers=3) as workers:
        for discover in (monthly, daily):
            def try_fetch(source):
                try:
                    return source, download(source, shapes["park"], shapes["study"]), None
                except (OSError, ValueError, csv.Error) as exc:
                    return source, None, exc
            for source, fetched, error in workers.map(try_fetch, discover(through, coverage)):
                if error is not None:
                    print(f"INPE indisponível: {source.path}: {error}", file=sys.stderr)
                    failures.append(source)
                    continue
                features = merge(coverage, features, source, fetched)
                print(f"INPE: {source.path} · {len(fetched)} detecções no recorte", flush=True)
    if not coverage:
        raise RuntimeError("Nenhum período verificado. Produto público preservado.")
    product = {
        "schema_version": "1.0", "type": "FeatureCollection", "source": "Programa Queimadas/INPE",
        "satellites": "all", "day_timezone": "UTC", "boundary_sha256": boundary_hash,
        "coverage": dict(sorted(coverage.items())), "features": features,
    }
    if product != previous:
        output.parent.mkdir(parents=True, exist_ok=True)
        temporary = output.with_suffix(".tmp")
        temporary.write_text(json.dumps(product, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n")
        temporary.replace(output)
    unresolved = [s.path for s in failures if any(d.isoformat() not in coverage for d in days(s.start, s.end))]
    if unresolved:
        print("Períodos pendentes (o workflow voltará a tentar): " + ", ".join(unresolved), file=sys.stderr)
    print(f"{len(coverage)} dias cobertos; {len(features)} detecções; {'alterado' if product != previous else 'sem alterações'}.")
    return product


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--boundary", type=Path, default=PRODUCT / "boundary.geojson")
    parser.add_argument("--output", type=Path, default=PRODUCT / "hotspots.geojson")
    yesterday = datetime.now(timezone.utc).date() - DAY
    parser.add_argument("--through", type=date.fromisoformat, default=yesterday)
    args = parser.parse_args()
    if not START <= args.through <= yesterday:
        parser.error("Use datas completas, de 2025-01-01 até ontem em UTC.")
    update(args.output, args.boundary, args.through)


if __name__ == "__main__":
    main()
