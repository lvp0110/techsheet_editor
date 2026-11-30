"""Build docs/ — a static copy of the ready interactives for GitHub Pages."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
OUT = ROOT / "output"
DEST = ROOT / "docs"


def github_repo() -> dict:
    owner, repo = "lvp0110", "techsheet_editor"
    try:
        url = subprocess.check_output(
            ["git", "remote", "get-url", "origin"],
            cwd=ROOT,
            text=True,
            stderr=subprocess.DEVNULL,
        ).strip()
    except (subprocess.CalledProcessError, FileNotFoundError):
        url = ""
    match = re.search(r"github\.com[:/]([^/]+)/([^/.]+)", url)
    if match:
        owner, repo = match.group(1), match.group(2)
    return {"owner": owner, "repo": repo, "branch": "main"}


def _asset_version(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:10]


def main() -> None:
    if DEST.exists():
        shutil.rmtree(DEST)
    assets = DEST / "assets"
    assets.mkdir(parents=True)
    shutil.copy2(WEB / "app.css", assets / "app.css")
    shutil.copy2(WEB / "app.js", assets / "app.js")
    shutil.copy2(WEB / "qrcode.js", assets / "qrcode.js")
    canvas = WEB / "html2canvas.min.js"
    if canvas.is_file():
        shutil.copy2(canvas, assets / "html2canvas.min.js")
    for name in ("nav-brand.png", "logo.png"):
        asset = WEB / "template" / name
        if asset.is_file():
            shutil.copy2(asset, assets / name)
    html = (WEB / "index.html").read_text(encoding="utf-8")
    html = html.replace("<title>Интерактив из PDF</title>", "<title>Технические листы</title>")
    html = html.replace('href="/assets/app.css"', 'href="assets/app.css"')
    html = html.replace('src="/assets/app.js"', 'src="assets/app.js"')
    html = html.replace(
        '<script src="assets/app.js"></script>',
        '<script src="assets/qrcode.js"></script>\n  <script src="assets/app.js"></script>',
    )
    html = html.replace('href="assets/app.css"', 'href="assets/app.css?v=' + _asset_version(assets / "app.css") + '"')
    html = html.replace('src="assets/qrcode.js"', 'src="assets/qrcode.js?v=' + _asset_version(assets / "qrcode.js") + '"')
    html = html.replace('src="assets/app.js"', 'src="assets/app.js?v=' + _asset_version(assets / "app.js") + '"')
    repo = json.dumps(github_repo(), ensure_ascii=False)
    html = html.replace(
        "<body>",
        "<body>\n  <script>window.SITE_STATIC = true; window.SITE_REPO = " + repo + ";</script>",
        1,
    )
    (DEST / "index.html").write_text(html, encoding="utf-8")
    (DEST / ".nojekyll").write_text("", encoding="utf-8")

    documents = []
    if OUT.exists():
        for meta_path in sorted(OUT.glob("*/meta.json")):
            folder = meta_path.parent
            if not (folder / "document.json").is_file():
                continue
            try:
                documents.append(json.loads(meta_path.read_text(encoding="utf-8")))
            except json.JSONDecodeError:
                continue
            shutil.copytree(
                folder,
                DEST / "data" / folder.name,
                ignore=shutil.ignore_patterns("export.pdf"),
            )
    documents.sort(key=lambda item: item.get("created") or "", reverse=True)
    (DEST / "library.json").write_text(
        json.dumps({"documents": documents, "files": []}, ensure_ascii=False),
        encoding="utf-8",
    )
    print(f"site {DEST} ({len(documents)} documents)")


if __name__ == "__main__":
    main()
