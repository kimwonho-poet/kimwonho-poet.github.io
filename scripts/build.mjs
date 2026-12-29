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
  'assets/home-motion/sprites-black.webp'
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
      name: '동국대학교'
    },
    url: baseUrl,
    image: `${baseUrl}${profile.photo || 'assets/profile-bw.webp'}`,
    sameAs: (profile.links || []).map((l) => l.url).filter(Boolean)
  };

  const credit = (entry) => {
    if (entry.kind !== 'review' || !entry.authorOrSpeaker) return { '@id': `${baseUrl}#person` };
    const name = entry.authorOrSpeaker;
    if (name === '물결서사' || name === '심사위원회') return { '@type': 'Organization', name };
    const people = name.split(/[,·]\s*/).map((part) => ({
      '@type': 'Person', name: part.replace(/\((?:위원장|본심|예심)\)$/, '')
    }));
    return people.length === 1 ? people[0] : people;
  };

  const hasPart = entries.map((entry) => ({
    '@type': 'CreativeWork',
    '@id': `${baseUrl}#/contents/${encodeURIComponent(entry.id)}`,
    name: entry.title,
    genre: entry.kind,
    ...(entry.provenance === 'author-manuscript'
      ? { dateCreated: entry.year }
      : { datePublished: entry.datePublished || entry.year.match(/\d{4}/g)?.at(-1) }),
    ...(entry.citation?.sourceUrl ? { citation: entry.citation.sourceUrl } : {}),
    isPartOf: { '@type': 'CreativeWork', name: entry.venue },
    author: credit(entry),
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
  if (catalogue.entries.some(entry => entry.kind !== 'review')) {
    throw new Error('Only reviews may be published.');
  }
  const jsonLd = buildJsonLd(catalogue);
  injectJsonLd(indexPath, jsonLd);

  console.log(
    `Build verified: ${catalogue.chronology?.length || 0} chronology, ` +
    `${catalogue.entries?.length || 0} reviews, JSON-LD refreshed.`
  );
}

main();
