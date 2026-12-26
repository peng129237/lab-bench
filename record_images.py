"""Record-scoped JPEG previews. Never resolve client paths or change record contents."""

from __future__ import annotations

import base64
import binascii
import hashlib
from io import BytesIO
import json
import re
import struct
import warnings

from PIL import Image, ImageOps

import record_drafts


MAX_BATCH = 8
MAX_IMAGES = 24
MAX_SOURCE_BYTES = 8 * 1024 * 1024
MAX_BATCH_BYTES = 10 * 1024 * 1024
MAX_PREVIEW_BYTES = 1280 * 1024
MAX_PIXELS = 24_000_000
MAX_SIDE = 2048
FORMATS = {"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WEBP"}


def _init(connection):
    # The notebook does not require PRAGMA foreign_keys. Purge on either hard
    # delete, while soft-deleted rows stay recoverable with their parent.
    connection.execute("""
        CREATE TABLE IF NOT EXISTS record_images (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id INTEGER NOT NULL,
            record_id INTEGER NOT NULL,
            digest TEXT NOT NULL,
            caption TEXT NOT NULL,
            created_at TEXT NOT NULL,
            width INTEGER NOT NULL, height INTEGER NOT NULL,
            thumbnail BLOB NOT NULL, preview BLOB NOT NULL,
            UNIQUE(project_id, record_id, digest)
        )""")
    connection.execute("""
        CREATE TRIGGER IF NOT EXISTS purge_record_images AFTER DELETE ON records
        BEGIN DELETE FROM record_images WHERE record_id=OLD.id; END""")
    connection.execute("""
        CREATE TRIGGER IF NOT EXISTS purge_project_images AFTER DELETE ON projects
        BEGIN DELETE FROM record_images WHERE project_id=OLD.id; END""")


def _image_id(value):
    if type(value) is not int or not 0 < value < 2 ** 63:
        raise ValueError("项目、记录或图片编号无效")
    return value


def _caption(value):
    if not isinstance(value, str) or len(value) > 100 or re.search(r"[\x00-\x1f\ud800-\udfff]", value):
        raise ValueError("每张图片的说明请用一行，最多 100 字")
    return value.strip()


def _jpeg(image, quality):
    data = BytesIO()
    image.save(data, format="JPEG", quality=quality, optimize=True)
    return data.getvalue()


def _render(raw, mime):
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(raw), formats=[FORMATS[mime]]) as source:
                if source.format != FORMATS[mime] or getattr(source, "is_animated", False):
                    raise ValueError("只接受静态图片，文件格式须与实际内容一致")
                if (min(source.size) < 1 or max(source.size) > 12_000 or
                        source.width * source.height > MAX_PIXELS):
                    raise ValueError("图片过大，请先缩小到 2400 万像素以内，单边不超过 12000 像素")
                source.verify()
            with Image.open(BytesIO(raw), formats=[FORMATS[mime]]) as source:
                source.thumbnail((MAX_SIDE, MAX_SIDE), Image.Resampling.LANCZOS)
                oriented = ImageOps.exif_transpose(source)
                # A fresh RGB buffer drops profiles, comments, GPS and EXIF.
                rgb = Image.new("RGB", oriented.size, "white")
                rgba = oriented.convert("RGBA")
                rgb.paste(rgba, mask=rgba.getchannel("A"))
    except (Image.DecompressionBombError, Image.DecompressionBombWarning, OSError,
            SyntaxError, struct.error, OverflowError, IndexError, TypeError, KeyError) as exc:
        raise ValueError("无法读取静态图片，请检查格式、像素和文件完整性") from exc
    width, height = rgb.size
    digest = hashlib.sha256(struct.pack(">II", width, height) + rgb.tobytes()).hexdigest()
    for quality in (90, 82, 70, 58):
        preview = _jpeg(rgb, quality)
        if len(preview) <= MAX_PREVIEW_BYTES:
            break
    else:
        raise ValueError("图片压缩后仍过大，请先缩小")
    rgb.thumbnail((312, 208), Image.Resampling.LANCZOS)
    return digest, width, height, _jpeg(rgb, 78), preview


def _prepare(images, seen):
    if not isinstance(images, list) or not 1 <= len(images) <= MAX_BATCH:
        raise ValueError("一次请选择 1 至 8 张图片")
    prepared = []
    total = 0
    for item in images:
        if not isinstance(item, dict) or set(item) - {"caption", "mime", "data"}:
            raise ValueError("请直接选择图片，不支持文件路径")
        caption = _caption(item.get("caption", ""))
        mime = item.get("mime")
        if not isinstance(mime, str) or mime not in FORMATS:
            raise ValueError("仅支持 PNG、JPEG 和 WebP 静态图片")
        data = item.get("data")
        if not isinstance(data, str) or not 0 < len(data) <= 4 * ((MAX_SOURCE_BYTES + 2) // 3):
            raise ValueError("图片为空或超过 8 MB")
        try:
            raw = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("图片数据无效，请重新选择") from exc
        total += len(raw)
        if len(raw) > MAX_SOURCE_BYTES or total > MAX_BATCH_BYTES:
            raise ValueError("图片过大，请分批选择或先缩小")
        digest, *payload = _render(raw, mime)
        if digest in seen:
            continue
        seen.add(digest)
        if len(seen) > MAX_IMAGES:
            raise ValueError("每条记录最多归档 24 张图片副本")
        prepared.append((digest, caption, *payload))
    return prepared


def _version(connection, pair, record_revision):
    # Audit IDs also invalidate old tabs after delete + restore in the same
    # minute, when updated_at and the record contents may be identical.
    event = connection.execute("""
        SELECT MAX(id) FROM audit_log WHERE
        (entity='project' AND entity_id=?) OR
        (entity IN ('record', 'record_image') AND entity_id=?)""", pair).fetchone()[0]
    stamp = json.dumps([*pair, record_revision, event])
    return hashlib.sha256(stamp.encode("ascii")).hexdigest()


def _list(connection, pair, revision, exists):
    items = []
    if exists:
        rows = connection.execute("""
            SELECT id, caption, created_at, width, height, length(preview) AS size, thumbnail
            FROM record_images WHERE project_id=? AND record_id=? ORDER BY id DESC""", pair)
        for row in rows:
            item = dict(row)
            item["thumbnail"] = base64.b64encode(item["thumbnail"]).decode("ascii")
            items.append(item)
    return {"revision": revision, "items": items}


def route(connection, method, action, body):
    import server

    if method != "POST" or action not in ("list", "add", "get", "caption", "delete"):
        raise ValueError("没有该图片操作")
    if not isinstance(body, dict):
        raise ValueError("请提供图片所属的实验记录")
    pid, rid = pair = _image_id(body.get("project_id")), _image_id(body.get("record_id"))
    record = record_drafts._record(connection, rid)
    if record["project_id"] != pid or record["record_revision"] != body.get("record_revision"):
        raise ValueError("实验记录已变化，请重新打开记录后核对")
    revision = _version(connection, pair, record["record_revision"])
    exists = "record_images" in server.table_names(connection)
    if action == "list":
        return _list(connection, pair, revision, exists)
    if revision != body.get("revision"):
        raise ValueError("图片列表已变化，请刷新图片后重试")
    if action != "get" and body.get("confirmed") is not True:
        raise ValueError("请先核对并确认图片操作")

    skipped = 0
    if action == "add":
        current = set()
        if exists:
            current = {r[0] for r in connection.execute(
                "SELECT digest FROM record_images WHERE project_id=? AND record_id=?", pair)}
        prepared = _prepare(body.get("images"), current)
        skipped = len(body["images"]) - len(prepared)
        if prepared:
            if not exists:
                _init(connection)
            stamp = server.now()
            connection.executemany("""
                INSERT INTO record_images
                (project_id,record_id,created_at,digest,caption,width,height,thumbnail,preview)
                VALUES (?,?,?,?,?,?,?,?,?)""", [(*pair, stamp, *item) for item in prepared])
            server.audit(connection, "record_image", rid, "create", None, {"count": len(prepared)})
            exists = True
    else:
        key = (*pair, _image_id(body.get("image_id")))
        where = " WHERE project_id=? AND record_id=? AND id=?"
        if not exists or not connection.execute("SELECT 1 FROM record_images" + where, key).fetchone():
            raise ValueError("找不到这条记录的图片")
        if action == "get":
            raw = connection.execute("SELECT preview FROM record_images" + where, key).fetchone()[0]
            return {"data": base64.b64encode(raw).decode("ascii")}
        if action == "caption":
            connection.execute("UPDATE record_images SET caption=?" + where, (_caption(body.get("caption")), *key))
            server.audit(connection, "record_image", rid, "update", None, {"image_id": key[2]})
        else:
            connection.execute("DELETE FROM record_images" + where, key)
            server.audit(connection, "record_image", rid, "delete", {"image_id": key[2]}, None)

    return {**_list(connection, pair, _version(connection, pair, record["record_revision"]), exists),
            "skipped": skipped}
