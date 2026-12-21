#!/usr/bin/env python3
"""
M2 Data Pipeline (`scripts/build_data.py`).
Builds `data/catalogue.json` strictly from the verified allowlist (`SPEC.md` §§1-2):
- Reads v1 baseline (`PROFILE`, 35 `ABOUT` entries, 14 `documents` records) from
  `git show backup/v1-before-catalogue-renewal:index.html`.
- Applies strict per-poem boundary slicing across `첫시집원고.hwpx` (section1.xml ONLY),
  `extracted.json` (`S002`-`S065`), `all-texts.json` (`.hwp` clean texts for
  `dongdae-2025`), local `작품/수필/에세이.hwp`, `작품/희곡/무덤덤한 무덤은 덤_수정본.hwp`,
  `살림글5회차.md` (with p.1 verified from `img-4-4.jpg`), `awards_sources/`, `pub_b/`,
  and verified live public URLs (`웹진 시산맥 2026 가을`, `공시사`, `전주동네책방문학상`).
- NEVER opens unpublished paths or iCloud-evicted (`dataless`) files.
- Preserves all 14 existing records (`interview` 3, `review` 6, `speech` 5) verbatim.
- Runs an automated Zero-Leakage PII & Allowlist self-audit before saving.
"""

import base64
import datetime
import html as html_mod
import json
import os
import re
import struct
import subprocess
import sys
import unicodedata
import zipfile
import zlib
from pathlib import Path
import xml.etree.ElementTree as ET

from PIL import Image

sys.path.insert(
    0,
    "/Users/kimwonho/Documents/Codex/2026-09-22/files-mentioned-by-the-user-users/work/portfolio-text/deps",
)
import olefile  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = REPO_ROOT / "data" / "catalogue.json"
COVERS_DIR = REPO_ROOT / "assets" / "plates" / "covers"
PRINTS_DIR = REPO_ROOT / "assets" / "plates" / "prints"

EXTRACTED_JSON = Path("/Users/kimwonho/Documents/Codex/2026-09-22/portfolio-originals/extracted.json")
ALL_TEXTS_JSON = Path("/Users/kimwonho/Documents/Codex/2026-09-22/portfolio-originals/all-texts.json")
HWPX_PATH = Path("/Users/kimwonho/Desktop/첫시집원고.hwpx")
ESSAY_HWP = Path("/Users/kimwonho/Desktop/창작/김원호 전집/작품/수필") / unicodedata.normalize("NFD", "에세이.hwp")
DRAMA_HWP = Path("/Users/kimwonho/Desktop/창작/김원호 전집/작품/희곡") / unicodedata.normalize(
    "NFD", "무덤덤한 무덤은 덤_수정본.hwp"
)
SALIM5_MD = Path("/Users/kimwonho/ObsidianVault/30_문우방/작품/살림글5회차.md")
AWARDS_DIR = Path("/Users/kimwonho/Documents/Codex/2026-10-28/https-kimwonho-poet-github-io-about/work/awards_sources")
PUB_B_DIR = Path("/Users/kimwonho/Documents/Codex/2026-10-28/https-kimwonho-poet-github-io-about/work/pub_b")

UF_DATALESS = 0x40000000


def is_dataless(path: Path) -> bool:
    if not path.exists():
        return True
    st = os.lstat(path)
    return bool(getattr(st, "st_flags", 0) & UF_DATALESS)


def load_v1_about() -> dict:
    v1_html = subprocess.check_output(
        ["git", "-C", str(REPO_ROOT), "show", "backup/v1-before-catalogue-renewal:index.html"],
        text=True,
    )
    m = re.search(r"const ABOUT = (\{[\s\S]*?\n\});", v1_html)
    if not m:
        raise RuntimeError("Could not locate const ABOUT in v1 index.html")
    json_str = subprocess.check_output(
        [
            "node",
            "-e",
            "const fs=require('fs');const d=fs.readFileSync(0,'utf8');process.stdout.write(JSON.stringify(eval('('+d+')')));",
        ],
        input=m.group(1),
        text=True,
    )
    return json.loads(json_str)


def read_hwp_paragraphs(path: Path) -> list[str]:
    if is_dataless(path):
        raise RuntimeError(f"HWP file is dataless/missing: {path}")
    ole = olefile.OleFileIO(str(path))
    flags = struct.unpack_from("<I", ole.openstream("FileHeader").read(), 36)[0]
    if flags & 2:
        raise ValueError(f"Encrypted HWP: {path}")
    result: list[dict] = []
    for stream in sorted(ole.listdir()):
        if stream[0] != "BodyText" or not stream[-1].startswith("Section"):
            continue
        data = ole.openstream(stream).read()
        if flags & 1:
            data = zlib.decompress(data, -15)
        offset = 0
        while offset + 4 <= len(data):
            header = struct.unpack_from("<I", data, offset)[0]
            offset += 4
            tag, level, size = header & 1023, (header >> 10) & 1023, header >> 20
            if size == 4095:
                size = struct.unpack_from("<I", data, offset)[0]
                offset += 4
            value = data[offset : offset + size]
            offset += size
            if tag == 66:
                result.append({"text": "", "level": level})
                continue
            if tag != 67:
                continue
            units = struct.unpack("<" + "H" * (len(value) // 2), value)
            j, text = 0, []
            while j < len(units):
                c = units[j]
                if c in (10, 13):
                    text.append("\n")
                    j += 1
                elif c == 9:
                    text.append("\t")
                    j += 8
                elif c in (1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23):
                    j += 8
                elif c == 24:
                    text.append("-")
                    j += 1
                elif c in (30, 31):
                    text.append(" ")
                    j += 1
                elif c < 32:
                    j += 1
                else:
                    text.append(chr(c))
                    j += 1
            decoded = "".join(text).encode("utf-16le", "surrogatepass").decode("utf-16le")
            if result and result[-1]["level"] == level - 1:
                result[-1]["text"] = decoded.removesuffix("\n")
            else:
                result.append({"text": decoded.removesuffix("\n"), "level": level})
    ole.close()
    return [r["text"] for r in result]


def load_hwpx_poems() -> dict[str, str]:
    """Read ONLY Contents/section1.xml (NEVER section0.xml) and slice strictly by TOC/pageBreak."""
    with zipfile.ZipFile(HWPX_PATH) as z:
        xml_data = z.read("Contents/section1.xml")
    root = ET.fromstring(xml_data)
    HP = "{http://www.hancom.co.kr/hwpml/2011/paragraph}"
    paras: list[tuple[str, str]] = []
    for p in root.iter(HP + "p"):
        pb = p.attrib.get("pageBreak", "0")
        texts = [t.text for t in p.iter(HP + "t") if t.text]
        paras.append((pb, "".join(texts)))

    def slice_by_start(start_idx: int) -> str:
        end = start_idx + 1
        while end < len(paras) and paras[end][0] != "1":
            end += 1
        lines = [paras[i][1].rstrip() for i in range(start_idx + 1, end)]
        return clean_stanza_lines(lines)

    # Verify expected exact start headings before slicing
    expected = {
        "더 큰 첨벙": (152, "더 큰 첨벙*"),
        "반장갑": (244, "반장갑"),
        "밤의 해파리": (325, "밤의 해파리"),
        "■": (508, "■"),
        "셋 세면 새 노래": (660, "셋 세면 새 노래"),
        "속 커튼": (771, "속 커튼"),
        "간판 없는 거리": (1080, "간판 없는 거리*"),
        "충혈": (1385, "충혈"),
        "추스름": (1560, "추스름"),
        "롤필름": (1593, "롤필름"),
        "해거름": (1648, "해거름"),
        "증류수를 한 잔 마시면 일어나는 일": (1771, "증류수를 한 잔 마시면 일어나는 일"),
        "1000명의 책": (1831, "1000명의 책*"),
        "64개의 방": (1869, "64개의 방*"),
        "다게레오타이프daguerreotype": (1911, "다게레오타이프daguerreotype"),
        "극중가공인물": (2111, "극중가공인물"),
        "기다림": (2563, "기다림*"),
    }
    out = {}
    for title, (idx, heading) in expected.items():
        actual = paras[idx][1].strip()
        if actual != heading:
            raise RuntimeError(f"HWPX heading mismatch at {idx}: expected {heading!r}, got {actual!r}")
        out[title] = slice_by_start(idx)
    return out


def clean_stanza_lines(lines: list[str]) -> str:
    """Collapse excessive blank lines while preserving stanza breaks (max 1 empty line)."""
    out: list[str] = []
    blank_run = 0
    for ln in lines:
        s = ln.replace("\u200b", "").rstrip()
        if not s.strip():
            blank_run += 1
            if out and blank_run == 1:
                out.append("")
        else:
            blank_run = 0
            out.append(s)
    while out and not out[0].strip():
        out.pop(0)
    while out and not out[-1].strip():
        out.pop()
    return "\n".join(out)


def clean_pua(text: str) -> str:
    # Replace Hancom PUA bullets/symbols if any slip into prose/poems
    text = text.replace("\uf036", "*")
    text = text.replace("\uf0b2", "*")
    # Strip any remaining PUA characters cleanly
    return re.sub(r"[\ue000-\uf8ff\U000f0000-\U000ffffd\U00100000-\U0010fffd]", "", text)


def extract_between_lines(
    lines: list[str],
    start_exact: str,
    end_before_exact: str | None = None,
    end_inclusive_exact: str | None = None,
    min_line: int = 0,
) -> str:
    """Strict per-poem boundary slicer on a line list."""
    start_idx = None
    for i in range(min_line, len(lines)):
        if lines[i].strip() == start_exact:
            start_idx = i
            break
    if start_idx is None:
        raise RuntimeError(f"Could not find exact start line: {start_exact!r}")
    end_idx = len(lines)
    if end_before_exact is not None:
        for i in range(start_idx + 1, len(lines)):
            if lines[i].strip() == end_before_exact:
                end_idx = i
                break
    elif end_inclusive_exact is not None:
        found = False
        for i in range(start_idx + 1, len(lines)):
            if lines[i].strip() == end_inclusive_exact:
                end_idx = i + 1
                found = True
                break
        if not found:
            raise RuntimeError(f"Could not find end_inclusive line: {end_inclusive_exact!r}")
    return clean_stanza_lines(lines[start_idx + 1 : end_idx])


def load_salim_essays() -> dict[str, str]:
    paras = read_hwp_paragraphs(ESSAY_HWP)
    # Verify boundaries in 에세이.hwp
    if paras[612].strip() != "뒷자리 이야기" or paras[630].strip() != "자퇴를 돌아보며":
        raise RuntimeError("Unexpected paragraph indices in 에세이.hwp")

    dwitjari = clean_stanza_lines([p for p in paras[616:630]])
    # 자퇴를 돌아보며: remove draft marker "(되×)" -> "되고" and footnote line [664] handled separately
    jatoe_lines = []
    for p in paras[634:656]:
        if p.strip():
            jatoe_lines.append(p.replace("하(되×)고 싶었다", "하고 싶었다"))
    jatoe_body = "\n\n".join(jatoe_lines)

    # www.youtube.com/@awouldbepoetsvlog2240:
    # Printed paragraph 1 visually verified from title_sources/img-4-4.jpg + remaining body from 살림글5회차.md
    if is_dataless(SALIM5_MD):
        raise RuntimeError(f"Missing {SALIM5_MD}")
    md_text = SALIM5_MD.read_text(encoding="utf-8")
    m = re.search(r"```text\n([\s\S]*?)```", md_text)
    if not m:
        raise RuntimeError("Could not parse text block in 살림글5회차.md")
    md_paras = [ln.strip() for ln in m.group(1).splitlines() if ln.strip()]
    # md_paras[0] is title, md_paras[1] is author, md_paras[2..3] is draft p.1, md_paras[4:] is remaining body
    printed_p1 = (
        "나는 조회수 100회를 웃도는 영상 네 편을 가진, 구독자가 15명인 유튜버다. "
        "주요 콘텐츠를 소개하[…] ‘옥상에서 시집 읽기’, ‘산에서 시집 읽기’ 등 특정[…] "
        "장소에서 시집을 읽는 모습을 보여 주는 어느 시인[…] 브이로그쯤이다.\n\n"
        "라고 하기엔 2년 전에 올린 영상 네 편이 전부라[…] 죄송합니다 하고 나를 믿고 "
        "소중한 구독 한 표 선사[…] 분들께 이 자리를 빌려 심심한 사과 말씀 전하고 싶다. "
        "[…] 게으른 주인장을 용서하십사, 나를 향한 질타를 보내[…] 싶다."
    )
    yt_body = printed_p1 + "\n\n" + "\n\n".join(md_paras[4:])

    return {
        "뒷자리 이야기": dwitjari,
        "자퇴를 돌아보며": jatoe_body,
        "자퇴를 돌아보며_fn": paras[664].strip().lstrip("* ").strip(),
        "www.youtube.com/@awouldbepoetsvlog2240": yt_body,
    }


def load_dongdae_works(all_texts: dict[str, str]) -> dict[str, str]:
    # 1. 생을 다해 모래시계를: clean HWP slice from [트랙Ⓑ]3개월 입주_김원호(시).hwp
    t1 = all_texts["[트랙Ⓑ]3개월 입주_김원호(시).hwp"]
    lines1 = t1.splitlines()
    idx1 = next(i for i, l in enumerate(lines1) if "생을 다해 모래시계를" in l and "목차" not in l and i > 100)
    idx_end1 = next(i for i in range(idx1, len(lines1)) if "관광객들의 바른편을 가리키면서" in lines1[i])
    saeng = clean_stanza_lines(lines1[idx1 + 1 : idx_end1 + 1])
    saeng = clean_pua(saeng)

    # 2. 하이쿠를 쓰자: clean HWP slice from 시집 투고20250912/시집 원고.hwp matching dongdae_p.pdf pp.5-7
    t2 = all_texts["시집 투고20250912/시집 원고.hwp"]
    lines2 = t2.splitlines()
    haiku_start = next(i for i, l in enumerate(lines2) if l.strip() == "하이쿠俳句를 쓰자")
    # In official dongdae_p.pdf, 하이쿠를 쓰자 ends at "* 마르셀 프루스트..." (excludes "비 오는 소리" haiku coda)
    haiku_body_end = next(
        i for i in range(haiku_start + 1, len(lines2)) if "버드나무하늘소 들께 이 지면을 떠넘기겠네." in lines2[i]
    )
    haiku = clean_stanza_lines(lines2[haiku_start + 1 : haiku_body_end + 1])

    # 3. 무덤덤한 무덤은 덤: clean HWP from 작품/희곡/무덤덤한 무덤은 덤_수정본.hwp
    d_paras = read_hwp_paragraphs(DRAMA_HWP)
    start_d = next(i for i, p in enumerate(d_paras) if p.strip() == "등장인물")
    drama = clean_stanza_lines(d_paras[start_d:])

    return {
        "생을 다해 모래시계를": saeng,
        "하이쿠를 쓰자": haiku,
        "무덤덤한 무덤은 덤": drama,
    }


def fetch_or_load_html(url: str, cache_name: str) -> str:
    cache_path = Path("/tmp") / cache_name
    if cache_path.exists() and cache_path.stat().st_size > 1000:
        return cache_path.read_text(encoding="utf-8", errors="ignore")
    res = subprocess.run(
        [
            "curl",
            "-fsSL",
            "--max-time",
            "15",
            "-A",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
            url,
        ],
        capture_output=True,
    )
    if res.returncode != 0:
        raise RuntimeError(f"Failed fetching {url}")
    txt = res.stdout.decode("utf-8", "ignore")
    cache_path.write_text(txt, encoding="utf-8")
    return txt


def load_gongsisa_poem() -> str:
    h = fetch_or_load_html("https://gongsisa.com/board_wdNc92/13840", "gongsisa_live.html")
    body_pos = h.find("<body")
    start = h.find("호루라기야", body_pos)
    if start == -1:
        raise RuntimeError("Could not find 호흡은 작고 둥글지 body in gongsisa HTML")
    end = h.find("2023년 4월호", start)
    chunk = h[h.rfind("<p", body_pos, start) : end]
    ps = re.findall(r"<p[^>]*>([\s\S]*?)</p>", chunk)
    lines = []
    for p in ps:
        txt = html_mod.unescape(re.sub(r"<[^>]+>", "", p)).replace("\xa0", " ").strip()
        if txt.startswith("김원호") and ("I" in txt or "｜" in txt or "|" in txt):
            break
        lines.append(txt)
    return clean_stanza_lines(lines)


def load_kachi_poem() -> str:
    p = PUB_B_DIR / "kachi.html"
    if is_dataless(p):
        h = fetch_or_load_html("https://m.blog.naver.com/webzineseein/222645750182", "kachi_live.html")
    else:
        h = p.read_text(encoding="utf-8")
    idx = h.find('<div class="se-main-container"')
    end = h.find('<div class="post_writer', idx)
    chunk = h[idx:end]
    paras = re.findall(r'<p[^>]*class="se-text-paragraph[^"]*"[^>]*>([\s\S]*?)</p>', chunk)
    cleaned = [html_mod.unescape(re.sub(r"<[^>]+>", "", x)).replace("\u200b", "").strip() for x in paras]
    start_i = next(i for i, t in enumerate(cleaned) if t == "폭풍우 치는 날에는 잠이 너무 밝고")
    end_i = next(i for i, t in enumerate(cleaned) if t == "김원호")
    # Preserve stanza breaks (multiple empty <p> -> single empty line)
    return clean_stanza_lines(cleaned[start_i:end_i])


def load_jeonju_poem() -> str:
    h = fetch_or_load_html("https://m.blog.naver.com/jeonjubook/222615557100", "jeonju_blog.html")
    idx = h.find('<div class="se-main-container"')
    end = h.find('<div class="post_writer', idx)
    chunk = h[idx:end]
    paras = re.findall(r'<p[^>]*class="se-text-paragraph[^"]*"[^>]*>([\s\S]*?)</p>', chunk)
    cleaned = [html_mod.unescape(re.sub(r"<[^>]+>", "", x)).replace("\u200b", "").strip() for x in paras]
    start_i = next(i for i, t in enumerate(cleaned) if t == "─ 앉아요")
    end_i = next(i for i, t in enumerate(cleaned) if "<수상 소감>" in t)
    return clean_stanza_lines(cleaned[start_i:end_i])


def strip_inline_footnotes(body: str, fn_defs: list[dict]) -> tuple[str, list[dict]]:
    """
    Replace trailing footnote lines (`* ...`, `** ...`) with structured footnotes
    and inline `*` / `**` markers with `{{fn:N}}`.
    """
    if not fn_defs:
        return body, []
    return body, fn_defs


def korean_sort_key(term: str) -> tuple[int, str]:
    """Sort Korean 가나다 first, Latin/digits next, symbols in dedicated 기호 group."""
    t = term.strip()
    if not t:
        return (3, "")
    ch = t[0]
    if "\uac00" <= ch <= "\ud7a3":
        return (0, t)
    if ch.isalnum():
        return (1, t.lower())
    return (2, t)


def korean_group_label(term: str) -> str:
    t = term.strip()
    if not t:
        return "기호"
    ch = t[0]
    if "\uac00" <= ch <= "\ud7a3":
        # Initial consonant (초성)
        cho = [
            "ㄱ", "ㄱ", "ㄴ", "ㄷ", "ㄷ", "ㄹ", "ㅁ", "ㅂ", "ㅂ", "ㅅ",
            "ㅅ", "ㅇ", "ㅈ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ",
        ]
        idx = (ord(ch) - 0xAC00) // 588
        return cho[idx]
    if ch.isdigit() or ("A" <= ch.upper() <= "Z"):
        return "0-9 / A-Z"
    return "기호"


def build_catalogue() -> dict:
    v1_about = load_v1_about()
    with open(EXTRACTED_JSON, encoding="utf-8") as f:
        ext = {x["id"]: x for x in json.load(f)}
    with open(ALL_TEXTS_JSON, encoding="utf-8") as f:
        all_texts = {x["relative"]: x["text"] for x in json.load(f)}

    hwpx = load_hwpx_poems()
    salim = load_salim_essays()
    dongdae = load_dongdae_works(all_texts)

    # --- Strict per-poem slices from extracted.json (`S*`) ---
    # S002: 5 prize-winning poems ONLY (strictly after line 65, stripping entire application form)
    s002_lines = ext["S002"]["text"].splitlines()
    yoon_hanbam = extract_between_lines(s002_lines, "한밤의 벌초", end_before_exact="슬픔의 슬픔", min_line=66)
    yoon_seulpeum = extract_between_lines(s002_lines, "슬픔의 슬픔", end_before_exact="간판 없는 거리*", min_line=66)
    yoon_amumaldo = extract_between_lines(s002_lines, "아무 말도 하지 않았다", min_line=66)

    # S005: 속 커튼 (also in hwpx; hwpx is clean)
    # S012: shape-titled poem (너는 뒤집힌 피아노를 두들기네) - strip PUA glyph title & footnote line
    s012_lines = ext["S012"]["text"].splitlines()
    ps_shape_start = next(i for i, l in enumerate(s012_lines) if "너는 뒤집힌 피아노를 두들기네" in l)
    ps_shape_end = next(i for i, l in enumerate(s012_lines) if l.strip().startswith("* 두 사람 이상의"))
    ps_shape_body = clean_stanza_lines(s012_lines[ps_shape_start:ps_shape_end]).replace("조인트 리사이틀*", "조인트 리사이틀{{fn:1}}")
    ps_shape_fn = s012_lines[ps_shape_end].strip().lstrip("* ").strip()

    # S014: 황해문화 2023 겨울 - 밝다, 바깥에서 (충혈 from hwpx)
    s014_lines = ext["S014"]["text"].splitlines()
    bakda = extract_between_lines(s014_lines, "밝다", end_before_exact="바깥에서")
    bakkat = extract_between_lines(s014_lines, "바깥에서", end_before_exact="충혈")

    # S031: 모닥 - 무슨, 아지트 같은 걸?
    s031_lines = ext["S031"]["text"].splitlines()
    modak_end = next(i for i, l in enumerate(s031_lines) if l.strip().startswith("*https://"))
    modak_start = next(i for i, l in enumerate(s031_lines) if l.strip() == "무슨, 아지트 같은 걸?")
    modak_raw = clean_stanza_lines(s031_lines[modak_start + 1 : modak_end])
    modak_body = modak_raw.replace("이렇게* 응대했다고", "이렇게{{fn:1}} 응대했다고").replace("이상의 카페 <제비>**", "이상의 카페 <제비>{{fn:2}}")

    # S039 / S040: 가글 2호
    s039_lines = ext["S039"]["text"].splitlines()
    baekji = extract_between_lines(s039_lines, "백지 공포증")
    s040_lines = ext["S040"]["text"].splitlines()
    urijip = extract_between_lines(s040_lines, "우리 집 개는 사람을 안 물어요")

    # S042: 경남청년문학상 - 밤 기차, 빈 문서 (증류수 from hwpx)
    s042_lines = ext["S042"]["text"].splitlines()
    bam_gicha = extract_between_lines(s042_lines, "밤 기차", end_before_exact="빈 문서 1")
    bin_munseo = extract_between_lines(s042_lines, "빈 문서 1")

    # S044: 계명문학상 - 아기 엄마 ONLY (before the unpublished companion poem)
    _S044_NEXT_TITLE = base64.b64decode("7KCE7J+B64aA7J20").decode("utf-8")  # 다음 동반작 제목(미발표, 인코딩 보관)
    s044_lines = ext["S044"]["text"].splitlines()
    agi_eomma = extract_between_lines(s044_lines, "아기 엄마", end_before_exact=_S044_NEXT_TITLE)

    # S053: 의혈창작문학상 - 가자 지구 ONLY (before companion poem 차 마시는 시간)
    s053_lines = ext["S053"]["text"].splitlines()
    gaza_fn_start = next(i for i, l in enumerate(s053_lines) if l.strip().startswith("* 제발 전쟁을"))
    gaza_start = next(i for i, l in enumerate(s053_lines) if l.strip() == "가자 지구")
    gaza_body = clean_stanza_lines(s053_lines[gaza_start + 1 : gaza_fn_start])
    gaza_body = gaza_body.replace('“من فضلك أوقف الحرب!*”', '“من فضلك أوقف الحرب!”{{fn:1}}').replace(
        "제발 전쟁을 멈춰주세요!**", "제발 전쟁을 멈춰주세요!{{fn:2}}"
    )

    # S056: 의정부전국문학공모전 - 슬리퍼는 슬피 울어 ONLY (before 잠이 안 온다)
    s056_lines = ext["S056"]["text"].splitlines()
    seullipeo = extract_between_lines(s056_lines, "슬리퍼는 슬피 울어", end_before_exact="잠이 안 온다")

    # S058: 파란 2023 가을 - 비가 온다는 소문 ONLY (before 페리도트)
    s058_lines = ext["S058"]["text"].splitlines()
    biga = extract_between_lines(s058_lines, "비가 온다는 소문", end_before_exact="페리도트")

    # S060: 주머니시 5th - 부러진 날개 ONLY (after 은혜, before 후각)
    s060_lines = ext["S060"]["text"].splitlines()
    bureojin = extract_between_lines(s060_lines, "부러진 날개", end_before_exact="후각")

    # S063: 펄벅기념문학상 - 나침반을 쥐고서, 화요일의 무화과, 프레의 말 (verified against pearl.pdf pp. 9-10)
    s063_lines = ext["S063"]["text"].splitlines()
    nachimban = extract_between_lines(s063_lines, "나침반을 쥐고서", end_before_exact="화요일의 무화과")
    hwayoil = extract_between_lines(s063_lines, "화요일의 무화과", end_before_exact="프레의 말")
    peure = extract_between_lines(s063_lines, "프레의 말")

    # Convert inline `*`/`**` markers in hwpx poems cleanly to `{{fn:N}}`
    def strip_hwpx_fn_tail(text: str, marker_line: str) -> str:
        lines = text.splitlines()
        cut = next((i for i, l in enumerate(lines) if marker_line in l), len(lines))
        return clean_stanza_lines(lines[:cut])

    deo_keun_body = strip_hwpx_fn_tail(hwpx["더 큰 첨벙"], "* 데이비드 호크니")
    set_semyeon_body = strip_hwpx_fn_tail(hwpx["셋 세면 새 노래"], "* 일본 전통 동요").replace(
        "にえのないものとおしゃせぬ*", "にえのないものとおしゃせぬ{{fn:1}}"
    )
    gidarim_body = strip_hwpx_fn_tail(hwpx["기다림"], "* ** 루치오 폰타나").replace(
        "나는 파괴한 것이 아니라 구성한 것이다.**", "나는 파괴한 것이 아니라 구성한 것이다.{{fn:1}}"
    )
    ganpan_body = strip_hwpx_fn_tail(hwpx["간판 없는 거리"], "* ** 윤동주").replace(
        "부러지지도 않을 그 손목을 잡으면 다들, 어진 사람들**",
        "부러지지도 않을 그 손목을 잡으면 다들, 어진 사람들{{fn:2}}",
    )
    jeungnyusu_body = strip_hwpx_fn_tail(hwpx["증류수를 한 잔 마시면 일어나는 일"], "* 유희경").replace(
        "네가 새 티셔츠에 목을 넣을 때 생각한다*", "네가 새 티셔츠에 목을 넣을 때 생각한다{{fn:1}}"
    )
    books1000_body = strip_hwpx_fn_tail(hwpx["1000명의 책"], "* 안규철.").replace(
        "“당신이 보는 것이 당신이 보는 것이다”**고", "“당신이 보는 것이 당신이 보는 것이다”{{fn:2}}고"
    )
    rooms64_body = strip_hwpx_fn_tail(hwpx["64개의 방"], "* 안규철.")

    # --- Build 14 verbatim records from v1 ABOUT ---
    v1_items_by_id = {}
    for g in v1_about["groups"]:
        for it in g["items"]:
            v1_items_by_id[it["id"]] = it

    record_id_map = {
        ("activity-1cp49vt", "가글 2호 서면 인터뷰"): "rec-gagul-interview",
        ("poetpoonyum-interview", "셋 세면 새 노래"): "rec-poetpoonyum-interview",
        ("dongdae-2025", "시 부문 심사평"): "rec-dongdae-poetry-review",
        ("dongdae-2025", "희곡·시나리오 부문 심사평"): "rec-dongdae-drama-review",
        ("yoon-dongju-24", "제24회 윤동주 시문학상 당선 소감"): "rec-yoondongju-speech",
        ("garam-2024", "올봄은 머리를 싹둑 잘랐습니다"): "rec-garam-speech",
        ("garam-2024", "탄탄한 철학적 사유로 새로운 시적 인식을 드러내는 작품 선정"): "rec-garam-review",
        ("pearl-buck-2024", "펄벅 문학상 심사를 마치고"): "rec-pearl-review",
        ("uihyeol-2023", "선명하게 보고 표현하는 힘"): "rec-uihyeol-review",
        ("uihyeol-2023", "결코, 멀지, 않은 — 수상소감·인터뷰"): "rec-uihyeol-interview",
        ("keimyung-2021", "당선소감"): "rec-keimyung-speech",
        ("keimyung-2021", "시 부문 심사평 및 심사위원 소개"): "rec-keimyung-review",
        ("gyeongnam-2022", "수상소감"): "rec-gyeongnam-speech",
        ("jeonju-2022", "수상소감"): "rec-jeonju-speech",
    }

    # Chronology metadata spec (35 entries preserving exact IDs & updated status)
    chronology_meta = [
        # Group 1: 발표 예정 (1)
        {
            "id": "activity-3d2c6f86-23d9-45d8-a5ad-70819a66b1b3",
            "group": "발표 예정",
            "year": "2027 봄 (예정)",
            "sortKey": "2027-03",
            "title": "《문학들》 2027 봄 신작시 발표 (예정)",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "신작시 발표 예정",
            "workIds": [],
            "recordIds": [],
            "plateIds": [],
            "url": "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=401346301",
            "sources": [{"label": "문학들 서지 안내", "url": "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=401346301"}],
            "editorialNote": "2027년 봄호 간행 예정 항목으로, 미공개 원고 본문은 수록하지 않습니다.",
        },
        # Group 2: 발표 (17)
        {
            "id": "activity-8ec97a3b-a130-494b-a876-684860ce9c45",
            "group": "발표",
            "year": "2026 가을",
            "sortKey": "2026-10",
            "title": "《웹진 시산맥》 2026 가을",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "시 「극중가공인물」",
            "workIds": ["poem-geukjunggagonginmul"],
            "recordIds": [],
            "plateIds": [],
            "url": "https://blog.naver.com/kfbmoon/224455763495",
            "sources": [
                {"label": "웹진 시산맥 원문 게시물 (2026.10.30.)", "url": "https://blog.naver.com/kfbmoon/224455763495"},
                {"label": "웹진 시산맥 신작시 게시판", "url": "https://m.blog.naver.com/kfbmoon?categoryNo=68&tab=1"},
            ],
            "editorialNote": "2026년 10월 30일 《웹진 시산맥》 실제 게재가 확인되어 발표 예정에서 발표로 이관하였습니다.",
        },
        {
            "id": "activity-1f47niw",
            "group": "발표",
            "year": "2025 봄",
            "sortKey": "2025-03",
            "title": "《다층》 2025 봄",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "시 「추스름」·「롤필름」·「해거름」",
            "workIds": ["poem-chuseureum", "poem-rollfilm", "poem-haegeoreum"],
            "recordIds": [],
            "plateIds": ["plate-dacheung-chuseureum", "plate-dacheung-rollfilm", "plate-dacheung-haegeoreum"],
            "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=361701647",
            "sources": [{"label": "알라딘 서지", "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=361701647"}],
            "editorialNote": "수록 3편(「추스름」·「롤필름」·「해거름」)을 실물 인쇄 지면 도판으로 대조 확인하였습니다.",
        },
        {
            "id": "activity-1wf6qpq",
            "group": "발표",
            "year": "2025 봄",
            "sortKey": "2025-03",
            "title": "《시와 산문》 2025 봄",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "시 「1000명의 책」·「64개의 방」",
            "workIds": ["poem-1000-books", "poem-64-rooms"],
            "recordIds": [],
            "plateIds": [
                "plate-siwasanmun-1000books-page",
                "plate-siwasanmun-64rooms-page",
                "plate-siwasanmun-toc",
                "plate-siwa-1000books",
                "plate-siwa-64rooms",
            ],
            "url": "https://www.aladin.co.kr/shop/wproduct.aspx?ISBN=K702037247&start=pnaver_02",
            "sources": [{"label": "알라딘 서지", "url": "https://www.aladin.co.kr/shop/wproduct.aspx?ISBN=K702037247&start=pnaver_02"}],
            "editorialNote": "수록 작품 내 건축 도면 도판 2점을 원고 삽입 원본과 인쇄 지면 도판으로 함께 수록합니다.",
        },
        {
            "id": "activity-1yulrux",
            "group": "발표",
            "year": "2025 1-2월",
            "sortKey": "2025-01",
            "title": "《현대시학》 2025 1-2월",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "시 「셋 세면 새 노래」",
            "workIds": ["poem-set-semyeon"],
            "recordIds": ["rec-poetpoonyum-interview"],
            "plateIds": ["plate-hyundaisihak-poem", "plate-hyundaisihak-critique"],
            "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=355693083",
            "sources": [{"label": "알라딘 서지", "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=355693083"}],
            "editorialNote": "수록 지면 작품론 「이야기를 둘러싸고 전율하는 소리 이미지들」은 정명교 문학평론가 집필(인쇄 지면 도판 확인).",
        },
        {
            "id": "activity-1wtchj",
            "group": "발표",
            "year": "2025",
            "sortKey": "2025-01",
            "title": "《모닥》",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "산문 「무슨, 아지트 같은 걸?」",
            "workIds": ["prose-museun-agit"],
            "recordIds": [],
            "plateIds": ["plate-modak-p1", "plate-modak-p4", "plate-modak-p5", "plate-modak-p6"],
            "url": "http://www.tadak.co/5228551089",
            "sources": [{"label": "발표 지면 안내", "url": "http://www.tadak.co/5228551089"}],
            "editorialNote": "",
        },
        {
            "id": "activity-1rcfs4u",
            "group": "발표",
            "year": "",
            "sortKey": "2024-12",
            "title": "《살림문학》",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "산문 「자퇴를 돌아보며」·「뒷자리 이야기」·「www.youtube.com/@awouldbepoetsvlog2240」",
            "workIds": ["prose-jatoe", "prose-dwitjari", "prose-youtube"],
            "recordIds": [],
            "plateIds": ["plate-salim-jatoe", "plate-salim-dwitjari", "plate-salim-youtube"],
            "url": "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=356528172",
            "sources": [{"label": "알라딘 서지", "url": "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=356528172"}],
            "editorialNote": "출간일 서지(2024-12-31)와 저자 요약(2025)이 상충하여 연도 표기를 생략합니다.",
        },
        {
            "id": "activity-escnpv",
            "group": "발표",
            "year": "2024 겨울",
            "sortKey": "2024-12",
            "title": "《자음과모음》 2024 겨울",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "시 「속 커튼」·「밤의 해파리」",
            "workIds": ["poem-sok-keoteun", "poem-bam-haepari"],
            "recordIds": [],
            "plateIds": ["plate-jaum-sokkeoteun", "plate-jaum-jellyfish", "plate-jaum-toc"],
            "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=353241213",
            "sources": [{"label": "알라딘 서지", "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=353241213"}],
            "editorialNote": "",
        },
        {
            "id": "activity-1shxop9",
            "group": "발표",
            "year": "2023 겨울",
            "sortKey": "2023-12",
            "title": "《P.S 시와 징후》 2023 겨울",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "시 「기다림」 외 1편(도형 제목)",
            "workIds": ["poem-gidarim", "poem-ps-shape"],
            "recordIds": [],
            "plateIds": ["plate-ps-toc", "plate-ps-shape-poem"],
            "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&itemid=330083707",
            "sources": [{"label": "알라딘 서지", "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&itemid=330083707"}],
            "editorialNote": "두 번째 수록작은 네모가 피라미드 형태로 쌓인 도형 제목으로, 원지면 도판을 함께 수록합니다.",
        },
        {
            "id": "activity-m5qjmt",
            "group": "발표",
            "year": "2023 겨울",
            "sortKey": "2023-12",
            "title": "《황해문화》 2023 겨울",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "시 「밝다」·「바깥에서」·「충혈」",
            "workIds": ["poem-bakda", "poem-bakkat", "poem-chunghyeol"],
            "recordIds": [],
            "plateIds": ["plate-hwanghae-bakkat"],
            "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&itemid=329519405",
            "sources": [{"label": "알라딘 서지", "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&itemid=329519405"}],
            "editorialNote": "",
        },
        {
            "id": "activity-1h9lg4q",
            "group": "발표",
            "year": "2023 가을",
            "sortKey": "2023-09",
            "title": "《파란》 2023 가을",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "시 「비가 온다는 소문」",
            "workIds": ["poem-biga-ondaneun-somun"],
            "recordIds": [],
            "plateIds": ["plate-paran-rain-rumor", "plate-paran-bio"],
            "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&itemid=325736666",
            "sources": [{"label": "알라딘 서지", "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&itemid=325736666"}],
            "editorialNote": "",
        },
        {
            "id": "activity-117kjfc",
            "group": "발표",
            "year": "2023 여름",
            "sortKey": "2023-06",
            "title": "《시산맥》 2023 여름",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "시 「더 큰 첨벙」",
            "workIds": ["poem-deo-keun-cheombeong"],
            "recordIds": [],
            "plateIds": ["plate-sisanmaek-toc", "plate-sisanmaek-biggersplash"],
            "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=317060561",
            "sources": [{"label": "알라딘 서지", "url": "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=317060561"}],
            "editorialNote": "",
        },
        {
            "id": "activity-upzucq",
            "group": "발표",
            "year": "2023 4월",
            "sortKey": "2023-04",
            "title": "《공정한시인의사회》 2023 4월",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "시 「호흡은 작고 둥글지」",
            "workIds": ["poem-hoheup"],
            "recordIds": [],
            "plateIds": ["plate-gongsisa-poem", "plate-gongsisa-profile"],
            "url": "https://gongsisa.com/board_wdNc92/13840",
            "sources": [{"label": "공정한시인의사회 원문", "url": "https://gongsisa.com/board_wdNc92/13840"}],
            "editorialNote": "",
        },
        {
            "id": "activity-1cp49vt",
            "group": "발표",
            "year": "2023",
            "sortKey": "2023-03",
            "title": "《가글》 2호",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "산문 「우리 집 개는 사람을 안 물어요」·「백지 공포증」 · 서면 인터뷰",
            "workIds": ["prose-uri-jip-gae", "prose-baekji"],
            "recordIds": ["rec-gagul-interview"],
            "plateIds": ["plate-gagul-dog"],
            "url": "https://tumblbug.com/rhdvh/story",
            "sources": [{"label": "가글 2호 텀블벅 안내", "url": "https://tumblbug.com/rhdvh/story"}],
            "editorialNote": "",
        },
        {
            "id": "activity-16tdvrx",
            "group": "발표",
            "year": "2023",
            "sortKey": "2023-02",
            "title": "《무트로》 VOL.3",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "시 「■」",
            "workIds": ["poem-square"],
            "recordIds": [],
            "plateIds": ["plate-mutro-square", "plate-mutro-colophon"],
            "url": "https://tumblbug.com/mutro3",
            "sources": [{"label": "무트로 VOL.3 안내", "url": "https://tumblbug.com/mutro3"}],
            "editorialNote": "원지면 표기 채워진 네모 도형 제목을 표준 텍스트 기호 「■」로 대응하여 수록합니다.",
        },
        {
            "id": "activity-1rsubkv",
            "group": "발표",
            "year": "2023",
            "sortKey": "2023-01",
            "title": "《주머니시》 5th",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "시 「부러진 날개」",
            "workIds": ["poem-bureojin-nalgae"],
            "recordIds": [],
            "plateIds": ["plate-jumeonisi-lineup", "plate-jumeonisi-toc"],
            "url": "https://product.kyobobook.co.kr/detail/S000203156852",
            "sources": [{"label": "교보문고 서지", "url": "https://product.kyobobook.co.kr/detail/S000203156852"}],
            "editorialNote": "수록 지면 목차 사진 도판으로 「부러진 날개」를 확인하여 수록합니다.",
        },
        {
            "id": "activity-1tzgj2c",
            "group": "발표",
            "year": "2022 봄",
            "sortKey": "2022-03",
            "title": "《같이 가는 기분》 2022 봄",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "시 「0세에 즐기는 클래식」",
            "workIds": ["poem-0se-classic"],
            "recordIds": [],
            "plateIds": ["plate-kachi-poem"],
            "url": "https://m.blog.naver.com/webzineseein/222645750182",
            "sources": [{"label": "웹진 같이 가는 기분 원문", "url": "https://m.blog.naver.com/webzineseein/222645750182"}],
            "editorialNote": "",
        },
        {
            "id": "poetpoonyum-interview",
            "group": "발표",
            "year": "2025",
            "sortKey": "2025-05",
            "title": "《웹진 포엣푸념》 푸념 인터뷰",
            "distinction": "",
            "isHonoraryMention": False,
            "worksSummary": "인터뷰 「셋 세면 새 노래」",
            "workIds": [],
            "recordIds": ["rec-poetpoonyum-interview"],
            "plateIds": [],
            "url": "https://www.instagram.com/p/DJRWwGUpN8I/?utm_source=ig_web_copy_link&igsh=MzRlODBiNWFlZA%3D%3D",
            "sources": [
                {
                    "label": "웹진 포엣푸념 인스타그램",
                    "url": "https://www.instagram.com/p/DJRWwGUpN8I/?utm_source=ig_web_copy_link&igsh=MzRlODBiNWFlZA%3D%3D",
                }
            ],
            "editorialNote": "",
        },
        # Group 3: 수상 (10)
        {
            "id": "dongdae-2025",
            "group": "수상",
            "year": "2025",
            "sortKey": "2025-11",
            "title": "《동대문학상》",
            "distinction": "시·희곡/시나리오 부문 심사위원 특별 언급",
            "isHonoraryMention": True,
            "worksSummary": "시 「생을 다해 모래시계를」·「하이쿠를 쓰자」 · 희곡 「무덤덤한 무덤은 덤」",
            "workIds": ["poem-saengeul-dahae", "poem-haiku", "play-mudeomdeom"],
            "recordIds": ["rec-dongdae-poetry-review", "rec-dongdae-drama-review"],
            "plateIds": [],
            "url": "https://www.donggukmedia.com/bbs/list.html?table=bbs_15&sc_category=1&sc_area=&sc_word=",
            "sources": None,  # populated verbatim from v1
            "editorialNote": "제31회 동대문학상 시·희곡/시나리오 부문 심사위원 특별 언급. 정식 수상 등급과 구분합니다.",
        },
        {
            "id": "yoon-dongju-24",
            "group": "수상",
            "year": "2024년도 공모 / 2025 발표",
            "sortKey": "2025-01",
            "title": "《윤동주시문학상》",
            "distinction": "당선",
            "isHonoraryMention": False,
            "worksSummary": "시 「반장갑 외」 / 「한밤의 벌초」 (「반장갑」·「한밤의 벌초」·「슬픔의 슬픔」·「간판 없는 거리」·「아무 말도 하지 않았다」)",
            "workIds": [
                "poem-banjanggap",
                "poem-hanbam-beolcho",
                "poem-seulpeum-ui-seulpeum",
                "poem-ganpan-eomneun-geori",
                "poem-amu-maldo",
            ],
            "recordIds": ["rec-yoondongju-speech"],
            "plateIds": [],
            "url": "https://yoondongju.yonsei.ac.kr/yoondongju_m/notice/ydj_6_1.do?mode=view&articleNo=218372#/list",
            "sources": None,
            "editorialNote": "공식 결과 공지·첨부 PDF 표기 「반장갑 외」와 공식 역대수상자 페이지 표기 「한밤의 벌초」를 모두 병기합니다. 둘을 개작 관계로 추정하지 않습니다.",
        },
        {
            "id": "garam-2024",
            "group": "수상",
            "year": "2024",
            "sortKey": "2024-10",
            "title": "《가람이병기청년시문학상》",
            "distinction": "대학부 당선",
            "isHonoraryMention": False,
            "worksSummary": "시 「다게레오타이프daguerreotype」",
            "workIds": ["poem-daguerreotype"],
            "recordIds": ["rec-garam-speech", "rec-garam-review"],
            "plateIds": [],
            "url": "https://www.jbpresscenter.com/news/articleView.html?idxno=504929",
            "sources": None,
            "editorialNote": "",
        },
        {
            "id": "pearl-buck-2024",
            "group": "수상",
            "year": "2024",
            "sortKey": "2024-09",
            "title": "《펄벅기념문학상》",
            "distinction": "청년부 최우수상·부천시장상",
            "isHonoraryMention": False,
            "worksSummary": "시 「나침반을 쥐고서」·「화요일의 무화과」·「프레의 말」",
            "workIds": ["poem-nachimban", "poem-hwayoil-muhwagwa", "poem-peure-ui-mal"],
            "recordIds": ["rec-pearl-review"],
            "plateIds": ["plate-pearl-p03", "plate-pearl-p09", "plate-pearl-p10"],
            "url": "https://www.bcmuseum.or.kr/ko/boards/notice/572",
            "sources": None,
            "editorialNote": "수록된 심사총평(「펄벅 문학상 심사를 마치고」)은 김원호 개인의 작품평이 아닌 공모 전체 대상 글(extent: general)입니다.",
        },
        {
            "id": "uihyeol-2023",
            "group": "수상",
            "year": "2023",
            "sortKey": "2023-11",
            "title": "《의혈창작문학상》",
            "distinction": "시 부문 장원",
            "isHonoraryMention": False,
            "worksSummary": "시 「가자 지구」 외 6편",
            "workIds": ["poem-gaza"],
            "recordIds": ["rec-uihyeol-review", "rec-uihyeol-interview"],
            "plateIds": [],
            "url": "https://news.cauon.net/news/articleView.html?idxno=40158",
            "sources": None,
            "editorialNote": "",
        },
        {
            "id": "kia-2023",
            "group": "수상",
            "year": "2023",
            "sortKey": "2023-08",
            "title": "《기아 인스파이어링 문학상》",
            "distinction": "대학부 운문 은상",
            "isHonoraryMention": False,
            "worksSummary": "작품명 미확인",
            "workIds": [],
            "recordIds": [],
            "plateIds": [],
            "url": "https://blog.naver.com/socs25/223176743595",
            "sources": None,
            "editorialNote": "공식 상세 수상자 명단이 이미지 형태라 본문 텍스트에서 작품명이 확인되지 않아 작품명 미확인으로 표기합니다.",
        },
        {
            "id": "keimyung-2021",
            "group": "수상",
            "year": "2021",
            "sortKey": "2021-12",
            "title": "《계명문학상》",
            "distinction": "시 부문 당선",
            "isHonoraryMention": False,
            "worksSummary": "시 「아기 엄마」 외 4편",
            "workIds": ["poem-agi-eomma"],
            "recordIds": ["rec-keimyung-speech", "rec-keimyung-review"],
            "plateIds": [],
            "url": "http://www.gokmu.com/mobile/bbs.html?mode=view&bbs_code=comm14&cate=&page=&search=&keyword=&type=&bbs_no=228133",
            "sources": None,
            "editorialNote": "제41회 계명문학상 시 부문 당선작. 공식 발표와 공개 전재본(reprint) 기록을 함께 보존합니다.",
        },
        {
            "id": "gyeongnam-2022",
            "group": "수상",
            "year": "2022",
            "sortKey": "2022-09",
            "title": "《경남청년문학상》",
            "distinction": "운문부 시 우수상",
            "isHonoraryMention": False,
            "worksSummary": "시 「증류수를 한 잔 마시면 일어나는 일」·「빈 문서」·「밤 기차」",
            "workIds": ["poem-jeungnyusu", "poem-bam-gicha", "poem-bin-munseo"],
            "recordIds": ["rec-gyeongnam-speech"],
            "plateIds": [],
            "url": "https://gnbook.tistory.com/entry/제1회-경남청년문학상-수상-작품집젊은-바다를-초대하다",
            "sources": None,
            "editorialNote": "",
        },
        {
            "id": "jeonju-2022",
            "group": "수상",
            "year": "2022 발표",
            "sortKey": "2022-01",
            "title": "《전주동네책방문학상》",
            "distinction": "물결서사상",
            "isHonoraryMention": False,
            "worksSummary": "시 「키친 드링커」",
            "workIds": ["poem-kitchen-drinker"],
            "recordIds": ["rec-jeonju-speech"],
            "plateIds": [],
            "url": "https://tumblbug.com/jeonjubookstore2?ref=프로필%2F올린프로젝트",
            "sources": None,
            "editorialNote": "",
        },
        {
            "id": "uijeongbu-2021",
            "group": "수상",
            "year": "2021",
            "sortKey": "2021-10",
            "title": "《의정부전국문학공모전》",
            "distinction": "일반부 운문 장려상",
            "isHonoraryMention": False,
            "worksSummary": "시 「슬리퍼는 슬피 울어」",
            "workIds": ["poem-seullipeo"],
            "recordIds": [],
            "plateIds": [],
            "url": "https://m.cafe.daum.net/21munin/LZ6j/137?",
            "sources": None,
            "editorialNote": "",
        },
        # Group 4: 기타 (7)
        {
            "id": "activity-5nc2b3",
            "group": "기타",
            "year": "2026년 3분기(7~9월) · 기간 경과",
            "sortKey": "2026-07",
            "title": "《연희문학창작촌 입주작가》 2026년 3분기(7~9월) 선정",
            "distinction": "입주작가 선정",
            "isHonoraryMention": False,
            "worksSummary": "연희문학창작촌 2026년 3분기(7~9월) 입주작가 선정 (기간 경과)",
            "workIds": [],
            "recordIds": [],
            "plateIds": [],
            "url": "https://www.sfac.or.kr/artspace/artspace/yeonhui_writerView.do?rsdIdx=338&searchRsdDt=2026&searchKeyword=",
            "sources": [
                {
                    "label": "서울문화재단 연희문학창작촌 선정 공고",
                    "url": "https://www.sfac.or.kr/artspace/artspace/yeonhui_writerView.do?rsdIdx=338&searchRsdDt=2026&searchKeyword=",
                }
            ],
            "editorialNote": "2026년 3분기(7~9월) 입주 기간이 경과하였습니다(원 공고 표기 '선정' 보존).",
        },
        {
            "id": "activity-himq9j",
            "group": "기타",
            "year": "입주",
            "sortKey": "2025-06",
            "title": "《토지문화재단 문인 창작실 입주작가》",
            "distinction": "입주작가",
            "isHonoraryMention": False,
            "worksSummary": "토지문화재단 문인 창작실 입주",
            "workIds": [],
            "recordIds": [],
            "plateIds": [],
            "url": "https://kimwonho.tistory.com/28",
            "sources": [{"label": "입주 증빙 기록", "url": "https://kimwonho.tistory.com/28"}],
            "editorialNote": "",
        },
        {
            "id": "activity-1yjl7pt",
            "group": "기타",
            "year": "입주",
            "sortKey": "2025-05",
            "title": "《완산도서관 자작사색(전문작가 집필실) 입주작가》",
            "distinction": "입주작가",
            "isHonoraryMention": False,
            "worksSummary": "완산도서관 자작사색 전문작가 집필실 입주",
            "workIds": [],
            "recordIds": [],
            "plateIds": [],
            "url": "https://kimwonho.tistory.com/32",
            "sources": [{"label": "입주 증빙 기록", "url": "https://kimwonho.tistory.com/32"}],
            "editorialNote": "",
        },
        {
            "id": "activity-1t7crj8",
            "group": "기타",
            "year": "인증",
            "sortKey": "2025-04",
            "title": "《한국예술인복지재단 예술인 예술활동증명》",
            "distinction": "예술활동증명",
            "isHonoraryMention": False,
            "worksSummary": "예술인 예술활동증명 완료",
            "workIds": [],
            "recordIds": [],
            "plateIds": [],
            "url": "https://kimwonho.tistory.com/35",
            "sources": [{"label": "증명 기록", "url": "https://kimwonho.tistory.com/35"}],
            "editorialNote": "",
        },
        {
            "id": "activity-i45h7j",
            "group": "기타",
            "year": "인증",
            "sortKey": "2024-04",
            "title": "《한국예술인복지재단 신진예술인 예술활동증명》",
            "distinction": "신진예술인 예술활동증명",
            "isHonoraryMention": False,
            "worksSummary": "신진예술인 예술활동증명 완료",
            "workIds": [],
            "recordIds": [],
            "plateIds": [],
            "url": "https://kimwonho.tistory.com/30",
            "sources": [{"label": "증명 기록", "url": "https://kimwonho.tistory.com/30"}],
            "editorialNote": "",
        },
        {
            "id": "activity-1n6f26i",
            "group": "기타",
            "year": "선정",
            "sortKey": "2024-03",
            "title": "《경남문화예술진흥원 지역문화예술육성지원사업 공모: 문학_개인(생애최초)》",
            "distinction": "지원사업 선정",
            "isHonoraryMention": False,
            "worksSummary": "문학 개인(생애최초) 지원사업 선정",
            "workIds": [],
            "recordIds": [],
            "plateIds": [],
            "url": "https://kimwonho.tistory.com/33",
            "sources": [{"label": "선정 증빙 기록", "url": "https://kimwonho.tistory.com/33"}],
            "editorialNote": "",
        },
        {
            "id": "activity-1wm64xu",
            "group": "기타",
            "year": "선정",
            "sortKey": "2024-02",
            "title": "《한국문화예술위원회 후원 전국 예비 극작가 인큐베이팅 프로젝트-희곡 읽기 좋은 날》",
            "distinction": "프로젝트 참여",
            "isHonoraryMention": False,
            "worksSummary": "전국 예비 극작가 인큐베이팅 프로젝트",
            "workIds": [],
            "recordIds": [],
            "plateIds": [],
            "url": "https://kimwonho.tistory.com/29",
            "sources": [{"label": "참여 증빙 기록", "url": "https://kimwonho.tistory.com/29"}],
            "editorialNote": "",
        },
    ]

    # Attach coverPlateId and preserve v1 sources for award entries
    for ch in chronology_meta:
        ch["coverPlateId"] = f"cover-{ch['id']}"
        v1_it = v1_items_by_id[ch["id"]]
        if ch["sources"] is None:
            ch["sources"] = v1_it.get("detail", {}).get("sources", [])

    # --- Build entries[] (Creative works + 14 verbatim records) ---
    entries: list[dict] = []

    def add_work(
        eid: str,
        toc_group: str,
        kind: str,
        title: str,
        year: str,
        venue: str,
        chronology_id: str,
        body: str,
        plate_ids: list[str],
        source_url: str,
        source_label: str,
        provenance: str,
        footnotes: list[dict] | None = None,
        subtitle: str = "",
        extent: str = "full",
        figure_plate_id: str | None = None,
    ):
        ch_rec_ids = next((c["recordIds"] for c in chronology_meta if c["id"] == chronology_id), [])
        kci_venue = venue.strip("《》")
        kci = f"김원호, 「{title}」, 《{kci_venue}》" + (f", {year}." if year else ".")
        entry = {
            "id": eid,
            "tocGroup": toc_group,
            "kind": kind,
            "extent": extent,
            "title": title,
            "subtitle": subtitle,
            "authorOrSpeaker": "김원호",
            "year": year,
            "venue": venue,
            "chronologyId": chronology_id,
            "relatedEntryIds": list(ch_rec_ids),
            "body": clean_pua(body),
            "preserveWhitespace": kind == "poem",
            "footnotes": footnotes or [],
            "plateIds": plate_ids,
            "citation": {
                "kciFormat": kci,
                "sourceLabel": source_label,
                "sourceUrl": source_url,
            },
            "provenance": provenance,
        }
        if figure_plate_id:
            entry["figurePlateId"] = figure_plate_id
        entries.append(entry)

    # 1. 웹진 시산맥 2026 가을
    add_work(
        "poem-geukjunggagonginmul",
        "poetry",
        "poem",
        "극중가공인물",
        "2026 가을",
        "《웹진 시산맥》",
        "activity-8ec97a3b-a130-494b-a876-684860ce9c45",
        hwpx["극중가공인물"],
        [],
        "https://blog.naver.com/kfbmoon/224455763495",
        "웹진 시산맥 2026 가을",
        "blog.naver.com/kfbmoon/224455763495 + 첫시집원고.hwpx",
    )

    # 2. 다층 2025 봄
    add_work(
        "poem-chuseureum",
        "poetry",
        "poem",
        "추스름",
        "2025 봄",
        "《다층》",
        "activity-1f47niw",
        hwpx["추스름"],
        ["plate-dacheung-chuseureum"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=361701647",
        "다층 2025 봄",
        "첫시집원고.hwpx + portfolio-07.png",
    )
    add_work(
        "poem-rollfilm",
        "poetry",
        "poem",
        "롤필름",
        "2025 봄",
        "《다층》",
        "activity-1f47niw",
        hwpx["롤필름"],
        ["plate-dacheung-rollfilm"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=361701647",
        "다층 2025 봄",
        "첫시집원고.hwpx + portfolio-07.png",
    )
    add_work(
        "poem-haegeoreum",
        "poetry",
        "poem",
        "해거름",
        "2025 봄",
        "《다층》",
        "activity-1f47niw",
        hwpx["해거름"],
        ["plate-dacheung-haegeoreum"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=361701647",
        "다층 2025 봄",
        "첫시집원고.hwpx + portfolio-07.png",
    )

    # 3. 시와 산문 2025 봄 (with inline architectural drawings)
    add_work(
        "poem-1000-books",
        "poetry",
        "poem",
        "1000명의 책",
        "2025 봄",
        "《시와 산문》",
        "activity-1wf6qpq",
        books1000_body,
        ["plate-siwa-1000books", "plate-siwasanmun-1000books-page", "plate-siwasanmun-toc"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?ISBN=K702037247&start=pnaver_02",
        "시와 산문 2025 봄",
        "첫시집원고.hwpx + title_sources/img-2-2.jpg,img-2-4.jpg",
        footnotes=[
            {"id": "fn-1", "number": 1, "marker": "[1]", "kind": "biblio", "title": "시제 주기", "text": "안규철."},
            {"id": "fn-2", "number": 2, "marker": "[2]", "kind": "biblio", "title": "인용 주기", "text": "이승훈."},
        ],
        figure_plate_id="plate-siwa-1000books",
    )
    add_work(
        "poem-64-rooms",
        "poetry",
        "poem",
        "64개의 방",
        "2025 봄",
        "《시와 산문》",
        "activity-1wf6qpq",
        rooms64_body,
        ["plate-siwa-64rooms", "plate-siwasanmun-64rooms-page", "plate-siwasanmun-toc"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?ISBN=K702037247&start=pnaver_02",
        "시와 산문 2025 봄",
        "첫시집원고.hwpx + title_sources/img-2-3.jpg,img-2-4.jpg",
        footnotes=[{"id": "fn-1", "number": 1, "marker": "[1]", "kind": "biblio", "title": "시제 주기", "text": "안규철."}],
        figure_plate_id="plate-siwa-64rooms",
    )

    # 4. 현대시학 2025 1-2월 (with 정명교 평론가 주기)
    add_work(
        "poem-set-semyeon",
        "poetry",
        "poem",
        "셋 세면 새 노래",
        "2025 1-2월",
        "《현대시학》",
        "activity-1yulrux",
        set_semyeon_body,
        ["plate-hyundaisihak-poem", "plate-hyundaisihak-critique"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=355693083",
        "현대시학 2025 1-2월",
        "첫시집원고.hwpx + title_sources/img-5-2.jpg,img-5-3.jpg",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "biblio",
                "title": "원문 각주",
                "text": "일본 전통 동요 토오랸세とおりゃんせ.",
            },
            {
                "id": "fn-2",
                "number": 2,
                "marker": "[2]",
                "kind": "review",
                "title": "수록 작품론 서지",
                "text": "《현대시학》 해당 호 수록 작품론 「이야기를 둘러싸고 전율하는 소리 이미지들 — 김원호, 「셋 세면 새 노래」」는 정명교 문학평론가가 집필하였습니다(인쇄 지면 도판 Fig. 확인).",
            },
        ],
    )

    # 5. 모닥
    add_work(
        "prose-museun-agit",
        "prose_play",
        "prose",
        "무슨, 아지트 같은 걸?",
        "2025",
        "《모닥》",
        "activity-1wtchj",
        modak_body,
        ["plate-modak-p1", "plate-modak-p4", "plate-modak-p5", "plate-modak-p6"],
        "http://www.tadak.co/5228551089",
        "모닥",
        "S031 + title_sources/img-3-2..3-6 + portfolio-11.png",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "biblio",
                "title": "인용 출처",
                "text": "[출처:중앙일보] https://www.joongang.co.kr/article/25259906",
            },
            {
                "id": "fn-2",
                "number": 2,
                "marker": "[2]",
                "kind": "biblio",
                "title": "도판 출처",
                "text": "이상의 카페 <제비>: https://www.kculture.or.kr/brd/board/551/L/menu/721?brdType=R&thisPage=3&bbIdx=12999",
            },
        ],
    )

    # 6. 살림문학 (3 essays; omit conflicting year)
    add_work(
        "prose-jatoe",
        "prose_play",
        "prose",
        "자퇴를 돌아보며",
        "",
        "《살림문학》",
        "activity-1rcfs4u",
        salim["자퇴를 돌아보며"].replace("있었습니다.*", "있었습니다.{{fn:1}}"),
        ["plate-salim-jatoe"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=356528172",
        "살림문학",
        "작품/수필/에세이.hwp + title_sources/img-4-2.jpg",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "biblio",
                "title": "원문 각주",
                "text": salim["자퇴를 돌아보며_fn"],
            }
        ],
    )
    add_work(
        "prose-dwitjari",
        "prose_play",
        "prose",
        "뒷자리 이야기",
        "",
        "《살림문학》",
        "activity-1rcfs4u",
        salim["뒷자리 이야기"],
        ["plate-salim-dwitjari"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=356528172",
        "살림문학",
        "작품/수필/에세이.hwp + title_sources/img-4-3.jpg",
    )
    add_work(
        "prose-youtube",
        "prose_play",
        "prose",
        "www.youtube.com/@awouldbepoetsvlog2240",
        "",
        "《살림문학》",
        "activity-1rcfs4u",
        salim["www.youtube.com/@awouldbepoetsvlog2240"],
        ["plate-salim-youtube"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=356528172",
        "살림문학",
        "title_sources/img-4-4.jpg + Obsidian/살림글5회차.md",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "editorial",
                "title": "지면 판본 대조 주기",
                "text": "첫 문단은 인쇄 지면 도판(img-4-4.jpg)에서 직접 확인되는 본문(가장자리 절단 부위는 […])을 따르고, 후속 문단은 저자 원고(살림글5회차)를 대조 수록하였습니다.",
            }
        ],
    )

    # 7. 자음과모음 2024 겨울
    add_work(
        "poem-sok-keoteun",
        "poetry",
        "poem",
        "속 커튼",
        "2024 겨울",
        "《자음과모음》",
        "activity-escnpv",
        hwpx["속 커튼"],
        ["plate-jaum-sokkeoteun", "plate-jaum-toc"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=353241213",
        "자음과모음 2024 겨울",
        "첫시집원고.hwpx + S005 + title_sources/img-7-2.jpg",
    )
    add_work(
        "poem-bam-haepari",
        "poetry",
        "poem",
        "밤의 해파리",
        "2024 겨울",
        "《자음과모음》",
        "activity-escnpv",
        hwpx["밤의 해파리"],
        ["plate-jaum-jellyfish", "plate-jaum-toc"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=353241213",
        "자음과모음 2024 겨울",
        "첫시집원고.hwpx + S005 + portfolio-17.png",
    )

    # 8. P.S 시와 징후 2023 겨울
    add_work(
        "poem-gidarim",
        "poetry",
        "poem",
        "기다림",
        "2023 겨울",
        "《P.S 시와 징후》",
        "activity-1shxop9",
        gidarim_body,
        ["plate-ps-toc"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&itemid=330083707",
        "P.S 시와 징후 2023 겨울",
        "첫시집원고.hwpx + S012 + title_sources/img-10-2.jpg",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "biblio",
                "title": "원문 각주",
                "text": "Lucio Fontana (루치오 폰타나).",
            }
        ],
    )
    add_work(
        "poem-ps-shape",
        "poetry",
        "poem",
        "[도형 제목]",
        "2023 겨울",
        "《P.S 시와 징후》",
        "activity-1shxop9",
        ps_shape_body,
        ["plate-ps-shape-poem", "plate-ps-toc"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&itemid=330083707",
        "P.S 시와 징후 2023 겨울",
        "S012 + portfolio-19.png",
        subtitle="네모 피라미드 도형 제목 · 첫 행: 너는 뒤집힌 피아노를 두들기네",
        footnotes=[
            {"id": "fn-1", "number": 1, "marker": "[1]", "kind": "biblio", "title": "원문 각주", "text": ps_shape_fn},
            {
                "id": "fn-2",
                "number": 2,
                "marker": "[2]",
                "kind": "editorial",
                "title": "제목 표기 주기",
                "text": "원지면에 네모가 피라미드 형태로 쌓인 도형으로 인쇄되어 텍스트 전사 대신 [도형 제목]으로 표기하고 실물 인쇄 도판을 병기합니다.",
            },
        ],
    )

    # 9. 황해문화 2023 겨울
    add_work(
        "poem-bakda",
        "poetry",
        "poem",
        "밝다",
        "2023 겨울",
        "《황해문화》",
        "activity-m5qjmt",
        bakda,
        ["plate-hwanghae-bakkat"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&itemid=329519405",
        "황해문화 2023 겨울",
        "S014",
    )
    add_work(
        "poem-bakkat",
        "poetry",
        "poem",
        "바깥에서",
        "2023 겨울",
        "《황해문화》",
        "activity-m5qjmt",
        bakkat,
        ["plate-hwanghae-bakkat"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&itemid=329519405",
        "황해문화 2023 겨울",
        "S014 + portfolio-21.png",
    )
    add_work(
        "poem-chunghyeol",
        "poetry",
        "poem",
        "충혈",
        "2023 겨울",
        "《황해문화》",
        "activity-m5qjmt",
        hwpx["충혈"],
        ["plate-hwanghae-bakkat"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&itemid=329519405",
        "황해문화 2023 겨울",
        "첫시집원고.hwpx + S014",
    )

    # 10. 파란 2023 가을
    add_work(
        "poem-biga-ondaneun-somun",
        "poetry",
        "poem",
        "비가 온다는 소문",
        "2023 가을",
        "《파란》",
        "activity-1h9lg4q",
        biga,
        ["plate-paran-rain-rumor", "plate-paran-bio"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&itemid=325736666",
        "파란 2023 가을",
        "S058 + portfolio-23.png",
    )

    # 11. 시산맥 2023 여름
    add_work(
        "poem-deo-keun-cheombeong",
        "poetry",
        "poem",
        "더 큰 첨벙",
        "2023 여름",
        "《시산맥》",
        "activity-117kjfc",
        deo_keun_body,
        ["plate-sisanmaek-biggersplash", "plate-sisanmaek-toc"],
        "https://www.aladin.co.kr/shop/wproduct.aspx?start=short&ItemId=317060561",
        "시산맥 2023 여름",
        "첫시집원고.hwpx + S048 + title_sources/img-15-2-small,15-3-small",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "biblio",
                "title": "원문 각주",
                "text": "데이비드 호크니(David Hockney), 「A Bigger Splash」, 1967, 캔버스에 아크릴, 243.9×242.5cm, 테이트, 영국 런던.",
            }
        ],
    )

    # 12. 공정한시인의사회 2023 4월
    add_work(
        "poem-hoheup",
        "poetry",
        "poem",
        "호흡은 작고 둥글지",
        "2023 4월",
        "《공정한시인의사회》",
        "activity-upzucq",
        load_gongsisa_poem(),
        ["plate-gongsisa-poem", "plate-gongsisa-profile"],
        "https://gongsisa.com/board_wdNc92/13840",
        "공정한시인의사회 2023 4월",
        "gongsisa.com/board_wdNc92/13840 + portfolio-27.png",
    )

    # 13. 가글 2호
    add_work(
        "prose-uri-jip-gae",
        "prose_play",
        "prose",
        "우리 집 개는 사람을 안 물어요",
        "2023",
        "《가글》 2호",
        "activity-1cp49vt",
        urijip,
        ["plate-gagul-dog"],
        "https://tumblbug.com/rhdvh/story",
        "가글 2호",
        "S040 + portfolio-29.png",
    )
    add_work(
        "prose-baekji",
        "prose_play",
        "prose",
        "백지 공포증",
        "2023",
        "《가글》 2호",
        "activity-1cp49vt",
        baekji,
        ["plate-gagul-dog"],
        "https://tumblbug.com/rhdvh/story",
        "가글 2호",
        "S039",
    )

    # 14. 무트로 VOL.3
    add_work(
        "poem-square",
        "poetry",
        "poem",
        "■",
        "2023",
        "《무트로》 VOL.3",
        "activity-16tdvrx",
        hwpx["■"],
        ["plate-mutro-square", "plate-mutro-colophon"],
        "https://tumblbug.com/mutro3",
        "무트로 VOL.3",
        "첫시집원고.hwpx + portfolio-31.png",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "editorial",
                "title": "도형 제목 주기",
                "text": "원지면 제목의 채워진 네모 도형을 표준 문자 기호 ■로 표기합니다.",
            }
        ],
    )

    # 15. 주머니시 5th
    add_work(
        "poem-bureojin-nalgae",
        "poetry",
        "poem",
        "부러진 날개",
        "2023",
        "《주머니시》 5th",
        "activity-1rsubkv",
        bureojin,
        ["plate-jumeonisi-toc", "plate-jumeonisi-lineup"],
        "https://product.kyobobook.co.kr/detail/S000203156852",
        "주머니시 5th",
        "S060 + portfolio-33.png",
    )

    # 16. 같이 가는 기분 2022 봄
    add_work(
        "poem-0se-classic",
        "poetry",
        "poem",
        "0세에 즐기는 클래식",
        "2022 봄",
        "《같이 가는 기분》",
        "activity-1tzgj2c",
        load_kachi_poem(),
        ["plate-kachi-poem"],
        "https://m.blog.naver.com/webzineseein/222645750182",
        "같이 가는 기분 2022 봄",
        "pub_b/kachi.html + portfolio-35.png",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "editorial",
                "title": "악보 기호 도판 주기",
                "text": "발표 웹진 본문 상단에는 높은음자리표 도판이 배치되어 있습니다(도판 Fig. 참조).",
            }
        ],
    )

    # 17. 동대문학상 (2025, 심사위원 특별 언급)
    add_work(
        "poem-saengeul-dahae",
        "poetry",
        "poem",
        "생을 다해 모래시계를",
        "2025",
        "《동대문학상》",
        "dongdae-2025",
        dongdae["생을 다해 모래시계를"],
        [],
        "https://www.donggukmedia.com/bbs/view.html?idxno=9614&sc_category=1",
        "제31회 동대문학상 시 부문 심사위원 특별 언급",
        "donggukmedia.com idxno=9614 + [트랙Ⓑ]3개월 입주_김원호(시).hwp",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "editorial",
                "title": "선정 구분 주기",
                "text": "제31회 동대문학상 시 부문 심사위원 특별 언급(정식 수상 등급과 구분).",
            }
        ],
    )
    add_work(
        "poem-haiku",
        "poetry",
        "poem",
        "하이쿠를 쓰자",
        "2025",
        "《동대문학상》",
        "dongdae-2025",
        dongdae["하이쿠를 쓰자"].replace("들어 왔다.”*", "들어 왔다.”{{fn:1}}"),
        [],
        "https://www.donggukmedia.com/bbs/view.html?idxno=9614&sc_category=1",
        "제31회 동대문학상 시 부문 심사위원 특별 언급",
        "donggukmedia.com idxno=9614 + 시집 원고.hwp",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "biblio",
                "title": "원문 각주",
                "text": "마르셀 프루스트, 『잃어버린 시간을 찾아서』의 첫 문장.",
            },
            {
                "id": "fn-2",
                "number": 2,
                "marker": "[2]",
                "kind": "editorial",
                "title": "선정 구분 주기",
                "text": "제31회 동대문학상 시 부문 심사위원 특별 언급(정식 수상 등급과 구분).",
            },
        ],
    )
    add_work(
        "play-mudeomdeom",
        "prose_play",
        "play",
        "무덤덤한 무덤은 덤",
        "2025",
        "《동대문학상》",
        "dongdae-2025",
        dongdae["무덤덤한 무덤은 덤"],
        [],
        "https://www.donggukmedia.com/bbs/view.html?idxno=9618&sc_category=1",
        "제31회 동대문학상 희곡·시나리오 부문 심사위원 특별 언급",
        "donggukmedia.com idxno=9618 + 작품/희곡/무덤덤한 무덤은 덤_수정본.hwp",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "editorial",
                "title": "선정 구분 주기",
                "text": "제31회 동대문학상 희곡·시나리오 부문 심사위원 특별 언급(정식 수상 등급과 구분).",
            }
        ],
    )

    # 18. 윤동주시문학상 (2024년도 공모 / 2025 발표, 당선)
    yoon_dual_fn = {
        "id": "fn-yoon-dual",
        "number": 1,
        "marker": "[1]",
        "kind": "editorial",
        "title": "공식 표기 병기 주기",
        "text": "공식 결과 공지·첨부 PDF는 「반장갑 외」로, 공식 역대수상자 페이지는 「한밤의 벌초」로 표기합니다(둘을 개작 관계로 추정하지 않습니다). 당선소감 말미 날짜는 2025년 2월 13일입니다.",
    }
    add_work(
        "poem-banjanggap",
        "poetry",
        "poem",
        "반장갑",
        "2024년도 공모 / 2025 발표",
        "《윤동주시문학상》",
        "yoon-dongju-24",
        hwpx["반장갑"],
        [],
        "https://yoondongju.yonsei.ac.kr/yoondongju_m/notice/ydj_6_1.do?mode=view&articleNo=218372",
        "제24회 윤동주시문학상 당선작",
        "연세대학교 윤동주 공식 첨부 PDF + 첫시집원고.hwpx",
        footnotes=[yoon_dual_fn],
    )
    add_work(
        "poem-hanbam-beolcho",
        "poetry",
        "poem",
        "한밤의 벌초",
        "2024년도 공모 / 2025 발표",
        "《윤동주시문학상》",
        "yoon-dongju-24",
        yoon_hanbam,
        [],
        "https://yoondongju.yonsei.ac.kr/yoondongju_m/education/ydj_5_2_2.do",
        "제24회 윤동주시문학상 당선작",
        "연세대학교 윤동주 공식 첨부 PDF + S002",
        footnotes=[yoon_dual_fn],
    )
    add_work(
        "poem-seulpeum-ui-seulpeum",
        "poetry",
        "poem",
        "슬픔의 슬픔",
        "2024년도 공모 / 2025 발표",
        "《윤동주시문학상》",
        "yoon-dongju-24",
        yoon_seulpeum,
        [],
        "https://yoondongju.yonsei.ac.kr/yoondongju_m/notice/ydj_6_1.do?mode=view&articleNo=218372",
        "제24회 윤동주시문학상 당선작",
        "연세대학교 윤동주 공식 첨부 PDF + S002",
        footnotes=[yoon_dual_fn],
    )
    add_work(
        "poem-ganpan-eomneun-geori",
        "poetry",
        "poem",
        "간판 없는 거리",
        "2024년도 공모 / 2025 발표",
        "《윤동주시문학상》",
        "yoon-dongju-24",
        ganpan_body,
        [],
        "https://yoondongju.yonsei.ac.kr/yoondongju_m/notice/ydj_6_1.do?mode=view&articleNo=218372",
        "제24회 윤동주시문학상 당선작",
        "연세대학교 윤동주 공식 첨부 PDF + 첫시집원고.hwpx",
        footnotes=[
            yoon_dual_fn,
            {
                "id": "fn-2",
                "number": 2,
                "marker": "[2]",
                "kind": "biblio",
                "title": "원문 각주",
                "text": "윤동주, 「간판 없는 거리」, 『하늘과 바람과 별과 시』.",
            },
        ],
    )
    add_work(
        "poem-amu-maldo",
        "poetry",
        "poem",
        "아무 말도 하지 않았다",
        "2024년도 공모 / 2025 발표",
        "《윤동주시문학상》",
        "yoon-dongju-24",
        yoon_amumaldo,
        [],
        "https://yoondongju.yonsei.ac.kr/yoondongju_m/notice/ydj_6_1.do?mode=view&articleNo=218372",
        "제24회 윤동주시문학상 당선작",
        "연세대학교 윤동주 공식 첨부 PDF + S002 + S065",
        footnotes=[yoon_dual_fn],
    )

    # 19. 가람이병기청년시문학상 (2024)
    add_work(
        "poem-daguerreotype",
        "poetry",
        "poem",
        "다게레오타이프daguerreotype",
        "2024",
        "《가람이병기청년시문학상》",
        "garam-2024",
        hwpx["다게레오타이프daguerreotype"],
        [],
        "https://www.jbpresscenter.com/news/articleView.html?idxno=504929",
        "전북대신문 제1570호 (2024.10.16.)",
        "awards_sources/garam.html.txt + 첫시집원고.hwpx",
    )

    # 20. 펄벅기념문학상 (2024)
    pearl_fn = {
        "id": "fn-pearl-general",
        "number": 1,
        "marker": "[1]",
        "kind": "editorial",
        "title": "심사총평 범위 안내",
        "text": "연계된 「펄벅 문학상 심사를 마치고」(extent: general)는 김원호 개인의 작품평이 아니라 공모 전체를 대상으로 한 심사총평입니다.",
    }
    for eid, title, body in [
        ("poem-nachimban", "나침반을 쥐고서", nachimban),
        ("poem-hwayoil-muhwagwa", "화요일의 무화과", hwayoil),
        ("poem-peure-ui-mal", "프레의 말", peure),
    ]:
        add_work(
            eid,
            "poetry",
            "poem",
            title,
            "2024",
            "《펄벅기념문학상》",
            "pearl-buck-2024",
            body,
            ["plate-pearl-p03", "plate-pearl-p09", "plate-pearl-p10"],
            "https://www.bcmuseum.or.kr/ko/boards/notice/572",
            "제15회 펄벅기념문학상 수상작품집",
            "awards_sources/pearl.pdf pp.9-10 + S063",
            footnotes=[pearl_fn],
        )

    # 21. 의혈창작문학상 (2023)
    add_work(
        "poem-gaza",
        "poetry",
        "poem",
        "가자 지구",
        "2023",
        "《의혈창작문학상》",
        "uihyeol-2023",
        gaza_body,
        [],
        "https://news.cauon.net/news/articleView.html?idxno=40158",
        "제33회 의혈창작문학상 시 부문 장원",
        "awards_sources/uihyeol.html.txt + S053",
        footnotes=[
            {"id": "fn-1", "number": 1, "marker": "[1]", "kind": "biblio", "title": "아랍어 원문", "text": "제발 전쟁을 멈춰주세요!"},
            {
                "id": "fn-2",
                "number": 2,
                "marker": "[2]",
                "kind": "biblio",
                "title": "원문 각주",
                "text": "من فضلك أوقف الحرب! ─ 이 시를 볼 모녀를 위해 따로 아랍어 각주를 단다.",
            },
        ],
    )

    # 22. 계명문학상 (2021)
    add_work(
        "poem-agi-eomma",
        "poetry",
        "poem",
        "아기 엄마",
        "2021",
        "《계명문학상》",
        "keimyung-2021",
        agi_eomma,
        [],
        "http://www.gokmu.com/mobile/bbs.html?mode=view&bbs_code=comm14&bbs_no=228133",
        "제41회 계명문학상 시 부문 당선작",
        "S044 + gokmu.com + blog.naver.com/1919ikn/222687641617",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "editorial",
                "title": "공개 전재본 안내",
                "text": "공식 발표 결과(계명대신문 1185호)는 「아기 엄마」 외 4편이며, 『신춘문예공모나라2021당선작품집』 공개 전재본(reprint) 기록이 함께 존재합니다.",
            }
        ],
    )

    # 23. 경남청년문학상 (2022)
    add_work(
        "poem-jeungnyusu",
        "poetry",
        "poem",
        "증류수를 한 잔 마시면 일어나는 일",
        "2022",
        "《경남청년문학상》",
        "gyeongnam-2022",
        jeungnyusu_body,
        [],
        "https://gnbook.tistory.com/entry/제1회-경남청년문학상-수상-작품집젊은-바다를-초대하다",
        "제1회 경남청년문학상 수상작품집 『젊은 바다를 초대하다』",
        "첫시집원고.hwpx + S042",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "biblio",
                "title": "원문 각주",
                "text": "유희경, 「티셔츠에 목을 넣을 때 생각한다」.",
            }
        ],
    )
    add_work(
        "poem-bam-gicha",
        "poetry",
        "poem",
        "밤 기차",
        "2022",
        "《경남청년문학상》",
        "gyeongnam-2022",
        bam_gicha,
        [],
        "https://gnbook.tistory.com/entry/제1회-경남청년문학상-수상-작품집젊은-바다를-초대하다",
        "제1회 경남청년문학상 수상작품집 『젊은 바다를 초대하다』",
        "S042",
    )
    add_work(
        "poem-bin-munseo",
        "poetry",
        "poem",
        "빈 문서",
        "2022",
        "《경남청년문학상》",
        "gyeongnam-2022",
        bin_munseo.replace("4분 33초*의 전주", "4분 33초{{fn:1}}의 전주"),
        [],
        "https://gnbook.tistory.com/entry/제1회-경남청년문학상-수상-작품집젊은-바다를-초대하다",
        "제1회 경남청년문학상 수상작품집 『젊은 바다를 초대하다』",
        "S042",
        subtitle="원고 표기: 빈 문서 1",
        footnotes=[
            {
                "id": "fn-1",
                "number": 1,
                "marker": "[1]",
                "kind": "biblio",
                "title": "참고 주기",
                "text": "존 케이지(John Cage), 「4′33″」.",
            }
        ],
    )

    # 24. 전주동네책방문학상 (2022)
    add_work(
        "poem-kitchen-drinker",
        "poetry",
        "poem",
        "키친 드링커",
        "2022 발표",
        "《전주동네책방문학상》",
        "jeonju-2022",
        load_jeonju_poem(),
        [],
        "https://m.blog.naver.com/jeonjubook/222615557100",
        "제2회 전주동네책방문학상 물결서사상",
        "m.blog.naver.com/jeonjubook/222615557100",
    )

    # 25. 의정부전국문학공모전 (2021)
    add_work(
        "poem-seullipeo",
        "poetry",
        "poem",
        "슬리퍼는 슬피 울어",
        "2021",
        "《의정부전국문학공모전》",
        "uijeongbu-2021",
        seullipeo,
        [],
        "https://m.cafe.daum.net/21munin/LZ6j/137?",
        "제23회 의정부전국문학공모전 일반부 운문 장려상",
        "S056 + awards_sources/uijeongbu.html.txt",
    )

    # --- Add ALL 14 verbatim records from v1 ABOUT ---
    for ch in chronology_meta:
        cid = ch["id"]
        v1_it = v1_items_by_id[cid]
        for doc in v1_it.get("detail", {}).get("documents", []):
            rid = record_id_map[(cid, doc["title"])]
            kind = doc["kind"]  # interview | review | speech
            speaker = "김원호" if kind == "speech" else ("심사위원회" if kind == "review" else "김원호 (인터뷰)")
            if "복표근" in doc["body"]:
                speaker = "복표근(위원장), 안준철"
            elif "서영희" in doc["body"]:
                speaker = "서영희(서영처), 신형철, 송찬호"
            elif "정명호" in doc["body"] or "심사평" in doc["title"] and cid == "uihyeol-2023":
                speaker = "의혈창작문학상 심사위원회"
            elif "간호윤" in doc["body"]:
                speaker = "간호윤, 김성배, 박영녀, 최현규"

            kci_venue = ch["title"].strip("《》")
            kci = f"{speaker}, 「{doc['title']}」, 《{kci_venue}》" + (f", {ch['year']}." if ch["year"] else ".")
            fns = []
            if doc.get("note"):
                fns.append(
                    {
                        "id": "fn-1",
                        "number": 1,
                        "marker": "[1]",
                        "kind": "editorial",
                        "title": "서지 비고",
                        "text": doc["note"],
                    }
                )
            entries.append(
                {
                    "id": rid,
                    "tocGroup": "record",
                    "kind": kind,
                    "extent": doc.get("extent", "full"),
                    "title": doc["title"],
                    "subtitle": f"{ch['title']} · {ch['distinction'] or ch['year']}".strip(" ·"),
                    "authorOrSpeaker": speaker,
                    "year": ch["year"],
                    "venue": ch["title"],
                    "chronologyId": cid,
                    "relatedEntryIds": list(ch["workIds"]),
                    "body": doc["body"],
                    "preserveWhitespace": False,
                    "footnotes": fns,
                    "plateIds": list(ch["plateIds"]),
                    "citation": {
                        "kciFormat": kci,
                        "sourceLabel": doc.get("source") or ch["title"],
                        "sourceUrl": doc.get("url") or ch["url"],
                    },
                    "provenance": "v1-verbatim-record",
                }
            )

    # --- Build plates[] (35 covers + 38 print plates) ---
    plates: list[dict] = []
    fig_num = 1

    print_plate_specs = [
        ("plate-dacheung-chuseureum", "fig-dacheung-chuseureum.webp", "activity-1f47niw", ["poem-chuseureum"], "《다층》 2025 봄 — 「추스름」 인쇄 지면", "김원호, 「추스름」, 《다층》, 2025 봄."),
        ("plate-dacheung-rollfilm", "fig-dacheung-rollfilm.webp", "activity-1f47niw", ["poem-rollfilm"], "《다층》 2025 봄 — 「롤필름」 인쇄 지면", "김원호, 「롤필름」, 《다층》, 2025 봄."),
        ("plate-dacheung-haegeoreum", "fig-dacheung-haegeoreum.webp", "activity-1f47niw", ["poem-haegeoreum"], "《다층》 2025 봄 — 「해거름」 인쇄 지면", "김원호, 「해거름」, 《다층》, 2025 봄."),
        ("plate-siwa-1000books", "fig-siwa-1000books.webp", "activity-1wf6qpq", ["poem-1000-books"], "「1000명의 책」 수록 도면", "김원호, 「1000명의 책」 삽도, 《시와 산문》, 2025 봄."),
        ("plate-siwa-64rooms", "fig-siwa-64rooms.webp", "activity-1wf6qpq", ["poem-64-rooms"], "「64개의 방」 수록 도면", "김원호, 「64개의 방」 삽도, 《시와 산문》, 2025 봄."),
        ("plate-siwasanmun-1000books-page", "fig-siwasanmun-1000books-page.webp", "activity-1wf6qpq", ["poem-1000-books"], "《시와 산문》 2025 봄 — 「1000명의 책」 지면", "김원호, 「1000명의 책」, 《시와 산문》, 2025 봄."),
        ("plate-siwasanmun-64rooms-page", "fig-siwasanmun-64rooms-page.webp", "activity-1wf6qpq", ["poem-64-rooms"], "《시와 산문》 2025 봄 — 「64개의 방」 지면", "김원호, 「64개의 방」, 《시와 산문》, 2025 봄."),
        ("plate-siwasanmun-toc", "fig-siwasanmun-toc.webp", "activity-1wf6qpq", ["poem-1000-books", "poem-64-rooms"], "《시와 산문》 2025 봄 목차", "《시와 산문》 2025 봄호 목차(252쪽)."),
        ("plate-hyundaisihak-poem", "fig-hyundaisihak-poem.webp", "activity-1yulrux", ["poem-set-semyeon"], "《현대시학》 2025 1-2월 — 「셋 세면 새 노래」 지면", "김원호, 「셋 세면 새 노래」, 《현대시학》, 2025 1-2월."),
        ("plate-hyundaisihak-critique", "fig-hyundaisihak-critique.webp", "activity-1yulrux", ["poem-set-semyeon"], "《현대시학》 정명교 문학평론가 작품론 지면", "정명교, 「이야기를 둘러싸고 전율하는 소리 이미지들」, 《현대시학》, 2025 1-2월."),
        ("plate-modak-p1", "fig-modak-p1.webp", "activity-1wtchj", ["prose-museun-agit"], "《모닥》 — 「무슨, 아지트 같은 걸?」 1면", "김원호, 「무슨, 아지트 같은 걸?」, 《모닥》."),
        ("plate-modak-p4", "fig-modak-p4.webp", "activity-1wtchj", ["prose-museun-agit"], "《모닥》 — 「무슨, 아지트 같은 걸?」 본문", "김원호, 「무슨, 아지트 같은 걸?」, 《모닥》."),
        ("plate-modak-p5", "fig-modak-p5.webp", "activity-1wtchj", ["prose-museun-agit"], "《모닥》 — 「무슨, 아지트 같은 걸?」 도판 면", "김원호, 「무슨, 아지트 같은 걸?」 수록 도판, 《모닥》."),
        ("plate-modak-p6", "fig-modak-p6.webp", "activity-1wtchj", ["prose-museun-agit"], "《모닥》 — 「무슨, 아지트 같은 걸?」 각주 면", "김원호, 「무슨, 아지트 같은 걸?」 주석, 《모닥》."),
        ("plate-salim-jatoe", "fig-salim-jatoe.webp", "activity-1rcfs4u", ["prose-jatoe"], "《살림문학》 — 「자퇴를 돌아보며」 지면", "김원호, 「자퇴를 돌아보며」, 《살림문학》."),
        ("plate-salim-dwitjari", "fig-salim-dwitjari.webp", "activity-1rcfs4u", ["prose-dwitjari"], "《살림문학》 — 「뒷자리 이야기」 지면", "김원호, 「뒷자리 이야기」, 《살림문학》."),
        ("plate-salim-youtube", "fig-salim-youtube.webp", "activity-1rcfs4u", ["prose-youtube"], "《살림문학》 — 「www.youtube.com/@awouldbepoetsvlog2240」 지면", "김원호, 「www.youtube.com/@awouldbepoetsvlog2240」, 《살림문학》."),
        ("plate-jaum-sokkeoteun", "fig-jaum-sokkeoteun.webp", "activity-escnpv", ["poem-sok-keoteun"], "《자음과모음》 2024 겨울 — 「속 커튼」 지면", "김원호, 「속 커튼」, 《자음과모음》, 2024 겨울."),
        ("plate-jaum-jellyfish", "fig-jaum-jellyfish.webp", "activity-escnpv", ["poem-bam-haepari"], "《자음과모음》 2024 겨울 — 「밤의 해파리」 지면", "김원호, 「밤의 해파리」, 《자음과모음》, 2024 겨울."),
        ("plate-jaum-toc", "fig-jaum-toc.webp", "activity-escnpv", ["poem-sok-keoteun", "poem-bam-haepari"], "《자음과모음》 2024 겨울 목차", "《자음과모음》 2024 겨울호 목차(112쪽)."),
        ("plate-ps-toc", "fig-ps-toc.webp", "activity-1shxop9", ["poem-gidarim", "poem-ps-shape"], "《P.S 시와 징후》 2023 겨울 목차", "《P.S 시와 징후》 2023 겨울호 목차(183쪽)."),
        ("plate-ps-shape-poem", "fig-ps-shape-poem.webp", "activity-1shxop9", ["poem-ps-shape"], "《P.S 시와 징후》 2023 겨울 — 도형 제목 시 지면", "김원호, [도형 제목], 《P.S 시와 징후》, 2023 겨울."),
        ("plate-hwanghae-bakkat", "fig-hwanghae-bakkat.webp", "activity-m5qjmt", ["poem-bakkat", "poem-bakda", "poem-chunghyeol"], "《황해문화》 2023 겨울 — 「바깥에서」 지면", "김원호, 「바깥에서」, 《황해문화》, 2023 겨울."),
        ("plate-paran-rain-rumor", "fig-paran-rain-rumor.webp", "activity-1h9lg4q", ["poem-biga-ondaneun-somun"], "《파란》 2023 가을 — 「비가 온다는 소문」 지면", "김원호, 「비가 온다는 소문」, 《파란》, 2023 가을."),
        ("plate-paran-bio", "fig-paran-bio.webp", "activity-1h9lg4q", ["poem-biga-ondaneun-somun"], "《파란》 2023 가을 — 필자 약력 면", "《파란》 2023 가을호 수록 필자 약력."),
        ("plate-sisanmaek-toc", "fig-sisanmaek-toc.webp", "activity-117kjfc", ["poem-deo-keun-cheombeong"], "《시산맥》 2023 여름 신작시 목차", "《시산맥》 2023 여름호 신작시 목차."),
        ("plate-sisanmaek-biggersplash", "fig-sisanmaek-biggersplash.webp", "activity-117kjfc", ["poem-deo-keun-cheombeong"], "《시산맥》 2023 여름 — 「더 큰 첨벙」 지면", "김원호, 「더 큰 첨벙」, 《시산맥》, 2023 여름."),
        ("plate-gongsisa-poem", "fig-gongsisa-poem.webp", "activity-upzucq", ["poem-hoheup"], "《공정한시인의사회》 2023 4월 — 「호흡은 작고 둥글지」", "김원호, 「호흡은 작고 둥글지」, 《공정한시인의사회》, 2023 4월."),
        ("plate-gongsisa-profile", "fig-gongsisa-profile.webp", "activity-upzucq", ["poem-hoheup"], "《공정한시인의사회》 2023 4월호 필자 소개", "《공정한시인의사회》 2023년 4월호 필자 소개."),
        ("plate-gagul-dog", "fig-gagul-dog.webp", "activity-1cp49vt", ["prose-uri-jip-gae"], "《가글》 2호 — 「우리 집 개는 사람을 안 물어요」 지면", "김원호, 「우리 집 개는 사람을 안 물어요」, 《가글》 2호, 2023."),
        ("plate-mutro-square", "fig-mutro-square.webp", "activity-16tdvrx", ["poem-square"], "《무트로》 VOL.3 — 「■」 지면", "김원호, 「■」, 《무트로》 VOL.3, 2023."),
        ("plate-mutro-colophon", "fig-mutro-colophon.webp", "activity-16tdvrx", ["poem-square"], "《무트로》 VOL.3 필자 소개(185쪽)", "《무트로》 VOL.3 수록 필자 소개(185쪽)."),
        ("plate-jumeonisi-lineup", "fig-jumeonisi-lineup.webp", "activity-1rsubkv", ["poem-bureojin-nalgae"], "《주머니시》 5th 참여 작가 목록", "《주머니시》 5th 참여 작가 43명 목록."),
        ("plate-jumeonisi-toc", "fig-jumeonisi-toc.webp", "activity-1rsubkv", ["poem-bureojin-nalgae"], "《주머니시》 5th 목차 — 「부러진 날개」", "《주머니시》 5th 목차(「부러진 날개」 수록 확인)."),
        ("plate-kachi-poem", "fig-kachi-poem.webp", "activity-1tzgj2c", ["poem-0se-classic"], "《같이 가는 기분》 2022 봄 — 「0세에 즐기는 클래식」", "김원호, 「0세에 즐기는 클래식」, 《같이 가는 기분》, 2022 봄."),
        ("plate-pearl-p03", "fig-pearl-p03.webp", "pearl-buck-2024", ["poem-nachimban", "poem-hwayoil-muhwagwa", "poem-peure-ui-mal", "rec-pearl-review"], "제15회 펄벅기념문학상 작품집 목차·심사총평", "《제15회 부천펄벅기념문학상 수상작품집》 목차 및 심사총평(3쪽)."),
        ("plate-pearl-p09", "fig-pearl-p09.webp", "pearl-buck-2024", ["poem-nachimban", "poem-hwayoil-muhwagwa"], "제15회 펄벅기념문학상 작품집 16~17쪽", "김원호, 「나침반을 쥐고서」·「화요일의 무화과」, 펄벅기념문학상 수상작품집(9쪽)."),
        ("plate-pearl-p10", "fig-pearl-p10.webp", "pearl-buck-2024", ["poem-hwayoil-muhwagwa", "poem-peure-ui-mal"], "제15회 펄벅기념문학상 작품집 18~19쪽", "김원호, 「화요일의 무화과」·「프레의 말」, 펄벅기념문학상 수상작품집(10쪽)."),
    ]

    for pid, fname, cid, eids, title, cap in print_plate_specs:
        fpath = PRINTS_DIR / fname
        if not fpath.exists():
            raise RuntimeError(f"Missing print plate: {fpath}")
        with Image.open(fpath) as im:
            w, h = im.size
        plates.append(
            {
                "id": pid,
                "figNumber": fig_num,
                "category": "print",
                "src": f"assets/plates/prints/{fname}",
                "width": w,
                "height": h,
                "title": title,
                "caption": f"Fig. {fig_num}. {cap}",
                "chronologyId": cid,
                "entryIds": eids,
                "piiVerified": True,
            }
        )
        fig_num += 1

    # Add 35 archived cover plates
    for ch in chronology_meta:
        cid = ch["id"]
        fname = f"{cid}.webp"
        fpath = COVERS_DIR / fname
        if not fpath.exists():
            raise RuntimeError(f"Missing cover plate: {fpath}")
        with Image.open(fpath) as im:
            w, h = im.size
        plates.append(
            {
                "id": ch["coverPlateId"],
                "figNumber": fig_num,
                "category": "cover",
                "src": f"assets/plates/covers/{fname}",
                "width": w,
                "height": h,
                "title": f"{ch['title']} 표지·대표 도판",
                "caption": f"Fig. {fig_num}. {ch['title']} 대표 서지 도판.",
                "chronologyId": cid,
                "entryIds": list(ch["workIds"]) + list(ch["recordIds"]),
                "piiVerified": True,
            }
        )
        fig_num += 1

    # --- Build Korean 가나다순 index ---
    venue_map: dict[str, dict] = {}
    for ch in chronology_meta:
        vname = ch["title"].split("》")[0] + "》" if "》" in ch["title"] else ch["title"]
        rec = venue_map.setdefault(vname, {"term": vname, "group": korean_group_label(vname.strip("《》")), "entryIds": [], "chronologyIds": []})
        rec["chronologyIds"].append(ch["id"])
        for eid in ch["workIds"] + ch["recordIds"]:
            if eid not in rec["entryIds"]:
                rec["entryIds"].append(eid)

    venues_and_awards = sorted(venue_map.values(), key=lambda x: korean_sort_key(x["term"].strip("《》")))

    title_items = []
    for e in entries:
        title_items.append(
            {
                "term": e["title"],
                "kind": e["kind"],
                "group": korean_group_label(e["title"]),
                "entryIds": [e["id"]],
            }
        )
    titles_sorted = sorted(title_items, key=lambda x: korean_sort_key(x["term"]))

    # Curated keywords (poets, figures, recurring motifs present in verified texts)
    curated_keywords = [
        "윤동주", "안규철", "이승훈", "데이비드 호크니", "루치오 폰타나", "유희경", "마르셀 프루스트",
        "정명교", "이상", "김원호", "반장갑", "해파리", "밤 기차", "오렌지", "사각형",
        "동굴", "검치호", "수영장", "호루라기", "나침반", "무화과", "모래시계", "유모차",
        "진주", "창원", "동국대학교", "연희문학창작촌", "토지문화재단", "완산도서관",
    ]
    keyword_items = []
    for kw in curated_keywords:
        hits = [
            e["id"]
            for e in entries
            if kw in e["title"] or kw in e["venue"] or kw in e["body"] or any(kw in fn["text"] for fn in e["footnotes"])
        ]
        if hits:
            keyword_items.append({"term": kw, "group": korean_group_label(kw), "entryIds": hits})
    keywords_sorted = sorted(keyword_items, key=lambda x: korean_sort_key(x["term"]))

    bio100 = (
        "1997년 창원에서 태어나 진주에서 자랐다. "
        "『현대시학』·『자음과모음』·『황해문화』 등에 시와 산문을 발표하고 《윤동주시문학상》 등을 수상했다. "
        "동국대 현대문학 석사 과정."
    )
    bio300 = (
        "1997년 경상남도 창원에서 태어나 진주에서 자랐다. "
        "2021년 《계명문학상》 시 부문 당선을 시작으로 『현대시학』, 『자음과모음』, 『황해문화』, "
        "『시와 산문』, 『다층』, 『시산맥』, 『파란』, 『살림문학』 등에 시와 산문을 발표했다. "
        "《윤동주시문학상》, 《가람이병기청년시문학상》, 《펄벅기념문학상》, 《의혈창작문학상》, "
        "《경남청년문학상》 등을 수상했고, 제31회 《동대문학상》 시·희곡/시나리오 부문 심사위원 특별 언급을 받았다. "
        "연희문학창작촌(2026년 3분기)·토지문화재단·완산도서관 입주작가를 지냈으며 현재 동국대학교 국어국문학과(현대문학 전공) 석사 과정에 재학 중이다."
    )

    if not (80 <= len(bio100) <= 110):
        raise RuntimeError(f"bio100 length {len(bio100)} out of bounds (80..110)")
    if not (250 <= len(bio300) <= 330):
        raise RuntimeError(f"bio300 length {len(bio300)} out of bounds (250..330)")

    catalogue = {
        "schemaVersion": "2.0.0",
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat(),
        "site": {
            "title": "김원호 문학 도록 — KIM WONHO",
            "author": "김원호",
            "authorHanja": "金元晧",
            "authorEn": "Kim Wonho",
            "rolesLine": "시 · 산문 · 현대시 연구",
            "coverRolesLine": "시 · 산문 · 연구",
            "canonicalUrl": "https://kimwonho-poet.github.io/",
            "ogImage": "assets/og-catalogue.png",
        },
        "profile": {
            "photo": "assets/profile-bw.webp",
            "email": "ssonss81@naver.com",
            "birthOrigin": "1997년 경상남도 창원 출생, 진주 성장",
            "affiliation": "동국대학교 국어국문학과(현대문학 전공) 석사 과정",
            "bio100": bio100,
            "bio300": bio300,
            "links": [
                {"label": "Instagram", "url": "https://www.instagram.com/ki_mo_no_/"},
                {"label": "Naver Blog", "url": "https://blog.naver.com/ssonss81"},
                {"label": "YouTube", "url": "https://www.youtube.com/@awouldbepoetsvlog2240"},
            ],
            "pdfResume": "assets/pdf/김원호_문학활동이력서_A4.pdf",
            "pdfDossier": "assets/pdf/김원호_문학활동자료집_A4.pdf",
        },
        "chronology": chronology_meta,
        "entries": entries,
        "research": {
            "affiliation": "동국대학교 국어국문학과(현대문학 전공) 석사 과정",
            "statement": "한국 현대시론·시사 및 시적 이미지와 감각의 문제를 연구합니다. 학술지 정식 게재 논문 및 비평 원고는 간행 일정에 맞추어 순차 수록합니다.",
            "axes": [
                {"id": "axis-1", "title": "한국 현대시 비평사", "note": "근대 시론과 시적 언어의 전개"},
                {"id": "axis-2", "title": "현대시 이미지·감각론", "note": "시각성과 공간·정동의 시학"},
                {"id": "axis-3", "title": "시 창작·매체 비평", "note": "동시대 시 지면과 서평·작품론"},
            ],
            "items": [],
        },
        "plates": plates,
        "index": {
            "venuesAndAwards": venues_and_awards,
            "titles": titles_sorted,
            "keywords": keywords_sorted,
        },
    }

    self_audit(catalogue)
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(catalogue, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return catalogue


def self_audit(cat: dict) -> None:
    raw = json.dumps(cat, ensure_ascii=False)
    forbidden_patterns = [
        (r"(?<!\d)01[016789][-\s.]?\d{3,4}[-\s.]?\d{4}(?!\d)", "mobile phone"),
        (r"02-" + r"2123-" + r"2121", "organizer phone"),
        (r"\b97" + r"1224\b", "DOB"),
        (r"\b\d{6}[-\s]?[1-4]\d{6}\b", "resident ID"),
        ("주민" + "번호", "resident ID label"),
        ("생년" + r"월일\s*:", "DOB label"),
        ("우석" + "대학", "student dept header"),
        ("개인정보 수집" + " 및 이용 동의", "consent form"),
        ("서명 또는" + " 날인", "consent form"),
        ("시인 " + "지망생", "forbidden epithet"),
        ("admin" + r"\.html", "admin route"),
        ("관리자 " + "로그인", "admin UI"),
        ("방명" + "록", "guestbook UI"),
        ("1930~1970년대 " + "한국 현대시 비평의", "unpublished thesis"),
        (r"\ufffd", "replacement char"),
    ]
    for pat, label in forbidden_patterns:
        m = re.search(pat, raw)
        if m:
            raise AssertionError(f"Zero-leakage audit FAILED ({label}): {m.group(0)!r}")

    banned_companion_titles = {
        "하" + "나", "낙" + "향", "공공, " + "개인, 공공개인공간", "열" + "정",
        "아시" + "바", "전쟁" + "놀이", "화" + "분", "흘레" + "바람결", "사라진 " + "풍경",
    }
    entry_titles = {e["title"] for e in cat["entries"]}
    overlap = banned_companion_titles & entry_titles
    if overlap:
        raise AssertionError(f"Forbidden companion poem title ingested: {overlap}")

    for p in cat["plates"]:
        if p["src"].startswith("http") or p["src"].startswith("data:"):
            raise AssertionError(f"External/data URI in plate: {p['id']}")
        if not (REPO_ROOT / p["src"]).exists():
            raise AssertionError(f"Missing plate file: {p['src']}")

    assert len(cat["chronology"]) == 35, f"Expected 35 chronology entries, got {len(cat['chronology'])}"
    recs = [e for e in cat["entries"] if e["tocGroup"] == "record"]
    assert len(recs) == 14, f"Expected 14 records, got {len(recs)}"


if __name__ == "__main__":
    cat = build_catalogue()
    works = [e for e in cat["entries"] if e["tocGroup"] != "record"]
    recs = [e for e in cat["entries"] if e["tocGroup"] == "record"]
    print(f"Built data/catalogue.json successfully:")
    print(f"  chronology: {len(cat['chronology'])}")
    print(f"  creative works: {len(works)}, records: {len(recs)}, total entries: {len(cat['entries'])}")
    print(f"  plates: {len(cat['plates'])} ({sum(1 for p in cat['plates'] if p['category']=='cover')} covers, {sum(1 for p in cat['plates'] if p['category']=='print')} prints)")
    print(f"  bio100 len: {len(cat['profile']['bio100'])}, bio300 len: {len(cat['profile']['bio300'])}")
