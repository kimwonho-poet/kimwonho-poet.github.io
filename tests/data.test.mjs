import test from 'node:test';
import { createHash } from 'node:crypto';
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

test('catalogue.json schema excludes research, plates, index, bio snippets, and dossier PDF', () => {
  const data = loadCatalogue();

  for (const key of ['schemaVersion', 'generatedAt', 'site', 'profile', 'chronology', 'entries']) {
    assert.ok(Object.hasOwn(data, key), `Missing top-level key: ${key}`);
  }
  for (const removedKey of ['research', 'plates', 'index']) {
    assert.equal(Object.hasOwn(data, removedKey), false, `Removed top-level key must not exist: ${removedKey}`);
  }

  assert.equal(typeof data.schemaVersion, 'string');
  assert.ok(!Number.isNaN(Date.parse(data.generatedAt)), 'generatedAt must be valid ISO-8601 date');

  assert.equal(data.site.author, '김원호');
  assert.equal(data.site.authorHanja, '金元晧');
  assert.equal(data.site.authorEn, 'Kim Wonho');
  assert.equal(data.site.rolesLine, '시 · 산문');
  assert.equal(data.site.rolesLine.includes('연구'), false, 'rolesLine must not mention 연구');
  assert.equal(data.site.canonicalUrl, 'https://kimwonho-poet.github.io/');

  assert.equal(data.profile.email, 'ssonss81@naver.com');
  assert.equal(data.profile.birthOrigin, '1997년 경상남도 창원에서 태어나 진주에서 자랐다.');
  assert.equal(data.profile.affiliation, '동국대학교 국어국문학과 현대문학 전공 석사 과정에 재학 중이다.');
  assert.deepEqual(data.profile.links.map(link => link.label), ['Instagram', 'YouTube']);
  assert.doesNotMatch(JSON.stringify(data), /Naver Blog|blog\.naver\.com\/ssonss81|소감|인터뷰/);
  for (const removedProfileKey of ['bio100', 'bio300', 'pdfDossier', 'pdfResume']) {
    assert.equal(Object.hasOwn(data.profile, removedProfileKey), false, `Removed profile key must not exist: ${removedProfileKey}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, data.profile.photo)), 'profile.photo must exist on disk');
  assert.ok(fs.existsSync(path.join(ROOT, data.site.ogImage)), 'site.ogImage must exist on disk');
});

test('chronology has 37 items with zero creative workIds/plateIds and preserves all editorial invariants', () => {
  const data = loadCatalogue();
  const { chronology, entries } = data;
  const entryMap = new Map(entries.map((e) => [e.id, e]));

  assert.equal(chronology.length, 37, `Expected 37 chronology items, got ${chronology.length}`);

  const seenIds = new Set();
  const validGroups = new Set(['발표 예정', '발표', '수상', '기타']);
  for (const item of chronology) {
    assert.ok(item.id && !seenIds.has(item.id), `Duplicate or empty chronology id: ${item.id}`);
    seenIds.add(item.id);
    assert.ok(validGroups.has(item.group), `Invalid group ${item.group} on ${item.id}`);
    assert.ok(item.title && item.title.trim().length > 0, `Empty title on ${item.id}`);
    assert.deepEqual(item.workIds || [], [], `Chronology ${item.id} must have empty workIds`);
    assert.deepEqual(item.plateIds || [], [], `Chronology ${item.id} must have empty plateIds`);
    assert.equal(item.coverPlateId || '', '', `Chronology ${item.id} must have empty coverPlateId`);
    for (const rid of item.recordIds || []) {
      assert.ok(entryMap.has(rid), `Chronology ${item.id} references missing recordId ${rid}`);
    }
  }

  // 1. 웹진 시산맥 2026 가을 -> 발표 + 극중가공인물 in bibliographic summary
  const sisanmaekWeb = chronology.find((c) => c.id === 'activity-8ec97a3b-a130-494b-a876-684860ce9c45');
  assert.ok(sisanmaekWeb, 'Missing 웹진 시산맥 2026 가을 entry');
  assert.equal(sisanmaekWeb.group, '발표');
  assert.ok((sisanmaekWeb.worksSummary || '').includes('극중가공인물'));

  // 2. 문학들 2027 봄 & 시결 2027 겨울 -> 발표 예정
  const munhakdeul = chronology.find((c) => c.id === 'activity-3d2c6f86-23d9-45d8-a5ad-70819a66b1b3');
  assert.ok(munhakdeul && munhakdeul.group === '발표 예정');
  const sigyeol = chronology.find((c) => c.id === 'sigyeol-2027-winter');
  assert.ok(sigyeol && sigyeol.group === '발표 예정');

  // 3. 미네르바 2026 겨울 -> 발표
  const minerva = chronology.find((c) => c.id === 'activity-9c1aca17-5a1b-48ef-95e2-df709737252c');
  assert.ok(minerva && minerva.group === '발표' && (minerva.worksSummary || '').includes('악기'));

  // 4. 윤동주시문학상 dual notation
  const ydj = chronology.find((c) => c.id === 'yoon-dongju-24');
  assert.ok(ydj, 'Missing yoon-dongju-24');
  const ydjText = [ydj.year, ydj.distinction, ydj.worksSummary, ydj.editorialNote].join('\n');
  assert.ok(ydjText.includes('한밤의 벌초'), 'yoon-dongju-24 must preserve 한밤의 벌초');
  assert.ok(ydjText.includes('반장갑 외'), 'yoon-dongju-24 must preserve 반장갑 외');
  assert.ok(ydj.year.includes('2024') && ydj.year.includes('2025'), 'yoon-dongju-24 year must preserve 2024/2025');
  assert.ok(ydjText.includes('개작'), 'yoon-dongju-24 must include explicit non-conflation editorial note');

  // 5. 동대문학상 2025 & 2026 honorary mentions
  const dongdae25 = chronology.find((c) => c.id === 'dongdae-2025');
  assert.ok(dongdae25 && dongdae25.isHonoraryMention === true);
  assert.ok(dongdae25.distinction.includes('심사위원 특별 언급'));
  for (const requiredWork of ['생을 다해 모래시계를', '하이쿠를 쓰자', '무덤덤한 무덤은 덤']) {
    assert.ok((dongdae25.worksSummary || '').includes(requiredWork), `dongdae-2025 must reference ${requiredWork}`);
  }
  const dongdae26 = chronology.find((c) => c.id === 'dongdae-2026');
  assert.ok(dongdae26 && dongdae26.isHonoraryMention === true);
  assert.ok(dongdae26.distinction.includes('심사위원 특별 언급'));
  assert.ok((dongdae26.worksSummary || '').includes('우주유영을 하자'));

  // 6. 기아 인스파이어링 문학상
  const kia = chronology.find((c) => c.id === 'kia-2023');
  assert.ok(kia && `${kia.worksSummary || ''} ${kia.editorialNote || ''}`.includes('작품명 미확인'));

  // 7. 펄벅기념문학상 general extent review
  const pearlReview = entries.find((e) => e.chronologyId === 'pearl-buck-2024' && e.kind === 'review');
  assert.ok(pearlReview && pearlReview.extent === 'general');

  // 8. 연희문학창작촌 선정 preserved
  const yeonhui = chronology.find((c) => c.id === 'activity-5nc2b3');
  assert.ok(yeonhui && yeonhui.title.includes('선정'));
  assert.equal(`${yeonhui.title} ${yeonhui.year} ${yeonhui.editorialNote || ''}`.includes('입주 완료'), false);
});

test('only the nine reviews remain and their sources are preserved', () => {
  const data = loadCatalogue();
  const legacyRecords = loadLegacyRecordsFromGit();
  assert.equal(legacyRecords.length, 14, 'Expected 14 legacy records in backup git commit');

  assert.equal(data.entries.length, 9, `Expected strictly 9 reviews, got ${data.entries.length}`);

  const countByKind = data.entries.reduce((acc, e) => {
    acc[e.kind] = (acc[e.kind] || 0) + 1;
    return acc;
  }, {});
  assert.deepEqual(countByKind, { review: 9 });

  const stripFnMarkers = (s) => s.replace(/\{\{fn:\d+\}\}/g, '').replace(/\r\n/g, '\n').trim();
  for (const legacy of legacyRecords.filter(e => e.kind === 'review')) {
    const match = data.entries.find(
      (e) => e.chronologyId === legacy.chronologyId && e.kind === legacy.kind && e.title === legacy.title
    );
    assert.ok(match, `Missing preserved legacy record: [${legacy.chronologyId}] (${legacy.kind}) ${legacy.title}`);
    assert.equal(match.extent, legacy.extent);
    assert.equal(stripFnMarkers(match.body), legacy.body.replace(/\r\n/g, '\n').trim());
  }

  // Also confirm 2026 Dongdae review exists
  const dongdae26Review = data.entries.find((e) => e.id === 'rec-dongdae-2026-poetry-review');
  assert.ok(dongdae26Review && dongdae26Review.kind === 'review' && dongdae26Review.chronologyId === 'dongdae-2026');

  const entryIds = new Set(data.entries.map((e) => e.id));
  const chronologyIds = new Set(data.chronology.map((c) => c.id));
  const validExtents = new Set(['full', 'excerpt', 'reprint', 'general']);

  for (const entry of data.entries) {
    assert.equal(entry.tocGroup, 'record');
    assert.equal(entry.kind, 'review', `Creative work kind forbidden: ${entry.kind}`);
    assert.ok(validExtents.has(entry.extent));
    assert.ok(entry.title && entry.title.trim().length > 0);
    assert.ok(entry.body && entry.body.trim().length > 0);
    assert.ok(chronologyIds.has(entry.chronologyId));
    assert.deepEqual(entry.plateIds || [], [], `Entry ${entry.id} must have empty plateIds`);
    assert.ok(entry.citation && typeof entry.citation.kciFormat === 'string' && /[「《]/.test(entry.citation.kciFormat));

    const fnMap = new Map((entry.footnotes || []).map((f) => [f.number, f]));
    for (const m of entry.body.matchAll(/\{\{fn:(\d+)\}\}/g)) {
      assert.ok(fnMap.has(Number(m[1])), `Unresolved footnote marker in ${entry.id}`);
    }
    for (const relId of entry.relatedEntryIds || []) {
      assert.ok(entryIds.has(relId), `Invalid relatedEntryId ${relId} in ${entry.id}`);
    }
  }
});

test('black monochrome cover motion assets exist with exact dimensions and removed assets are absent', () => {
  const landscape = path.join(ROOT, 'assets', 'home-motion', 'landscape-black.webp');
  const sprites = path.join(ROOT, 'assets', 'home-motion', 'sprites-black.webp');
  assert.ok(fs.existsSync(landscape), 'assets/home-motion/landscape-black.webp must exist');
  assert.ok(fs.existsSync(sprites), 'assets/home-motion/sprites-black.webp must exist');

  const pyDim = `
import json, sys
from PIL import Image
out = {}
for p in sys.argv[1:]:
    with Image.open(p) as im:
        out[p] = {"size": list(im.size), "mode": im.mode}
print(json.dumps(out))
`;
  const dims = JSON.parse(execFileSync('python3', ['-c', pyDim, landscape, sprites], { encoding: 'utf8' }));
  assert.deepEqual(dims[landscape].size, [1586, 992]);
  assert.deepEqual(dims[sprites].size, [1536, 1024]);
  assert.equal(dims[sprites].mode, 'RGBA');

  assert.equal(fs.existsSync(path.join(ROOT, 'assets', 'plates')), false, 'assets/plates must be removed');
  assert.equal(fs.existsSync(path.join(ROOT, 'data', 'obsidian-sync-manifest.json')), false, 'obsidian-sync-manifest.json must be removed');
  assert.equal(fs.existsSync(path.join(ROOT, 'assets', 'pdf', '김원호_문학활동자료집_A4.pdf')), false, 'Dossier PDF must be removed');
});

test('every citation and external link belongs to its own chronology item', () => {
  const { chronology, entries } = loadCatalogue();
  assert.equal(new Set(entries.map((item) => item.id)).size, entries.length);
  for (const c of chronology) {
    const urls = c.sources.map((source) => source.url);
    if (c.group === '발표 예정') {
      assert.equal(c.url, '');
      assert.deepEqual(urls, []);
    } else {
      assert.ok(c.url);
      assert.equal(c.url, urls[0]);
      assert.equal(new Set(urls).size, urls.length);
    }
    for (const src of c.sources) {
      assert.ok(src.label.trim());
      const u = new URL(src.url);
      assert.ok(['https:', 'http:'].includes(u.protocol));
      assert.ok(!u.searchParams.has('utm_source'));
    }
    assert.deepEqual([...c.recordIds].sort(), entries.filter((e) => e.chronologyId === c.id).map((e) => e.id).sort());
  }
  for (const e of entries) {
    const parent = chronology.find((c) => c.id === e.chronologyId);
    if (e.citation.sourceUrl) {
      assert.ok(parent.sources.some((s) => s.url === e.citation.sourceUrl), e.id);
    } else {
      assert.equal(e.provenance, 'author-manuscript');
      assert.ok(e.citation.sourceLabel.includes('원고'));
    }
    for (const id of e.relatedEntryIds) {
      const other = entries.find((record) => record.id === id);
      assert.equal(other.chronologyId, e.chronologyId);
      assert.ok(other.relatedEntryIds.includes(e.id));
    }
  }
  const item = (id) => chronology.find((c) => c.id === id);
  assert.deepEqual(item('activity-1yulrux').recordIds, []);
  assert.equal(item('poetpoonyum-interview'), undefined);
  assert.match(item('activity-1yulrux').worksSummary, /시 「셋 세면 새 노래」/);
  assert.equal(item('activity-1cp49vt').worksSummary, '산문 「우리 집 개는 사람을 안 물어요」·「백지 공포증」');
  assert.match(item('dongdae-2026').url, /idxno=54364/);
  assert.match(item('dongdae-2025').url, /idxno=9614/);
  assert.match(item('jeonju-2022').url, /jeonjubook\/222615557100$/);
  assert.match(item('uijeongbu-2021').url, /21munin\/LZ6j\/137$/);
  assert.match(item('gyeongnam-2022').reference.location, /87쪽/);
  assert.ok(!entries.some((e) => e.chronologyId === 'gyeongnam-2022' && e.kind === 'review'));
});

test('review transcripts and excerpts retain their distinct sources', () => {
  const { entries } = loadCatalogue();
  const byId = (slug) => entries.find((e) => e.id === 'rec-' + slug);
  for (const slug of ['uijeongbu-review', 'jeonju-review']) {
    const e = byId(slug);
    assert.equal(e.extent, 'excerpt');
    assert.ok(e.sourceNote && e.citation.sourceUrl);
    assert.equal(e.provenance, 'public-excerpt');
  }
  for (const entry of entries) {
    assert.ok(entry.citation.sourceUrl);
    assert.notEqual(entry.provenance, 'author-manuscript');
  }
  // Includes the 2026 Dongdae review added after the v1 snapshot.
  const dongdae = byId('dongdae-2026-poetry-review');
  assert.equal(createHash('sha256').update(dongdae.body).digest('hex'), 'cf4b8ed0c7aa23e4b39a4717636a820b8b9d9881c9f3b4bd85a07636569a7c9d');
});
