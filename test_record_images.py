"""Only synthetic image fixtures and the temporary demonstration notebook."""
import base64
from io import BytesIO
import unittest
from unittest.mock import patch

from PIL import Image

import record_images
import server
import test_records


def picture(color="navy", kind="PNG", **options):
    with BytesIO() as file:
        Image.new("RGB", (80, 60), color).save(file, kind, **options)
        return {"mime": Image.MIME[kind], "data": base64.b64encode(file.getvalue()).decode()}


class ImageTests(unittest.TestCase):
    def setUp(self):
        test_records.RecordTests.setUp(self)
        self.record = self.new_record("照片演示")
        self.base = self.owner(self.record)
        self.start = self.request("list")

    tearDown = test_records.RecordTests.tearDown

    def new_record(self, title):
        return server.dispatch("POST", f"/api/projects/{self.project_id}/records",
                               {"title": title, "kind": "histology", "attachments": ["notes.png"]})

    @staticmethod
    def owner(record):
        return {"record_id": record["id"], "project_id": record["project_id"],
                "record_revision": record["record_revision"]}

    def request(self, action, **params):
        return server.dispatch("POST", "/api/record-images/" + action, {**self.base, **params})

    def write(self, action, page, **params):
        return self.request(action, **{"revision": page["revision"], "confirmed": True, **params})

    def add(self, *images):
        return self.write("add", self.start, images=list(images or [picture()]))

    def project(self):
        return server.dispatch("GET", f"/api/projects/{self.project_id}", {})

    def test_list_and_cancel_are_read_only(self):
        self.assertEqual(self.start["items"], [])
        with self.assertRaisesRegex(ValueError, "确认"):
            self.request("add", images=[picture()], revision=self.start["revision"])
        with self.assertRaises(ValueError):
            self.write("add", self.start, images=[picture()], confirmed=1)
        with server.connect() as connection:
            self.assertNotIn("record_images", server.table_names(connection))

    def test_batch_and_caption_do_not_change_record_or_inventory(self):
        before = self.project()
        added = self.add(dict(picture(), caption=" 说明 A "), picture("green", "JPEG"), picture())
        self.assertEqual(added["skipped"], 1)
        self.assertEqual(len(added["items"]), 2)
        item = added["items"][-1]
        self.assertEqual(item["caption"], "说明 A")
        self.assertNotIn("data", item)
        duplicate = self.write("add", added, images=[picture()])
        self.assertEqual(duplicate["revision"], added["revision"])
        self.assertEqual(duplicate["skipped"], 1)
        renamed = self.write("caption", added, image_id=item["id"], caption="修订")
        self.assertEqual(renamed["items"][-1]["caption"], "修订")
        removed = self.write("delete", renamed, image_id=item["id"])
        self.assertEqual(len(removed["items"]), 1)
        self.assertEqual(self.project(), before)
        with server.connect() as c:
            audit = list(c.execute("SELECT diff_json FROM audit_log WHERE entity='record_image'"))
        self.assertEqual(len(audit), 3)
        self.assertTrue(all("修订" not in entry[0] and "说明 A" not in entry[0] for entry in audit))

    def test_orientation_and_metadata(self):
        exif = Image.Exif()
        exif[274] = 6
        exif[270] = "PRIVATE LOCATION"
        item = picture("blue", "JPEG", exif=exif)
        added = self.add(item)
        row = added["items"][0]
        self.assertEqual((row["width"], row["height"]), (60, 80))
        preview = self.request("get", revision=added["revision"], image_id=row["id"])
        for raw in (row["thumbnail"], preview["data"]):
            data = base64.b64decode(raw)
            self.assertNotIn(b"PRIVATE LOCATION", data)
            with Image.open(BytesIO(data)) as image:
                self.assertEqual(image.format, "JPEG")
                self.assertEqual(image.size, (60, 80))
                self.assertFalse(image.getexif())

    def test_transparency_is_white_and_dimensions_are_capped(self):
        image = Image.new("RGBA", (3200, 1600), (0, 0, 0, 0))
        buffer = BytesIO()
        image.save(buffer, "PNG")
        added = self.add({"mime": "image/png", "data": base64.b64encode(buffer.getvalue()).decode()})
        item = added["items"][0]
        self.assertEqual((item["width"], item["height"]), (2048, 1024))
        with Image.open(BytesIO(base64.b64decode(item["thumbnail"]))) as image:
            self.assertLessEqual(image.width, 312)
            self.assertGreater(min(image.getpixel((0, 0))), 248)

    def test_stale_windows_do_not_override_changes(self):
        added = self.add()
        iid = added["items"][0]["id"]
        with self.assertRaisesRegex(ValueError, "已变化"):
            self.add(picture("red"))
        renamed = self.write("caption", added, image_id=iid, caption="最新")
        for action in ("caption", "delete", "get"):
            with self.subTest(action=action), self.assertRaisesRegex(ValueError, "已变化"):
                self.write(action, added, image_id=iid, caption="过时")
        self.assertEqual(self.request("list")["revision"], renamed["revision"])
        self.write("delete", renamed, image_id=iid)
        with self.assertRaisesRegex(ValueError, "已变化"):
            self.add()

    def test_other_record_or_project_cannot_read_or_mutate_image(self):
        first = self.add()
        iid = first["items"][0]["id"]
        second = self.owner(self.new_record("另一条记录"))
        other = self.request("list", **second)
        self.assertEqual(other["items"], [])
        for action in ("get", "caption", "delete"):
            with self.subTest(action=action), self.assertRaises(ValueError):
                self.write(action, other, image_id=iid, caption="修改", **second)
        for patch_body in ({"project_id": 999}, {"record_id": True}, {"record_revision": "stale"}):
            with self.assertRaises(ValueError):
                self.request("list", **patch_body)
        self.assertEqual(self.request("list")["items"], first["items"])

    def test_record_edit_invalidates_open_viewer(self):
        first = self.add()
        with server.connect() as connection:
            connection.execute("UPDATE records SET title='已修改' WHERE id=?", (self.record["id"],))
        with self.assertRaisesRegex(ValueError, "已变化"):
            self.write("delete", first, image_id=first["items"][0]["id"])

    def test_recycle_restore_and_permanent_record_delete(self):
        added = self.add()
        rid = self.record["id"]
        with server.connect() as c:
            server.delete_record(c, rid)
        with self.assertRaises(ValueError):
            self.request("list")
        with server.connect() as c:
            trash_id = c.execute("SELECT id FROM trash WHERE entity='record' AND entity_id=?", (rid,)).fetchone()[0]
            server.restore_trash(c, trash_id)
        self.base = self.owner(next(r for r in self.project()["records"] if r["id"] == rid))
        restored = self.request("list")
        self.assertEqual(restored["items"], added["items"])
        self.assertNotEqual(restored["revision"], added["revision"])
        with server.connect() as c:
            c.execute("DELETE FROM records WHERE id=?", (rid,))
            self.assertEqual(c.execute("SELECT count(*) FROM record_images").fetchone()[0], 0)

    def test_recycle_restore_and_permanent_project_delete(self):
        added = self.add()
        with server.connect() as c:
            server.soft_delete_project(c, self.project_id)
        with self.assertRaises(ValueError):
            self.request("list")
        with server.connect() as c:
            trash_id = c.execute("SELECT id FROM trash WHERE entity='project' AND entity_id=?", (self.project_id,)).fetchone()[0]
            server.restore_trash(c, trash_id)
        self.assertEqual(self.request("list")["items"], added["items"])
        with self.assertRaisesRegex(ValueError, "已变化"):
            self.write("delete", added, image_id=added["items"][0]["id"])
        with server.connect() as c:
            c.execute("DELETE FROM projects WHERE id=?", (self.project_id,))
            self.assertEqual(c.execute("SELECT count(*) FROM record_images").fetchone()[0], 0)

    def test_invalid_payloads_are_atomic_and_paths_are_not_read(self):
        svg = base64.b64encode(b"<svg/>").decode()
        bad_items = [
            {"mime": "image/svg+xml", "data": svg}, {"mime": "image/png", "data": svg},
            {"path": "C:\\private.png"}, dict(picture(), path="notes.png"),
            dict(picture(), mime="image/jpeg"), dict(picture(), data="!invalid!"),
            dict(picture(), caption="x" * 101), dict(picture(), caption="bad\nnote"),
            dict(picture(), data=[]), None,
        ]
        for item in bad_items:
            with self.subTest(item=type(item).__name__), self.assertRaises(ValueError):
                self.add(picture(), item)
        self.assertEqual(self.request("list"), self.start)

    def test_animation_rejected(self):
        frames = [Image.new("RGB", (24, 24), color) for color in ("red", "blue")]
        buf = BytesIO()
        frames[0].save(buf, "PNG", save_all=True, append_images=frames[1:], duration=150, loop=0)
        with self.assertRaises(ValueError):
            self.add({"mime": "image/png", "data": base64.b64encode(buf.getvalue()).decode()})

    def test_quota_and_dimension_limits_precede_writes(self):
        with self.assertRaises(ValueError):
            self.add(*[picture()] * 9)
        for name, limit in (("MAX_PIXELS", 100), ("MAX_SOURCE_BYTES", 15),
                            ("MAX_BATCH_BYTES", 100), ("MAX_IMAGES", 1)):
            with self.subTest(limit=name), patch.object(record_images, name, limit), self.assertRaises(ValueError):
                self.add(picture(), picture("orange"))
        self.assertEqual(self.request("list"), self.start)


if __name__ == "__main__":
    unittest.main()
