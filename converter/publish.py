"""Build a PDF from screenshots of the rendered sheet."""

from __future__ import annotations

from pathlib import Path

import pymupdf


def build_sheet_pdf(shots: list, dest: Path) -> None:
    """Each shot is the rendered sheet: png bytes plus page size in points."""
    dest = Path(dest)
    pdf = pymupdf.open()
    for shot in shots:
        width = float(shot["width"])
        height = float(shot["height"])
        sheet = pdf.new_page(width=width, height=height)
        pixmap = pymupdf.Pixmap(shot["png"])
        if pixmap.alpha:
            pixmap = pymupdf.Pixmap(pymupdf.csRGB, pixmap)
        jpeg = pixmap.tobytes("jpeg", jpg_quality=95)
        sheet.insert_image(sheet.rect, stream=jpeg, keep_proportion=False)
        for image in sheet.get_images():
            pdf.xref_set_key(image[0], "Interpolate", "false")
        css_w = float(shot.get("cssWidth") or width)
        css_h = float(shot.get("cssHeight") or height)
        if css_w <= 0 or css_h <= 0:
            continue
        scale_x = width / css_w
        scale_y = height / css_h
        for link in shot.get("links") or []:
            href = str(link.get("href") or "").strip()
            lowered = href.lower()
            if not lowered.startswith(("http://", "https://", "mailto:", "tel:")):
                continue
            if lowered in {"mailto:", "tel:"}:
                continue
            try:
                x = float(link["x"]) * scale_x
                y = float(link["y"]) * scale_y
                w = float(link["w"]) * scale_x
                h = float(link["h"]) * scale_y
            except (KeyError, TypeError, ValueError):
                continue
            if w < 0.5 or h < 0.5:
                continue
            rect = pymupdf.Rect(x, y, x + w, y + h)
            sheet.insert_link({"kind": pymupdf.LINK_URI, "from": rect, "uri": href})
    if pdf.page_count == 0:
        pdf.new_page()
    pdf.save(dest)
    pdf.close()
