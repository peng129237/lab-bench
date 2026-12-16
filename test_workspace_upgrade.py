"""Regression checks for the workbench's real HTTP and local database contracts."""

import json
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.request import urlopen

import options_store
import server


class WorkspaceUpgradeTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="labbench-workspace-test-")))
        self.enterContext(patch.object(server, "DATA", root))
        self.enterContext(patch.object(server, "DB_PATH", root / "fixture.sqlite"))
        self.enterContext(patch.object(options_store, "OPTIONS_PATH", root / "options.json"))
        self.connections = []
        def tracked():
            connection = sqlite3.connect(server.DB_PATH, check_same_thread=False)
            connection.row_factory = sqlite3.Row
            self.connections.append(connection)
            return connection

        self.enterContext(patch.object(server, "connect", tracked))
        self.addCleanup(self._close_connections)
        server.init_db()

    def _close_connections(self):
        for connection in self.connections:
            connection.close()

    def call(self, method, route, payload=None):
        return server.dispatch(method, route, payload or {})

    def test_empty_collections_survive_http_serialization(self):
        class QuietHandler(server.Handler):
            def log_message(self, *args):
                pass

        with server.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler) as http:
            worker = threading.Thread(target=http.serve_forever, daemon=True)
            worker.start()
            try:
                url = f"http://127.0.0.1:{http.server_port}/"
                with urlopen(url, timeout=3) as response:
                    self.assertIn(b'data-theme="graphite"', response.read())
                self.call("PUT", "/api/workspace/appearance", {"theme":"graphite-dark"})
                with urlopen(url, timeout=3) as response:
                    self.assertIn(b'data-theme="graphite-dark"', response.read())
                for route in ("/api/boxes", "/api/sops", "/api/lots/unboxed"):
                    with urlopen(f"http://127.0.0.1:{http.server_port}{route}", timeout=3) as response:
                        self.assertEqual(json.load(response), [])
            finally:
                http.shutdown()
                worker.join()

    def test_themes_and_timers_survive_reopen_independently(self):
        path = "/api/workspace/timers"
        look = "/api/workspace/appearance"
        self.assertEqual(self.call("GET",path), {"items":[]})
        for theme in ("graphite", "graphite-dark"):
            body = {"theme":theme}
            self.assertEqual(self.call("PUT",look,body),body)
        timers = {"items":[{"label":"计时 A","end":1760000123456,"length":30000,"left":None},
                           {"label":"计时 B","end":None,"length":70000,"left":12000}]}
        self.assertEqual(self.call("PUT",path,timers),timers)
        server.init_db()
        self.assertEqual(self.call("GET",path),timers)
        self.assertEqual(self.call("GET",look),body)
        self.call("PUT",path,{"items":[]})
        self.assertEqual(self.call("GET",path),{"items":[]})
        self.assertEqual(self.call("GET",look),body)

    def test_legacy_appearance_keeps_only_brightness(self):
        look = "/api/workspace/appearance"
        self.assertEqual(self.call("GET", look), {})
        dashboard = {"mode": "calendar", "limit": 24}
        self.call("PUT", "/api/dashboard", dashboard)
        with server.connect() as conn:
            conn.execute("INSERT OR REPLACE INTO workspace_preferences VALUES ('appearance', '{')")
            conn.commit()
            self.assertEqual(self.call("GET", look), {})
            for old in ("ion", "night", "paper", "vector", "graphite", "unknown"):
                expected = "graphite-dark" if old in ("ion", "night") else "graphite"
                body = {"theme": old, "density": "compact", "accents": {old: "#CCAA00"}}
                conn.execute("INSERT OR REPLACE INTO workspace_preferences VALUES ('appearance', ?)",
                             (json.dumps(body),))
                conn.commit()
                self.assertEqual(self.call("GET", look), {"theme": expected})
                previous = conn.execute("SELECT value FROM workspace_preferences WHERE key='appearance'").fetchone()
                self.assertEqual(json.loads(previous["value"]), body)
            self.assertEqual(self.call("PUT", look, dict(body, theme="graphite-dark")), {"theme":"graphite-dark"})
            saved = conn.execute("SELECT value FROM workspace_preferences WHERE key='appearance'").fetchone()
            self.assertEqual(json.loads(saved["value"]), {"theme":"graphite-dark"})
            for invalid in ("ion", "night", "missing", None, []):
                with self.assertRaises(ValueError):
                    self.call("PUT", look, {"theme": invalid})
                self.assertEqual(self.call("GET", look), {"theme":"graphite-dark"})
        self.assertEqual(self.call("GET", "/api/dashboard")["choices"], dashboard)

    def test_invalid_timer_payload_cannot_replace_valid_list(self):
        path = "/api/workspace/timers"
        valid = {"label":"A", "length":5000, "left":1000, "end":None}
        self.call("PUT",path,{"items":[valid]})
        for invalid in ({"left":True},{"label":" "},{"length":86400001},{"length":-1},
                        {"left":5001},{"end":12345},{"left":None},{"length":3.0}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.call("PUT",path,{"items":[valid,{**valid,**invalid}]})
        with self.assertRaises(ValueError):
            self.call("PUT",path,{"items":[valid]*9})
        self.assertEqual(self.call("GET",path),{"items":[valid]})

    def test_recent_history_has_exact_run_id_and_respects_trash(self):
        project_id = self.call("POST","/api/demo")["project_id"]
        flow = self.call("GET",f"/api/projects/{project_id}")["workflows"][0]
        recent = self.call("GET","/api/dashboard")["recent"]
        self.assertEqual({r["run_id"] for r in recent},{r["id"] for r in flow["runs"]})
        for event in recent:
            self.assertEqual(event["project_id"],project_id)
            self.assertEqual(event["workflow_id"],flow["id"])
            self.assertEqual(event["step"],next(r["step"] for r in flow["runs"] if r["id"]==event["run_id"]))
        self.call("DELETE",f"/api/projects/{project_id}")
        self.assertFalse(self.call("GET","/api/dashboard")["recent"])

    def test_draft_snapshot_and_idempotent_inventory(self):
        project = self.call("POST", "/api/projects", {"title": "Fixture", "project_type": "人群"})["id"]
        workflow = self.call("POST", f"/api/projects/{project}/workflows", {"kind": "elisa", "name": "Plate"})["id"]
        draft = {"step": "elisa_plate", "elisa": {"layout": {"type": "strip8", "wells": {"A1": {"role": "blank"}}}}}
        self.call("PUT", f"/api/workflows/{workflow}/draft", {"draft": draft})
        self.assertEqual(self.call("GET", f"/api/workflows/{workflow}/draft")["draft"], draft)

        kit = self.call("POST", "/api/reagents", {"name": "Kit","category": "试剂盒","storage": "4℃","stock_qty":5,"stock_unit":"mL"})
        sop = self.call("POST", "/api/sops", {"title":"Prior version","version":"1","kind":"elisa"})
        record = self.call("POST", f"/api/projects/{project}/records", {"title":"Fixture","kind":"elisa","sop_id":sop["id"]})
        self.call("PUT", f"/api/sops/{sop['id']}", {"title":"Edited version","version":"1","kind":"elisa"})
        self.assertEqual(record["sop_snapshot"]["title"], "Prior version")
        self.assertEqual(self.call("GET",f"/api/projects/{project}")["records"][0]["sop_snapshot"]["title"], "Prior version")

        payload={"step":"elisa_analysis","title":"Result","operation_id":"test-workspace-1",
                 "reagents":[{"reagent_id":kit["id"],"amount":1,"unit":"mL"}]}
        endpoint=f"/api/workflows/{workflow}/assay"
        first=self.call("POST",endpoint,payload)
        self.assertEqual(self.call("POST",endpoint,payload), first)
        with self.assertRaises(ValueError):
            self.call("POST",endpoint,{**payload,"title":"Changed"})
        inventory=self.call("GET","/api/bootstrap")["reagents"]
        self.assertEqual(next(x for x in inventory if x["id"]==kit["id"])["stock_qty"],4)

    def test_incremental_migration_backs_up_existing_v20_records(self):
        project=self.call("POST","/api/projects",{"title":"Existing v2.0 project","project_type":"人群"})
        sop=self.call("POST","/api/sops",{"title":"Existing v2.0 SOP","kind":"elisa"})
        with server.connect() as fixture:
            for table in ("workspace_preferences","assay_drafts","workspace_operations"):
                fixture.execute(f"DROP TABLE {table}")
            for table,column in (("records","sop_snapshot_json"),("sops","source_id"),
                                 ("sops","status"),("sops","change_note")):
                fixture.execute(f"ALTER TABLE {table} DROP COLUMN {column}")
        destination=server.DATA/"fixtures-backup"
        with patch.object(server,"backup_allowed",return_value=True), patch.object(server,"backup_folder",return_value=destination):
            server.init_db()
        snapshots=list(destination.glob("*.sqlite"))
        self.assertEqual(len(snapshots),1)
        old=sqlite3.connect(snapshots[0])
        try:
            self.assertEqual(old.execute("SELECT title FROM projects WHERE id=?",(project["id"],)).fetchone()[0],
                             "Existing v2.0 project")
            self.assertIsNone(old.execute("SELECT name FROM sqlite_master WHERE name='assay_drafts'").fetchone())
        finally:
            old.close()
        self.assertEqual(self.call("GET",f"/api/sops/{sop['id']}")["title"],"Existing v2.0 SOP")
        with server.connect() as connection:
            self.assertFalse(server.migration_pending(connection))

    def test_harvest_uses_one_transaction_and_can_retry(self):
        project=self.call("POST","/api/projects",{"title":"Harvest","project_type":"细胞"})["id"]
        url=f"/api/projects/{project}"
        group=self.call("POST",url+"/groups",{"name":"Control","code":"C"})["id"]
        flow=self.call("POST",url+"/workflows",{"name":"Cell fixture","kind":"cell_culture"})["id"]
        first=self.call("POST","/api/boxes",{"name":"A","rows":1,"cols":1})
        second=self.call("POST","/api/boxes",{"name":"B","rows":2,"cols":2})
        request={"workflow_id":flow,"operation_id":"harvest-test-event","samples":[{"code":"Test1","group_id":group}],
                 "outputs":[{"name":"沉淀","code":"c","amount":1,"unit":"份"},
                            {"name":"上清","code":"cs","amount":100,"unit":"μL"}],"box_id":first["id"]}
        with self.assertRaises(ValueError):
            self.call("POST",url+"/harvest",request)
        self.assertFalse(self.call("GET",url)["lots"])
        self.assertFalse(self.call("GET",url)["workflows"][0]["runs"])
        request["box_id"]=second["id"]
        result=self.call("POST",url+"/harvest",request)
        self.assertEqual(self.call("POST",url+"/harvest",request),result)
        self.assertEqual(len(self.call("GET",url)["lots"]),2)
        lot=result["created"][0]["lot_ids"][0]
        self.call("POST",f"/api/boxes/{first['id']}/place",{"lot_ids":[lot],"at":"A1"})
        restored=self.call("POST",f"/api/lots/{lot}/undo-move")
        self.assertEqual(restored["box_id"],second["id"])
        self.assertEqual(restored["box_pos"],"A1")

    def test_animal_matrix_missing_values_are_not_zero_and_duplicate_is_rejected(self):
        parsed=self.call("POST","/api/assays/parse-table",{"csv":"个体,分组,0,30,60\nA,C,1,2,3\nB,C,1,,3"})
        self.assertEqual(len(parsed["rows"]),5)
        outcome=self.call("POST","/api/assays/animal",{"rows":parsed["rows"]})
        self.assertEqual(next(row for row in outcome["auc"] if row["subject"]=="A")["auc"],120)
        self.assertIsNone(next(row for row in outcome["auc"] if row["subject"]=="B")["auc"])
        with self.assertRaises(ValueError):
            self.call("POST","/api/assays/animal",{"rows":parsed["rows"]+[parsed["rows"][0]]})
        with self.assertRaises(ValueError):
            self.call("POST","/api/assays/parse-table",{"csv":"Well,OD\nA1,0.1\nA01,0.2"})


if __name__ == "__main__":
    unittest.main()
