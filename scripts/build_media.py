#!/usr/bin/env python3
"""
M2 Media & Plate Pipeline (`scripts/build_media.py`).
- Archives all 35 cover images (29 external URLs + 6 base64 URIs) from
  `backup/v1-before-catalogue-renewal:index.html` as local WebP under `assets/plates/covers/`.
- Extracts clean, un-occluded print plates from hydrated `title_sources/`,
  `evidence/portfolio-*.png` (exact per-panel interior crops, zero slide bg/bird),
  `awards_sources/pearl.pdf` pp. 9-10 + `pearl-page-03.png`, and `첫시집원고.hwpx` BinData.
- Generates `assets/profile-bw.webp`, `assets/og-catalogue.png`,
  `assets/apple-touch-icon.png`, and root `apple-touch-icon.png`.
- Strips ALL EXIF/XMP/IPTC metadata from every output file.
"""

import base64
import html as html_mod
import io
import json
import os
import re
import stat
import subprocess
import sys
import urllib.parse
import zipfile
from pathlib import Path

import fitz  # PyMuPDF
from PIL import Image, ImageDraw, ImageEnhance, ImageFont, ImageOps

REPO_ROOT = Path(__file__).resolve().parent.parent
COVERS_DIR = REPO_ROOT / "assets" / "plates" / "covers"
PRINTS_DIR = REPO_ROOT / "assets" / "plates" / "prints"

TITLE_SOURCES = Path("/Users/kimwonho/Documents/Codex/2026-10-28/https-kimwonho-poet-github-io-about/work/title_sources")
AWARDS_SOURCES = Path("/Users/kimwonho/Documents/Codex/2026-10-28/https-kimwonho-poet-github-io-about/work/awards_sources")
EVIDENCE_DIR = Path("/Users/kimwonho/Documents/Codex/2026-09-22/portfolio-originals/evidence")
HWPX_PATH = Path("/Users/kimwonho/Desktop/첫시집원고.hwpx")
FONT_DIR = Path("/Users/kimwonho/Library/Fonts")

UF_DATALESS = 0x40000000


def is_dataless(path: Path) -> bool:
    if not path.exists():
        return True
    st = os.lstat(path)
    return bool(getattr(st, "st_flags", 0) & UF_DATALESS)


def clean_save_webp(im: Image.Image, dest: Path, max_edge: int, quality: int = 85) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    im = ImageOps.exif_transpose(im)
    if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
        bg = Image.new("RGB", im.size, (255, 255, 255))
        rgba = im.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[3])
        im = bg
    elif im.mode != "RGB":
        im = im.convert("RGB")
    w, h = im.size
    if max(w, h) > max_edge:
        scale = max_edge / float(max(w, h))
        im = im.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)
    # Save fresh Image without any info/exif/icc_profile
    clean = Image.frombytes(im.mode, im.size, im.tobytes())
    clean.save(dest, format="WEBP", quality=quality, method=6)


def clean_save_png(im: Image.Image, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if im.mode != "RGB":
        im = im.convert("RGB")
    clean = Image.frombytes(im.mode, im.size, im.tobytes())
    clean.save(dest, format="PNG", optimize=True)


def extract_v1_about() -> dict:
    v1_html = subprocess.check_output(
        ["git", "-C", str(REPO_ROOT), "show", "backup/v1-before-catalogue-renewal:index.html"],
        text=True,
    )
    m = re.search(r"const ABOUT = (\{[\s\S]*?\n\});", v1_html)
    if not m:
        raise RuntimeError("Could not locate const ABOUT in backup/v1-before-catalogue-renewal:index.html")
    # Parse JS object literal via Node to ensure exact fidelity
    js_src = m.group(1)
    json_str = subprocess.check_output(
        ["node", "-e", "const fs=require('fs');const d=fs.readFileSync(0,'utf8');process.stdout.write(JSON.stringify(eval('('+d+')')));"],
        input=js_src,
        text=True,
    )
    return json.loads(json_str)


def download_bytes(url: str) -> bytes:
    res = subprocess.run(
        [
            "curl",
            "-fsSL",
            "--max-time",
            "15",
            "-A",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            url,
        ],
        capture_output=True,
    )
    if res.returncode != 0 or not res.stdout:
        raise RuntimeError(f"curl failed ({res.returncode}) for {url}: {res.stderr.decode('utf-8', 'ignore')}")
    return res.stdout


def archive_covers(about: dict, force: bool = False) -> int:
    COVERS_DIR.mkdir(parents=True, exist_ok=True)
    count = 0
    for grp in about["groups"]:
        for item in grp["items"]:
            cid = item["id"]
            src = item.get("img", "")
            dest = COVERS_DIR / f"{cid}.webp"
            if dest.exists() and not force:
                count += 1
                continue
            if src.startswith("data:image/"):
                _, b64 = src.split(",", 1)
                raw = base64.b64decode(b64)
            elif src.startswith("http"):
                try:
                    raw = download_bytes(src)
                except RuntimeError:
                    page_url = item.get("url", "")
                    if not page_url:
                        raise
                    encoded_url = urllib.parse.quote(page_url, safe=":/?&=%")
                    page_html = download_bytes(encoded_url).decode("utf-8", "ignore")
                    og = re.search(r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']', page_html, re.I)
                    if not og:
                        raise
                    raw = download_bytes(html_mod.unescape(og.group(1)))
            else:
                raise RuntimeError(f"Unexpected cover img for {cid}: {src[:60]}")
            im = Image.open(io.BytesIO(raw))
            clean_save_webp(im, dest, max_edge=900, quality=85)
            count += 1
            print(f"  [cover] {cid}.webp ({Image.open(dest).size})")
    return count


def build_print_plates() -> int:
    PRINTS_DIR.mkdir(parents=True, exist_ok=True)
    plates_built = 0

    # 1. Hydrated clean full-frame originals from title_sources/ (excluding img-*-0 & img-2-1)
    direct_sources = [
        ("fig-siwasanmun-1000books-page.webp", TITLE_SOURCES / "img-2-2.jpg"),
        ("fig-siwasanmun-64rooms-page.webp", TITLE_SOURCES / "img-2-3.jpg"),
        ("fig-siwasanmun-toc.webp", TITLE_SOURCES / "img-2-4.jpg"),
        ("fig-modak-p1.webp", TITLE_SOURCES / "img-3-2.jpg"),
        ("fig-modak-p4.webp", TITLE_SOURCES / "img-3-5.jpg"),
        ("fig-modak-p5.webp", TITLE_SOURCES / "img-3-6.jpg"),
        ("fig-salim-jatoe.webp", TITLE_SOURCES / "img-4-2.jpg"),
        ("fig-salim-dwitjari.webp", TITLE_SOURCES / "img-4-3.jpg"),
        ("fig-salim-youtube.webp", TITLE_SOURCES / "img-4-4.jpg"),
        ("fig-hyundaisihak-poem.webp", TITLE_SOURCES / "img-5-2.jpg"),
        ("fig-hyundaisihak-critique.webp", TITLE_SOURCES / "img-5-3.jpg"),
        ("fig-jaum-sokkeoteun.webp", TITLE_SOURCES / "img-7-2.jpg"),
        ("fig-jaum-toc.webp", TITLE_SOURCES / "img-7-4.jpg"),
        ("fig-ps-toc.webp", TITLE_SOURCES / "img-10-2.jpg"),
        ("fig-sisanmaek-toc.webp", TITLE_SOURCES / "img-15-2-small.jpg"),
        ("fig-sisanmaek-biggersplash.webp", TITLE_SOURCES / "img-15-3-small.jpg"),
    ]
    for out_name, src_path in direct_sources:
        if is_dataless(src_path):
            raise RuntimeError(f"Expected hydrated source missing/dataless: {src_path}")
        with Image.open(src_path) as im:
            clean_save_webp(im, PRINTS_DIR / out_name, max_edge=1600, quality=88)
        plates_built += 1
        print(f"  [print:direct] {out_name}")

    # 2. Architectural drawings from 첫시집원고.hwpx BinData
    with zipfile.ZipFile(HWPX_PATH) as z:
        for out_name, member in [
            ("fig-siwa-1000books.webp", "BinData/image1.png"),
            ("fig-siwa-64rooms.webp", "BinData/image2.png"),
        ]:
            raw = z.read(member)
            with Image.open(io.BytesIO(raw)) as im:
                clean_save_webp(im, PRINTS_DIR / out_name, max_edge=1200, quality=90)
            plates_built += 1
            print(f"  [print:hwpx] {out_name}")

    # 3. Pearl Buck Literary Award: locally hydrated pearl.pdf pp. 9-10 + pearl-page-03.png
    pearl_pdf = AWARDS_SOURCES / "pearl.pdf"
    if is_dataless(pearl_pdf):
        raise RuntimeError(f"pearl.pdf is dataless: {pearl_pdf}")
    with fitz.open(pearl_pdf) as doc:
        for pno, out_name in [(8, "fig-pearl-p09.webp"), (9, "fig-pearl-p10.webp")]:
            pix = doc[pno].get_pixmap(dpi=180)
            im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            clean_save_webp(im, PRINTS_DIR / out_name, max_edge=1600, quality=88)
            plates_built += 1
            print(f"  [print:pdf] {out_name}")

    pearl_p03 = AWARDS_SOURCES / "pearl-page-03.png"
    if not is_dataless(pearl_p03):
        with Image.open(pearl_p03) as im:
            clean_save_webp(im, PRINTS_DIR / "fig-pearl-p03.webp", max_edge=1600, quality=88)
        plates_built += 1
        print("  [print:award] fig-pearl-p03.webp")

    # 4. Exact non-overlapping / interior panel crops from evidence/portfolio-*.png
    #    Every rect is strictly inside the panel's black border (x0, y0, x1, y1),
    #    excluding white slide canvas, horizontal slide rule, blue bird, and panel overlaps.
    panel_crops = [
        # 다층 2025 봄 (portfolio-07.png)
        ("fig-dacheung-chuseureum.webp", "portfolio-07.png", (195, 227, 738, 633)),
        ("fig-dacheung-rollfilm.webp", "portfolio-07.png", (1061, 275, 1604, 681)),
        ("fig-dacheung-haegeoreum.webp", "portfolio-07.png", (550, 686, 1105, 963)),
        # 모닥 (portfolio-11.png) - un-occluded p.6 footnotes panel
        ("fig-modak-p6.webp", "portfolio-11.png", (1357, 511, 1726, 974)),
        # 자음과모음 2024 겨울 (portfolio-17.png)
        ("fig-jaum-jellyfish.webp", "portfolio-17.png", (763, 246, 1488, 801)),
        # P.S 시와 징후 2023 겨울 (portfolio-19.png) - shape-titled poem
        ("fig-ps-shape-poem.webp", "portfolio-19.png", (817, 512, 1428, 964)),
        # 황해문화 2023 겨울 (portfolio-21.png) - un-occluded middle panel 바깥에서
        ("fig-hwanghae-bakkat.webp", "portfolio-21.png", (543, 373, 1164, 863)),
        # 파란 2023 가을 (portfolio-23.png) - clean poem left portion + clean bio panel
        ("fig-paran-rain-rumor.webp", "portfolio-23.png", (384, 274, 806, 888)),
        ("fig-paran-bio.webp", "portfolio-23.png", (814, 299, 1515, 826)),
        # 공정한시인의사회 2023 4월 (portfolio-27.png) - poem + profile panels
        ("fig-gongsisa-poem.webp", "portfolio-27.png", (456, 265, 898, 880)),
        ("fig-gongsisa-profile.webp", "portfolio-27.png", (906, 324, 1519, 818)),
        # 가글 2호 (portfolio-29.png) - un-occluded right poem panel
        ("fig-gagul-dog.webp", "portfolio-29.png", (1049, 258, 1527, 897)),
        # 무트로 VOL.3 (portfolio-31.png) - left square poem clean crop + right colophon
        ("fig-mutro-square.webp", "portfolio-31.png", (460, 271, 898, 885)),
        ("fig-mutro-colophon.webp", "portfolio-31.png", (905, 328, 1363, 941)),
        # 주머니시 5th (portfolio-33.png) - lineup + clean TOC column
        ("fig-jumeonisi-lineup.webp", "portfolio-33.png", (527, 315, 894, 886)),
        ("fig-jumeonisi-toc.webp", "portfolio-33.png", (901, 257, 1273, 871)),
        # 같이 가는 기분 2022 봄 (portfolio-35.png) - un-occluded left poem panel
        ("fig-kachi-poem.webp", "portfolio-35.png", (227, 261, 894, 861)),
    ]
    for out_name, slide_name, box in panel_crops:
        slide_path = EVIDENCE_DIR / slide_name
        with Image.open(slide_path) as im:
            cropped = im.crop(box)
            clean_save_webp(cropped, PRINTS_DIR / out_name, max_edge=1600, quality=88)
        plates_built += 1
        print(f"  [print:crop] {out_name} <- {slide_name} {box}")

    return plates_built


def build_profile_bw() -> None:
    raw = subprocess.check_output(
        ["git", "-C", str(REPO_ROOT), "show", "backup/v1-before-catalogue-renewal:profile.jpg"]
    )
    im = Image.open(io.BytesIO(raw))
    im = ImageOps.exif_transpose(im).convert("L")
    im = ImageEnhance.Contrast(im).enhance(1.12)
    clean_save_webp(im, REPO_ROOT / "assets" / "profile-bw.webp", max_edge=900, quality=88)
    print("  [asset] assets/profile-bw.webp")


def find_font(candidates: list[str], size: int) -> ImageFont.FreeTypeFont:
    for name in candidates:
        p = FONT_DIR / name
        if p.exists():
            return ImageFont.truetype(str(p), size=size)
    return ImageFont.load_default()


def build_apple_touch_icon() -> None:
    size = 180
    im = Image.new("RGB", (size, size), (24, 24, 24))
    draw = ImageDraw.Draw(im)
    # 3-band dark monochrome layout (50% : 25% : 25%)
    draw.rectangle([0, 0, 90, size], fill=(24, 24, 24))
    draw.rectangle([90, 0, 135, size], fill=(30, 30, 30))
    draw.rectangle([135, 0, size, size], fill=(36, 36, 36))
    draw.line([(90, 0), (90, size)], fill=(54, 54, 54), width=1)
    draw.line([(135, 0), (135, size)], fill=(54, 54, 54), width=1)

    font_big = find_font(["KoPub Dotum_Pro Bold.otf", "KoPub Dotum Bold.ttf"], 54)
    font_sub = find_font(["KoPub Dotum_Pro Medium.otf", "KoPub Dotum Medium.ttf"], 15)

    draw.text((22, 46), "김", font=font_big, fill=(255, 255, 255))
    draw.text((22, 118), "KWH", font=font_sub, fill=(184, 184, 184))

    for out in [REPO_ROOT / "assets" / "apple-touch-icon.png", REPO_ROOT / "apple-touch-icon.png"]:
        clean_save_png(im, out)
        print(f"  [asset] {out.relative_to(REPO_ROOT)}")


def build_og_image() -> None:
    W, H = 1200, 630
    im = Image.new("RGB", (W, H), (24, 24, 24))
    draw = ImageDraw.Draw(im)

    # 3-band dark charcoal background: 50% (600px) / 25% (300px) / 25% (300px)
    draw.rectangle([0, 0, 600, H], fill=(24, 24, 24))
    draw.rectangle([600, 0, 900, H], fill=(29, 29, 29))
    draw.rectangle([900, 0, W, H], fill=(34, 34, 34))

    # Subtle monochrome print-plate strip in right bands
    strip_files = [
        ("fig-siwa-1000books.webp", (630, 120, 870, 360)),
        ("fig-dacheung-chuseureum.webp", (630, 390, 870, 560)),
        ("fig-siwa-64rooms.webp", (930, 140, 1170, 310)),
        ("fig-jaum-sokkeoteun.webp", (930, 340, 1170, 560)),
    ]
    for fname, (x0, y0, x1, y1) in strip_files:
        p = PRINTS_DIR / fname
        if not p.exists():
            continue
        with Image.open(p) as p_im:
            gray = ImageOps.grayscale(p_im).convert("RGB")
            gray = ImageEnhance.Brightness(gray).enhance(0.45)
            gray = ImageEnhance.Contrast(gray).enhance(1.15)
            tw, th = x1 - x0, y1 - y0
            fitted = ImageOps.fit(gray, (tw, th), method=Image.Resampling.LANCZOS)
            # Blend at low opacity onto charcoal band
            base_crop = im.crop((x0, y0, x1, y1))
            blended = Image.blend(base_crop, fitted, 0.28)
            im.paste(blended, (x0, y0))

    draw = ImageDraw.Draw(im)
    draw.line([(600, 0), (600, H)], fill=(56, 56, 56), width=1)
    draw.line([(900, 0), (900, H)], fill=(56, 56, 56), width=1)
    draw.line([(0, 74), (W, 74)], fill=(56, 56, 56), width=1)

    font_nav = find_font(["KoPub Dotum_Pro Medium.otf"], 16)
    font_h1 = find_font(["KoPub Dotum_Pro Bold.otf"], 56)
    font_hanja = find_font(["KoPub Batang_Pro Medium.otf"], 34)
    font_role = find_font(["KoPub Dotum_Pro Medium.otf"], 24)
    font_en = find_font(["KoPub Dotum_Pro Medium.otf"], 18)

    # Top bar hint (6 nav labels across 50:25:25)
    for label, x in [("표지", 32), ("소개·연보", 210), ("목차", 418), ("연구", 630), ("도판", 776), ("색인", 930)]:
        draw.text((x, 26), label, font=font_nav, fill=(210, 210, 210))

    # Left 50% lockup
    draw.text((54, 198), "김원호", font=font_h1, fill=(255, 255, 255))
    draw.text((240, 214), "|  金元晧", font=font_hanja, fill=(205, 205, 205))
    draw.text((56, 286), "시 · 산문 · 현대시 연구", font=font_role, fill=(235, 235, 235))
    draw.text((56, 336), "KIM WONHO  —  LITERARY CATALOGUE", font=font_en, fill=(165, 165, 165))
    draw.text((56, 548), "https://kimwonho-poet.github.io/", font=font_en, fill=(140, 140, 140))

    clean_save_png(im, REPO_ROOT / "assets" / "og-catalogue.png")
    print("  [asset] assets/og-catalogue.png")


def main() -> None:
    force = "--force" in sys.argv
    about = extract_v1_about()
    print("1. Archiving 35 cover images...")
    c_cnt = archive_covers(about, force=force)
    print(f"   Covers ready: {c_cnt}")

    print("2. Building print plates...")
    p_cnt = build_print_plates()
    print(f"   Print plates built: {p_cnt}")

    print("3. Building monochrome portrait, favicon, and OG image...")
    build_profile_bw()
    build_apple_touch_icon()
    build_og_image()
    print("Done.")


if __name__ == "__main__":
    main()
