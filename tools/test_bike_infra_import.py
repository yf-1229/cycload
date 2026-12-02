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

    # --- workflow gate（--print-gate-sql / --check-staging） -------------------

    def gate_sql(self):
        result = subprocess.run([sys.executable, TOOL, "--print-gate-sql"],
                                capture_output=True, text=True, check=True)
        return result.stdout.strip().rstrip(";")

    def run_gate(self, summary, final=False, *extra):
        path = os.path.join(self.dir, "gate.json")
        with open(path, "w", encoding="utf-8") as handle:
            json.dump([{"results": [summary], "success": True, "meta": {}}], handle)
        command = [sys.executable, TOOL, "--check-staging", path, *extra]
        if final:
            command.append("--final")
        return subprocess.run(command, capture_output=True, text=True)

    def test_gate_sql_runs_on_the_real_schema_and_passes_before_the_swap(self):
        database = new_db()
        database.execute("""INSERT INTO bike_infra (id, kind, geometry, source, observed_at, expires_at)
            VALUES ('old', 'lane', '{"type":"LineString","coordinates":[[139.76,35.68],[139.761,35.681]]}',
                    'OpenStreetMap', '2026-01-01', '2099-01-01T00:00:00Z')""")
        self.stage([feature(feature_id="new")])
        apply_files(database, self.out, lambda name: name.startswith("00_") or name.startswith("10_"))

        cursor = database.execute(self.gate_sql())
        summary = dict(zip([column[0] for column in cursor.description], cursor.fetchone()))
        self.assertEqual(summary["staged_rows"], 1)
        self.assertEqual(summary["live_rows"], 1)
        self.assertEqual(summary["rows_to_prune"], 1)
        self.assertEqual(summary["duplicate_ids"], 0)
        self.assertEqual(self.run_gate(summary).returncode, 0)

        # 反映後は rows_to_prune=0 / live==staging を要求する。
        apply_files(database, self.out, lambda name: name.startswith("99_"))
        cursor = database.execute(self.gate_sql())
        summary = dict(zip([column[0] for column in cursor.description], cursor.fetchone()))
        self.assertEqual(summary["rows_to_prune"], 0)
        self.assertEqual(self.run_gate(summary, final=True).returncode, 0)

    def test_gate_rejects_an_empty_staging(self):
        result = self.run_gate({"staged_rows": 0, "live_rows": 100, "rows_to_prune": 100,
                                "outside_japan": 0, "missing_bbox": 0, "duplicate_ids": 0})
        self.assertEqual(result.returncode, 1)
        self.assertIn("staged_rows=0", result.stderr)

    def test_gate_rejects_geometry_quality_failures(self):
        for key in ("outside_japan", "missing_bbox", "duplicate_ids"):
            summary = {"staged_rows": 100, "live_rows": 100, "rows_to_prune": 0,
                       "outside_japan": 0, "missing_bbox": 0, "duplicate_ids": 0, key: 1}
            result = self.run_gate(summary)
            self.assertEqual(result.returncode, 1, key)
            self.assertIn(f"{key}=1", result.stderr)

    def test_gate_rejects_a_70_percent_row_drift(self):
        self.assertEqual(self.run_gate({"staged_rows": 20, "live_rows": 100}).returncode, 1)
        self.assertEqual(self.run_gate({"staged_rows": 100, "live_rows": 40}).returncode, 1)
        self.assertEqual(self.run_gate({"staged_rows": 75, "live_rows": 100}).returncode, 0)
        # 初回投入（live が空）は比較しない。
        self.assertEqual(self.run_gate({"staged_rows": 10, "live_rows": 0}).returncode, 0)

    def test_gate_rejects_a_partial_staging_upload(self):
        # 生成時の rows と staging の行数が違う = 投入の途中で欠けた。これを許すと
        # prune が live の欠けた側を消してしまうので、drift 判定より先に落とす。
        result = self.run_gate({"staged_rows": 90, "live_rows": 100, "rows_to_prune": 10},
                               False, "--expect-rows", "100")
        self.assertEqual(result.returncode, 1)
        self.assertIn("rows=100", result.stderr)
        self.assertEqual(self.run_gate({"staged_rows": 100, "live_rows": 100, "rows_to_prune": 0},
                                       False, "--expect-rows", "100").returncode, 0)

    def test_final_gate_requires_a_completed_prune(self):
        base = {"staged_rows": 100, "live_rows": 100, "rows_to_prune": 0}
        self.assertEqual(self.run_gate(base, final=True).returncode, 0)
        self.assertEqual(self.run_gate({**base, "rows_to_prune": 5}, final=True).returncode, 1)
        self.assertEqual(self.run_gate({**base, "live_rows": 95}, final=True).returncode, 1)
        # 反映前は rows_to_prune>0 が正常なので --final を付けない。
        self.assertEqual(self.run_gate({**base, "rows_to_prune": 5}).returncode, 0)

    def test_wrangler_failure_payload_is_rejected(self):
        path = os.path.join(self.dir, "failed.json")
        with open(path, "w", encoding="utf-8") as handle:
            json.dump([{"success": False, "error": "boom"}], handle)
        result = subprocess.run([sys.executable, TOOL, "--check-staging", path],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn("boom", result.stderr)

    def test_summary_out_records_the_counts(self):
        summary = {"staged_rows": 12, "live_rows": 10, "rows_to_prune": 2}
        path = os.path.join(self.dir, "gate.json")
        with open(path, "w", encoding="utf-8") as handle:
            json.dump([{"results": [summary], "success": True}], handle)
        out = os.path.join(self.dir, "report.json")
        result = subprocess.run([sys.executable, TOOL, "--check-staging", path,
                                 "--summary-out", out], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        with open(out, encoding="utf-8") as handle:
            self.assertEqual(json.load(handle)["rows_to_prune"], 2)


if __name__ == "__main__":
    unittest.main()
