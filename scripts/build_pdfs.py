#!/usr/bin/env python3
"""
Deterministic A4 Portrait B&W 1-Page Resume PDF builder for 김원호 (kimwonho-poet.github.io).

Output:
  - assets/pdf/김원호_문학활동이력서_A4.pdf  (strictly 1 page A4 portrait)

Engine:
  - Google Chrome headless (--headless=new --disable-gpu --no-pdf-header-footer --print-to-pdf)
  - KoPub Batang_Pro & KoPub Dotum_Pro OTF (Medium mapped to 400/500, Bold to 700)
  - Pillow grayscale downscaling (portrait max_edge=400px, zero EXIF/XMP)
  - PyMuPDF (fitz) post-build QA + optional 150 DPI PNG export
"""

from __future__ import annotations

import argparse
import html
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import fitz  # PyMuPDF
from PIL import Image

SITE_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CATALOGUE = SITE_ROOT / "data" / "catalogue.json"
DEFAULT_CSS = SITE_ROOT / "styles" / "pdf_bw.css"
DEFAULT_PDF_DIR = SITE_ROOT / "assets" / "pdf"
RESUME_FILENAME = "김원호_문학활동이력서_A4.pdf"

CHROME_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

REQUIRED_FONTS = [
    Path("/Users/kimwonho/Library/Fonts/KoPub Batang_Pro Light.otf"),
    Path("/Users/kimwonho/Library/Fonts/KoPub Batang_Pro Medium.otf"),
    Path("/Users/kimwonho/Library/Fonts/KoPub Batang_Pro Bold.otf"),
    Path("/Users/kimwonho/Library/Fonts/KoPub Dotum_Pro Light.otf"),
    Path("/Users/kimwonho/Library/Fonts/KoPub Dotum_Pro Medium.otf"),
    Path("/Users/kimwonho/Library/Fonts/KoPub Dotum_Pro Bold.otf"),
]


def assert_fonts_exist() -> None:
    missing = [str(p) for p in REQUIRED_FONTS if not p.is_file()]
    if missing:
        raise FileNotFoundError(
            "필수 KoPub Pro 폰트 파일이 누락되었습니다:\n  - " + "\n  - ".join(missing)
        )


def prepare_monochrome_image(
    src_path: Path, dst_path: Path, max_edge: int, quality: int = 85
) -> Path:
    """Convert WebP/PNG to pure grayscale JPEG flattened onto white background (zero EXIF/XMP)."""
    with Image.open(src_path) as im:
        if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
            rgba = im.convert("RGBA")
            bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
            bg.paste(rgba, mask=rgba.split()[3])
            gray = bg.convert("L")
        else:
            gray = im.convert("L")

        w, h = gray.size
        if max(w, h) > max_edge:
            scale = max_edge / float(max(w, h))
            new_size = (max(1, int(round(w * scale))), max(1, int(round(h * scale))))
            gray = gray.resize(new_size, Image.Resampling.LANCZOS)

        dst_path.parent.mkdir(parents=True, exist_ok=True)
        gray.save(dst_path, format="JPEG", quality=quality, optimize=True)
    return dst_path


def prepare_assets(catalogue: dict, tmp_dir: Path) -> dict[str, str]:
    """Prepare downscaled monochrome JPEG URI for author portrait."""
    img_uris: dict[str, str] = {}
    assets_tmp = tmp_dir / "img"
    assets_tmp.mkdir(parents=True, exist_ok=True)

    photo_rel = catalogue.get("profile", {}).get("photo", "")
    if photo_rel:
        photo_abs = SITE_ROOT / photo_rel
        if photo_abs.is_file():
            out_p = prepare_monochrome_image(
                photo_abs, assets_tmp / "profile_bw.jpg", max_edge=400, quality=85
            )
            img_uris["__profile__"] = out_p.resolve().as_uri()

    return img_uris


def badge_for_chronology(item: dict) -> str:
    grp = item.get("group", "")
    if item.get("isHonoraryMention"):
        return '<span class="badge badge-mention">특별 언급</span>'
    if grp == "수상":
        return '<span class="badge badge-award">수상</span>'
    if grp == "발표":
        return '<span class="badge badge-pub">발표</span>'
    if grp == "발표 예정":
        return '<span class="badge badge-planned">발표 예정</span>'
    return '<span class="badge badge-etc">기타</span>'


def build_resume_html(catalogue: dict, css_text: str, img_uris: dict[str, str]) -> str:
    """Build strictly 1-page A4 Portrait B&W Resume HTML (no bio box, no research)."""
    site = catalogue["site"]
    profile = catalogue["profile"]
    chronology = catalogue["chronology"]

    awards = [c for c in chronology if c["group"] == "수상"]
    pubs = [c for c in chronology if c["group"] in ("발표 예정", "발표")]
    etcs = [c for c in chronology if c["group"] == "기타"]

    links_txt = " · ".join(
        f'{html.escape(lk["label"])}: {html.escape(lk["url"])}'
        for lk in profile.get("links", [])
    )
    portrait_html = (
        f'<img class="resume-portrait" src="{img_uris["__profile__"]}" alt="김원호 초상">'
        if "__profile__" in img_uris
        else ""
    )

    def render_award_rows() -> str:
        rows = []
        for c in awards:
            badge = badge_for_chronology(c)
            dist = c.get("distinction", "")
            title_cell = f"<strong>{html.escape(c['title'])}</strong>"
            if dist:
                title_cell += f" ({html.escape(dist)})"
            works = html.escape(c.get("worksSummary", ""))
            if c["id"] == "yoon-dongju-24":
                works = (
                    "시 「반장갑 외」 / 「한밤의 벌초」 "
                    "(「반장갑」·「한밤의 벌초」·「슬픔의 슬픔」·「간판 없는 거리」·「아무 말도 하지 않았다」) "
                    "[공지 표기 「반장갑 외」·역대수상자 표기 「한밤의 벌초」 병기, 개작 추정 금지]"
                )
            elif c.get("isHonoraryMention"):
                works += " [정식 수상 등급과 구분되는 심사위원 특별 언급]"
            rows.append(
                f"<tr>"
                f"<td>{badge}</td>"
                f"<td>{html.escape(c.get('year', ''))}</td>"
                f"<td>{title_cell}</td>"
                f"<td>{works}</td>"
                f"</tr>"
            )
        return "\n".join(rows)

    def render_pub_rows() -> str:
        rows = []
        for c in pubs:
            badge = badge_for_chronology(c)
            yr = html.escape(c.get("year") or "연도 미표기")
            rows.append(
                f"<tr>"
                f"<td>{badge}</td>"
                f"<td>{yr}</td>"
                f"<td><strong>{html.escape(c['title'])}</strong></td>"
                f"<td>{html.escape(c.get('worksSummary', ''))}</td>"
                f"</tr>"
            )
        return "\n".join(rows)

    def render_etc_rows() -> str:
        rows = []
        for c in etcs:
            badge = badge_for_chronology(c)
            yr = html.escape(c.get("year") or "—")
            note = c.get("worksSummary") or ""
            if c["id"] == "activity-5nc2b3":
                note = "연희문학창작촌 2026년 3분기(7~9월) 입주작가 선정 (기간 경과)"
            rows.append(
                f"<tr>"
                f"<td>{badge}</td>"
                f"<td>{yr}</td>"
                f"<td><strong>{html.escape(c['title'])}</strong></td>"
                f"<td>{html.escape(note)}</td>"
                f"</tr>"
            )
        return "\n".join(rows)

    return f"""<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <title>{html.escape(site['author'])} 문학활동 이력서 (A4)</title>
  <style>
{css_text}

/* 1-Page Resume Override: strictly 12mm 11.5mm 12mm 11.5mm, zero margin boxes */
@page {{
  size: A4 portrait;
  margin: 12mm 11.5mm 12mm 11.5mm;
  @top-left {{ content: none; border: none; }}
  @top-right {{ content: none; border: none; }}
  @bottom-center {{ content: none; }}
}}
@page :first {{
  size: A4 portrait;
  margin: 12mm 11.5mm 12mm 11.5mm;
  @top-left {{ content: none; border: none; }}
  @top-right {{ content: none; border: none; }}
  @bottom-center {{ content: none; }}
}}
  </style>
</head>
<body class="resume-doc">
  <header class="resume-header">
    <div>
      <h1 class="resume-name" style="border:none; margin:0 0 1.5pt 0; padding:0;">{html.escape(site['author'])} · {html.escape(site['authorHanja'])} · {html.escape(site['authorEn'])}</h1>
      <div class="resume-roles">{html.escape(site['rolesLine'])} | {html.escape(profile['affiliation'])}</div>
      <div class="resume-contact">
        {html.escape(profile['birthOrigin'])} · E-mail: {html.escape(profile['email'])} · 웹사이트: {html.escape(site['canonicalUrl'])}<br>
        {links_txt}
      </div>
    </div>
    {portrait_html}
  </header>

  <h2 class="resume-sec-title">1. 수상 및 심사위원 특별 언급 ({len(awards)}건)</h2>
  <table class="data-table wide-table resume-table">
    <colgroup>
      <col style="width: 11%;">
      <col style="width: 17%;">
      <col style="width: 28%;">
      <col style="width: 44%;">
    </colgroup>
    <thead>
      <tr><th>구분</th><th>연도</th><th>문학상 · 등급</th><th>수록·수상 작품 및 비고</th></tr>
    </thead>
    <tbody>
      {render_award_rows()}
    </tbody>
  </table>

  <h2 class="resume-sec-title">2. 지면·웹진 발표 및 발표 예정 ({len(pubs)}건)</h2>
  <table class="data-table wide-table resume-table">
    <colgroup>
      <col style="width: 11%;">
      <col style="width: 15%;">
      <col style="width: 30%;">
      <col style="width: 44%;">
    </colgroup>
    <thead>
      <tr><th>구분</th><th>시기</th><th>발표 지면 · 매체</th><th>발표 작품 · 내역</th></tr>
    </thead>
    <tbody>
      {render_pub_rows()}
    </tbody>
  </table>

  <h2 class="resume-sec-title">3. 입주작가 · 예술인 증명 · 지원사업 ({len(etcs)}건)</h2>
  <table class="data-table wide-table resume-table">
    <colgroup>
      <col style="width: 11%;">
      <col style="width: 17%;">
      <col style="width: 38%;">
      <col style="width: 34%;">
    </colgroup>
    <thead>
      <tr><th>구분</th><th>연도·기간</th><th>기관 · 사업명</th><th>세부 내역</th></tr>
    </thead>
    <tbody>
      {render_etc_rows()}
    </tbody>
  </table>

  <footer class="resume-footer-note">
    <strong>서지 표기 원칙</strong> —
    (1) 《윤동주시문학상》은 공식 결과 공지·첨부 PDF 표기 「반장갑 외」와 역대수상자 페이지 표기 「한밤의 벌초」를 모두 병기하며 둘을 개작 관계로 추정하지 않습니다.
    (2) 제31회·제32회 《동대문학상》은 정식 수상 등급과 구분되는 '심사위원 특별 언급'으로 명기합니다.
    (3) 연보 상세 및 심사평·수상소감·인터뷰 기록은 <strong>{html.escape(site['canonicalUrl'])}</strong> 에서 열람할 수 있습니다.
  </footer>
</body>
</html>
"""


def run_chrome_pdf(html_path: Path, pdf_path: Path) -> None:
    if not Path(CHROME_BIN).is_file():
        raise FileNotFoundError(f"Google Chrome 바이너리를 찾을 수 없습니다: {CHROME_BIN}")

    pdf_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        CHROME_BIN,
        "--headless=new",
        "--disable-gpu",
        "--no-pdf-header-footer",
        f"--print-to-pdf={pdf_path}",
        html_path.resolve().as_uri(),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not pdf_path.is_file() or pdf_path.stat().st_size == 0:
        raise RuntimeError(
            f"Chrome PDF 생성 실패 (code={res.returncode}):\nSTDOUT: {res.stdout}\nSTDERR: {res.stderr}"
        )


def verify_pdf(
    pdf_path: Path,
    *,
    exact_pages: int | None = None,
    min_pages: int = 1,
    max_bytes: int | None = None,
    render_qa_dir: Path | None = None,
) -> dict:
    size_bytes = pdf_path.stat().st_size
    if max_bytes is not None and size_bytes > max_bytes:
        raise RuntimeError(
            f"{pdf_path.name} 용량 초과: {size_bytes / (1024*1024):.2f} MB > {max_bytes / (1024*1024):.2f} MB"
        )

    doc = fitz.open(str(pdf_path))
    page_count = len(doc)
    if exact_pages is not None and page_count != exact_pages:
        raise RuntimeError(f"{pdf_path.name}: 기대 페이지 {exact_pages}쪽, 실제 {page_count}쪽")
    if page_count < min_pages:
        raise RuntimeError(f"{pdf_path.name}: 최소 {min_pages}쪽 필요, 실제 {page_count}쪽")

    empty_pages = []
    replacement_pages = []
    bad_dims = []
    non_gray = []
    total_spans = 0
    pure_black_spans = 0
    font_families = set()

    for idx, page in enumerate(doc, 1):
        rect = page.rect
        if abs(rect.width - 595.28) >= 2.0 or abs(rect.height - 841.89) >= 2.0:
            bad_dims.append((idx, round(rect.width, 2), round(rect.height, 2)))
        txt = page.get_text("text")
        if not txt.strip() and len(page.get_images()) == 0:
            empty_pages.append(idx)
        if "\ufffd" in txt:
            replacement_pages.append(idx)

        for f in page.get_fonts(full=True):
            xref = f[0]
            if f[3]:
                font_families.add(f[3])
            obj_str = doc.xref_object(xref)
            m_desc = re.search(r"/FontDescriptor\s+(\d+)\s+0\s+R", obj_str)
            if m_desc:
                desc_str = doc.xref_object(int(m_desc.group(1)))
                m_fam = re.search(r"/FontFamily\s*\(([^)]+)\)", desc_str)
                if m_fam:
                    font_families.add(m_fam.group(1))

        d = page.get_text("dict")
        for block in d.get("blocks", []):
            for line in block.get("lines", []):
                for span in line.get("spans", []):
                    if not span.get("text", "").strip():
                        continue
                    total_spans += 1
                    c = int(span.get("color", 0))
                    r, g, b = (c >> 16) & 255, (c >> 8) & 255, c & 255
                    if r != g or g != b:
                        if len(non_gray) < 10:
                            non_gray.append((idx, hex(c), span["text"][:24]))
                    if c == 0:
                        pure_black_spans += 1

    if bad_dims:
        raise RuntimeError(f"{pdf_path.name} A4 세로 규격 위반 페이지: {bad_dims}")
    if empty_pages:
        raise RuntimeError(f"{pdf_path.name} 빈 페이지 감지: {empty_pages}")
    if replacement_pages:
        raise RuntimeError(f"{pdf_path.name} 글자 깨짐(\\ufffd) 감지: {replacement_pages}")
    if non_gray:
        raise RuntimeError(f"{pdf_path.name} 유채색 텍스트 감지: {non_gray}")

    if render_qa_dir is not None:
        render_qa_dir.mkdir(parents=True, exist_ok=True)
        zoom = 150 / 72.0
        mat = fitz.Matrix(zoom, zoom)
        for idx, page in enumerate(doc, 1):
            pix = page.get_pixmap(matrix=mat, alpha=False)
            pix.save(str(render_qa_dir / f"page_{idx:03d}.png"))

    doc.close()
    black_ratio = (pure_black_spans / total_spans * 100.0) if total_spans else 0.0
    return {
        "page_count": page_count,
        "size_bytes": size_bytes,
        "font_families": sorted(font_families),
        "total_spans": total_spans,
        "pure_black_spans": pure_black_spans,
        "pure_black_pct": round(black_ratio, 2),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Build strictly 1-page A4 Portrait B&W Resume PDF")
    parser.add_argument("--catalogue", type=Path, default=DEFAULT_CATALOGUE)
    parser.add_argument("--css", type=Path, default=DEFAULT_CSS)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_PDF_DIR)
    parser.add_argument(
        "--render-qa",
        type=Path,
        default=None,
        help="Optional directory outside repo to export 150 DPI QA PNG",
    )
    args = parser.parse_args()

    assert_fonts_exist()
    if not args.catalogue.is_file():
        raise FileNotFoundError(f"catalogue.json이 없습니다: {args.catalogue}")
    if not args.css.is_file():
        raise FileNotFoundError(f"CSS 파일이 없습니다: {args.css}")

    catalogue = json.loads(args.catalogue.read_text(encoding="utf-8"))
    css_text = args.css.read_text(encoding="utf-8")

    resume_pdf = args.out_dir / RESUME_FILENAME

    with tempfile.TemporaryDirectory(prefix="kimwonho_pdf_") as tmp:
        tmp_dir = Path(tmp)
        img_uris = prepare_assets(catalogue, tmp_dir)

        resume_html = build_resume_html(catalogue, css_text, img_uris)
        resume_html_path = tmp_dir / "resume.html"
        resume_html_path.write_text(resume_html, encoding="utf-8")
        run_chrome_pdf(resume_html_path, resume_pdf)

    qa_resume_dir = (args.render_qa / "resume") if args.render_qa else None
    r_info = verify_pdf(resume_pdf, exact_pages=1, render_qa_dir=qa_resume_dir)

    print(
        f"[RESUME OK] {resume_pdf} | {r_info['page_count']}p | "
        f"{r_info['size_bytes'] / 1024:.1f} KB | "
        f"black={r_info['pure_black_spans']}/{r_info['total_spans']} ({r_info['pure_black_pct']}%) | "
        f"fonts={r_info['font_families']}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
