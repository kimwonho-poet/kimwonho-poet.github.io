#!/usr/bin/env python3
"""
Deterministic A4 Portrait B&W PDF builder for 김원호 문학 도록 (kimwonho-poet.github.io).

Outputs:
  1. assets/pdf/김원호_문학활동이력서_A4.pdf  (strictly 1 page A4 portrait)
  2. assets/pdf/김원호_문학활동자료집_A4.pdf  (multi-page compendium <= 15MB)

Engine:
  - Google Chrome headless (--headless=new --disable-gpu --no-pdf-header-footer --print-to-pdf)
  - KoPub Batang_Pro & KoPub Dotum_Pro OTF (Medium mapped to 400/500, Bold to 700)
  - Pillow grayscale downscaling (max_edge=1000px for print plates, 400px for covers)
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
from datetime import datetime
from pathlib import Path

import fitz  # PyMuPDF
from PIL import Image

SITE_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CATALOGUE = SITE_ROOT / "data" / "catalogue.json"
DEFAULT_CSS = SITE_ROOT / "styles" / "pdf_bw.css"
DEFAULT_PDF_DIR = SITE_ROOT / "assets" / "pdf"
RESUME_FILENAME = "김원호_문학활동이력서_A4.pdf"
DOSSIER_FILENAME = "김원호_문학활동자료집_A4.pdf"

CHROME_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

REQUIRED_FONTS = [
    Path("/Users/kimwonho/Library/Fonts/KoPub Batang_Pro Light.otf"),
    Path("/Users/kimwonho/Library/Fonts/KoPub Batang_Pro Medium.otf"),
    Path("/Users/kimwonho/Library/Fonts/KoPub Batang_Pro Bold.otf"),
    Path("/Users/kimwonho/Library/Fonts/KoPub Dotum_Pro Light.otf"),
    Path("/Users/kimwonho/Library/Fonts/KoPub Dotum_Pro Medium.otf"),
    Path("/Users/kimwonho/Library/Fonts/KoPub Dotum_Pro Bold.otf"),
]

EXTENT_LABELS = {
    "full": "전문",
    "excerpt": "발췌",
    "reprint": "전재본",
    "general": "공모 총평",
}

KIND_LABELS = {
    "poem": "시",
    "prose": "산문",
    "play": "희곡",
    "review": "심사평",
    "speech": "수상소감",
    "interview": "인터뷰",
}


def assert_fonts_exist() -> None:
    missing = [str(p) for p in REQUIRED_FONTS if not p.is_file()]
    if missing:
        raise FileNotFoundError(
            "필수 KoPub Pro 폰트 파일이 누락되었습니다:\n  - " + "\n  - ".join(missing)
        )


def prepare_monochrome_image(
    src_path: Path, dst_path: Path, max_edge: int, quality: int = 82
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
    """Prepare downscaled monochrome JPEG URIs for portrait and all plates."""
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

    for plate in catalogue.get("plates", []):
        pid = plate["id"]
        src_abs = SITE_ROOT / plate["src"]
        if not src_abs.is_file():
            continue
        is_print = plate.get("category") == "print"
        max_edge = 1000 if is_print else 400
        quality = 82 if is_print else 76
        out_p = prepare_monochrome_image(
            src_abs, assets_tmp / f"{pid}.jpg", max_edge=max_edge, quality=quality
        )
        img_uris[pid] = out_p.resolve().as_uri()

    return img_uris


def strip_fn_markers(text: str) -> str:
    return re.sub(r"\{\{fn:\d+\}\}", "", text)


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
    """Build strictly 1-page A4 Portrait B&W Resume HTML."""
    site = catalogue["site"]
    profile = catalogue["profile"]
    chronology = catalogue["chronology"]
    research = catalogue["research"]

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

    axes_txt = " / ".join(
        f'{html.escape(ax["title"])}' for ax in research.get("axes", [])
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
            elif c["id"] == "dongdae-2025":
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
        {html.escape(profile['birthOrigin'])} · E-mail: {html.escape(profile['email'])} · 도록: {html.escape(site['canonicalUrl'])}<br>
        {links_txt}
      </div>
    </div>
    {portrait_html}
  </header>

  <section class="resume-bio-box">
    <strong>약력 및 연구 분야</strong> — {html.escape(profile['bio300'])} 연구 축: {axes_txt}.
  </section>

  <h2 class="resume-sec-title">1. 수상 및 심사위원 특별 언급 (10건)</h2>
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

  <h2 class="resume-sec-title">2. 지면·웹진 발표 및 발표 예정 (18건)</h2>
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

  <h2 class="resume-sec-title">3. 입주작가 · 예술인 증명 · 지원사업 (7건)</h2>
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
    (2) 제31회 《동대문학상》은 정식 수상 등급과 구분되는 '심사위원 특별 언급'으로 명기합니다.
    (3) 미발표 투고작 및 미간행 학위논문 초고는 수록하지 않았으며, 전수 원문·실물 지면 도판은 <strong>{html.escape(site['canonicalUrl'])}</strong> 및 증빙 자료집 PDF에서 열람할 수 있습니다.
  </footer>
</body>
</html>
"""


class FootnoteRegistry:
    """Collects inline {{fn:N}} and entry-level footnotes into a unified numbered appendix."""

    def __init__(self) -> None:
        self.items: list[dict] = []
        self._lookup: dict[tuple[str, int], dict] = {}

    def register(
        self, scope_id: str, local_num: int, title: str, text: str, entry_title: str
    ) -> dict:
        key = (scope_id, local_num)
        if key in self._lookup:
            return self._lookup[key]
        gnum = len(self.items) + 1
        rec = {
            "global_num": gnum,
            "ref_id": f"fnref-{gnum}",
            "fn_id": f"fn-{gnum}",
            "title": title,
            "text": text,
            "entry_title": entry_title,
        }
        self.items.append(rec)
        self._lookup[key] = rec
        return rec


def render_body_with_footnotes(
    entry: dict, fn_reg: FootnoteRegistry
) -> tuple[str, list[int]]:
    """Render entry body HTML, converting {{fn:N}} into superscript global footnote links.
    Returns (body_html, list_of_unreferenced_global_nums_to_attach_to_heading).
    """
    eid = entry["id"]
    etitle = entry["title"]
    fn_map = {int(f["number"]): f for f in entry.get("footnotes", [])}
    used_local_nums: set[int] = set()

    def replace_marker(match: re.Match) -> str:
        lnum = int(match.group(1))
        fn_obj = fn_map.get(lnum)
        if not fn_obj:
            return ""
        used_local_nums.add(lnum)
        rec = fn_reg.register(eid, lnum, fn_obj.get("title", ""), fn_obj.get("text", ""), etitle)
        gnum = rec["global_num"]
        return f'<sup><a class="fn-ref" id="{rec["ref_id"]}" href="#{rec["fn_id"]}">[{gnum}]</a></sup>'

    def render_escaped_with_markers(raw_text: str) -> str:
        tokens: list[str] = []

        def hold(m: re.Match) -> str:
            idx = len(tokens)
            tokens.append(replace_marker(m))
            return f"\x00FN{idx}\x00"

        shielded = re.sub(r"\{\{fn:(\d+)\}\}", hold, raw_text)
        escaped = html.escape(shielded, quote=False)
        for idx, tok in enumerate(tokens):
            escaped = escaped.replace(f"\x00FN{idx}\x00", tok)
        return escaped

    kind = entry["kind"]
    body_raw = entry.get("body", "").strip("\r\n")

    if kind == "poem":
        rendered = render_escaped_with_markers(body_raw)
        body_html = f'<div class="poem-body">{rendered}</div>'
    elif kind == "play":
        rendered = render_escaped_with_markers(body_raw)
        body_html = f'<div class="play-body">{rendered}</div>'
    else:
        paras = re.split(r"\r?\n\s*\r?\n", body_raw)
        p_htmls = []
        cls = "prose-body" if kind == "prose" else "record-body"
        for p in paras:
            p_clean = p.strip("\r\n")
            if not p_clean:
                continue
            rendered_p = render_escaped_with_markers(p_clean).replace("\r\n", "\n").replace("\n", "<br>")
            p_htmls.append(f"<p>{rendered_p}</p>")
        body_html = f'<div class="{cls}">' + "\n".join(p_htmls) + "</div>"

    # Register any entry-level footnotes not directly embedded via {{fn:N}}
    heading_fn_refs: list[int] = []
    for lnum in sorted(fn_map.keys()):
        if lnum not in used_local_nums:
            fn_obj = fn_map[lnum]
            rec = fn_reg.register(
                eid, lnum, fn_obj.get("title", ""), fn_obj.get("text", ""), etitle
            )
            heading_fn_refs.append(rec["global_num"])

    return body_html, heading_fn_refs


def build_dossier_html(catalogue: dict, css_text: str, img_uris: dict[str, str]) -> str:
    """Build multi-page A4 Portrait B&W Evidentiary Dossier HTML."""
    site = catalogue["site"]
    profile = catalogue["profile"]
    chronology = catalogue["chronology"]
    entries = catalogue["entries"]
    research = catalogue["research"]
    plates = catalogue["plates"]

    plate_by_id = {p["id"]: p for p in plates}
    entry_by_id = {e["id"]: e for e in entries}
    fn_reg = FootnoteRegistry()

    poems = [e for e in entries if e["kind"] == "poem"]
    proses = [e for e in entries if e["kind"] == "prose"]
    plays = [e for e in entries if e["kind"] == "play"]
    reviews = [e for e in entries if e["kind"] == "review"]
    speeches = [e for e in entries if e["kind"] == "speech"]
    interviews = [e for e in entries if e["kind"] == "interview"]

    print_plates = sorted(
        [p for p in plates if p.get("category") == "print"],
        key=lambda p: p.get("figNumber", 9999),
    )
    cover_plates = [p for p in plates if p.get("category") == "cover"]

    gen_date = catalogue.get("generatedAt", datetime.now().isoformat())[:10]
    portrait_html = (
        f'<img class="cover-portrait" src="{img_uris["__profile__"]}" alt="김원호 초상">'
        if "__profile__" in img_uris
        else ""
    )

    cover_html = f"""
<section class="cover-page">
  <div>
    <div class="cover-kicker">KIM WONHO LITERARY ARCHIVE &amp; EVIDENTIARY DOSSIER</div>
    <div class="cover-hero">
      <div>
        <h1 class="cover-title">{html.escape(site['author'])} 문학활동 자료집</h1>
        <p class="cover-subtitle">
          {html.escape(site['authorHanja'])} · {html.escape(site['authorEn'])} | {html.escape(site['rolesLine'])}<br>
          전수 연보(35건) · 기발표·수상 창작작({len(poems) + len(proses) + len(plays)}편) · 심사평·수상소감·인터뷰({len(reviews) + len(speeches) + len(interviews)}편) · 실물 인쇄 지면 도판({len(print_plates)}점)
        </p>
      </div>
      {portrait_html}
    </div>
    <table class="cover-meta-grid">
      <tr><th>저자 · 소속</th><td>{html.escape(site['author'])} ({html.escape(site['authorHanja'])}, {html.escape(site['authorEn'])}) — {html.escape(profile['affiliation'])}</td></tr>
      <tr><th>출생 · 연락처</th><td>{html.escape(profile['birthOrigin'])} · E-mail: {html.escape(profile['email'])}</td></tr>
      <tr><th>수록 범위 · 구성</th><td>제1장 연보 및 연구 개관 / 제2장 기발표·수상 창작작 선집 / 제3장 심사평·수상소감·인터뷰 / 제4장 실물 지면·서지 도판 / 부록 전역 각주</td></tr>
      <tr><th>공식 웹 도록</th><td>{html.escape(site['canonicalUrl'])}</td></tr>
      <tr><th>보안 · 편집 기준</th><td>공식 발표·수상이 확정된 공개 원문 및 개인정보 비식별·검수 완료 실물 지면 도판만 수록 (미발표 투고작·동의서·미간행 학위논문 초고 100% 배제)</td></tr>
    </table>
  </div>
  <div>
    <div class="cover-legend-box">
      <div class="cover-legend-title">흑백 인쇄 상태 표기 및 서지 주석 원칙</div>
      <div class="cover-legend-item"><span class="badge badge-award">수상</span> 공식 문학상 수상 확정 · <span class="badge badge-mention">특별 언급</span> 제31회 동대문학상 심사위원 특별 언급(정식 수상 등급과 구분)</div>
      <div class="cover-legend-item"><span class="badge badge-pub">발표</span> 문예지·웹진 정식 게재 확인 · <span class="badge badge-planned">발표 예정</span> 간행 예정 메타데이터만 수록(원문 미수록) · <span class="badge badge-etc">기타</span> 입주작가·예술활동증명·지원사업</div>
      <div class="cover-legend-item"><strong>윤동주시문학상 표기 원칙:</strong> 공식 결과 공지·첨부 PDF 표기 「반장갑 외」와 공식 역대수상자 페이지 표기 「한밤의 벌초」를 모두 병기하며, 둘을 개작 관계로 추정하지 않습니다.</div>
    </div>
    <div class="cover-footer">
      <span>{html.escape(site['author'])} 문학 도록 ({html.escape(site['canonicalUrl'])})</span>
      <span>Generated: {html.escape(gen_date)}</span>
    </div>
  </div>
</section>
"""

    # Chapter 1: Chronology & Research Overview
    axes_rows = []
    for ax in research.get("axes", []):
        axes_rows.append(
            f"<tr><td><strong>{html.escape(ax['title'])}</strong></td><td>{html.escape(ax['note'])}</td></tr>"
        )

    chron_rows = []
    for idx, c in enumerate(chronology, 1):
        badge = badge_for_chronology(c)
        yr = html.escape(c.get("year") or "—")
        title_html = f"<strong>{html.escape(c['title'])}</strong>"
        if c.get("distinction"):
            title_html += f"<br><span>({html.escape(c['distinction'])})</span>"
        works = html.escape(c.get("worksSummary") or "—")
        note = c.get("editorialNote") or ""
        src_url = c.get("url") or ""
        ref_parts = []
        if note:
            ref_parts.append(html.escape(note))
        if src_url:
            ref_parts.append(f'<a href="{html.escape(src_url, quote=True)}">{html.escape(src_url)}</a>')
        chron_rows.append(
            f"<tr>"
            f"<td>{idx}</td>"
            f"<td>{badge}</td>"
            f"<td>{yr}</td>"
            f"<td>{title_html}</td>"
            f"<td>{works}</td>"
            f'<td class="url-cell">{"<br>".join(ref_parts) if ref_parts else "—"}</td>'
            f"</tr>"
        )

    ch1_html = f"""
<h1 id="sec-ch1" class="first-chapter">제1장. 문학활동 연보 및 연구 개관 (35건)</h1>
<h2 id="sec-1-1">1.1 작가 약력 및 현대시 연구 방향</h2>
<div class="callout callout-summary">
  <p><strong>약력 (300자 기준):</strong> {html.escape(profile['bio300'])}</p>
  <p><strong>학업 · 연구 소속:</strong> {html.escape(research['affiliation'])} — {html.escape(research['statement'])}</p>
</div>
<table class="data-table">
  <colgroup><col style="width: 30%;"><col style="width: 70%;"></colgroup>
  <thead><tr><th>연구 축</th><th>주요 탐구 범위 (미간행 학위논문 초고 비수록)</th></tr></thead>
  <tbody>{''.join(axes_rows)}</tbody>
</table>

<h2 id="sec-1-2">1.2 전수 문학활동 연보 매트릭스 (35건)</h2>
<div class="wide-section">
  <table class="data-table wide-table">
    <colgroup>
      <col style="width: 4%;">
      <col style="width: 9%;">
      <col style="width: 11%;">
      <col style="width: 23%;">
      <col style="width: 26%;">
      <col style="width: 27%;">
    </colgroup>
    <thead>
      <tr><th>No.</th><th>구분</th><th>시기</th><th>지면 · 문학상 · 기관</th><th>수록 작품 · 내역</th><th>주기 및 공식 출처</th></tr>
    </thead>
    <tbody>
      {''.join(chron_rows)}
    </tbody>
  </table>
</div>
"""

    # Chapter 2: Published & Awarded Creative Works
    def render_work_entry(entry: dict, num_label: str) -> str:
        body_html, heading_fns = render_body_with_footnotes(entry, fn_reg)
        fn_sup = "".join(
            f'<sup><a class="fn-ref" id="fnref-{g}" href="#fn-{g}">[{g}]</a></sup>'
            for g in heading_fns
        )
        extent_lbl = EXTENT_LABELS.get(entry.get("extent", "full"), "")
        kind_lbl = KIND_LABELS.get(entry.get("kind", ""), "")
        sub_parts = [p for p in [kind_lbl, entry.get("venue", ""), entry.get("year", ""), extent_lbl] if p]
        subtitle_note = f' · {html.escape(entry["subtitle"])}' if entry.get("subtitle") else ""

        # Architectural drawings embedded directly inside 1000명의 책 / 64개의 방
        arch_html = ""
        for pid in entry.get("plateIds", []):
            if pid in ("plate-siwa-1000books", "plate-siwa-64rooms") and pid in img_uris:
                pl = plate_by_id[pid]
                arch_html += (
                    f'<figure class="arch-figure">'
                    f'<img src="{img_uris[pid]}" alt="{html.escape(pl["title"])}">'
                    f'<figcaption>{html.escape(pl["caption"])}</figcaption>'
                    f'</figure>'
                )

        # Cross references
        plate_refs = [
            f'Fig. {plate_by_id[pid]["figNumber"]}'
            for pid in entry.get("plateIds", [])
            if pid in plate_by_id and plate_by_id[pid].get("category") == "print"
        ]
        rel_refs = [
            f'{KIND_LABELS.get(entry_by_id[rid]["kind"], "")} 「{entry_by_id[rid]["title"]}」'
            for rid in entry.get("relatedEntryIds", [])
            if rid in entry_by_id and entry_by_id[rid]["kind"] in ("review", "speech", "interview")
        ]
        kci = entry.get("citation", {}).get("kciFormat", "")
        meta_lines = [f"<strong>서지 인용:</strong> {html.escape(kci)}"]
        if plate_refs:
            meta_lines.append(f"<strong>관련 도판:</strong> {', '.join(plate_refs)}")
        if rel_refs:
            meta_lines.append(f"<strong>연계 기록:</strong> {', '.join(html.escape(r) for r in rel_refs)}")

        return f"""
<article class="work-entry" id="entry-{html.escape(entry['id'])}">
  <div class="work-header">
    <h3>{num_label}. 「{html.escape(entry['title'])}」{fn_sup}</h3>
    <div class="work-subline">{' | '.join(html.escape(s) for s in sub_parts)}{subtitle_note}</div>
  </div>
  {body_html}
  {arch_html}
  <div class="work-meta">{' &nbsp;|&nbsp; '.join(meta_lines)}</div>
</article>
"""

    poems_html = "\n".join(render_work_entry(e, f"2.1.{i}") for i, e in enumerate(poems, 1))
    proses_html = "\n".join(render_work_entry(e, f"2.2.{i}") for i, e in enumerate(proses, 1))
    plays_html = "\n".join(render_work_entry(e, f"2.3.{i}") for i, e in enumerate(plays, 1))

    ch2_html = f"""
<h1 id="sec-ch2">제2장. 기발표·수상 창작작 선집 ({len(poems) + len(proses) + len(plays)}편)</h1>
<div class="callout callout-note">
  <p><strong>수록 원칙:</strong> 발표·수상 및 심사위원 특별 언급이 공식 확인된 창작작에 한하여 원문의 행갈이·연 구분·문단 호흡을 그대로 수록합니다. 미발표 투고작, 미공개 companion 원고, 《문학들》 2027 봄 예정작 원고는 포함하지 않습니다.</p>
</div>
<h2 id="sec-2-1">2.1 시 ({len(poems)}편)</h2>
{poems_html}
<h2 id="sec-2-2">2.2 산문 ({len(proses)}편)</h2>
{proses_html}
<h2 id="sec-2-3">2.3 희곡 ({len(plays)}편)</h2>
{plays_html}
"""

    # Chapter 3: Jury Reviews, Speeches & Interviews (14 records)
    def render_record_entry(entry: dict, num_label: str) -> str:
        body_html, heading_fns = render_body_with_footnotes(entry, fn_reg)
        fn_sup = "".join(
            f'<sup><a class="fn-ref" id="fnref-{g}" href="#fn-{g}">[{g}]</a></sup>'
            for g in heading_fns
        )
        extent_lbl = EXTENT_LABELS.get(entry.get("extent", "full"), "")
        kind_lbl = KIND_LABELS.get(entry.get("kind", ""), "")
        speaker = entry.get("authorOrSpeaker", "")
        sub_parts = [p for p in [kind_lbl, speaker, entry.get("venue", ""), entry.get("year", ""), extent_lbl] if p]
        kci = entry.get("citation", {}).get("kciFormat", "")
        badge_cls = "badge-hybrid" if entry.get("extent") == "general" else "badge-fact"
        badge_html = f'<span class="badge {badge_cls}">{html.escape(extent_lbl)}</span>' if extent_lbl else ""
        return f"""
<article class="record-entry" id="entry-{html.escape(entry['id'])}">
  <div class="record-header">
    <h3>{num_label}. {html.escape(entry['title'])}{fn_sup} {badge_html}</h3>
    <div class="record-subline">{' | '.join(html.escape(s) for s in sub_parts)}</div>
  </div>
  {body_html}
  <div class="record-meta"><strong>서지 인용:</strong> {html.escape(kci)}</div>
</article>
"""

    reviews_html = "\n".join(render_record_entry(e, f"3.1.{i}") for i, e in enumerate(reviews, 1))
    speeches_html = "\n".join(render_record_entry(e, f"3.2.{i}") for i, e in enumerate(speeches, 1))
    interviews_html = "\n".join(render_record_entry(e, f"3.3.{i}") for i, e in enumerate(interviews, 1))

    ch3_html = f"""
<h1 id="sec-ch3">제3장. 심사평 · 수상소감 · 인터뷰 기록 (전 14건)</h1>
<h2 id="sec-3-1">3.1 심사평 ({len(reviews)}건)</h2>
{reviews_html}
<h2 id="sec-3-2">3.2 수상소감 ({len(speeches)}건)</h2>
{speeches_html}
<h2 id="sec-3-3">3.3 인터뷰 ({len(interviews)}건)</h2>
{interviews_html}
"""

    # Chapter 4: Archival Print Plates & Covers (Table rows for deterministic Chrome pagination)
    def render_plate_table(items: list[dict], cols: int, is_cover: bool = False) -> str:
        if not items:
            return ""
        col_pct = int(100 / cols)
        rows = []
        for i in range(0, len(items), cols):
            chunk = items[i : i + cols]
            cells = []
            for pl in chunk:
                pid = pl["id"]
                uri = img_uris.get(pid, "")
                if not uri:
                    cells.append("<td></td>")
                    continue
                if is_cover:
                    fig_cls = "cover-thumb"
                    cap = pl.get("caption") or pl.get("title", "")
                else:
                    fig_cls = "plate-figure"
                    cap = pl.get("caption") or f"Fig. {pl.get('figNumber', '')}. {pl.get('title', '')}"
                cells.append(
                    f'<td><figure class="{fig_cls}">'
                    f'<img src="{uri}" alt="{html.escape(pl.get("title", ""))}">'
                    f'<figcaption>{html.escape(cap)}</figcaption>'
                    f"</figure></td>"
                )
            while len(cells) < cols:
                cells.append("<td></td>")
            rows.append(f"<tr>{''.join(cells)}</tr>")
        colgroup = "".join(f'<col style="width: {col_pct}%;"> ' for _ in range(cols))
        return f'<table class="plate-table"><colgroup>{colgroup}</colgroup><tbody>{"".join(rows)}</tbody></table>'

    print_table_html = render_plate_table(print_plates, cols=2, is_cover=False)
    cover_table_html = render_plate_table(cover_plates, cols=5, is_cover=True)

    ch4_html = f"""
<h1 id="sec-ch4">제4장. 실물 인쇄 지면 및 서지 도판 ({len(print_plates) + len(cover_plates)}점)</h1>
<h2 id="sec-4-1">4.1 실물 인쇄 지면 및 작품 삽도 도판 (Fig. 1–Fig. {len(print_plates)})</h2>
<div class="callout callout-summary">
  <p>모든 도판은 슬라이드 배경·안내 기호를 제거하고 개인정보 비식별 여부를 육안 검수한 뒤 흑백 인쇄용 고해상도 단색 판형으로 수록하였습니다.</p>
</div>
{print_table_html}
<h2 id="sec-4-2">4.2 발표 지면·문학상·기관 서지 표지 ({len(cover_plates)}종)</h2>
{cover_table_html}
"""

    # Global Footnotes Appendix
    fn_list_items = []
    for item in fn_reg.items:
        gnum = item["global_num"]
        title_part = f"<strong>[{html.escape(item['entry_title'])} · {html.escape(item['title'])}]</strong> " if item["title"] else ""
        fn_list_items.append(
            f'<li id="{item["fn_id"]}">{title_part}{html.escape(item["text"])} '
            f'<a class="fn-back" href="#{item["ref_id"]}">↩</a></li>'
        )

    footnotes_html = ""
    if fn_list_items:
        footnotes_html = f"""
<section class="footnotes" id="sec-footnotes">
  <hr>
  <h2>부록: 전역 각주 및 서지 주기 목록 ({len(fn_list_items)}건)</h2>
  <ol>
    {''.join(fn_list_items)}
  </ol>
</section>
"""

    # 2-Column Continuous Table of Contents
    toc_items = [
        ("toc-item-h1", "#sec-ch1", "제1장. 문학활동 연보 및 연구 개관 (35건)"),
        ("toc-item-h2", "#sec-1-1", "1.1 작가 약력 및 현대시 연구 방향"),
        ("toc-item-h2", "#sec-1-2", "1.2 전수 문학활동 연보 매트릭스 (35건)"),
        ("toc-item-h1", "#sec-ch2", f"제2장. 기발표·수상 창작작 선집 ({len(poems) + len(proses) + len(plays)}편)"),
        ("toc-item-h2", "#sec-2-1", f"2.1 시 ({len(poems)}편)"),
        ("toc-item-h2", "#sec-2-2", f"2.2 산문 ({len(proses)}편)"),
        ("toc-item-h2", "#sec-2-3", f"2.3 희곡 ({len(plays)}편)"),
        ("toc-item-h1", "#sec-ch3", f"제3장. 심사평 · 수상소감 · 인터뷰 기록 (전 {len(reviews) + len(speeches) + len(interviews)}건)"),
        ("toc-item-h2", "#sec-3-1", f"3.1 심사평 ({len(reviews)}건)"),
        ("toc-item-h2", "#sec-3-2", f"3.2 수상소감 ({len(speeches)}건)"),
        ("toc-item-h2", "#sec-3-3", f"3.3 인터뷰 ({len(interviews)}건)"),
        ("toc-item-h1", "#sec-ch4", f"제4장. 실물 인쇄 지면 및 서지 도판 ({len(print_plates) + len(cover_plates)}점)"),
        ("toc-item-h2", "#sec-4-1", f"4.1 실물 인쇄 지면·작품 삽도 도판 (Fig. 1–Fig. {len(print_plates)})"),
        ("toc-item-h2", "#sec-4-2", f"4.2 발표 지면·문학상·기관 서지 표지 ({len(cover_plates)}종)"),
    ]
    if fn_list_items:
        toc_items.append(("toc-item-h1", "#sec-footnotes", f"부록: 전역 각주 및 서지 주기 목록 ({len(fn_list_items)}건)"))

    toc_li_html = "\n    ".join(
        f'<li class="{cls}"><a href="{href}">{html.escape(label)}</a></li>'
        for cls, href, label in toc_items
    )
    toc_html = f"""
<nav class="toc">
  <h2 class="toc-title">목 차</h2>
  <ul class="toc-list">
    {toc_li_html}
  </ul>
</nav>
"""

    return f"""<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <title>{html.escape(site['author'])} 문학활동 자료집</title>
  <style>
{css_text}
  </style>
</head>
<body class="dossier-doc">
{cover_html}
{toc_html}
{ch1_html}
{ch2_html}
{ch3_html}
{ch4_html}
{footnotes_html}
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

        # Inspect font descriptors (Chrome Type3 CFF OTF subsets record KoPub in FontDescriptor)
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

        # Verify pure black / grayscale ink on all text spans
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
    parser = argparse.ArgumentParser(description="Build A4 Portrait B&W Resume & Dossier PDFs")
    parser.add_argument("--catalogue", type=Path, default=DEFAULT_CATALOGUE)
    parser.add_argument("--css", type=Path, default=DEFAULT_CSS)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_PDF_DIR)
    parser.add_argument(
        "--render-qa",
        type=Path,
        default=None,
        help="Optional directory outside repo to export 150 DPI QA PNGs",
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
    dossier_pdf = args.out_dir / DOSSIER_FILENAME

    with tempfile.TemporaryDirectory(prefix="kimwonho_pdf_") as tmp:
        tmp_dir = Path(tmp)
        img_uris = prepare_assets(catalogue, tmp_dir)

        resume_html = build_resume_html(catalogue, css_text, img_uris)
        resume_html_path = tmp_dir / "resume.html"
        resume_html_path.write_text(resume_html, encoding="utf-8")
        run_chrome_pdf(resume_html_path, resume_pdf)

        dossier_html = build_dossier_html(catalogue, css_text, img_uris)
        dossier_html_path = tmp_dir / "dossier.html"
        dossier_html_path.write_text(dossier_html, encoding="utf-8")
        run_chrome_pdf(dossier_html_path, dossier_pdf)

    qa_resume_dir = (args.render_qa / "resume") if args.render_qa else None
    qa_dossier_dir = (args.render_qa / "dossier") if args.render_qa else None

    r_info = verify_pdf(resume_pdf, exact_pages=1, render_qa_dir=qa_resume_dir)
    d_info = verify_pdf(
        dossier_pdf,
        min_pages=2,
        max_bytes=15 * 1024 * 1024,
        render_qa_dir=qa_dossier_dir,
    )

    print(
        f"[RESUME OK] {resume_pdf} | {r_info['page_count']}p | "
        f"{r_info['size_bytes'] / 1024:.1f} KB | "
        f"black={r_info['pure_black_spans']}/{r_info['total_spans']} ({r_info['pure_black_pct']}%) | "
        f"fonts={r_info['font_families']}"
    )
    print(
        f"[DOSSIER OK] {dossier_pdf} | {d_info['page_count']}p | "
        f"{d_info['size_bytes'] / (1024*1024):.2f} MB | "
        f"black={d_info['pure_black_spans']}/{d_info['total_spans']} ({d_info['pure_black_pct']}%) | "
        f"fonts={d_info['font_families']}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
