import json
import unittest
from datetime import date
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory

from shapely.geometry import box, mapping

from atualizar_focos import Source, deduplicate, parse_csv, update


class FocosTest(unittest.TestCase):
    def setUp(self):
        self.park = box(0, 0, 1, 1)
        self.study = box(-1, -1, 2, 2)
        day = date(2025, 1, 1)
        self.source = Source(day, day, "diario/Brasil/focos_diario_br_20250101.csv")
        self.header = "id,lat,lon,data_hora_gmt,satelite,municipio,frp\n"

    def parse(self, rows):
        return parse_csv(StringIO(self.header + rows), self.source, self.park, self.study)

    def test_clipping_and_deduplication(self):
        result = deduplicate(self.parse(
            "a,0,1,2025-01-01 01:00:00,GOES-19,Rio Branco,4\n"
            ",0,1,2025-01-01 01:00:00,GOES-19,Rio Branco,4\n"
            "b,2,2,2025-01-01 02:00:00,NOAA,Rio Branco,\n"
            "c,3,3,2025-01-01 03:00:00,NOAA,Rio Branco,\n"
        ))
        self.assertEqual([(f["id"], f["properties"]["zone"]) for f in result],
                         [("a", "park"), ("b", "surroundings")])
        self.assertEqual(result[0]["properties"]["frp"], 4)
        self.assertIsNone(result[1]["properties"]["frp"])

    def test_invalid_archives_cannot_claim_coverage(self):
        for rows in ("", "a,0,1,2025-01-02 01:00:00,GOES-19,Rio Branco,4\n",
                     "a,0,1,2025-01-01 01:00:00,GOES-19\n"):
            with self.assertRaises(ValueError):
                self.parse(rows)

    def test_empty_verified_day_gap_and_repeat(self):
        with TemporaryDirectory() as root:
            boundary = Path(root, "boundary.geojson")
            boundary.write_text(json.dumps({"features": [
                {"geometry": mapping(g), "properties": {"zone": z}}
                for z, g in (("study", self.study), ("park", self.park))
            ]}))
            output = Path(root, "hotspots.geojson")

            def down(source, park, study):
                if source.start != self.source.start:
                    raise OSError("temporariamente indisponível")
                return []

            through = date(2025, 1, 2)
            data = update(output, boundary, through, download=down)
            self.assertEqual(data["coverage"], {"2025-01-01": self.source.path})
            self.assertEqual(data["features"], [])
            first = output.stat().st_mtime_ns

            def offline(*args):
                raise OSError("offline")

            update(output, boundary, through, download=offline)
            update(output, boundary, through, download=down)
            self.assertEqual(output.stat().st_mtime_ns, first)


if __name__ == "__main__":
    unittest.main()
