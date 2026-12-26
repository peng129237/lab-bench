"""Build a self-contained static LabBench site and its reproducible release archive."""
from __future__ import annotations

import argparse
import base64
import hashlib
from html.parser import HTMLParser
import io
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import zipfile

from release_update import VERSION

ROOT = Path(__file__).resolve().parent
MOBILE = (
    "index.html", "manifest.webmanifest", "icon-192.png", "icon-512.png",
    "apple-touch-icon.png", "icon-maskable.png", "mobile.css", "transfer.css", "math_tools.css",
    "vendor/qrcode.js", "vendor/jsQR.js", "vendor/qrcode-LICENSE.txt", "vendor/jsQR-LICENSE.txt",
    "transfer.js", "math_tools.js", "vault.js", "mobile.js", "sw.js",
)
SHARED = ("icons.js", "record_tools.js")
PUBLIC = frozenset((*MOBILE, *SHARED, ".nojekyll"))


class _Resources(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = set()

    def handle_starttag(self, tag, attrs):
        for key, value in attrs:
            if key in ("src", "href"):
                self.urls.add(value)


def _read(root: Path, name: str) -> bytes:
    path = root / name
    if path.resolve(strict=True) != path or path.is_symlink() or not path.is_file():
        raise ValueError(f"Expected a regular local file: {path}")
    return path.read_bytes()


def site_files(static: Path) -> dict[str, bytes]:
    """Copy only named assets. Do not traverse data, desktop resources or user files."""
    static = static.resolve(strict=True)
    files = {".nojekyll": b""}
    for name in (*MOBILE, *SHARED):
        data = _read(static, ("js/" if name in SHARED else "mobile/") + name)
        if not name.endswith(".png"):
            # Match text checked out on Unix/GitHub even when built on Windows.
            text = data.decode("utf-8").replace("\r\n", "\n")
            if name in ("index.html", "sw.js"):
                for shared in SHARED:
                    text = text.replace("../js/" + shared, "./" + shared)
            data = text.encode("utf-8")
        files[name] = data

    worker = files.pop("sw.js").decode("utf-8")
    manifest = json.loads(files["manifest.webmanifest"])
    resources = _Resources()
    resources.feed(files["index.html"].decode("utf-8"))
    resources.close()
    expected = {"./" + name for name in files if name != ".nojekyll"}
    match = re.search(r"const SHELL = (\[.*?\]);", worker, re.S)
    shell = json.loads(match[1]) if match else []
    required = {name for name in expected if name.endswith((".js", ".css", ".webmanifest"))}
    urls = resources.urls | {item["src"] for item in manifest["icons"]}
    if (set(shell) != expected or len(shell) != len(expected) or
            not required <= resources.urls or not urls <= expected or
            any(manifest[key] != "./" for key in ("scope", "start_url", "id"))):
        raise ValueError("Mobile shell, HTML, manifest and release allowlist must agree")
    if (f'const RELEASE = "{VERSION}";' not in worker or
            worker.count('const REVISION = "source";') != 1 or
            worker.count("const INTEGRITY = null;") != 1):
        raise ValueError("Check the version and build markers in static/mobile/sw.js")

    integrity = {url: "sha256-" + base64.b64encode(hashlib.sha256(files[url[2:]]).digest()).decode("ascii")
                 for url in sorted(expected)}
    worker = worker.replace("const INTEGRITY = null;", f"const INTEGRITY = {json.dumps(integrity)};")
    revision = hashlib.sha256(worker.encode("utf-8")).hexdigest()[:20]
    files["sw.js"] = worker.replace('const REVISION = "source";',
                                    f'const REVISION = "{revision}";').encode("utf-8")
    return files


def archive(files: dict[str, bytes]) -> bytes:
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as bundle:
        for name in sorted(files):
            info = zipfile.ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            bundle.writestr(info, files[name], compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    return stream.getvalue()


def _check_previous(site: Path, bundle: Path) -> None:
    # Never replace an unrelated directory, an edited release, or a checkout with .git.
    message = "Output is not an unmodified LabBench release. Choose a fresh --out directory."
    for path in (site, bundle):
        if path.is_symlink() or path.resolve() != path:
            raise ValueError(message)
    if not site.exists() and not bundle.exists():
        return
    if not site.is_dir() or not bundle.is_file():
        raise ValueError(message)
    vendor = site / "vendor"
    if (not vendor.is_dir() or vendor.resolve() != vendor or
            {p.name for p in site.iterdir()} != {name.split("/")[0] for name in PUBLIC} or
            {"vendor/" + p.name for p in vendor.iterdir()} != {n for n in PUBLIC if n.startswith("vendor/")}):
        raise ValueError(message)
    previous = {name: _read(site, name) for name in PUBLIC}
    if bundle.read_bytes() != archive(previous):
        raise ValueError(message)


def build(out: Path, static: Path = ROOT / "static") -> tuple[Path, Path]:
    files = site_files(static)
    target = out.resolve()
    if target.is_relative_to(static.resolve()) or target == Path(target.anchor):
        raise ValueError("Choose a package directory outside the application source")
    target.mkdir(parents=True, exist_ok=True)
    site, bundle = target / "mobile-site", target / "LabBench-Mobile.zip"
    _check_previous(site, bundle)
    with TemporaryDirectory(prefix=".lb-build-", dir=target) as stage:
        work = Path(stage).resolve(strict=True)
        new = work / site.name
        (new / "vendor").mkdir(parents=True)
        for name, content in files.items():
            (new / name).write_bytes(content)
        (work / bundle.name).write_bytes(archive(files))
        changes = []
        try:
            for output in (site, bundle):
                if output.exists():
                    old = work / ("previous-" + output.name)
                    output.rename(old)
                    changes.append((old, output))
                (work / output.name).rename(output)
                changes.append((output, work / output.name))
        except OSError:
            for src, dest in reversed(changes):
                src.rename(dest)
            raise
    return site, bundle


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "dist", help="Parent of mobile-site/ and LabBench-Mobile.zip")
    site, bundle = build(parser.parse_args().out)
    print(f"LabBench Mobile {VERSION} · {len(PUBLIC)} files\n{site}\n{bundle}")
    print("SHA256", hashlib.sha256(bundle.read_bytes()).hexdigest())
