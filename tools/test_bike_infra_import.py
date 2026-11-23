#!/usr/bin/env python3
"""tools/import-bike-infra-d1.py の品質ゲートと入れ替え手順のテスト。

`npm test` からは src/lib/bikeInfraClassifyParity.test.js がこのファイルを
`python3 -m unittest` で実行する（pyosmium は不要。stdlib のみ）。
"""
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOL = os.path.join(ROOT, "tools", "import-bike-infra-d1.py")
MIGRATIONS = os.path.join(ROOT, "worker", "migrations")


def feature(kind="lane", *, feature_id=None, coords=None, source="OpenStreetMap", name="テスト"):
    if coords is None:
        coords = [[139.76, 35.68], [139.761, 35.681]]
    properties = {"kind": kind, "source": source, "observed_at": "2026-11-23"}
    if name is not None:
        properties["name"] = name
    if feature_id:
        properties["id"] = feature_id
    return {"type": "Feature", "properties": properties,
            "geometry": {"type": "LineString", "coordinates": coords}}


def write_geojson(directory, name, features):
    path = os.path.join(directory, name)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump({"type": "FeatureCollection", "features": features}, handle)
    return path


def run_tool(inputs, out_dir, *extra):
    return subprocess.run([sys.executable, TOOL, *inputs, "--out-dir", out_dir, *extra],
                          capture_output=True, text=True)


def new_db():
    database = sqlite3.connect(":memory:")
    for name in sorted(os.listdir(MIGRATIONS)):
        with open(os.path.join(MIGRATIONS, name), encoding="utf-8") as handle:
            database.executescript(handle.read())
    return database


def apply_files(database, out_dir, pattern):
    for name in sorted(os.listdir(out_dir)):
        if not name.endswith(".sql") or not pattern(name):
            continue
        with open(os.path.join(out_dir, name), encoding="utf-8") as handle:
            database.executescript(handle.read())
    database.commit()


class ImportToolTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name
        self.out = os.path.join(self.dir, "sql")

    def tearDown(self):
        self.tmp.cleanup()

    def stage(self, features, *extra):
        path = write_geojson(self.dir, "in.geojson", features)
        result = run_tool([path], self.out, *extra)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result

    def staged_rows(self):
        database = new_db()
        apply_files(database, self.out, lambda name: name.startswith("00_") or name.startswith("10_"))
        return database.execute("SELECT id, min_lat, min_lng, max_lat, max_lng FROM bike_infra_next").fetchall()

    def test_bbox_columns_come_from_the_line(self):
        self.stage([feature(feature_id="osm-way/1", coords=[[139.76, 35.68], [139.761, 35.681]])])
        self.assertEqual(self.staged_rows(), [("osm-way/1", 35.68, 139.76, 35.681, 139.761)])

    def test_segment_over_200m_is_dropped_not_drawn_straight(self):
        long_line = [[139.76, 35.68], [139.7625, 35.68]]  # 約226m
        result = self.stage([feature(feature_id="osm-way/2", coords=long_line), feature(feature_id="osm-way/3")])
        self.assertEqual([row[0] for row in self.staged_rows()], ["osm-way/3"])
        self.assertIn("long_segment=1", result.stdout)

    def test_feature_outside_japan_is_dropped(self):
        result = self.stage([feature(feature_id="osm-way/4", coords=[[100.0, 30.0], [100.001, 30.001]]),
                             feature(feature_id="osm-way/6")])
        self.assertIn("outside_japan=1", result.stdout)
        self.assertEqual([row[0] for row in self.staged_rows()], ["osm-way/6"])

    def test_duplicate_ids_abort_generation(self):
        path = write_geojson(self.dir, "dup.geojson", [feature(feature_id="osm-way/5"), feature(feature_id="osm-way/5")])
        result = run_tool([path], self.out)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("重複", result.stderr)

    def test_all_gated_out_aborts(self):
        path = write_geojson(self.dir, "none.geojson",
                             [feature(coords=[[100.0, 30.0], [100.001, 30.001]])])
        result = run_tool([path], self.out)
        self.assertNotEqual(result.returncode, 0)

    def test_swap_replaces_live_rows(self):
        database = new_db()
        database.execute("""INSERT INTO bike_infra (id, kind, geometry, source, observed_at, expires_at)
            VALUES ('old-keep', 'lane', '{"type":"LineString","coordinates":[[139.76,35.68],[139.761,35.681]]}',
                    'osm', '2026-01-01', '2099-01-01T00:00:00Z')""")
        database.execute("""INSERT INTO bike_infra (id, kind, geometry, source, observed_at, expires_at)
            VALUES ('old-gone', 'lane', '{"type":"LineString","coordinates":[[139.76,35.68],[139.761,35.681]]}',
                    'osm', '2026-01-01', '2099-01-01T00:00:00Z')""")
        self.stage([feature(feature_id="old-keep", kind="track"), feature(feature_id="new-row")])

        # Apply whatever the runbook says, in order.
        apply_files(database, self.out, lambda name: not name.startswith("98_"))
        rows = database.execute("SELECT id, kind, min_lat FROM bike_infra ORDER BY id").fetchall()
        self.assertEqual([row[0] for row in rows], ["new-row", "old-keep"])
        self.assertEqual(rows[1][1], "track")  # upsert updated in place
        self.assertAlmostEqual(rows[0][2], 35.68)

    def test_aborting_before_the_swap_leaves_live_rows_untouched(self):
        database = new_db()
        database.execute("""INSERT INTO bike_infra (id, kind, geometry, source, observed_at, expires_at)
            VALUES ('old', 'lane', '{"type":"LineString","coordinates":[[139.76,35.68],[139.761,35.681]]}',
                    'osm', '2026-01-01', '2099-01-01T00:00:00Z')""")
        self.stage([feature(feature_id="new")])
        apply_files(database, self.out, lambda name: name.startswith("00_") or name.startswith("10_"))
        # 98_validate で中止した状態（swap を流していない）。
        self.assertEqual([row[0] for row in database.execute("SELECT id FROM bike_infra")], ["old"])

    def test_failed_upsert_leaves_live_rows_untouched(self):
        database = new_db()
        database.execute("""INSERT INTO bike_infra (id, kind, geometry, source, observed_at, expires_at)
            VALUES ('old', 'lane', '{"type":"LineString","coordinates":[[139.76,35.68],[139.761,35.681]]}',
                    'osm', '2026-01-01', '2099-01-01T00:00:00Z')""")
        self.stage([feature(feature_id="new")])
        apply_files(database, self.out, lambda name: name.startswith("00_") or name.startswith("10_"))
        # 列の食い違い等で upsert が失敗する状況を作る。単一ステートメントなので
        # live は丸ごと旧データのまま残る。
        database.execute("ALTER TABLE bike_infra_next DROP COLUMN max_lng")
        with self.assertRaises(sqlite3.Error):
            apply_files(database, self.out, lambda name: name.startswith("99_swap_1"))
        self.assertEqual([row[0] for row in database.execute("SELECT id FROM bike_infra")], ["old"])

    def test_statements_stay_under_the_d1_limit(self):
        self.stage([feature(feature_id=f"osm-way/{index}") for index in range(1, 401)],
                   "--rows-per-file", "50")
        for name in os.listdir(self.out):
            if not name.endswith(".sql"):
                continue
            with open(os.path.join(self.out, name), encoding="utf-8") as handle:
                text = handle.read()
            for statement in text.split("\n"):
                self.assertLess(len(statement.encode("utf-8")), 100 * 1024, name)


if __name__ == "__main__":
    unittest.main()
