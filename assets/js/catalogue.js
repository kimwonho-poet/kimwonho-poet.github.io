(() => {
  'use strict';

  const CHRONOLOGY_GROUPS = ['발표 예정', '발표', '수상', '기타'];

  const KIND_LABEL = {
    review: '심사평',
    speech: '수상소감',
    interview: '인터뷰'
  };

  const FOOTNOTE_KIND_LABEL = {
    biblio: '서지',
    review: '심사평',
    speech: '수상소감',
    editorial: '편집 주기'
  };

  const COVER_ASSETS = [
    'assets/home-motion/landscape-black.webp',
    'assets/home-motion/sprites-black.webp'
  ];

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
    coverCleanup: null
  };

  let coverAssetsPromise = null;

  const $app = document.getElementById('app');
  const $header = document.getElementById('site-header');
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
    // Removed legacy routes (#/research, #/plates, #/index) gracefully fall back to 소개·연보
    if (path === '/research' || path === '/plates' || path === '/index') {
      return { name: 'about', param: null };
    }
    return { name: 'cover', param: null };
  }

  function updateHeaderActive(routeName) {
    const activeTop = routeName === 'reading'
      ? 'contents'
      : routeName === 'chronology'
        ? 'about'
        : routeName;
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

  function cleanupCoverMotion() {
    if (typeof state.coverCleanup === 'function') {
      state.coverCleanup();
      state.coverCleanup = null;
    }
  }

  function loadCoverAssets() {
    if (!coverAssetsPromise) {
      coverAssetsPromise = Promise.all(
        COVER_ASSETS.map(async (src) => {
          const img = new Image();
          img.src = src;
          if (typeof img.decode === 'function') {
            await img.decode();
          } else {
            await new Promise((resolve, reject) => {
              img.onload = resolve;
              img.onerror = reject;
            });
          }
          return img;
        })
      ).catch((err) => {
        coverAssetsPromise = null;
        throw err;
      });
    }
    return coverAssetsPromise;
  }

  function updateDocumentTitle(route) {
    const base = state.data?.site?.title || '김원호 — KIM WONHO';
    if (route.name === 'cover') document.title = base;
    else if (route.name === 'about') document.title = `소개·연보 — ${base}`;
    else if (route.name === 'contents') document.title = `심사평·소감·인터뷰 — ${base}`;
    else if (route.name === 'reading') {
      const entry = findEntry(route.param);
      document.title = entry ? `「${entry.title}」 — ${base}` : `심사평·소감·인터뷰 — ${base}`;
    } else if (route.name === 'chronology') {
      const item = findChronology(route.param);
      document.title = item ? `${item.title} — ${base}` : `서지 상세 — ${base}`;
    }
  }

  /* =====================================================================
     ROUTE RENDERERS
     ===================================================================== */

  function mountCoverMotion(shell) {
    cleanupCoverMotion();
    if (!shell) return;
    const scene = shell.querySelector('#cover-scene');
    const button = shell.querySelector('.scene-toggle');
    if (!scene || !button) return;

    const abort = new AbortController();
    const opts = { signal: abort.signal };
    let active = true;
    let visible = true;
    let ready = false;
    let userPaused = false;

    shell.classList.add('motion-requested');

    function sync() {
      shell.classList.toggle('is-paused', userPaused);
      shell.classList.toggle('is-playing', ready && !userPaused && visible && !document.hidden);
      const label = userPaused ? '애니메이션 재생' : '애니메이션 일시 정지';
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', String(userPaused));
      button.title = label;
    }

    button.addEventListener('click', () => {
      userPaused = !userPaused;
      sync();
      announce(userPaused ? '표지 애니메이션 일시 정지됨' : '표지 애니메이션 재생 중');
    }, opts);

    document.addEventListener('visibilitychange', sync, opts);

    let observer = null;
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver((entries) => {
        if (entries[0]) {
          visible = entries[0].isIntersecting;
          sync();
        }
      }, { threshold: 0 });
      observer.observe(scene);
    }

    sync();

    loadCoverAssets().then(() => {
      if (!active) return;
      ready = true;
      shell.classList.add('scene-ready');
      button.hidden = false;
      sync();
    }).catch(() => {
      if (!active) return;
      // Still reveal sprites so scene remains interactive if decode() rejected in older browsers
      ready = true;
      shell.classList.add('scene-ready');
      button.hidden = false;
      sync();
    });

    state.coverCleanup = () => {
      active = false;
      abort.abort();
      if (observer) observer.disconnect();
    };
  }

  function renderCover() {
    const site = state.data?.site || {};
    const author = site.author || '김원호';
    const hanja = site.authorHanja || '金元晧';
    const roles = site.rolesLine || '시 · 산문';
    const authorEn = (site.authorEn || 'KIM WONHO').toUpperCase();

    const actors = [
      { cls: 'actor actor-about person', href: '#/about', tip: '소개·연보', lv: author, aria: '소개·연보로 이동' },
      { cls: 'actor actor-r1 rabbit', href: '#/contents', tip: '심사평·소감·인터뷰', aria: '심사평·소감·인터뷰로 이동' },
      { cls: 'actor actor-r2 rabbit', href: '#/about', tip: '소개·연보', aria: '연보로 이동' },
      { cls: 'actor actor-r3 rabbit', href: '#/contents', tip: '심사평', aria: '심사평 목록으로 이동' },
      { cls: 'actor actor-r4 rabbit', href: '#/contents', tip: '수상소감', aria: '수상소감 목록으로 이동' },
      { cls: 'actor actor-r5 rabbit', href: '#/contents', tip: '인터뷰', aria: '인터뷰 목록으로 이동' }
    ];

    const actorsHtml = actors.map((a) => `
      <a class="${a.cls}" href="${a.href}" aria-label="${escapeHtml(a.aria)}">
        <span class="actor-shadow" aria-hidden="true"></span>
        <span class="actor-body" aria-hidden="true">
          <span class="actor-sprite"></span>
        </span>
        ${a.lv ? `<span class="lv">${escapeHtml(a.lv)}</span>` : ''}
        <span class="tip">${escapeHtml(a.tip)}</span>
      </a>
    `).join('');

    $app.innerHTML = `
      <section class="cover-scene-shell motion-requested" aria-label="표지">
        <div class="cover-hero" id="cover-scene">
          <div class="cover-field">
            <img class="cover-bg" src="assets/home-motion/landscape-black.webp" alt="검은 들판과 달리는 인물, 다섯 마리 토끼" width="1586" height="992">
            ${actorsHtml}
          </div>
        </div>

        <div class="cover-caption">
          <p class="cover-caption-name">${escapeHtml(author)} <span class="cover-sep">|</span> ${escapeHtml(hanja)}</p>
          <p class="cover-caption-sub">${escapeHtml(roles)} — ${escapeHtml(authorEn)}</p>
        </div>

        <button type="button" class="scene-toggle" hidden aria-label="애니메이션 일시 정지" title="애니메이션 일시 정지">
          <svg class="motion-pause" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <rect x="3" y="2.5" width="3.5" height="11"></rect>
            <rect x="9.5" y="2.5" width="3.5" height="11"></rect>
          </svg>
          <svg class="motion-play" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <polygon points="4,2.5 13.5,8 4,13.5"></polygon>
          </svg>
        </button>
      </section>
    `;

    const shell = $app.querySelector('.cover-scene-shell');
    mountCoverMotion(shell);
  }

  function renderAbout() {
    const data = state.data;
    const profile = data.profile || {};
    const chronology = data.chronology || [];

    const chronologyHtml = CHRONOLOGY_GROUPS.map((groupName) => {
      const items = chronology.filter((item) => item.group === groupName);
      if (items.length === 0) return '';
      const rows = items.map((item) => {
        const primaryRecordId = (item.recordIds && item.recordIds[0]) || null;
        const primaryHref = primaryRecordId
          ? `#/contents/${encodeURIComponent(primaryRecordId)}`
          : `#/chronology/${encodeURIComponent(item.id)}`;

        const badgeHtml = item.distinction
          ? `<span class="chronology-badge${item.isHonoraryMention ? ' is-honorary' : ''}">${escapeHtml(item.distinction)}</span>`
          : '';

        const sublinks = [];
        (item.recordIds || []).forEach((rid) => {
          const r = findEntry(rid);
          if (r) sublinks.push(`<a href="#/contents/${encodeURIComponent(rid)}">${escapeHtml(KIND_LABEL[r.kind] || '기록')}: ${escapeHtml(r.title)}</a>`);
        });
        sublinks.push(`<a href="#/chronology/${encodeURIComponent(item.id)}">서지 상세</a>`);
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
        <a class="inline-link" href="#/chronology/${encodeURIComponent(item.id)}">서지 상세 보기 →</a>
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

        <aside class="band-col band-right" aria-label="작가 정보 및 이력서 내려받기">
          <h2 class="section-heading">작가 정보 · 이력서</h2>
          <img class="profile-portrait" src="${escapeHtml(profile.photo || 'assets/profile-bw.webp')}" alt="김원호 흑백 초상">
          <p class="profile-name">${escapeHtml(data.site?.author || '김원호')} <span class="mono-tag">${escapeHtml(data.site?.authorHanja || '金元晧')}</span></p>
          <p class="profile-roles">${escapeHtml(data.site?.authorEn || 'Kim Wonho')} · ${escapeHtml(data.site?.rolesLine || '시 · 산문')}</p>
          <p class="profile-bio-line">${escapeHtml(profile.birthOrigin || '')}<br>${escapeHtml(profile.affiliation || '')}</p>
          <ul class="profile-contact-list">
            <li><a href="mailto:${escapeHtml(profile.email || 'ssonss81@naver.com')}">${escapeHtml(profile.email || 'ssonss81@naver.com')}</a></li>
            ${linksHtml}
          </ul>
          <div class="action-stack">
            <a class="action-btn" href="${escapeHtml(profile.pdfResume || 'assets/pdf/김원호_문학활동이력서_A4.pdf')}" download>A4 이력서 PDF (1쪽)</a>
          </div>
        </aside>
      </div>
    `;
  }

  function renderContents() {
    const entries = state.data.entries || [];

    const reviews = entries.filter((e) => e.kind === 'review');
    const speeches = entries.filter((e) => e.kind === 'speech');
    const interviews = entries.filter((e) => e.kind === 'interview');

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
    const isSingle = state.contentsFilter !== 'all';

    $app.innerHTML = `
      <div class="contents-shell">
        <div class="contents-header">
          <h2 class="contents-title">심사평·소감·인터뷰 (${entries.length})</h2>
          <div class="contents-filter-bar" role="group" aria-label="기록 분류 필터">
            <button type="button" class="filter-btn${state.contentsFilter === 'all' ? ' is-active' : ''}" data-action="filter-contents" data-filter="all">전체 (${entries.length})</button>
            <button type="button" class="filter-btn${state.contentsFilter === 'review' ? ' is-active' : ''}" data-action="filter-contents" data-filter="review">심사평 (${reviews.length})</button>
            <button type="button" class="filter-btn${state.contentsFilter === 'speech' ? ' is-active' : ''}" data-action="filter-contents" data-filter="speech">수상소감 (${speeches.length})</button>
            <button type="button" class="filter-btn${state.contentsFilter === 'interview' ? ' is-active' : ''}" data-action="filter-contents" data-filter="interview">인터뷰 (${interviews.length})</button>
          </div>
        </div>

        <div class="contents-columns${isSingle ? ' is-single' : ''}">
          ${showCol('review') ? `
            <section aria-label="심사평">
              <h3 class="contents-col-heading">심사평 (${reviews.length})</h3>
              <ul class="contents-list">${renderGroupList(reviews)}</ul>
            </section>
          ` : ''}
          ${showCol('speech') ? `
            <section aria-label="수상소감">
              <h3 class="contents-col-heading">수상소감 (${speeches.length})</h3>
              <ul class="contents-list">${renderGroupList(speeches)}</ul>
            </section>
          ` : ''}
          ${showCol('interview') ? `
            <section aria-label="인터뷰">
              <h3 class="contents-col-heading">인터뷰 (${interviews.length})</h3>
              <ul class="contents-list">${renderGroupList(interviews)}</ul>
            </section>
          ` : ''}
        </div>
      </div>
    `;
  }

  function renderReadingView(entryId) {
    const entry = findEntry(entryId);
    if (!entry) {
      $app.innerHTML = `
        <div class="tri-grid">
          <section class="band-col band-left">
            <h2 class="section-heading">기록을 찾을 수 없습니다</h2>
            <p class="muted-note">요청한 항목(${escapeHtml(entryId)})이 존재하지 않습니다.</p>
            <a class="inline-link" href="#/contents">심사평·소감·인터뷰로 돌아가기 →</a>
          </section>
          <section class="band-col band-center"></section>
          <section class="band-col band-right"></section>
        </div>
      `;
      return;
    }

    const chron = entry.chronologyId ? findChronology(entry.chronologyId) : null;

    const bodyClasses = [
      'reader-body',
      state.reader.font === 'sans' ? 'is-sans' : '',
      'is-prose',
      state.reader.direction === 'vertical' ? 'is-vertical' : '',
      state.reader.linelock ? 'is-linelock' : ''
    ].filter(Boolean).join(' ');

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

    const chronSourcesHtml = (chron?.sources || []).map((src) => (
      `<li><a class="inline-link" href="${escapeHtml(src.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(src.label || src.url)} ↗</a></li>`
    )).join('');

    const citeFormat = entry.citation?.kciFormat || `${entry.authorOrSpeaker || '김원호'}, 「${entry.title}」, 《${entry.venue}》, ${entry.year}.`;
    const tab = state.reader.mobileTab;

    $app.innerHTML = `
      <div class="reader-mobile-tabs" role="tablist" aria-label="모바일 읽기 패널 전환">
        <button type="button" role="tab" class="reader-mobile-tab" aria-selected="${tab === 'body'}" data-action="mobile-tab" data-tab="body">본문</button>
        <button type="button" role="tab" class="reader-mobile-tab" aria-selected="${tab === 'notes'}" data-action="mobile-tab" data-tab="notes">주기·연계</button>
        <button type="button" role="tab" class="reader-mobile-tab" aria-selected="${tab === 'meta'}" data-action="mobile-tab" data-tab="meta">출처·인용</button>
      </div>

      <div class="reader-layout">
        <article class="reader-col reader-col-left${tab !== 'body' ? ' is-mobile-hidden' : ''}" data-panel="body" aria-label="기록 본문">
          <div class="reader-toolbar">
            <a class="reader-back-link" href="#/contents">← 심사평·소감·인터뷰</a>
            <div class="reader-switches" role="group" aria-label="본문 조판 설정">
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
        </article>

        <aside class="reader-col reader-col-center${tab !== 'notes' ? ' is-mobile-hidden' : ''}" data-panel="notes" aria-label="각주 및 연계 기록">
          <h2 class="section-heading">각주 · 서지 주기</h2>
          ${footnotesHtml}
          ${relatedEntries.length > 0 ? `<h3 class="subsection-heading">연계 기록 (${relatedEntries.length})</h3>${relatedHtml}` : ''}
          ${chron?.editorialNote ? `
            <h3 class="subsection-heading">편집 주기</h3>
            <p class="muted-note">${escapeHtml(chron.editorialNote)}</p>
          ` : ''}
        </aside>

        <aside class="reader-col reader-col-right${tab !== 'meta' ? ' is-mobile-hidden' : ''}" data-panel="meta" aria-label="출처 및 학술 인용">
          <h2 class="section-heading">수록 지면 · 출처</h2>
          ${chron ? `
            <p class="profile-name">${escapeHtml(chron.title)}</p>
            <p class="profile-roles">${escapeHtml(chron.group)} · ${escapeHtml(chron.year)}${chron.distinction ? ` · ${escapeHtml(chron.distinction)}` : ''}</p>
            ${chron.worksSummary ? `<p class="profile-bio-line">${escapeHtml(chron.worksSummary)}</p>` : ''}
            <p class="muted-note"><a class="inline-link" href="#/chronology/${encodeURIComponent(chron.id)}">연보 서지 상세 보기 →</a></p>
          ` : ''}
          ${chronSourcesHtml ? `<h3 class="subsection-heading">공식 확인 출처</h3><ul class="profile-contact-list">${chronSourcesHtml}</ul>` : ''}
          <div class="colophon-box">
            <h3 class="subsection-heading">학술 인용 규격</h3>
            <p class="colophon-citation" id="cite-text">${escapeHtml(citeFormat)}</p>
            ${entry.citation?.sourceUrl ? `<p class="muted-note"><a class="inline-link" href="${escapeHtml(entry.citation.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(entry.citation.sourceLabel || '확인 출처')} ↗</a></p>` : ''}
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

    const recordLinks = (item.recordIds || []).map((rid) => {
      const r = findEntry(rid);
      return r ? `<li><a class="inline-link" href="#/contents/${encodeURIComponent(rid)}">${escapeHtml(KIND_LABEL[r.kind] || r.kind)}: ${escapeHtml(r.title)} →</a></li>` : '';
    }).join('');

    const sourcesHtml = (item.sources || []).map((src) => (
      `<li><a class="inline-link" href="${escapeHtml(src.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(src.label || src.url)} ↗</a></li>`
    )).join('');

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
          ${recordLinks ? `
            <h3 class="subsection-heading">연계 심사평 · 소감 · 인터뷰</h3>
            <ul class="profile-contact-list">${recordLinks}</ul>
          ` : '<p class="muted-note" style="margin-top:18px">본 항목은 연보·서지 정보 항목입니다.</p>'}
        </section>

        <aside class="reader-col reader-col-center">
          <h2 class="section-heading">서지 및 편집 주기</h2>
          ${item.editorialNote ? `<p class="profile-bio-line">${escapeHtml(item.editorialNote)}</p>` : '<p class="muted-note">특이 편집 주기 없음</p>'}
        </aside>

        <aside class="reader-col reader-col-right">
          <h2 class="section-heading">공식 출처 · 외부 링크</h2>
          ${sourcesHtml ? `<ul class="profile-contact-list">${sourcesHtml}</ul>` : (item.url ? `<p class="muted-note"><a class="inline-link" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">외부 출처 보기 ↗</a></p>` : '<p class="muted-note">등록된 외부 링크가 없습니다.</p>')}
        </aside>
      </div>
    `;
  }

  /* =====================================================================
     ROUTER & EVENT WIRING
     ===================================================================== */

  function renderCurrentRoute() {
    cleanupCoverMotion();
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

    window.scrollTo(0, 0);
    measureNavHeight();
  }

  function syncReaderMobileTabDom(tab) {
    const validTab = tab === 'notes' || tab === 'meta' ? tab : 'body';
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

    const initialRoute = parseHash();
    if (initialRoute.name === 'cover') {
      state.route = initialRoute;
      updateHeaderActive('cover');
      updateDocumentTitle(initialRoute);
      renderCover();
    }

    try {
      const res = await fetch('data/catalogue.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();
    } catch (err) {
      state.error = `수록 데이터(data/catalogue.json)를 불러오지 못했습니다: ${err.message}`;
    }

    if ($app) $app.dataset.hydrated = 'true';

    const currentRoute = parseHash();
    if (currentRoute.name !== 'cover' || !$app.querySelector('.actor.person') || state.error) {
      renderCurrentRoute();
    } else {
      updateDocumentTitle(currentRoute);
      measureNavHeight();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
