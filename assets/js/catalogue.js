(() => {
  'use strict';

  const CHOSEONG_BASIC = ['ㄱ', 'ㄱ', 'ㄴ', 'ㄷ', 'ㄷ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅂ', 'ㅅ', 'ㅅ', 'ㅇ', 'ㅈ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
  const GROUP_ORDER = ['ㄱ', 'ㄴ', 'ㄷ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅅ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ', 'A–Z', '0–9', '기호'];
  const CHRONOLOGY_GROUPS = ['발표 예정', '발표', '수상', '기타'];

  const KIND_LABEL = {
    poem: '시',
    prose: '산문',
    play: '희곡',
    review: '심사평',
    speech: '수상소감',
    interview: '인터뷰',
    research: '연구'
  };

  const FOOTNOTE_KIND_LABEL = {
    biblio: '서지',
    review: '심사평',
    speech: '수상소감',
    editorial: '편집 주기'
  };

  const state = {
    data: null,
    error: null,
    route: { name: 'cover', param: null },
    reader: {
      font: 'serif',
      direction: 'horizontal',
      linelock: false,
      mobileTab: 'body'
    },
    contentsFilter: 'all',
    platesFilter: 'all',
    index: {
      query: '',
      activeTerm: ''
    },
    lightbox: {
      open: false,
      index: -1,
      items: [],
      lastFocus: null
    },
    coverInterval: null
  };

  const $app = document.getElementById('app');
  const $header = document.getElementById('site-header');
  const $lightbox = document.getElementById('lightbox');
  const $lightboxFigure = document.getElementById('lightbox-figure');
  const $lightboxCaption = document.getElementById('lightbox-caption');
  const $lightboxCounter = document.getElementById('lightbox-counter');
  const $lightboxEntryLink = document.getElementById('lightbox-entry-link');
  const $srStatus = document.getElementById('sr-status');

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function stripFootnoteTokens(text) {
    return String(text ?? '').replace(/\{\{fn:\d+\}\}/g, '');
  }

  function announce(message) {
    if ($srStatus) {
      $srStatus.textContent = message;
    }
  }

  function measureNavHeight() {
    if (!$header) return;
    const h = Math.ceil($header.getBoundingClientRect().height);
    if (h > 0) {
      document.documentElement.style.setProperty('--nav-h', `${h}px`);
    }
  }

  async function copyToClipboard(text) {
    const value = String(text ?? '');
    if (!value) return false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch {
      // Fallback below
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }

  function getSortKey(term) {
    return String(term ?? '').replace(/^[\s「」『』《》〈〉"'()[\]]+/, '').trim();
  }

  function getAlphaGroup(term) {
    const clean = getSortKey(term);
    if (!clean) return '기호';
    const code = clean.charCodeAt(0);
    if (code >= 0xAC00 && code <= 0xD7A3) {
      const idx = Math.floor((code - 0xAC00) / 588);
      return CHOSEONG_BASIC[idx] || '기호';
    }
    const ch = clean[0];
    if (/^[ㄱ-ㅎ]$/.test(ch)) return ch;
    if (/^[A-Za-z]$/.test(ch)) return 'A–Z';
    if (/^[0-9]$/.test(ch)) return '0–9';
    return '기호';
  }

  function groupTermsByGanada(items) {
    const buckets = new Map();
    for (const key of GROUP_ORDER) buckets.set(key, []);
    const sorted = [...(items || [])].sort((a, b) => {
      const ka = getSortKey(a.term);
      const kb = getSortKey(b.term);
      const ga = GROUP_ORDER.indexOf(getAlphaGroup(a.term));
      const gb = GROUP_ORDER.indexOf(getAlphaGroup(b.term));
      if (ga !== gb) return ga - gb;
      return ka.localeCompare(kb, 'ko');
    });
    for (const item of sorted) {
      const group = getAlphaGroup(item.term);
      buckets.get(group).push(item);
    }
    return GROUP_ORDER
      .map((label) => ({ label, items: buckets.get(label) }))
      .filter((bucket) => bucket.items.length > 0);
  }

  function renderBodyTokens(body) {
    const raw = String(body ?? '');
    const re = /\{\{fn:(\d+)\}\}/g;
    let out = '';
    let last = 0;
    let match;
    while ((match = re.exec(raw)) !== null) {
      out += escapeHtml(raw.slice(last, match.index));
      const num = match[1];
      out += `<button type="button" class="fn-ref" data-fn="fn-${escapeHtml(num)}" aria-label="각주 ${escapeHtml(num)} 보기">[${escapeHtml(num)}]</button>`;
      last = match.index + match[0].length;
    }
    out += escapeHtml(raw.slice(last));
    return out;
  }

  function findEntry(id) {
    return (state.data?.entries || []).find((e) => e.id === id) || null;
  }

  function findChronology(id) {
    return (state.data?.chronology || []).find((c) => c.id === id) || null;
  }

  function findPlate(id) {
    return (state.data?.plates || []).find((p) => p.id === id) || null;
  }

  function parseHash() {
    const raw = window.location.hash || '#/';
    const path = raw.replace(/^#/, '') || '/';
    if (path === '/' || path === '') return { name: 'cover', param: null };
    if (path === '/about') return { name: 'about', param: null };
    if (path === '/contents') return { name: 'contents', param: null };
    if (path.startsWith('/contents/')) {
      return { name: 'reading', param: decodeURIComponent(path.slice('/contents/'.length)) };
    }
    if (path.startsWith('/chronology/')) {
      return { name: 'chronology', param: decodeURIComponent(path.slice('/chronology/'.length)) };
    }
    if (path === '/research') return { name: 'research', param: null };
    if (path === '/plates') return { name: 'plates', param: null };
    if (path === '/index') return { name: 'index', param: null };
    return { name: 'cover', param: null };
  }

  function updateHeaderActive(routeName) {
    const activeTop = (routeName === 'reading' || routeName === 'chronology') ? 'contents' : routeName;
    document.body.dataset.route = activeTop;
    const links = document.querySelectorAll('.site-nav .nav-item');
    links.forEach((link) => {
      const target = link.getAttribute('data-route');
      const isActive = target === activeTop;
      link.classList.toggle('is-active', isActive);
      if (isActive) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    });
  }

  function clearCoverInterval() {
    if (state.coverInterval) {
      window.clearInterval(state.coverInterval);
      state.coverInterval = null;
    }
  }

  function updateDocumentTitle(route) {
    const base = state.data?.site?.title || '김원호 문학 도록 — KIM WONHO';
    if (route.name === 'cover') document.title = base;
    else if (route.name === 'about') document.title = `소개·연보 — ${base}`;
    else if (route.name === 'contents') document.title = `목차 — ${base}`;
    else if (route.name === 'reading') {
      const entry = findEntry(route.param);
      document.title = entry ? `「${entry.title}」 — ${base}` : `작품 읽기 — ${base}`;
    } else if (route.name === 'chronology') {
      const item = findChronology(route.param);
      document.title = item ? `${item.title} — ${base}` : `서지 상세 — ${base}`;
    } else if (route.name === 'research') document.title = `연구 — ${base}`;
    else if (route.name === 'plates') document.title = `도판 — ${base}`;
    else if (route.name === 'index') document.title = `색인 — ${base}`;
  }

  /* =====================================================================
     ROUTE RENDERERS
     ===================================================================== */

  function renderCover() {
    const site = state.data?.site || {};
    const plates = (state.data?.plates || []).filter((p) => p.category === 'print');
    const pool = plates.length > 0 ? plates : (state.data?.plates || []);

    const bandPlates = [[], [], []];
    pool.forEach((plate, idx) => {
      bandPlates[idx % 3].push(plate);
    });

    const bandNames = ['cover-band-left', 'cover-band-center', 'cover-band-right'];
    const bandsHtml = bandNames.map((cls, bandIdx) => {
      const imgs = bandPlates[bandIdx].slice(0, 4).map((p, i) => (
        `<img class="cover-plate${i === 0 ? ' is-visible' : ''}" src="${escapeHtml(p.src)}" alt="" decoding="async">`
      )).join('');
      return `<div class="cover-band ${cls}" data-band="${bandIdx}">${imgs}</div>`;
    }).join('');

    $app.innerHTML = `
      <section class="cover-stage" aria-label="표지">
        <div class="cover-bands" aria-hidden="true">${bandsHtml}</div>
        <div class="cover-centerpiece">
          <p class="cover-title-line">${escapeHtml(site.author || '김원호')} <span class="cover-sep">|</span> ${escapeHtml(site.authorHanja || '金元晧')} <span class="cover-sep">|</span> ${escapeHtml(site.coverRolesLine || '시 · 산문 · 연구')}</p>
          <p class="cover-subtitle">${escapeHtml((site.authorEn || 'KIM WONHO').toUpperCase())}</p>
          <div class="cover-actions">
            <a href="#/about" class="cover-enter">소개·연보 보기 →</a>
            <a href="#/contents" class="cover-enter">목차 보기 →</a>
          </div>
        </div>
      </section>
    `;

    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduceMotion) {
      let tick = 0;
      state.coverInterval = window.setInterval(() => {
        tick += 1;
        bandNames.forEach((_, bandIdx) => {
          const bandEl = $app.querySelector(`.cover-band[data-band="${bandIdx}"]`);
          if (!bandEl) return;
          const imgs = bandEl.querySelectorAll('.cover-plate');
          if (imgs.length <= 1) return;
          const nextIdx = (tick + bandIdx) % imgs.length;
          imgs.forEach((img, idx) => img.classList.toggle('is-visible', idx === nextIdx));
        });
      }, 5200);
    }
  }

  function renderAbout() {
    const data = state.data;
    const profile = data.profile || {};
    const chronology = data.chronology || [];

    const chronologyHtml = CHRONOLOGY_GROUPS.map((groupName) => {
      const items = chronology.filter((item) => item.group === groupName);
      if (items.length === 0) return '';
      const rows = items.map((item) => {
        const primaryEntryId = (item.workIds && item.workIds[0]) || (item.recordIds && item.recordIds[0]) || null;
        const primaryHref = primaryEntryId
          ? `#/contents/${encodeURIComponent(primaryEntryId)}`
          : `#/chronology/${encodeURIComponent(item.id)}`;

        const badgeHtml = item.distinction
          ? `<span class="chronology-badge${item.isHonoraryMention ? ' is-honorary' : ''}">${escapeHtml(item.distinction)}</span>`
          : '';

        const sublinks = [];
        (item.workIds || []).forEach((wid) => {
          const w = findEntry(wid);
          if (w) sublinks.push(`<a href="#/contents/${encodeURIComponent(wid)}">${escapeHtml(w.title)}</a>`);
        });
        (item.recordIds || []).forEach((rid) => {
          const r = findEntry(rid);
          if (r) sublinks.push(`<a href="#/contents/${encodeURIComponent(rid)}">${escapeHtml(KIND_LABEL[r.kind] || '기록')}: ${escapeHtml(r.title)}</a>`);
        });
        sublinks.push(`<a href="#/chronology/${encodeURIComponent(item.id)}">서지·도판</a>`);
        if (item.url) {
          sublinks.push(`<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">외부 출처 ↗</a>`);
        }

        return `
          <li class="chronology-row" data-chronology-id="${escapeHtml(item.id)}">
            <a class="chronology-main-link" href="${primaryHref}">
              <div class="chronology-meta">
                <span class="chronology-year">${escapeHtml(item.year)}</span>
                ${badgeHtml}
              </div>
              <div class="chronology-title">${escapeHtml(item.title)}</div>
              ${item.worksSummary ? `<div class="chronology-works">${escapeHtml(item.worksSummary)}</div>` : ''}
            </a>
            ${item.editorialNote ? `<div class="chronology-note">${escapeHtml(item.editorialNote)}</div>` : ''}
            <div class="chronology-sublinks">${sublinks.join('')}</div>
          </li>
        `;
      }).join('');

      return `
        <section class="chronology-group" aria-label="${escapeHtml(groupName)}">
          <h3 class="subsection-heading">${escapeHtml(groupName)} (${items.length})</h3>
          <ul class="chronology-list">${rows}</ul>
        </section>
      `;
    }).join('');

    const residencyItems = chronology.filter((c) => c.group === '기타');
    const residencyHtml = residencyItems.map((item) => `
      <div class="center-item">
        <div class="center-item-meta">${escapeHtml(item.year)}</div>
        <div class="center-item-title">${escapeHtml(item.title)}</div>
        ${item.editorialNote ? `<div class="chronology-note">${escapeHtml(item.editorialNote)}</div>` : ''}
        <a class="inline-link" href="#/chronology/${encodeURIComponent(item.id)}">서지·도판 보기 →</a>
      </div>
    `).join('');

    const editorialNotes = chronology.filter((c) => c.editorialNote && c.group !== '기타');
    const editorialHtml = editorialNotes.map((item) => `
      <div class="center-item">
        <div class="center-item-title">${escapeHtml(item.title)}</div>
        <p class="chronology-note">${escapeHtml(item.editorialNote)}</p>
      </div>
    `).join('');

    const reviews = (data.entries || []).filter((e) => e.kind === 'review');
    const reviewsHtml = reviews.map((rev) => {
      const clean = stripFootnoteTokens(rev.body).replace(/\s+/g, ' ').trim();
      const excerpt = clean.length > 130 ? `${clean.slice(0, 130)}…` : clean;
      return `
        <div class="center-item">
          <div class="center-item-meta">${escapeHtml(rev.venue)} · ${escapeHtml(rev.year)}</div>
          <div class="center-item-title">${escapeHtml(rev.title)}</div>
          ${rev.authorOrSpeaker ? `<div class="center-item-meta">${escapeHtml(rev.authorOrSpeaker)}</div>` : ''}
          <blockquote class="center-quote">${escapeHtml(excerpt)}</blockquote>
          <a class="inline-link" href="#/contents/${encodeURIComponent(rev.id)}">전문 읽기 →</a>
        </div>
      `;
    }).join('');

    const linksHtml = (profile.links || []).map((lnk) => (
      `<li><a href="${escapeHtml(lnk.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(lnk.label)} ↗</a></li>`
    )).join('');

    $app.innerHTML = `
      <div class="tri-grid">
        <section class="band-col band-left" aria-label="전수 연보">
          <h2 class="section-heading">연보 · 발표 및 수상 목록 (${chronology.length})</h2>
          ${chronologyHtml}
        </section>

        <section class="band-col band-center" aria-label="입주·편집 주기·심사평">
          <h2 class="section-heading">입주 · 증명 · 지원 (${residencyItems.length})</h2>
          ${residencyHtml}
          <h3 class="subsection-heading">편집 및 서지 주기</h3>
          ${editorialHtml}
          <h3 class="subsection-heading">심사평 발췌 (${reviews.length})</h3>
          ${reviewsHtml}
        </section>

        <aside class="band-col band-right" aria-label="작가 정보 및 자료 내려받기">
          <h2 class="section-heading">작가 정보 · 내려받기</h2>
          <img class="profile-portrait" src="${escapeHtml(profile.photo || 'assets/profile-bw.webp')}" alt="김원호 흑백 초상">
          <p class="profile-name">${escapeHtml(data.site?.author || '김원호')} <span class="mono-tag">${escapeHtml(data.site?.authorHanja || '金元晧')}</span></p>
          <p class="profile-roles">${escapeHtml(data.site?.authorEn || 'Kim Wonho')} · ${escapeHtml(data.site?.rolesLine || '시 · 산문 · 현대시 연구')}</p>
          <p class="profile-bio-line">${escapeHtml(profile.birthOrigin || '')}<br>${escapeHtml(profile.affiliation || '')}</p>
          <ul class="profile-contact-list">
            <li><a href="mailto:${escapeHtml(profile.email || 'ssonss81@naver.com')}">${escapeHtml(profile.email || 'ssonss81@naver.com')}</a></li>
            ${linksHtml}
          </ul>
          <div class="action-stack">
            <button type="button" class="action-btn" data-action="copy-bio100">100자 약력 복사</button>
            <button type="button" class="action-btn" data-action="copy-bio300">300자 약력 복사</button>
            <a class="action-btn" href="${escapeHtml(profile.pdfResume || 'assets/pdf/김원호_문학활동이력서_A4.pdf')}" download>A4 이력서 PDF (1쪽)</a>
            <a class="action-btn" href="${escapeHtml(profile.pdfDossier || 'assets/pdf/김원호_문학활동자료집_A4.pdf')}" download>증빙 자료집 PDF</a>
          </div>
          <p class="copy-feedback" id="bio-copy-feedback" aria-live="polite"></p>
        </aside>
      </div>
    `;
  }

  function renderContents() {
    const entries = state.data.entries || [];
    const research = state.data.research || {};

    const poetry = entries.filter((e) => e.tocGroup === 'poetry');
    const prosePlay = entries.filter((e) => e.tocGroup === 'prose_play');
    const records = entries.filter((e) => e.tocGroup === 'record');

    const renderGroupList = (list) => list.map((entry) => {
      const kindLabel = KIND_LABEL[entry.kind] || entry.kind;
      const extentNote = entry.extent === 'excerpt' ? ' · 발췌'
        : entry.extent === 'reprint' ? ' · 재수록'
        : entry.extent === 'general' ? ' · 총평'
        : '';
      return `
        <li class="contents-entry">
          <a class="contents-entry-link" href="#/contents/${encodeURIComponent(entry.id)}">
            <span class="contents-entry-title">${escapeHtml(entry.title)}</span>
            <div class="contents-entry-meta">
              <span>${escapeHtml(kindLabel)}${escapeHtml(extentNote)}</span> · <span>${escapeHtml(entry.venue)}</span> · <span>${escapeHtml(entry.year)}</span>
              ${entry.authorOrSpeaker ? ` · <span>${escapeHtml(entry.authorOrSpeaker)}</span>` : ''}
            </div>
          </a>
        </li>
      `;
    }).join('');

    const showCol = (key) => state.contentsFilter === 'all' || state.contentsFilter === key;

    const axesHtml = (research.axes || []).map((ax) => `
      <div class="research-axis-box">
        <div class="research-axis-title">${escapeHtml(ax.title)}</div>
        <div class="research-axis-note">${escapeHtml(ax.note)}</div>
      </div>
    `).join('');

    $app.innerHTML = `
      <div class="contents-shell">
        <div class="contents-header">
          <h2 class="contents-title">목차 · 수록 작품 및 기록 (${entries.length})</h2>
          <div class="contents-filter-bar" role="group" aria-label="목차 분류 필터">
            <button type="button" class="filter-btn${state.contentsFilter === 'all' ? ' is-active' : ''}" data-action="filter-contents" data-filter="all">전체 (${entries.length})</button>
            <button type="button" class="filter-btn${state.contentsFilter === 'poetry' ? ' is-active' : ''}" data-action="filter-contents" data-filter="poetry">시 (${poetry.length})</button>
            <button type="button" class="filter-btn${state.contentsFilter === 'prose_play' ? ' is-active' : ''}" data-action="filter-contents" data-filter="prose_play">산문 · 희곡 (${prosePlay.length})</button>
            <button type="button" class="filter-btn${state.contentsFilter === 'record' ? ' is-active' : ''}" data-action="filter-contents" data-filter="record">심사평 · 소감 · 인터뷰 (${records.length})</button>
          </div>
        </div>

        <div class="contents-columns">
          ${showCol('poetry') ? `
            <section aria-label="시">
              <h3 class="contents-col-heading">시 (${poetry.length})</h3>
              <ul class="contents-list">${renderGroupList(poetry)}</ul>
            </section>
          ` : ''}
          ${showCol('prose_play') ? `
            <section aria-label="산문 및 희곡">
              <h3 class="contents-col-heading">산문 · 희곡 (${prosePlay.length})</h3>
              <ul class="contents-list">${renderGroupList(prosePlay)}</ul>
            </section>
          ` : ''}
          ${showCol('record') ? `
            <section aria-label="심사평, 소감 및 인터뷰">
              <h3 class="contents-col-heading">심사평 · 소감 · 인터뷰 (${records.length})</h3>
              <ul class="contents-list">${renderGroupList(records)}</ul>
            </section>
          ` : ''}
        </div>

        <section class="contents-research-strip" aria-label="현대시 연구 요약">
          <h3 class="contents-col-heading">현대시 연구 (3축) — <a class="inline-link" href="#/research">연구 페이지 보기 →</a></h3>
          <div class="research-axes-grid">${axesHtml}</div>
        </section>
      </div>
    `;
  }

  function renderReadingView(entryId) {
    const entry = findEntry(entryId);
    if (!entry) {
      $app.innerHTML = `
        <div class="tri-grid">
          <section class="band-col band-left">
            <h2 class="section-heading">작품을 찾을 수 없습니다</h2>
            <p class="muted-note">요청한 항목(${escapeHtml(entryId)})이 존재하지 않습니다.</p>
            <a class="inline-link" href="#/contents">목차로 돌아가기 →</a>
          </section>
          <section class="band-col band-center"></section>
          <section class="band-col band-right"></section>
        </div>
      `;
      return;
    }

    const chron = entry.chronologyId ? findChronology(entry.chronologyId) : null;
    const isPoem = entry.preserveWhitespace || entry.kind === 'poem';

    const bodyClasses = [
      'reader-body',
      state.reader.font === 'sans' ? 'is-sans' : '',
      isPoem ? 'is-poem' : 'is-prose',
      state.reader.direction === 'vertical' ? 'is-vertical' : '',
      state.reader.linelock ? 'is-linelock' : ''
    ].filter(Boolean).join(' ');

    const entryPlates = (entry.plateIds || []).map(findPlate).filter(Boolean);
    const inlineArchPlates = entryPlates.filter((p) => p.id.includes('siwa-') || p.id.includes('1000') || p.id.includes('64'));
    const inlineFiguresHtml = inlineArchPlates.length > 0 ? `
      <div class="reader-inline-figures" aria-label="작품 내 도면">
        ${inlineArchPlates.map((p) => `
          <figure class="reader-inline-figure">
            <img src="${escapeHtml(p.src)}" alt="${escapeHtml(p.title || p.caption)}">
            <figcaption>${escapeHtml(p.caption)}</figcaption>
          </figure>
        `).join('')}
      </div>
    ` : '';

    const footnotes = entry.footnotes || [];
    const footnotesHtml = footnotes.length > 0 ? footnotes.map((fn) => `
      <article class="footnote-item" id="fn-${escapeHtml(fn.number)}">
        <div class="footnote-head">
          <span class="footnote-meta">${escapeHtml(fn.marker || `[${fn.number}]`)} · ${escapeHtml(FOOTNOTE_KIND_LABEL[fn.kind] || fn.kind || '각주')}</span>
          <button type="button" class="footnote-back" data-back-fn="fn-${escapeHtml(fn.number)}">본문 ↩</button>
        </div>
        ${fn.title ? `<div class="footnote-title">${escapeHtml(fn.title)}</div>` : ''}
        <p class="footnote-text">${escapeHtml(fn.text)}</p>
      </article>
    `).join('') : '<p class="muted-note">등록된 개별 각주가 없습니다.</p>';

    const relatedEntries = (entry.relatedEntryIds || []).map(findEntry).filter(Boolean);
    const relatedHtml = relatedEntries.map((rel) => {
      const clean = stripFootnoteTokens(rel.body).replace(/\s+/g, ' ').trim();
      const excerpt = clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
      return `
        <div class="related-card">
          <div class="related-card-kind">${escapeHtml(KIND_LABEL[rel.kind] || rel.kind)} · ${escapeHtml(rel.year)}</div>
          <div class="related-card-title">${escapeHtml(rel.title)}</div>
          ${rel.authorOrSpeaker ? `<div class="related-card-kind">${escapeHtml(rel.authorOrSpeaker)}</div>` : ''}
          <p class="related-card-excerpt">${escapeHtml(excerpt)}</p>
          <a class="inline-link" href="#/contents/${encodeURIComponent(rel.id)}">해당 글 읽기 →</a>
        </div>
      `;
    }).join('');

    let rightPlates = entryPlates;
    if (rightPlates.length === 0 && chron?.coverPlateId) {
      const fallbackCover = findPlate(chron.coverPlateId);
      if (fallbackCover) rightPlates = [fallbackCover];
    }

    const platesHtml = rightPlates.length > 0 ? rightPlates.map((plate) => `
      <figure class="plate-fig-block">
        <div class="plate-fig-label">Fig. ${escapeHtml(plate.figNumber)}</div>
        <button type="button" class="plate-thumb-btn" data-action="open-lightbox" data-plate-id="${escapeHtml(plate.id)}" aria-label="도판 Fig. ${escapeHtml(plate.figNumber)} 크게 보기">
          <img src="${escapeHtml(plate.src)}" alt="${escapeHtml(plate.title || plate.caption)}">
        </button>
        <figcaption class="plate-fig-caption">${escapeHtml(plate.caption)}</figcaption>
      </figure>
    `).join('') : '<p class="muted-note">연결된 지면 도판이 없습니다.</p>';

    const citeFormat = entry.citation?.kciFormat || `${entry.authorOrSpeaker || '김원호'}, 「${entry.title}」, 《${entry.venue}》, ${entry.year}.`;
    const tab = state.reader.mobileTab;

    $app.innerHTML = `
      <div class="reader-mobile-tabs" role="tablist" aria-label="모바일 읽기 패널 전환">
        <button type="button" role="tab" class="reader-mobile-tab" aria-selected="${tab === 'body'}" data-action="mobile-tab" data-tab="body">본문</button>
        <button type="button" role="tab" class="reader-mobile-tab" aria-selected="${tab === 'notes'}" data-action="mobile-tab" data-tab="notes">주석·비평</button>
        <button type="button" role="tab" class="reader-mobile-tab" aria-selected="${tab === 'plates'}" data-action="mobile-tab" data-tab="plates">도판·서지</button>
      </div>

      <div class="reader-layout">
        <article class="reader-col reader-col-left${tab !== 'body' ? ' is-mobile-hidden' : ''}" data-panel="body" aria-label="원문 본문">
          <div class="reader-toolbar">
            <a class="reader-back-link" href="#/contents">← 목차</a>
            <div class="reader-switches" role="group" aria-label="원문 조판 설정">
              <button type="button" class="switch-btn" data-action="toggle-font" aria-pressed="${state.reader.font === 'sans'}">${state.reader.font === 'serif' ? '명조 / 고딕' : '고딕 / 명조'}</button>
              <button type="button" class="switch-btn" data-action="toggle-direction" aria-pressed="${state.reader.direction === 'vertical'}">${state.reader.direction === 'vertical' ? '세로쓰기' : '가로쓰기 / 세로쓰기'}</button>
              <button type="button" class="switch-btn" data-action="toggle-linelock" aria-pressed="${state.reader.linelock}">행갈이 고정</button>
            </div>
          </div>

          <header class="reader-work-header">
            <div class="reader-work-kicker">${escapeHtml(KIND_LABEL[entry.kind] || entry.kind)} · ${escapeHtml(entry.venue)} · ${escapeHtml(entry.year)}</div>
            <h1 class="reader-work-title">${escapeHtml(entry.title)}</h1>
            ${entry.subtitle ? `<p class="reader-work-subtitle">${escapeHtml(entry.subtitle)}</p>` : ''}
            ${entry.authorOrSpeaker ? `<p class="reader-work-subtitle">${escapeHtml(entry.authorOrSpeaker)}</p>` : ''}
          </header>

          <div class="${bodyClasses}" id="reader-body">${renderBodyTokens(entry.body)}</div>
          ${inlineFiguresHtml}
        </article>

        <aside class="reader-col reader-col-center${tab !== 'notes' ? ' is-mobile-hidden' : ''}" data-panel="notes" aria-label="각주 및 연계 비평">
          <h2 class="section-heading">각주 · 서지 주기</h2>
          ${footnotesHtml}
          ${relatedEntries.length > 0 ? `<h3 class="subsection-heading">연계 기록 · 비평 (${relatedEntries.length})</h3>${relatedHtml}` : ''}
          ${chron?.editorialNote ? `
            <h3 class="subsection-heading">편집 주기</h3>
            <p class="muted-note">${escapeHtml(chron.editorialNote)}</p>
          ` : ''}
        </aside>

        <aside class="reader-col reader-col-right${tab !== 'plates' ? ' is-mobile-hidden' : ''}" data-panel="plates" aria-label="도판 및 인용 서지">
          <h2 class="section-heading">도판 · 서지</h2>
          ${platesHtml}
          <div class="colophon-box">
            <h3 class="subsection-heading">학술 인용 규격</h3>
            <p class="colophon-citation" id="cite-text">${escapeHtml(citeFormat)}</p>
            ${entry.citation?.sourceUrl ? `<p class="muted-note"><a class="inline-link" href="${escapeHtml(entry.citation.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(entry.citation.sourceLabel || '원문 출처')} ↗</a></p>` : ''}
            <button type="button" class="cite-btn" data-action="copy-cite">각주 복사(CITE)</button>
            <p class="copy-feedback" id="cite-copy-feedback" aria-live="polite"></p>
          </div>
        </aside>
      </div>
    `;
  }

  function renderChronologyDetail(chronId) {
    const item = findChronology(chronId);
    if (!item) {
      return renderAbout();
    }
    const plates = (item.plateIds || []).map(findPlate).filter(Boolean);
    if (plates.length === 0 && item.coverPlateId) {
      const c = findPlate(item.coverPlateId);
      if (c) plates.push(c);
    }

    const workLinks = (item.workIds || []).map((wid) => {
      const w = findEntry(wid);
      return w ? `<li><a class="inline-link" href="#/contents/${encodeURIComponent(wid)}">${escapeHtml(w.title)} (${escapeHtml(KIND_LABEL[w.kind] || w.kind)}) →</a></li>` : '';
    }).join('');
    const recordLinks = (item.recordIds || []).map((rid) => {
      const r = findEntry(rid);
      return r ? `<li><a class="inline-link" href="#/contents/${encodeURIComponent(rid)}">${escapeHtml(r.title)} (${escapeHtml(KIND_LABEL[r.kind] || r.kind)}) →</a></li>` : '';
    }).join('');

    const sourcesHtml = (item.sources || []).map((src) => (
      `<li><a class="inline-link" href="${escapeHtml(src.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(src.label || src.url)} ↗</a></li>`
    )).join('');

    const platesHtml = plates.map((plate) => `
      <figure class="plate-fig-block">
        <div class="plate-fig-label">Fig. ${escapeHtml(plate.figNumber)}</div>
        <button type="button" class="plate-thumb-btn" data-action="open-lightbox" data-plate-id="${escapeHtml(plate.id)}">
          <img src="${escapeHtml(plate.src)}" alt="${escapeHtml(plate.title || plate.caption)}">
        </button>
        <figcaption class="plate-fig-caption">${escapeHtml(plate.caption)}</figcaption>
      </figure>
    `).join('');

    $app.innerHTML = `
      <div class="reader-layout">
        <section class="reader-col reader-col-left">
          <div class="reader-toolbar">
            <a class="reader-back-link" href="#/about">← 소개·연보</a>
            <span class="mono-tag">${escapeHtml(item.group)} · ${escapeHtml(item.year)}</span>
          </div>
          <h1 class="reader-work-title">${escapeHtml(item.title)}</h1>
          ${item.distinction ? `<p class="reader-work-subtitle"><span class="chronology-badge${item.isHonoraryMention ? ' is-honorary' : ''}">${escapeHtml(item.distinction)}</span></p>` : ''}
          ${item.worksSummary ? `<p class="profile-bio-line" style="margin-top:16px">${escapeHtml(item.worksSummary)}</p>` : ''}
          ${workLinks || recordLinks ? `
            <h3 class="subsection-heading">수록 작품 및 기록</h3>
            <ul class="profile-contact-list">${workLinks}${recordLinks}</ul>
          ` : '<p class="muted-note" style="margin-top:18px">본 항목은 전문 수록 대상 창작 본문이 없는 연보·입주·예정 항목입니다.</p>'}
        </section>

        <aside class="reader-col reader-col-center">
          <h2 class="section-heading">서지 및 편집 주기</h2>
          ${item.editorialNote ? `<p class="profile-bio-line">${escapeHtml(item.editorialNote)}</p>` : '<p class="muted-note">특이 편집 주기 없음</p>'}
          ${sourcesHtml ? `<h3 class="subsection-heading">확인 출처</h3><ul class="profile-contact-list">${sourcesHtml}</ul>` : ''}
        </aside>

        <aside class="reader-col reader-col-right">
          <h2 class="section-heading">연관 도판</h2>
          ${platesHtml || '<p class="muted-note">등록된 도판이 없습니다.</p>'}
        </aside>
      </div>
    `;
  }

  function renderResearch() {
    const research = state.data.research || {};
    const profile = state.data.profile || {};
    const axesHtml = (research.axes || []).map((ax, i) => `
      <div class="research-axis-row">
        <div class="mono-tag">0${i + 1}</div>
        <div class="chronology-title">${escapeHtml(ax.title)}</div>
        <div class="chronology-works">${escapeHtml(ax.note)}</div>
      </div>
    `).join('');

    const items = research.items || [];
    const itemsHtml = items.length > 0
      ? `<ul class="contents-list">${items.map((it) => `<li class="contents-entry">${escapeHtml(it.title || '')}</li>`).join('')}</ul>`
      : '<div class="research-slot-empty">향후 학술지 정식 게재 논문 및 비평 원고를 간행 일정에 맞추어 순차 수록할 예정입니다. (미발표 석사학위논문 및 미간행 비평 초고는 비공개)</div>';

    $app.innerHTML = `
      <div class="tri-grid">
        <section class="band-col band-left" aria-label="연구 개요 및 주제 축">
          <h2 class="section-heading">현대시 연구</h2>
          <p class="profile-name">${escapeHtml(research.affiliation || profile.affiliation || '동국대학교 국어국문학과(현대문학 전공) 석사 과정')}</p>
          <p class="profile-bio-line">${escapeHtml(research.statement || '')}</p>
          <h3 class="subsection-heading">주요 연구 축</h3>
          ${axesHtml}
          <h3 class="subsection-heading">게재 논문 · 비평 목록</h3>
          ${itemsHtml}
        </section>

        <section class="band-col band-center" aria-label="연구 윤리 및 비공개 원칙">
          <h2 class="section-heading">학술 인용 및 원고 보호 원칙</h2>
          <p class="muted-note">카피킬러(Copykiller) 유사도 오탐 및 미출간 학위논문·미간행 학술 논문의 선공개 유출을 방지하기 위해, 공식 학술지 또는 문예지에 정식 간행되기 전의 석사논문·소논문 초고는 웹 도록 및 PDF 자료집에 수록하지 않습니다.</p>
          <p class="muted-note">정식 간행이 확정된 논문과 비평은 KCI 학술지 서지 규격에 맞추어 본 목록에 순차 편입됩니다.</p>
        </section>

        <aside class="band-col band-right" aria-label="소속 및 문의">
          <h2 class="section-heading">소속 · 연락처</h2>
          <p class="profile-bio-line">${escapeHtml(profile.affiliation || '')}</p>
          <ul class="profile-contact-list">
            <li><a href="mailto:${escapeHtml(profile.email || 'ssonss81@naver.com')}">${escapeHtml(profile.email || 'ssonss81@naver.com')}</a></li>
          </ul>
          <a class="inline-link" href="#/contents">창작·비평 목차 보기 →</a>
        </aside>
      </div>
    `;
  }

  function renderPlates() {
    const allPlates = [...(state.data.plates || [])].sort((a, b) => (a.figNumber || 0) - (b.figNumber || 0));
    const printsCount = allPlates.filter((p) => p.category === 'print').length;
    const coversCount = allPlates.filter((p) => p.category === 'cover').length;

    const filtered = state.platesFilter === 'all'
      ? allPlates
      : allPlates.filter((p) => p.category === state.platesFilter);

    const cardsHtml = filtered.map((plate) => `
      <figure class="plate-card">
        <button type="button" class="plate-card-btn" data-action="open-lightbox" data-plate-id="${escapeHtml(plate.id)}" aria-label="Fig. ${escapeHtml(plate.figNumber)} 확대 보기">
          <img src="${escapeHtml(plate.src)}" width="${escapeHtml(plate.width || '')}" height="${escapeHtml(plate.height || '')}" alt="${escapeHtml(plate.title || plate.caption)}" decoding="async">
        </button>
        <div class="plate-card-fig">Fig. ${escapeHtml(plate.figNumber)}</div>
        <figcaption class="plate-card-caption">${escapeHtml(plate.caption)}</figcaption>
      </figure>
    `).join('');

    $app.innerHTML = `
      <div class="plates-shell">
        <div class="plates-header">
          <h2 class="contents-title">도판 아카이브 (${filtered.length})</h2>
          <div class="contents-filter-bar" role="group" aria-label="도판 유형 필터">
            <button type="button" class="filter-btn${state.platesFilter === 'all' ? ' is-active' : ''}" data-action="filter-plates" data-filter="all">전체 (${allPlates.length})</button>
            <button type="button" class="filter-btn${state.platesFilter === 'print' ? ' is-active' : ''}" data-action="filter-plates" data-filter="print">인쇄 지면·도면 (${printsCount})</button>
            <button type="button" class="filter-btn${state.platesFilter === 'cover' ? ' is-active' : ''}" data-action="filter-plates" data-filter="cover">표지·공모전 (${coversCount})</button>
          </div>
        </div>
        <div class="plates-grid">${cardsHtml}</div>
      </div>
    `;
  }

  function buildKwicResults(rawQuery) {
    const query = String(rawQuery || '').trim();
    const entries = state.data?.entries || [];
    if (!query) {
      return entries.slice(0, 18).map((entry) => {
        const plain = stripFootnoteTokens(entry.body).replace(/\s+/g, ' ').trim();
        const snippet = plain.length > 120 ? `${plain.slice(0, 120)}…` : plain;
        return {
          entry,
          htmlExcerpt: escapeHtml(snippet)
        };
      });
    }

    const qLower = query.toLowerCase();
    const matches = [];

    for (const entry of entries) {
      const plainBody = stripFootnoteTokens(entry.body).replace(/\r\n/g, '\n');
      const flatBody = plainBody.replace(/\s+/g, ' ').trim();
      const titleHit = (entry.title || '').toLowerCase().includes(qLower);
      const venueHit = (entry.venue || '').toLowerCase().includes(qLower);
      const speakerHit = (entry.authorOrSpeaker || '').toLowerCase().includes(qLower);
      const bodyIdx = flatBody.toLowerCase().indexOf(qLower);

      const indexedEntryHit = ['venuesAndAwards', 'titles', 'keywords'].some((k) =>
        (state.data?.index?.[k] || []).some((t) =>
          t.term.toLowerCase().includes(qLower) && (t.entryIds || []).includes(entry.id)
        )
      );

      if (!titleHit && !venueHit && !speakerHit && bodyIdx === -1 && !indexedEntryHit) continue;

      let htmlExcerpt = '';
      if (bodyIdx !== -1) {
        const start = Math.max(0, bodyIdx - 38);
        const end = Math.min(flatBody.length, bodyIdx + query.length + 72);
        const before = flatBody.slice(start, bodyIdx);
        const matched = flatBody.slice(bodyIdx, bodyIdx + query.length);
        const after = flatBody.slice(bodyIdx + query.length, end);
        htmlExcerpt = `${start > 0 ? '…' : ''}${escapeHtml(before)}<mark>${escapeHtml(matched)}</mark>${escapeHtml(after)}${end < flatBody.length ? '…' : ''}`;
      } else {
        const preview = flatBody.length > 110 ? `${flatBody.slice(0, 110)}…` : flatBody;
        htmlExcerpt = escapeHtml(preview);
      }

      matches.push({ entry, htmlExcerpt });
    }

    return matches;
  }

  function updateKwicPanel() {
    const $panel = document.getElementById('kwic-results-panel');
    const $status = document.getElementById('kwic-status');
    if (!$panel || !$status) return;

    const query = state.index.query;
    const results = buildKwicResults(query);

    if (!query.trim()) {
      $status.textContent = `전체 수록 원고 ${state.data?.entries?.length || 0}건 중 ${results.length}건 미리보기 (검색어 입력 또는 좌측 색인 선택)`;
    } else {
      $status.textContent = `"${query.trim()}" 일치 문맥 ${results.length}건`;
    }

    if (results.length === 0) {
      $panel.innerHTML = '<li class="kwic-item"><p class="muted-note">일치하는 작품 또는 본문 문맥이 없습니다.</p></li>';
      return;
    }

    $panel.innerHTML = results.map(({ entry, htmlExcerpt }) => `
      <li class="kwic-item">
        <a class="kwic-item-link" href="#/contents/${encodeURIComponent(entry.id)}">
          <div class="kwic-item-title">${escapeHtml(entry.title)}</div>
          <div class="kwic-item-meta">${escapeHtml(KIND_LABEL[entry.kind] || entry.kind)} · ${escapeHtml(entry.venue)} · ${escapeHtml(entry.year)}</div>
          <p class="kwic-item-excerpt">${htmlExcerpt}</p>
        </a>
      </li>
    `).join('');
  }

  function renderIndex() {
    const indexData = state.data.index || {};

    const renderSubcol = (title, rawItems) => {
      const buckets = groupTermsByGanada(rawItems);
      const groupsHtml = buckets.map((bucket) => `
        <div class="index-alpha-group">
          <div class="index-alpha-label">${escapeHtml(bucket.label)}</div>
          ${bucket.items.map((item) => `
            <button type="button" class="index-term-btn${state.index.activeTerm === item.term ? ' is-active' : ''}" data-action="select-index-term" data-term="${escapeHtml(item.term)}">${escapeHtml(item.term)}</button>
          `).join('')}
        </div>
      `).join('');

      return `
        <section aria-label="${escapeHtml(title)}">
          <h3 class="index-subcol-title">${escapeHtml(title)}</h3>
          ${groupsHtml || '<p class="muted-note">항목 없음</p>'}
        </section>
      `;
    };

    $app.innerHTML = `
      <div class="index-layout">
        <section class="index-left" aria-label="가나다순 색인 및 검색">
          <div class="index-search-box">
            <label for="index-search-input" class="sr-only">도록 통합 검색</label>
            <input id="index-search-input" class="index-search-input" type="search" value="${escapeHtml(state.index.query)}" placeholder="작품명, 시어, 지면, 문학상 검색 (단축키 /)" autocomplete="off">
            <button type="button" class="index-clear-btn" data-action="clear-index-search">ESC 지우기</button>
          </div>
          <div class="index-subcols">
            ${renderSubcol('지면·문학상', indexData.venuesAndAwards)}
            ${renderSubcol('작품명', indexData.titles)}
            ${renderSubcol('인물·시어·키워드', indexData.keywords)}
          </div>
        </section>

        <section class="index-right" aria-label="본문 문맥 발췌 결과">
          <h2 class="section-heading">문맥 색인 (KWIC)</h2>
          <p class="kwic-status" id="kwic-status"></p>
          <ul class="kwic-list" id="kwic-results-panel"></ul>
        </section>
      </div>
    `;

    const $input = document.getElementById('index-search-input');
    if ($input) {
      $input.addEventListener('input', (e) => {
        state.index.query = e.target.value;
        state.index.activeTerm = '';
        updateKwicPanel();
      });
    }
    updateKwicPanel();
  }

  /* =====================================================================
     LIGHTBOX
     ===================================================================== */

  function openLightbox(plateId) {
    const allPlates = [...(state.data?.plates || [])].sort((a, b) => (a.figNumber || 0) - (b.figNumber || 0));
    const idx = allPlates.findIndex((p) => p.id === plateId);
    if (idx === -1) return;

    state.lightbox.open = true;
    state.lightbox.items = allPlates;
    state.lightbox.index = idx;
    state.lightbox.lastFocus = document.activeElement;
    renderLightboxFrame();
    $lightbox.hidden = false;
    const closeBtn = $lightbox.querySelector('[data-action="lightbox-close"]');
    if (closeBtn) closeBtn.focus();
  }

  function renderLightboxFrame() {
    const { items, index } = state.lightbox;
    const plate = items[index];
    if (!plate) return;

    let img = document.getElementById('lightbox-img');
    if (!img && $lightboxFigure) {
      img = document.createElement('img');
      img.id = 'lightbox-img';
      $lightboxFigure.insertBefore(img, $lightboxCaption);
    }
    if (img) {
      img.src = plate.src;
      img.alt = plate.title || plate.caption || '';
    }
    $lightboxCaption.textContent = plate.caption || '';
    $lightboxCounter.textContent = `Fig. ${plate.figNumber || index + 1} (${index + 1} / ${items.length})`;

    const targetEntryId = plate.entryIds && plate.entryIds[0];
    if (targetEntryId) {
      $lightboxEntryLink.href = `#/contents/${encodeURIComponent(targetEntryId)}`;
      $lightboxEntryLink.textContent = '수록 작품 보기 →';
      $lightboxEntryLink.hidden = false;
    } else if (plate.chronologyId) {
      $lightboxEntryLink.href = `#/chronology/${encodeURIComponent(plate.chronologyId)}`;
      $lightboxEntryLink.textContent = '연보 서지 보기 →';
      $lightboxEntryLink.hidden = false;
    } else {
      $lightboxEntryLink.hidden = true;
    }
  }

  function stepLightbox(delta) {
    if (!state.lightbox.open || state.lightbox.items.length === 0) return;
    const len = state.lightbox.items.length;
    state.lightbox.index = (state.lightbox.index + delta + len) % len;
    renderLightboxFrame();
  }

  function closeLightbox() {
    if (!state.lightbox.open) return;
    state.lightbox.open = false;
    $lightbox.hidden = true;
    const img = document.getElementById('lightbox-img');
    if (img) img.remove();
    if (state.lightbox.lastFocus && typeof state.lightbox.lastFocus.focus === 'function') {
      state.lightbox.lastFocus.focus();
    }
  }

  /* =====================================================================
     ROUTER & EVENT WIRING
     ===================================================================== */

  function renderCurrentRoute() {
    clearCoverInterval();
    const route = parseHash();
    state.route = route;
    updateHeaderActive(route.name);
    updateDocumentTitle(route);

    if (state.error) {
      $app.innerHTML = `
        <div class="tri-grid">
          <section class="band-col band-left">
            <h2 class="section-heading">데이터를 불러올 수 없습니다</h2>
            <p class="muted-note">${escapeHtml(state.error)}</p>
          </section>
          <section class="band-col band-center"></section>
          <section class="band-col band-right"></section>
        </div>
      `;
      return;
    }

    if (!state.data) {
      return;
    }

    if (route.name === 'cover') renderCover();
    else if (route.name === 'about') renderAbout();
    else if (route.name === 'contents') renderContents();
    else if (route.name === 'reading') renderReadingView(route.param);
    else if (route.name === 'chronology') renderChronologyDetail(route.param);
    else if (route.name === 'research') renderResearch();
    else if (route.name === 'plates') renderPlates();
    else if (route.name === 'index') renderIndex();

    window.scrollTo(0, 0);
    measureNavHeight();
  }

  function syncReaderMobileTabDom(tab) {
    const validTab = tab === 'notes' || tab === 'plates' ? tab : 'body';
    state.reader.mobileTab = validTab;
    const tabs = $app.querySelectorAll('.reader-mobile-tab');
    const panels = $app.querySelectorAll('.reader-col[data-panel]');
    if (tabs.length === 0 || panels.length === 0) {
      renderReadingView(state.route.param);
      return;
    }
    tabs.forEach((btn) => {
      const isSelected = (btn.getAttribute('data-tab') || 'body') === validTab;
      btn.setAttribute('aria-selected', String(isSelected));
    });
    panels.forEach((panel) => {
      const isHidden = panel.getAttribute('data-panel') !== validTab;
      panel.classList.toggle('is-mobile-hidden', isHidden);
    });
  }

  function highlightFootnote(fnId) {
    if (!fnId) return;
    if (window.innerWidth <= 980 && state.reader.mobileTab !== 'notes') {
      syncReaderMobileTabDom('notes');
    }
    const center = $app.querySelector('.reader-col-center');
    const target = document.getElementById(fnId);
    if (!target) return;

    $app.querySelectorAll('.footnote-item.is-highlighted').forEach((el) => el.classList.remove('is-highlighted'));
    $app.querySelectorAll('.fn-ref.is-active').forEach((el) => el.classList.remove('is-active'));

    target.classList.add('is-highlighted');
    $app.querySelectorAll(`.fn-ref[data-fn="${CSS.escape(fnId)}"]`).forEach((btn) => btn.classList.add('is-active'));

    if (center && window.innerWidth > 980) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  document.addEventListener('click', async (event) => {
    const fnBtn = event.target.closest('.fn-ref');
    if (fnBtn) {
      const fnId = fnBtn.getAttribute('data-fn');
      if (fnId) highlightFootnote(fnId);
      return;
    }

    const backBtn = event.target.closest('[data-back-fn]');
    if (backBtn) {
      const fnId = backBtn.getAttribute('data-back-fn');
      if (window.innerWidth <= 980 && state.reader.mobileTab !== 'body') {
        syncReaderMobileTabDom('body');
      }
      const trigger = fnId ? $app.querySelector(`.fn-ref[data-fn="${CSS.escape(fnId)}"]`) : null;
      if (trigger) {
        trigger.scrollIntoView({ behavior: 'smooth', block: 'center' });
        trigger.focus();
      }
      return;
    }

    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.getAttribute('data-action');

    if (action === 'copy-bio100' || action === 'copy-bio300') {
      const text = action === 'copy-bio100' ? state.data?.profile?.bio100 : state.data?.profile?.bio300;
      const ok = await copyToClipboard(text);
      const $fb = document.getElementById('bio-copy-feedback');
      const label = action === 'copy-bio100' ? '100자 약력 복사됨' : '300자 약력 복사됨';
      if ($fb) $fb.textContent = ok ? label : '클립보드 복사 권한이 필요합니다.';
      announce(label);
      return;
    }

    if (action === 'copy-cite') {
      const entry = findEntry(state.route.param);
      const cite = entry?.citation?.kciFormat || document.getElementById('cite-text')?.textContent || '';
      const ok = await copyToClipboard(cite);
      const $fb = document.getElementById('cite-copy-feedback');
      if ($fb) $fb.textContent = ok ? '각주 복사됨 (KCI 규격)' : '클립보드 복사 권한이 필요합니다.';
      announce('각주 복사됨');
      return;
    }

    if (action === 'filter-contents') {
      state.contentsFilter = actionEl.getAttribute('data-filter') || 'all';
      renderContents();
      return;
    }

    if (action === 'filter-plates') {
      state.platesFilter = actionEl.getAttribute('data-filter') || 'all';
      renderPlates();
      return;
    }

    if (action === 'toggle-font') {
      state.reader.font = state.reader.font === 'serif' ? 'sans' : 'serif';
      const bodyEl = document.getElementById('reader-body');
      if (bodyEl) {
        bodyEl.classList.toggle('is-sans', state.reader.font === 'sans');
        actionEl.setAttribute('aria-pressed', String(state.reader.font === 'sans'));
        actionEl.textContent = state.reader.font === 'serif' ? '명조 / 고딕' : '고딕 / 명조';
        announce(state.reader.font === 'sans' ? '고딕체로 전환됨' : '명조체로 전환됨');
      } else {
        renderReadingView(state.route.param);
      }
      return;
    }

    if (action === 'toggle-direction') {
      state.reader.direction = state.reader.direction === 'horizontal' ? 'vertical' : 'horizontal';
      const bodyEl = document.getElementById('reader-body');
      if (bodyEl) {
        bodyEl.classList.toggle('is-vertical', state.reader.direction === 'vertical');
        actionEl.setAttribute('aria-pressed', String(state.reader.direction === 'vertical'));
        actionEl.textContent = state.reader.direction === 'vertical' ? '세로쓰기' : '가로쓰기 / 세로쓰기';
        announce(state.reader.direction === 'vertical' ? '세로쓰기로 전환됨' : '가로쓰기로 전환됨');
      } else {
        renderReadingView(state.route.param);
      }
      return;
    }

    if (action === 'toggle-linelock') {
      state.reader.linelock = !state.reader.linelock;
      const bodyEl = document.getElementById('reader-body');
      if (bodyEl) {
        bodyEl.classList.toggle('is-linelock', state.reader.linelock);
        actionEl.setAttribute('aria-pressed', String(state.reader.linelock));
        announce(state.reader.linelock ? '행갈이 고정 켜짐' : '행갈이 고정 꺼짐');
      } else {
        renderReadingView(state.route.param);
      }
      return;
    }

    if (action === 'mobile-tab') {
      const nextTab = actionEl.getAttribute('data-tab') || 'body';
      syncReaderMobileTabDom(nextTab);
      return;
    }

    if (action === 'open-lightbox') {
      const plateId = actionEl.getAttribute('data-plate-id');
      if (plateId) openLightbox(plateId);
      return;
    }

    if (action === 'lightbox-close') {
      closeLightbox();
      return;
    }

    if (action === 'lightbox-prev') {
      stepLightbox(-1);
      return;
    }

    if (action === 'lightbox-next') {
      stepLightbox(1);
      return;
    }

    if (action === 'select-index-term') {
      const term = actionEl.getAttribute('data-term') || '';
      state.index.activeTerm = term;
      state.index.query = term;
      const $input = document.getElementById('index-search-input');
      if ($input) $input.value = term;
      $app.querySelectorAll('.index-term-btn').forEach((btn) => {
        btn.classList.toggle('is-active', btn.getAttribute('data-term') === term);
      });
      updateKwicPanel();
      return;
    }

    if (action === 'clear-index-search') {
      state.index.query = '';
      state.index.activeTerm = '';
      const $input = document.getElementById('index-search-input');
      if ($input) {
        $input.value = '';
        $input.focus();
      }
      $app.querySelectorAll('.index-term-btn.is-active').forEach((btn) => btn.classList.remove('is-active'));
      updateKwicPanel();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (state.lightbox.open) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeLightbox();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepLightbox(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepLightbox(1);
      }
      return;
    }

    const activeTag = document.activeElement?.tagName;
    const isTyping = activeTag === 'INPUT' || activeTag === 'TEXTAREA';

    if (event.key === '/' && !isTyping) {
      event.preventDefault();
      if (state.route.name !== 'index') {
        window.location.hash = '#/index';
        window.setTimeout(() => {
          const $input = document.getElementById('index-search-input');
          if ($input) $input.focus();
        }, 20);
      } else {
        const $input = document.getElementById('index-search-input');
        if ($input) $input.focus();
      }
      return;
    }

    if (event.key === 'Escape' && state.route.name === 'index') {
      const $input = document.getElementById('index-search-input');
      if (state.index.query || document.activeElement === $input) {
        state.index.query = '';
        state.index.activeTerm = '';
        if ($input) $input.value = '';
        $app.querySelectorAll('.index-term-btn.is-active').forEach((btn) => btn.classList.remove('is-active'));
        updateKwicPanel();
      }
    }
  });

  window.addEventListener('hashchange', renderCurrentRoute);
  window.addEventListener('resize', measureNavHeight);

  async function init() {
    measureNavHeight();
    if ($header && typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(measureNavHeight);
      ro.observe($header);
    }

    try {
      const res = await fetch('data/catalogue.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();
    } catch (err) {
      state.error = `수록 데이터(data/catalogue.json)를 불러오지 못했습니다: ${err.message}`;
    }

    renderCurrentRoute();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
