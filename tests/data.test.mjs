import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CATALOGUE_PATH = path.join(ROOT, 'data', 'catalogue.json');

function loadCatalogue() {
  assert.ok(fs.existsSync(CATALOGUE_PATH), 'data/catalogue.json must exist');
  return JSON.parse(fs.readFileSync(CATALOGUE_PATH, 'utf8'));
}

function loadLegacyRecordsFromGit() {
  const html = execFileSync('git', ['show', 'backup/v1-before-catalogue-renewal:index.html'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  const m = html.match(/const ABOUT = (\{[\s\S]*?\}); \/\* ABOUT 끝 \*\//);
  assert.ok(m, 'Could not extract ABOUT block from backup/v1-before-catalogue-renewal:index.html');
  const about = new Function('return ' + m[1])();
  const records = [];
  for (const group of about.groups) {
    for (const item of group.items) {
      for (const doc of item.detail?.documents || []) {
        if (doc.kind === 'record') continue;
        records.push({
          chronologyId: item.id,
          itemTitle: item.t,
          docId: doc.id,
          kind: doc.kind,
          extent: doc.extent,
          title: doc.title,
          body: doc.body,
        });
      }
    }
  }
  return records;
}

test('catalogue.json top-level schema, author identity, and bio bounds', () => {
  const data = loadCatalogue();

  for (const key of ['schemaVersion', 'generatedAt', 'site', 'profile', 'chronology', 'entries', 'research', 'plates', 'index']) {
    assert.ok(Object.hasOwn(data, key), `Missing top-level key: ${key}`);
  }

  assert.equal(typeof data.schemaVersion, 'string');
  assert.ok(!Number.isNaN(Date.parse(data.generatedAt)), 'generatedAt must be valid ISO-8601 date');

  assert.equal(data.site.author, '김원호');
  assert.equal(data.site.authorHanja, '金元晧');
  assert.equal(data.site.authorEn, 'Kim Wonho');
  assert.equal(data.site.rolesLine, '시 · 산문 · 현대시 연구');
  assert.equal(data.site.canonicalUrl, 'https://kimwonho-poet.github.io/');

  assert.equal(data.profile.email, 'ssonss81@naver.com');
  assert.ok(
    data.profile.affiliation.includes('동국대학교 국어국문학과(현대문학 전공) 석사 과정'),
    'profile.affiliation must match exact graduate program'
  );
  const deprecatedRolePhrase = Buffer.from('7Iuc7J24IOyngOunneyDnQ==', 'base64').toString('utf8');
  assert.equal(data.profile.bio100.includes(deprecatedRolePhrase), false);
  assert.equal(data.profile.bio300.includes(deprecatedRolePhrase), false);

  const len100 = data.profile.bio100.trim().length;
  const len300 = data.profile.bio300.trim().length;
  assert.ok(len100 >= 80 && len100 <= 110, `bio100 length must be 80..110, got ${len100}`);
  assert.ok(len300 >= 250 && len300 <= 330, `bio300 length must be 250..330, got ${len300}`);

  assert.ok(fs.existsSync(path.join(ROOT, data.profile.photo)), 'profile.photo must exist on disk');
  assert.ok(fs.existsSync(path.join(ROOT, data.site.ogImage)), 'site.ogImage must exist on disk');
});

test('chronology has 38 items and preserves all required time-lapsed & editorial invariants', () => {
  const data = loadCatalogue();
  const { chronology, entries } = data;
  const entryMap = new Map(entries.map((e) => [e.id, e]));

  assert.equal(chronology.length, 38, `Expected 38 chronology items, got ${chronology.length}`);

  const seenIds = new Set();
  const validGroups = new Set(['발표 예정', '발표', '수상', '기타']);
  for (const item of chronology) {
    assert.ok(item.id && !seenIds.has(item.id), `Duplicate or empty chronology id: ${item.id}`);
    seenIds.add(item.id);
    assert.ok(validGroups.has(item.group), `Invalid group ${item.group} on ${item.id}`);
    assert.ok(item.title && item.title.trim().length > 0, `Empty title on ${item.id}`);
  }

  // 1. 웹진 시산맥 2026 가을 -> 발표 + 극중가공인물
  const sisanmaekWeb = chronology.find((c) => c.id === 'activity-8ec97a3b-a130-494b-a876-684860ce9c45');
  assert.ok(sisanmaekWeb, 'Missing 웹진 시산맥 2026 가을 entry');
  assert.equal(sisanmaekWeb.group, '발표', '웹진 시산맥 2026 가을 must be in 발표');
  const geukjungEntry = entries.find(
    (e) => e.chronologyId === sisanmaekWeb.id && e.title.includes('극중가공인물')
  );
  assert.ok(geukjungEntry, '극중가공인물 creative entry must exist and link to 웹진 시산맥 2026 가을');
  assert.equal(geukjungEntry.kind, 'poem');
  assert.ok(geukjungEntry.body.trim().length > 50, '극중가공인물 must contain full poem text');
  assert.ok(
    (sisanmaekWeb.workIds || []).includes(geukjungEntry.id),
    '웹진 시산맥 workIds must include 극중가공인물'
  );

  // 2. 문학들 2027 봄 -> 발표 예정, 0 creative entries
  const munhakdeul = chronology.find((c) => c.id === 'activity-3d2c6f86-23d9-45d8-a5ad-70819a66b1b3');
  assert.ok(munhakdeul, 'Missing 문학들 2027 봄 entry');
  assert.equal(munhakdeul.group, '발표 예정');
  assert.equal((munhakdeul.workIds || []).length, 0, '문학들 2027 봄 must have 0 creative workIds');
  const munhakdeulWorks = entries.filter(
    (e) => e.chronologyId === munhakdeul.id && ['poem', 'prose', 'play'].includes(e.kind)
  );
  assert.equal(munhakdeulWorks.length, 0, '문학들 2027 봄 must have 0 creative entries');

  // 3. 윤동주시문학상 dual notation
  const ydj = chronology.find((c) => c.id === 'yoon-dongju-24');
  assert.ok(ydj, 'Missing yoon-dongju-24');
  const ydjText = [
    ydj.year,
    ydj.distinction,
    ydj.worksSummary,
    ydj.editorialNote,
    ...(ydj.workIds || []).map((id) => entryMap.get(id)?.title || ''),
    ...(ydj.workIds || []).flatMap((id) => (entryMap.get(id)?.footnotes || []).map((f) => f.text)),
  ].join('\n');
  assert.ok(ydjText.includes('한밤의 벌초'), 'yoon-dongju-24 must preserve 한밤의 벌초');
  assert.ok(ydjText.includes('반장갑 외'), 'yoon-dongju-24 must preserve 반장갑 외');
  assert.ok(ydj.year.includes('2024') && ydj.year.includes('2025'), 'yoon-dongju-24 year must preserve 2024/2025');
  assert.ok(ydjText.includes('개작'), 'yoon-dongju-24 must include explicit non-conflation editorial note');

  // 4. 동대문학상 honorary mention
  const dongdae = chronology.find((c) => c.id === 'dongdae-2025');
  assert.ok(dongdae, 'Missing dongdae-2025');
  assert.equal(dongdae.isHonoraryMention, true, 'dongdae-2025 must have isHonoraryMention === true');
  assert.ok(
    dongdae.distinction.includes('심사위원 특별 언급'),
    'dongdae-2025 distinction must include 심사위원 특별 언급'
  );
  const dongdaeTitles = (dongdae.workIds || []).map((id) => entryMap.get(id)?.title || '').join(' ');
  for (const requiredWork of ['생을 다해 모래시계를', '하이쿠를 쓰자', '무덤덤한 무덤은 덤']) {
    assert.ok(
      dongdaeTitles.includes(requiredWork) || (dongdae.worksSummary || '').includes(requiredWork),
      `dongdae-2025 must reference ${requiredWork}`
    );
  }

  // 5. 기아 인스파이어링 문학상
  const kia = chronology.find((c) => c.id === 'kia-2023');
  assert.ok(kia, 'Missing kia-2023');
  assert.ok(
    `${kia.worksSummary || ''} ${kia.editorialNote || ''}`.includes('작품명 미확인'),
    'kia-2023 must honestly retain 작품명 미확인'
  );

  // 6. 펄벅기념문학상 general extent review
  const pearl = chronology.find((c) => c.id === 'pearl-buck-2024');
  assert.ok(pearl, 'Missing pearl-buck-2024');
  const pearlReview = entries.find((e) => e.chronologyId === 'pearl-buck-2024' && e.kind === 'review');
  assert.ok(pearlReview, 'pearl-buck-2024 review entry must exist');
  assert.equal(pearlReview.extent, 'general', 'pearl-buck-2024 review must preserve extent: general');

  // 7. 연희문학창작촌 선정 preserved (not unverified 입주 완료)
  const yeonhui = chronology.find((c) => c.id === 'activity-5nc2b3');
  assert.ok(yeonhui, 'Missing activity-5nc2b3');
  assert.ok(yeonhui.title.includes('선정'), '연희문학창작촌 title must retain 선정');
  assert.equal(
    `${yeonhui.title} ${yeonhui.year} ${yeonhui.editorialNote || ''}`.includes('입주 완료'),
    false,
    '연희문학창작촌 must not assert unverified 입주 완료'
  );

  // 8. 2026-12 live entries merged from 543c057
  const sigyeol = chronology.find((c) => c.id === 'sigyeol-2027-winter');
  assert.ok(sigyeol && sigyeol.group === '발표 예정', 'sigyeol-2027-winter must be in 발표 예정');
  assert.equal((sigyeol.workIds || []).length, 0, 'sigyeol-2027-winter must have 0 creative workIds');

  const minerva = chronology.find((c) => c.id === 'activity-9c1aca17-5a1b-48ef-95e2-df709737252c');
  assert.ok(minerva && minerva.group === '발표', '《미네르바》 2026 겨울 must be in 발표');
  const akgi = entries.find((e) => e.id === 'poem-akgi' && e.chronologyId === minerva.id);
  assert.ok(akgi && akgi.body.includes('네모난 서양 악기를 보고 있다'), 'poem-akgi must be linked to 미네르바');

  const dongdae26 = chronology.find((c) => c.id === 'dongdae-2026');
  assert.ok(dongdae26 && dongdae26.isHonoraryMention === true, 'dongdae-2026 must be honorary mention');
  assert.ok(dongdae26.distinction.includes('심사위원 특별 언급'));
  const uju = entries.find((e) => e.id === 'poem-uju-yuyeong' && e.chronologyId === 'dongdae-2026');
  assert.ok(uju && uju.body.includes('우리 우주유영을 하자'), 'poem-uju-yuyeong must exist');
});

test('all 14 legacy records (3 interviews, 6 reviews, 5 speeches) are preserved verbatim', () => {
  const data = loadCatalogue();
  const legacyRecords = loadLegacyRecordsFromGit();
  assert.equal(legacyRecords.length, 14, 'Expected 14 legacy records in backup git commit');

  const countByKind = legacyRecords.reduce((acc, r) => {
    acc[r.kind] = (acc[r.kind] || 0) + 1;
    return acc;
  }, {});
  assert.deepEqual(countByKind, { interview: 3, review: 6, speech: 5 });

  const stripFnMarkers = (s) => s.replace(/\{\{fn:\d+\}\}/g, '').replace(/\r\n/g, '\n').trim();

  for (const legacy of legacyRecords) {
    const match = data.entries.find(
      (e) => e.chronologyId === legacy.chronologyId && e.kind === legacy.kind && e.title === legacy.title
    );
    assert.ok(
      match,
      `Missing preserved legacy record: [${legacy.chronologyId}] (${legacy.kind}) ${legacy.title}`
    );
    assert.equal(match.extent, legacy.extent, `Extent mismatch on ${legacy.chronologyId} / ${legacy.title}`);
    assert.equal(
      stripFnMarkers(match.body),
      legacy.body.replace(/\r\n/g, '\n').trim(),
      `Body text mismatch on preserved legacy record [${legacy.chronologyId}] ${legacy.title}`
    );
  }
});

test('all entries have valid KCI citations, preserved line breaks, and valid cross-references', () => {
  const data = loadCatalogue();
  const entryIds = new Set(data.entries.map((e) => e.id));
  const plateIds = new Set(data.plates.map((p) => p.id));
  const chronologyIds = new Set(data.chronology.map((c) => c.id));

  assert.ok(data.entries.length >= 30, `Expected rich corpus of works + 14 records, got ${data.entries.length}`);

  const validTocGroups = new Set(['poetry', 'prose_play', 'record', 'research']);
  const validKinds = new Set(['poem', 'prose', 'play', 'review', 'speech', 'interview']);
  const validExtents = new Set(['full', 'excerpt', 'reprint', 'general']);

  for (const entry of data.entries) {
    assert.ok(entry.id, 'Entry id required');
    assert.ok(validTocGroups.has(entry.tocGroup), `Invalid tocGroup on ${entry.id}: ${entry.tocGroup}`);
    assert.ok(validKinds.has(entry.kind), `Invalid kind on ${entry.id}: ${entry.kind}`);
    assert.ok(validExtents.has(entry.extent), `Invalid extent on ${entry.id}: ${entry.extent}`);
    assert.ok(entry.title && entry.title.trim().length > 0, `Empty title on ${entry.id}`);
    assert.ok(entry.body && entry.body.trim().length > 0, `Empty body on ${entry.id}`);
    assert.ok(chronologyIds.has(entry.chronologyId), `Invalid chronologyId ${entry.chronologyId} on ${entry.id}`);

    // KCI citation check
    assert.ok(entry.citation && typeof entry.citation.kciFormat === 'string', `Missing citation on ${entry.id}`);
    assert.ok(
      entry.citation.kciFormat.trim().length >= 10 && /[「《]/.test(entry.citation.kciFormat),
      `Invalid KCI citation format on ${entry.id}: ${entry.citation.kciFormat}`
    );

    // Line/stanza preservation & no raw HTML tags leaked in body (allow single-paragraph prose poems like 「밝다」)
    if (entry.preserveWhitespace || entry.kind === 'poem') {
      assert.equal(/<\/?(?:p|div|br|span)\b/i.test(entry.body), false, `Raw HTML leaked into ${entry.id}.body`);
    }

    // Inline footnote markers resolve to footnotes array
    const fnMap = new Map((entry.footnotes || []).map((f) => [f.number, f]));
    for (const m of entry.body.matchAll(/\{\{fn:(\d+)\}\}/g)) {
      const num = Number(m[1]);
      assert.ok(fnMap.has(num), `Unresolved footnote marker {{fn:${num}}} in ${entry.id}`);
    }

    for (const relId of entry.relatedEntryIds || []) {
      assert.ok(entryIds.has(relId), `Invalid relatedEntryId ${relId} in ${entry.id}`);
    }
    for (const pId of entry.plateIds || []) {
      assert.ok(plateIds.has(pId), `Invalid plateId ${pId} in ${entry.id}`);
    }
  }

  const multilinePoems = data.entries.filter((e) => e.kind === 'poem' && e.body.includes('\n'));
  assert.ok(
    multilinePoems.length >= 20,
    `Expected >= 20 multi-line poems retaining line breaks, got ${multilinePoems.length}`
  );
  for (const title of ['극중가공인물', '추스름', '한밤의 벌초', '반장갑', '가자 지구']) {
    const poem = data.entries.find((e) => e.kind === 'poem' && e.title.includes(title));
    assert.ok(poem && poem.body.includes('\n'), `Multi-line poem ${title} must retain line breaks`);
  }
});

test('research is empty of thesis drafts, plates exist with positive dimensions, and index/manifest are valid', () => {
  const data = loadCatalogue();

  // Research contract
  assert.ok(data.research.affiliation.includes('동국대학교 국어국문학과'));
  assert.ok(Array.isArray(data.research.axes) && data.research.axes.length >= 3);
  assert.deepEqual(data.research.items, [], 'research.items must remain empty ([]) to protect unpublished theses');

  // Plates existence & real image dimension verification
  const coverPlates = data.plates.filter((p) => p.category === 'cover');
  const printPlates = data.plates.filter((p) => p.category === 'print');
  assert.ok(coverPlates.length >= 35, `Expected >= 35 cover plates, got ${coverPlates.length}`);
  assert.ok(printPlates.length >= 10, `Expected >= 10 print plates, got ${printPlates.length}`);

  const diskPaths = [];
  for (const plate of data.plates) {
    assert.equal(plate.piiVerified, true, `Plate ${plate.id} must have piiVerified: true`);
    assert.ok(plate.width > 0 && plate.height > 0, `Plate ${plate.id} must have positive width/height`);
    assert.ok(plate.caption && plate.caption.includes('Fig.'), `Plate ${plate.id} caption must include Fig.`);
    const abs = path.join(ROOT, plate.src);
    assert.ok(fs.existsSync(abs), `Plate image missing on disk: ${plate.src}`);
    diskPaths.push({ id: plate.id, abs, width: plate.width, height: plate.height });
  }

  const pyDimCheck = `
import json, sys
from PIL import Image
items = json.loads(sys.argv[1])
errs = []
for it in items:
    with Image.open(it["abs"]) as im:
        w, h = im.size
        if w <= 0 or h <= 0 or w != it["width"] or h != it["height"]:
            errs.append({"id": it["id"], "expected": [it["width"], it["height"]], "actual": [w, h]})
print(json.dumps(errs))
`;
  const stdout = execFileSync('python3', ['-c', pyDimCheck, JSON.stringify(diskPaths)], {
    encoding: 'utf8',
    maxBuffer: 5 * 1024 * 1024,
  });
  const dimErrors = JSON.parse(stdout);
  assert.deepEqual(dimErrors, [], `Plate dimension mismatches: ${JSON.stringify(dimErrors)}`);

  // Index integrity
  const entryIds = new Set(data.entries.map((e) => e.id));
  const chronologyIds = new Set(data.chronology.map((c) => c.id));
  assert.ok(data.index.venuesAndAwards.length > 0, 'index.venuesAndAwards must be populated');
  assert.ok(data.index.titles.length > 0, 'index.titles must be populated');
  assert.ok(data.index.keywords.length > 0, 'index.keywords must be populated');
  for (const item of data.index.venuesAndAwards) {
    for (const id of item.entryIds || []) assert.ok(entryIds.has(id), `Invalid index entryId ${id}`);
    for (const id of item.chronologyIds || []) assert.ok(chronologyIds.has(id), `Invalid index chronologyId ${id}`);
  }
  for (const item of [...data.index.titles, ...data.index.keywords]) {
    for (const id of item.entryIds || []) assert.ok(entryIds.has(id), `Invalid index entryId ${id}`);
  }

  // Obsidian sync manifest
  const manifestPath = path.join(ROOT, 'data', 'obsidian-sync-manifest.json');
  assert.ok(fs.existsSync(manifestPath), 'data/obsidian-sync-manifest.json must exist');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.ok(manifest && typeof manifest === 'object');
});
