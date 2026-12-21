import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SELF_PATH = path.resolve(__filename);

const b64 = (s) => Buffer.from(s, 'base64').toString('utf8');
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const FORBIDDEN_LITERALS = [
  { name: 'organizer_phone', value: b64('MDItMjEyMy0yMTIx') },
  { name: 'dob_label_colon', regex: new RegExp(escRe(b64('7IOd64WE7JuU7J28')) + '\\s*:') },
  {
    name: 'student_id_label',
    regex: new RegExp(
      '(?:' +
        escRe(b64('7ZWZ67KI')) +
        '\\s*[:：]|' +
        escRe(b64('7ZWZ67KI')) +
        '\\s*\\d{5,}|(?:^|\\r?\\n)\\s*' +
        escRe(b64('7ZWZ67KI')) +
        '\\s*(?:\\r?\\n|$))'
    ),
  },
  { name: 'woosuk_univ', value: b64('7Jqw7ISd64yA7ZWZ') },
  { name: 'postal_code_label', value: b64('7Jqw7Y6467KI7Zi4') },
  { name: 'consent_form', value: b64('6rCc7J247KCV67O0IOyImOynkSDrsI8g7J207JqpIOuPmeydmA==') },
  { name: 'signature_seal', value: b64('7ISc66qFIOuYkOuKlCDrgqDsnbg=') },
  { name: 'receipt_number', value: b64('7KCR7IiY67KI7Zi4') },
  { name: 'application_form', value: b64('7KeA7JuQ7ISc') },
  { name: 'entry_work_field', value: b64('7J2R66qo7J6R7ZKI66qF') },
  { name: 'submission_ms', value: b64('7Yis6rOgIOybkOqzoA==') },
  { name: 'unpublished_thesis_title', value: b64('7ZWc6rWtIO2YhOuMgOyLnCDruYTtj4nsnZggJ+yVhOydtOufrOuLiCcg7IiY7Jqp6rO8IOu2hOq4sA==') },
  { name: 'deprecated_role_phrase', value: b64('7Iuc7J24IOyngOunneyDnQ==') },
  { name: 'legacy_admin_html', value: b64('YWRtaW4uaHRtbA==') },
  { name: 'legacy_admin_login', value: b64('6rSA66as7J6QIOuhnOq3uOyduA==') },
  { name: 'legacy_guestbook', value: b64('67Cp66qF66Gd') },
];

const FORBIDDEN_REGEXES = [
  {
    name: 'mobile_phone',
    regex: new RegExp('(?<!\\d)01' + '[016789][-\\s.]?\\d{3,4}[-\\s.]?\\d{4}(?!\\d)', 'g'),
  },
  {
    name: 'bare_dob_token',
    regex: new RegExp('\\b97' + '1224\\b', 'g'),
  },
  {
    name: 'resident_registration_no',
    regex: new RegExp('(?<![0-9a-fA-F])\\d{6}' + '[-\\s]?[1-4]\\d{6}(?![0-9a-fA-F])', 'g'),
  },
];

// Unpublished companion poem titles bundled in S005-S066
const COMPANION_TITLES_ALL = [
  b64('7ZWY64KY'),
  b64('64KZ7Zal'),
  b64('6rO16rO1LCDqsJzsnbgsIOqzteqzteqwnOyduOqzteqwhA=='),
  b64('7Je07KCV'),
  b64('7JWE7Iuc67CU'),
  b64('7KCE7J+B64aA7J20'),
  b64('7ZmU67aE'),
  b64('7Z2Y66CI67CU656M6rKw'),
  b64('7IKs65287KeEIO2SjeqyvQ=='),
];

// Unambiguous distinctive titles that must never appear anywhere in public outputs
const COMPANION_TITLES_DISTINCTIVE = [
  b64('64KZ7Zal'),
  b64('6rO16rO1LCDqsJzsnbgsIOqzteqzteqwnOyduOqzteqwhA=='),
  b64('7JWE7Iuc67CU'),
  b64('7KCE7J+B64aA7J20'),
  b64('7Z2Y66CI67CU656M6rKw'),
  b64('7IKs65287KeEIO2SjeqyvQ=='),
];

function walkFiles(dirPath, predicate) {
  if (!fs.existsSync(dirPath)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, predicate));
    } else if (!predicate || predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

function collectScannableTextFiles() {
  const files = [];
  const indexHtml = path.join(ROOT, 'index.html');
  if (fs.existsSync(indexHtml)) files.push(indexHtml);

  files.push(...walkFiles(path.join(ROOT, 'data'), (f) => f.endsWith('.json')));
  files.push(...walkFiles(path.join(ROOT, 'assets', 'js'), (f) => f.endsWith('.js') || f.endsWith('.mjs')));
  files.push(...walkFiles(path.join(ROOT, 'assets', 'css'), (f) => f.endsWith('.css')));
  files.push(...walkFiles(path.join(ROOT, 'scripts'), (f) => /\.(py|mjs|js|sh|css|html)$/i.test(f)));
  files.push(...walkFiles(path.join(ROOT, 'tests'), (f) => /\.(mjs|js|py)$/i.test(f) && path.resolve(f) !== SELF_PATH));
  return files;
}

function assertCleanText(label, text) {
  for (const item of FORBIDDEN_LITERALS) {
    if (item.regex) {
      const m = text.match(item.regex);
      assert.equal(m, null, `${label}: forbidden pattern [${item.name}] matched: ${m?.[0]}`);
    } else {
      assert.equal(
        text.includes(item.value),
        false,
        `${label}: forbidden literal [${item.name}] found`
      );
    }
  }

  for (const item of FORBIDDEN_REGEXES) {
    const m = text.match(item.regex);
    assert.equal(m, null, `${label}: forbidden regex [${item.name}] matched: ${m?.[0]}`);
  }

  for (const title of COMPANION_TITLES_DISTINCTIVE) {
    assert.equal(
      text.includes(title),
      false,
      `${label}: unpublished companion title [${title}] leaked`
    );
  }

  const hanaToken = b64('7ZWY64KY');
  for (const title of COMPANION_TITLES_ALL) {
    const quotedRe = new RegExp(`[「『《"']${escRe(title)}[」』》"']`);
    assert.equal(
      quotedRe.test(text),
      false,
      `${label}: quoted unpublished companion title [${title}] leaked`
    );
    if (title !== hanaToken) {
      const lineTitleRe = new RegExp(`(?:^|\\r?\\n)\\s*${escRe(title)}\\s*(?:\\r?\\n|$)`);
      assert.equal(
        lineTitleRe.test(text),
        false,
        `${label}: standalone line unpublished companion title [${title}] leaked`
      );
    } else {
      const headingHanaRe = new RegExp(`(?:^|\\r?\\n)\\s*(?:\\d+\\.)+\\s*${escRe(title)}\\s*(?:\\r?\\n|$)`);
      assert.equal(
        headingHanaRe.test(text),
        false,
        `${label}: numbered heading unpublished companion title [${title}] leaked`
      );
    }
  }
}

test('zero PII, consent forms, thesis drafts, legacy admin, and unpublished companion titles in source & data files', () => {
  const files = collectScannableTextFiles();
  assert.ok(files.length >= 5, `Expected source/data files to scan, found ${files.length}`);
  assert.ok(fs.existsSync(path.join(ROOT, 'index.html')), 'index.html must exist');
  assert.ok(fs.existsSync(path.join(ROOT, 'data', 'catalogue.json')), 'data/catalogue.json must exist');

  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const content = fs.readFileSync(file, 'utf8');
    assertCleanText(rel, content);
  }
});

test('catalogue.json has no unpublished companion work entries, external image URLs, or data:image URIs', () => {
  const catPath = path.join(ROOT, 'data', 'catalogue.json');
  const raw = fs.readFileSync(catPath, 'utf8');
  const data = JSON.parse(raw);

  // Zero data:image URIs anywhere in catalogue.json
  assert.equal(/data:image\//i.test(raw), false, 'catalogue.json must not contain data:image URIs');

  // Zero external image URLs in site.ogImage, profile.photo, plates[].src
  assert.equal(/^https?:\/\//i.test(data.site?.ogImage || ''), false, 'site.ogImage must be local path');
  assert.equal(/^https?:\/\//i.test(data.profile?.photo || ''), false, 'profile.photo must be local path');
  for (const plate of data.plates || []) {
    assert.equal(/^https?:\/\//i.test(plate.src || ''), false, `plate ${plate.id} src must be local, got ${plate.src}`);
    assert.equal(/^data:/i.test(plate.src || ''), false, `plate ${plate.id} src must not be data URI`);
  }

  // Exact entry & index title blocklist check for all 9 companion poems
  const forbiddenSet = new Set(COMPANION_TITLES_ALL);
  for (const entry of data.entries || []) {
    assert.equal(forbiddenSet.has((entry.title || '').trim()), false, `Forbidden companion entry title: ${entry.title}`);
  }
  for (const idxTitle of data.index?.titles || []) {
    assert.equal(forbiddenSet.has((idxTitle.term || '').trim()), false, `Forbidden companion index title: ${idxTitle.term}`);
  }
});

test('zero PII or unpublished content leaked in generated PDFs', () => {
  const pdfDir = path.join(ROOT, 'assets', 'pdf');
  const resumePdf = path.join(pdfDir, '김원호_문학활동이력서_A4.pdf');
  const dossierPdf = path.join(pdfDir, '김원호_문학활동자료집_A4.pdf');

  assert.ok(fs.existsSync(resumePdf), 'Resume PDF must exist');
  assert.ok(fs.existsSync(dossierPdf), 'Dossier PDF must exist');

  const pyScript = `
import json, sys, fitz
out = {}
for p in sys.argv[1:]:
    doc = fitz.open(p)
    out[p] = "\\n".join(page.get_text("text") for page in doc)
print(json.dumps(out, ensure_ascii=False))
`;
  const stdout = execFileSync('python3', ['-c', pyScript, resumePdf, dossierPdf], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  const texts = JSON.parse(stdout);
  for (const [pdfPath, text] of Object.entries(texts)) {
    assert.ok(text.trim().length > 50, `${path.basename(pdfPath)} extracted text is unexpectedly empty`);
    assertCleanText(`PDF:${path.basename(pdfPath)}`, text);
  }
});

test('all plates, portrait, and OG images contain zero EXIF, XMP, or IPTC metadata', () => {
  const plateFiles = walkFiles(path.join(ROOT, 'assets', 'plates'), (f) => /\.(webp|png|jpe?g)$/i.test(f));
  const extraImages = [
    path.join(ROOT, 'assets', 'profile-bw.webp'),
    path.join(ROOT, 'assets', 'og-catalogue.png'),
  ];

  assert.ok(plateFiles.length >= 35, `Expected >= 35 plate images under assets/plates, found ${plateFiles.length}`);
  for (const img of extraImages) {
    assert.ok(fs.existsSync(img), `Expected image ${path.relative(ROOT, img)} to exist`);
  }

  const allImages = [...plateFiles, ...extraImages];
  const pyCheck = `
import json, sys
from PIL import Image

bad = []
markers = [b"Exif\\x00\\x00", b"http://ns.adobe.com/xap/", b"Photoshop 3.0", b"8BIM"]
bad_info_keys = {"exif", "xmp", "XML:com.adobe.xmp", "iptc", "photoshop", "Raw profile type exif", "Raw profile type iptc", "Raw profile type xmp"}

for path in sys.argv[1:]:
    with open(path, "rb") as f:
        raw = f.read()
    for m in markers:
        if m in raw:
            bad.append({"path": path, "reason": f"raw marker {m!r}"})
    with Image.open(path) as im:
        exif = im.getexif()
        if exif and len(exif) > 0:
            bad.append({"path": path, "reason": f"PIL exif tags count={len(exif)}"})
        for k in (im.info or {}):
            if k in bad_info_keys or k.lower() in {"exif", "xmp", "iptc", "photoshop"}:
                bad.append({"path": path, "reason": f"PIL info key {k}"})

print(json.dumps(bad, ensure_ascii=False))
`;
  const stdout = execFileSync('python3', ['-c', pyCheck, ...allImages], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  const violations = JSON.parse(stdout);
  assert.deepEqual(violations, [], `Images with unstripped metadata: ${JSON.stringify(violations)}`);
});

test('legacy Vercel editor and admin files are completely removed', () => {
  const forbiddenLegacyFiles = [
    'admin.html',
    'api/editor.mjs',
    'atelier-x7k2.html',
    'index 2.html',
    'vercel.json',
    'editor-config.json',
    'EDITOR_SETUP.md',
    '.env.example',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'field.png',
    'profile.jpg',
    'assets/editor',
    'assets/home-motion',
    'assets/activities',
    'assets/reader',
    'lib',
  ];
  for (const rel of forbiddenLegacyFiles) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `Legacy v1/editor path must be removed: ${rel}`);
  }
});
