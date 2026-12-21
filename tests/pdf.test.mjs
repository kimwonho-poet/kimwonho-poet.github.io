import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const RESUME_PDF = path.join(ROOT, 'assets', 'pdf', '김원호_문학활동이력서_A4.pdf');
const DOSSIER_PDF = path.join(ROOT, 'assets', 'pdf', '김원호_문학활동자료집_A4.pdf');
const PDF_CSS = path.join(ROOT, 'styles', 'pdf_bw.css');

function inspectPdf(pdfPath) {
  const py = `
import json, sys, fitz
doc = fitz.open(sys.argv[1])
pages = []
fonts = set()
non_gray = []
total_spans = 0
pure_black_spans = 0
replacement_chars = 0

for xref in range(1, doc.xref_length()):
    obj = doc.xref_object(xref, compressed=True)
    if "FontDescriptor" in obj or "FontName" in obj or "FontFamily" in obj or "BaseFont" in obj:
        for line in obj.splitlines():
            if any(k in line for k in ("/FontName", "/FontFamily", "/BaseFont")):
                fonts.add(line.strip())

for idx, page in enumerate(doc):
    rect = page.rect
    txt = page.get_text("text")
    replacement_chars += txt.count("\\ufffd")
    imgs = page.get_images()
    for f in page.get_fonts(full=True):
        if f[3] or f[4]:
            fonts.add(f[3] or f[4])
    d = page.get_text("dict")
    for block in d.get("blocks", []):
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                if not span.get("text", "").strip():
                    continue
                total_spans += 1
                c = int(span.get("color", 0))
                r = (c >> 16) & 255
                g = (c >> 8) & 255
                b = c & 255
                if r != g or g != b:
                    if len(non_gray) < 10:
                        non_gray.append({"page": idx + 1, "color": hex(c), "text": span["text"][:30]})
                if c == 0:
                    pure_black_spans += 1
    pages.append({
        "page": idx + 1,
        "width": round(rect.width, 2),
        "height": round(rect.height, 2),
        "textLen": len(txt.strip()),
        "imageCount": len(imgs),
        "text": txt,
    })

print(json.dumps({
    "pageCount": len(doc),
    "pages": pages,
    "fonts": sorted(fonts),
    "nonGray": non_gray,
    "totalSpans": total_spans,
    "pureBlackSpans": pure_black_spans,
    "replacementChars": replacement_chars,
}, ensure_ascii=False))
`;
  const stdout = execFileSync('python3', ['-c', py, pdfPath], {
    encoding: 'utf8',
    maxBuffer: 30 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

test('resume PDF is strictly 1 A4 portrait page with pure black KoPub typography and complete summary', () => {
  assert.ok(fs.existsSync(RESUME_PDF), 'Resume PDF must exist');
  const stat = fs.statSync(RESUME_PDF);
  assert.ok(stat.size > 10_000, `Resume PDF unexpectedly small: ${stat.size}`);

  const info = inspectPdf(RESUME_PDF);
  assert.equal(info.pageCount, 1, `Resume PDF must be strictly 1 page, got ${info.pageCount}`);

  const p1 = info.pages[0];
  assert.ok(
    Math.abs(p1.width - 595.28) < 2 && Math.abs(p1.height - 841.89) < 2,
    `Resume page must be A4 portrait (595.28x841.89pt), got ${p1.width}x${p1.height}`
  );
  assert.ok(p1.textLen > 200, 'Resume page text is unexpectedly sparse');
  assert.equal(info.replacementChars, 0, 'Resume PDF contains U+FFFD replacement glyphs');

  const hasKoPub = info.fonts.some((f) => /KoPub/i.test(f));
  assert.ok(hasKoPub, `Resume PDF must embed KoPub fonts; found: ${info.fonts.join(', ')}`);
  assert.deepEqual(info.nonGray, [], `Resume PDF must contain only grayscale/black text: ${JSON.stringify(info.nonGray)}`);
  assert.ok(
    info.totalSpans > 0 && info.pureBlackSpans / info.totalSpans >= 0.9,
    `Expected >=90% pure #000000 spans, got ${info.pureBlackSpans}/${info.totalSpans}`
  );

  const txt = p1.text;
  for (const required of [
    '김원호',
    '金元晧',
    '동국대학교',
    '윤동주',
    '한밤의 벌초',
    '반장갑',
    '심사위원 특별 언급',
    'kimwonho-poet.github.io',
    'ssonss81@naver.com',
  ]) {
    assert.ok(txt.includes(required), `Resume PDF missing required content: ${required}`);
  }
  const deprecatedRolePhrase = Buffer.from('7Iuc7J24IOyngOunneyDnQ==', 'base64').toString('utf8');
  assert.equal(txt.includes(deprecatedRolePhrase), false, 'Resume PDF must not contain deprecated role phrase');
});

test('dossier PDF is multi-page A4 portrait <= 15MB with zero blank pages, zero U+FFFD, KoPub fonts, and #000000 ink', () => {
  assert.ok(fs.existsSync(DOSSIER_PDF), 'Dossier PDF must exist');
  const stat = fs.statSync(DOSSIER_PDF);
  assert.ok(stat.size > 50_000, `Dossier PDF unexpectedly small: ${stat.size}`);
  assert.ok(stat.size <= 15 * 1024 * 1024, `Dossier PDF exceeds 15MB limit: ${stat.size}`);

  const info = inspectPdf(DOSSIER_PDF);
  assert.ok(info.pageCount >= 2, `Dossier PDF must have >= 2 pages, got ${info.pageCount}`);
  assert.equal(info.replacementChars, 0, 'Dossier PDF contains U+FFFD replacement glyphs');

  for (const page of info.pages) {
    assert.ok(
      Math.abs(page.width - 595.28) < 2 && Math.abs(page.height - 841.89) < 2,
      `Dossier page ${page.page} must be A4 portrait, got ${page.width}x${page.height}`
    );
    assert.ok(
      page.textLen > 20 || page.imageCount > 0,
      `Dossier page ${page.page} appears blank (textLen=${page.textLen}, imageCount=${page.imageCount})`
    );
  }

  const hasKoPub = info.fonts.some((f) => /KoPub/i.test(f));
  assert.ok(hasKoPub, `Dossier PDF must embed KoPub fonts; found: ${info.fonts.join(', ')}`);
  assert.deepEqual(info.nonGray, [], `Dossier PDF must contain only grayscale/black text: ${JSON.stringify(info.nonGray)}`);
  assert.ok(
    info.totalSpans > 0 && info.pureBlackSpans / info.totalSpans >= 0.85,
    `Expected >=85% pure #000000 spans in Dossier, got ${info.pureBlackSpans}/${info.totalSpans}`
  );

  const allText = info.pages.map((p) => p.text).join('\n');
  for (const required of ['김원호', '극중가공인물', '윤동주', '한밤의 벌초', '반장갑', '심사위원 특별 언급', 'Fig.']) {
    assert.ok(allText.includes(required), `Dossier PDF missing required content: ${required}`);
  }
});

test('styles/pdf_bw.css enforces R3 A4 portrait B&W print typography and table contrast rules', () => {
  assert.ok(fs.existsSync(PDF_CSS), 'styles/pdf_bw.css must exist');
  const css = fs.readFileSync(PDF_CSS, 'utf8');

  assert.match(css, /size:\s*A4\s+portrait/i, 'pdf_bw.css must specify size: A4 portrait');
  for (const pageRule of css.matchAll(/@page[\s\S]*?\{[\s\S]*?\}/g)) {
    assert.equal(/landscape/i.test(pageRule[0]), false, '@page rule must never use landscape');
  }

  assert.ok(css.includes('12mm 11.5mm 12mm 11.5mm'), 'pdf_bw.css must use 12mm 11.5mm 12mm 11.5mm body margins');
  assert.ok(css.includes('14mm 13mm 13mm 13mm'), 'pdf_bw.css must use 14mm 13mm 13mm 13mm first-page margins');

  // KoPub Medium mapped to 400 and 500
  assert.match(css, /KoPub\s*Batang/i);
  assert.match(css, /KoPub\s*Dotum/i);
  assert.match(css, /Medium[\s\S]{0,200}font-weight:\s*400/);
  assert.match(css, /Medium[\s\S]{0,200}font-weight:\s*500/);

  // Exact R3 font sizes
  for (const pt of ['6.8pt', '12.2pt', '7.6pt', '6.4pt', '6.2pt', '5.7pt', '5.3pt', '5.45pt', '5.4pt', '4.9pt']) {
    assert.ok(css.includes(pt), `pdf_bw.css missing R3 font size ${pt}`);
  }
  assert.ok(/9(?:\.0)?pt/.test(css), 'pdf_bw.css missing h2 9.0pt');
  assert.ok(/7(?:\.0)?pt/.test(css), 'pdf_bw.css missing h4 7.0pt');

  // Pure black ink and light-gray table header
  assert.ok(css.includes('#000000'), 'pdf_bw.css must use #000000 pure black ink');
  assert.ok(css.toLowerCase().includes('#e4e4e4'), 'pdf_bw.css must use #e4e4e4 table header background');

  // No forced page-break before h1 or nav.toc
  const h1Block = css.match(/(?:^|\n)h1\s*\{[^}]*\}/);
  if (h1Block) {
    assert.equal(/(?:page-)?break-before:\s*(?:page|always)/i.test(h1Block[0]), false, 'h1 must not force break-before: page');
  }
  const tocBlock = css.match(/nav\.toc\s*\{[^}]*\}/);
  if (tocBlock) {
    assert.equal(/(?:page-)?break-after:\s*(?:page|always)/i.test(tocBlock[0]), false, 'nav.toc must not force break-after: page');
  }
});
