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
  const { chronology } = data;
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
    assert.deepEqual(item.recordIds, []);
    assert.equal(Object.hasOwn(item, 'reference'), false);
  }

  // 1. 웹진 시산맥 2026 가을 -> 발표
  const sisanmaekWeb = chronology.find((c) => c.id === 'activity-8ec97a3b-a130-494b-a876-684860ce9c45');
  assert.ok(sisanmaekWeb, 'Missing 웹진 시산맥 2026 가을 entry');
  assert.equal(sisanmaekWeb.group, '발표');
  assert.equal(sisanmaekWeb.worksSummary, '신작시 발표');

  // 2. 문학들 2027 봄 & 시결 2027 겨울 -> 발표 예정
  const munhakdeul = chronology.find((c) => c.id === 'activity-3d2c6f86-23d9-45d8-a5ad-70819a66b1b3');
  assert.ok(munhakdeul && munhakdeul.group === '발표 예정');
  const sigyeol = chronology.find((c) => c.id === 'sigyeol-2027-winter');
  assert.ok(sigyeol && sigyeol.group === '발표 예정');

  // 3. 미네르바 2026 겨울 -> 발표
  const minerva = chronology.find((c) => c.id === 'activity-9c1aca17-5a1b-48ef-95e2-df709737252c');
  assert.equal(minerva.group, '발표');
  assert.equal(minerva.worksSummary, '신작시 발표');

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


  // 8. 연희문학창작촌 선정 preserved
  const yeonhui = chronology.find((c) => c.id === 'activity-5nc2b3');
  assert.ok(yeonhui && yeonhui.title.includes('선정'));
  assert.equal(`${yeonhui.title} ${yeonhui.year} ${yeonhui.editorialNote || ''}`.includes('입주 완료'), false);
});

test('no review text, dedicated review references or index links remain publicly available', () => {
  const data = loadCatalogue();
  assert.deepEqual(data.entries, []);
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.doesNotMatch(JSON.stringify(data) + html, /심사평|심사총평|선정 이유|총평|rec-|#\/contents|#\/works/);
  assert.doesNotMatch(html, /"hasPart"|data-route="contents"/);
  const award = data.chronology.find(c => c.id === 'pearl-buck-2024');
  assert.equal(award.distinction, '청년부 최우수상·부천시장상');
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

test('chronology retains source links and distinguishes publication types without listing titles', () => {
  const { chronology } = loadCatalogue();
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
  }
  const item = (id) => chronology.find((c) => c.id === id);
  assert.deepEqual(item('activity-1yulrux').recordIds, []);
  assert.equal(item('poetpoonyum-interview'), undefined);
  const prose = new Set(['activity-1wtchj', 'activity-1rcfs4u', 'activity-1cp49vt']);
  for (const c of chronology) {
    if (c.group === '발표 예정') assert.equal(c.worksSummary, '신작시 발표 예정');
    if (c.group !== '발표') continue;
    const summary = prose.has(c.id) ? '산문 발표' : c.id === 'activity-1rsubkv' ? '시 수록' : '신작시 발표';
    assert.equal(c.worksSummary, summary, c.id);
    assert.doesNotMatch([c.title, c.editorialNote, ...c.sources.map(s => s.label)].join(' '), /[「」]|도형 제목/);
  }
  assert.match(item('dongdae-2026').url, /idxno=54364/);
  assert.match(item('dongdae-2025').url, /idxno=9614/);
  assert.match(item('jeonju-2022').url, /jeonjubook\/222615557100$/);
  assert.match(item('uijeongbu-2021').url, /21munin\/LZ6j\/137$/);
});
