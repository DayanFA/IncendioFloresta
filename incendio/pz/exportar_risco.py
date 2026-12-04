"""Recorta o risco v6 no Parque Zoobotânico e no seu entorno de 2 km."""
import argparse
import sys
from pathlib import Path

import numpy as np
import rasterio
import shapefile
from pyproj import CRS, Transformer
from rasterio.features import geometry_mask
from shapely import transform, union_all
from shapely.geometry import mapping, shape

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from importar_risco_professor_v6 import digest, dump, load, write_cog

ROOT = Path(__file__).resolve().parents[2]
OUTPUT = ROOT / "incendio/produtos/pz/v1"
RISK = ROOT / "incendio/produtos/risco/v6"
MODELS = ("random_forest", "xgboost")
BUFFER_M = 2000


def project(geometry, source, target):
    transformer = Transformer.from_crs(source, target, always_xy=True)
    return transform(geometry, transformer.transform, interleaved=False)


def study_boundary(shapefile_path):
    crs = CRS.from_wkt(shapefile_path.with_suffix(".prj").read_text())
    if crs.to_epsg() != 29189:
        raise ValueError("Esperado SAD69 / UTM 19S (EPSG:29189).")
    with shapefile.Reader(str(shapefile_path)) as reader:
        parts = [shape(item.__geo_interface__) for item in reader.shapes()]
    if not parts or any(not p.is_valid or p.geom_type not in ("Polygon", "MultiPolygon") for p in parts):
        raise ValueError("O shapefile deve conter polígonos válidos.")
    park = project(union_all(parts), crs, 31979)
    return park, park.buffer(BUFFER_M, quad_segs=32)


def intersects(a, b):
    return a[0] <= b[2] and a[2] >= b[0] and a[1] <= b[3] and a[3] >= b[1]


def export_year(year, park, study, output, risk_root):
    source = risk_root / str(year)
    index = load(source / "index.json")
    found = {"study": [], "park": []}
    summaries = {zone: {"pixels": 0, **{model: [0] * 5 for model in MODELS}}
                 for zone in ("park", "surroundings")}
    hashes = {"index.json": digest(source / "index.json")}
    for sector in index["sectors"]:
        if not intersects(sector["bbox"], study.bounds):
            continue
        raw = source / sector["url"]
        if raw.stat().st_size != sector["bytes"]:
            raise ValueError(f"Setor incompleto: {raw}")
        with rasterio.open(raw) as dataset:
            values = dataset.read(masked=True)
            if dataset.count != 4 or dataset.crs.to_epsg() != 4326 or values.dtype != np.float32:
                raise ValueError(f"Setor incompatível: {raw}")
            kwargs = dict(out_shape=values.shape[1:], transform=dataset.transform, invert=True)
            in_study = geometry_mask([study], **kwargs)
            in_park = geometry_mask([park], **kwargs)
            source_mask = np.ma.getmaskarray(values)
            if not np.all(source_mask == source_mask[0]):
                raise ValueError(f"Máscaras diferentes entre bandas: {raw}")
            valid = in_study & ~source_mask[0]
            if not valid.any():
                continue
            domain = values.data[:, valid]
            if not (np.isfinite(domain).all() and ((0 <= domain) & (domain <= 100)).all()):
                raise ValueError(f"Valores de risco inválidos: {raw}")
            for zone, region in (("park", valid & in_park), ("surroundings", valid & ~in_park)):
                summaries[zone]["pixels"] += int(region.sum())
                for band, model in ((1, "random_forest"), (3, "xgboost")):
                    classes = np.searchsorted([50, 70, 90, 95], values.data[band, region], side="right")
                    counts = np.bincount(classes, minlength=5)
                    summaries[zone][model] = [x + int(y) for x, y in zip(summaries[zone][model], counts)]
            # Manter a janela alinhada ao índice estadual para reutilizar o leitor.
            for scope, region in (("study", valid), ("park", valid & in_park)):
                if not region.any():
                    continue
                clipped = np.where(region, values.data, -9999).astype(np.float32)
                destination = output / str(year) / scope / sector["url"]
                destination.parent.mkdir(parents=True, exist_ok=True)
                write_cog(destination, clipped, region, dataset.transform, year)
                found[scope].append({**sector, "valid_pixels": int(region.sum()), "bytes": destination.stat().st_size})
        hashes[sector["url"]] = digest(raw)
    for scope, sectors in found.items():
        if not sectors:
            raise ValueError(f"Sem pixels válidos em {scope} de {year}.")
        dump(output / str(year) / scope / "index.json", {
            **index, "sectors": sectors, "valid_pixels": sum(s["valid_pixels"] for s in sectors),
        })
    return {"zones": summaries, "source_sha256": hashes}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--shape", type=Path, default=ROOT / "Limites_PZ/Limites.shp")
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    park, study = study_boundary(args.shape)
    park_web, study_web = (project(item, 31979, 4326) for item in (park, study))
    years = {year: export_year(year, park_web, study_web, args.output, RISK) for year in (2025, 2026)}
    dump(args.output / "boundary.geojson", {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"zone": zone}, "geometry": mapping(geometry)}
        for zone, geometry in (("study", study_web), ("park", park_web))
    ]})
    dump(args.output / "manifest.json", {
        "schema_version": "1.0", "buffer_m": BUFFER_M,
        "bounds": {"park": park_web.bounds, "study": study_web.bounds},
        "park_area_km2": park.area / 1e6, "study_area_km2": study.area / 1e6,
        "source_crs": "EPSG:29189", "buffer_crs": "EPSG:31979",
        "boundary_sha256": {ext: digest(args.shape.with_suffix(ext)) for ext in (".shp", ".shx", ".dbf", ".prj")},
        "years": years,
    })
    print({year: {z: s["pixels"] for z, s in data["zones"].items()} for year, data in years.items()})


if __name__ == "__main__":
    main()
