import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SITE_ROOT = path.resolve(__dirname, '..');

const REQUIRED_ASSETS = [
  'index.html',
  'data/catalogue.json',
  'assets/css/catalogue.css',
  'assets/js/catalogue.js',
  'assets/og-catalogue.png',
  'assets/profile-bw.webp',
  'assets/apple-touch-icon.png',
  'assets/home-motion/landscape-black.webp',
  'assets/home-motion/sprites-black.webp',
  'assets/pdf/김원호_문학활동이력서_A4.pdf'
];

function buildJsonLd(catalogue) {
  const site = catalogue.site || {};
  const profile = catalogue.profile || {};
  const baseUrl = (site.canonicalUrl || 'https://kimwonho-poet.github.io/').replace(/\/?$/, '/');
  const entries = Array.isArray(catalogue.entries) ? catalogue.entries : [];

  const person = {
    '@type': 'Person',
    '@id': `${baseUrl}#person`,
    name: site.author || '김원호',
    alternateName: [site.authorHanja || '金元晧', site.authorEn || 'Kim Wonho'],
    description: `${site.rolesLine || '시 · 산문'}. ${profile.birthOrigin || ''} ${profile.affiliation || ''}`.trim(),
    email: profile.email ? `mailto:${profile.email}` : 'mailto:ssonss81@naver.com',
    affiliation: {
      '@type': 'CollegeOrUniversity',
      name: profile.affiliation || '동국대학교 국어국문학과(현대문학 전공) 석사 과정'
    },
    url: baseUrl,
    image: `${baseUrl}${profile.photo || 'assets/profile-bw.webp'}`,
    sameAs: (profile.links || []).map((l) => l.url).filter(Boolean)
  };

  const hasPart = entries.map((entry) => ({
    '@type': 'CreativeWork',
    '@id': `${baseUrl}#/contents/${encodeURIComponent(entry.id)}`,
    name: entry.title,
    genre: entry.kind,
    datePublished: entry.year,
    isPartOf: entry.venue,
    author: entry.kind === 'review' && entry.authorOrSpeaker
      ? { '@type': 'Person', name: entry.authorOrSpeaker }
      : { '@id': `${baseUrl}#person` },
    url: `${baseUrl}#/contents/${encodeURIComponent(entry.id)}`
  }));

  const collection = {
    '@type': 'CollectionPage',
    '@id': `${baseUrl}#catalogue`,
    name: site.title || '김원호 — KIM WONHO',
    url: baseUrl,
    inLanguage: 'ko',
    about: { '@id': `${baseUrl}#person` },
    author: { '@id': `${baseUrl}#person` },
    hasPart
  };

  return {
    '@context': 'https://schema.org',
    '@graph': [person, collection]
  };
}

function injectJsonLd(indexPath, jsonLdObj) {
  const html = fs.readFileSync(indexPath, 'utf8');
  const startTag = '<script id="catalogue-jsonld" type="application/ld+json">';
  const startIdx = html.indexOf(startTag);
  if (startIdx === -1) {
    throw new Error('Could not find <script id="catalogue-jsonld"> in index.html');
  }
  const endIdx = html.indexOf('</script>', startIdx + startTag.length);
  if (endIdx === -1) {
    throw new Error('Could not find closing </script> for catalogue-jsonld in index.html');
  }

  const formatted = JSON.stringify(jsonLdObj, null, 2)
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');

  const updated = `${html.slice(0, startIdx + startTag.length)}\n${formatted}\n  ${html.slice(endIdx)}`;
  fs.writeFileSync(indexPath, updated, 'utf8');
}

function main() {
  const missing = REQUIRED_ASSETS.filter((rel) => !fs.existsSync(path.join(SITE_ROOT, rel)));
  if (missing.length > 0) {
    console.error('Missing required static assets:');
    for (const rel of missing) console.error(`  - ${rel}`);
    process.exitCode = 1;
    return;
  }

  const cataloguePath = path.join(SITE_ROOT, 'data/catalogue.json');
  const catalogue = JSON.parse(fs.readFileSync(cataloguePath, 'utf8'));

  const indexPath = path.join(SITE_ROOT, 'index.html');
  const jsonLd = buildJsonLd(catalogue);
  injectJsonLd(indexPath, jsonLd);

  console.log(
    `Build verified: ${catalogue.chronology?.length || 0} chronology, ` +
    `${catalogue.entries?.length || 0} records (reviews/speeches/interviews), JSON-LD refreshed.`
  );
}

main();
