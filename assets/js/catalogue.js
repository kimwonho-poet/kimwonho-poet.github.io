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
      mobileTab: 'body',
      scroll: {}
    },
    contentsFilter: 'all',
    coverPaused: false,
    lastReference: null,
    listPosition: null,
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

  function readerText(entry) {
    if (!entry.questionLines?.length) return renderBodyTokens(entry.body);
    const questions = new Set(entry.questionLines);
    return entry.body.split('\n').map((line, i) => {
      const content = renderBodyTokens(line);
      return questions.has(i) ? `<span class="question-text">${content}</span>` : content;
    }).join('\n');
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
    if (path === '/contents' || path.startsWith('/contents?')) {
      const kind = new URLSearchParams(path.split('?')[1]).get('type');
      return { name: 'contents', param: Object.hasOwn(KIND_LABEL, kind) ? kind : 'all' };
    }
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
    // Preserve the cover's original autoplay; keep a manual pause across routes.
    let userPaused = state.coverPaused;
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
      state.coverPaused = userPaused;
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
      { cls: 'actor actor-about person', href: '#/about', tip: '소개·연보', aria: '소개·연보로 이동' },
      { cls: 'actor actor-r1 rabbit', href: '#/contents', tip: '심사평·소감·인터뷰', aria: '심사평·소감·인터뷰로 이동' },
      { cls: 'actor actor-r2 rabbit', href: '#/about', tip: '소개·연보', aria: '연보로 이동' },
      { cls: 'actor actor-r3 rabbit', href: '#/contents?type=review', tip: '심사평', aria: '심사평 목록으로 이동' },
      { cls: 'actor actor-r4 rabbit', href: '#/contents?type=speech', tip: '수상소감', aria: '수상소감 목록으로 이동' },
      { cls: 'actor actor-r5 rabbit', href: '#/contents?type=interview', tip: '인터뷰', aria: '인터뷰 목록으로 이동' }
    ];

    const actorsHtml = actors.map((a) => `
      <a class="${a.cls}" href="${a.href}" aria-label="${escapeHtml(a.aria)}">
        <span class="actor-shadow" aria-hidden="true"></span>
        <span class="actor-body" aria-hidden="true">
          <span class="actor-sprite"></span>
        </span>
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
          <h1 class="cover-caption-name">${escapeHtml(author)} <span class="author-hanja">${escapeHtml(hanja)}</span></h1>
          <p class="cover-caption-sub">${escapeHtml(roles)} <span class="author-en">${escapeHtml(authorEn)}</span></p>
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

  function versionLabel(entry) {
    return entry.versionLabel || { excerpt: '발췌', reprint: '재수록', general: '총평' }[entry.extent] || '';
  }

  function recordMeta(entry, parts) {
    return escapeHtml([...parts, versionLabel(entry)].filter(Boolean).join(' · '));
  }

  // The manuscript itself stays intact. Short previews skip archive shelf marks.
  function previewText(entry, maxLength) {
    const clean = stripFootnoteTokens(entry.body)
      .replace(/^\[출처 [^\n]+\]\s*/, '')
      .replace(/^<수상 소감>\s*(?:\[원문 특수문자 [^\]]+\]\s*)?/, '')
      .replace(/^심사위원[:：][^\n]+\s*/, '')
      .replace(/\s+/g, ' ').trim();
    return clean.length > maxLength ? clean.slice(0, maxLength) + '…' : clean;
  }

  // A table of contents proves where to look, but supplies no transcribed text.
  function referenceInfo(item) {
    const ref = item?.reference;
    if (!ref) return '';
    return `
      <section class="reference-info" aria-label="관련 글 서지">
        <h3 class="subsection-heading">${escapeHtml(ref.title)} · 서지</h3>
        <p class="muted-note">${escapeHtml(ref.byline)}<br>${escapeHtml(ref.location)}</p>
        <p class="muted-note">목차에서 수록 위치를 확인했습니다. 본문은 수록하지 않았습니다.</p>
        <div class="reference-links">
          <a class="inline-link" href="${escapeHtml(ref.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ref.sourceLabel)}&nbsp;↗</a>
          <a class="inline-link" href="${escapeHtml(ref.evidenceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ref.evidenceLabel)}&nbsp;↗</a>
        </div>
      </section>
    `;
  }

  function chronologyRow(item, previous) {
    // Group consecutive years only. Preserve the catalogue order, missing dates
    // and distinct competition / publication dates in the source metadata.
    const year = /^(\d{4})(?= |$)/.exec(item.year)?.[1];
    const repeat = year && previous?.year?.split(' ')[0] === year;
    const date = year ? item.year.slice(4).trim().replace(/\s*\(예정\)$/, '') : item.year;
    const name = year && item.title.includes('》 ' + year)
      ? item.title.replace(/》 \d{4}(?: (?:봄|여름|가을|겨울|\d+(?:-\d+)?월))?(?: 신작시 발표 \(예정\))?$/, '》')
      : item.title;
    const context = year ? date : item.year || '연도 미표기';
    const years = item.year.match(/\d{4}/g) || [];
    const dual = years.length > 1;
    const margin = dual ? years[0] : year || '—';
    const detail = '#/chronology/' + encodeURIComponent(item.id);
    const records = (item.recordIds || []).map(findEntry).filter(Boolean);
    const links = records.map((record) => {
      const sameKind = records.filter((r) => r.kind === record.kind).length > 1;
      const label = record.shortLabel || (sameKind ? record.title : KIND_LABEL[record.kind]);
      return `<a href="#/contents/${encodeURIComponent(record.id)}" aria-label="${escapeHtml(label)} · ${escapeHtml(record.title)}">${escapeHtml(label)}</a>`;
    }).join('');

    return `
      <li class="chronology-row${repeat ? ' same-year' : ''}" data-chronology-id="${escapeHtml(item.id)}">
        <span class="chronology-year" aria-hidden="true">${repeat ? '' : escapeHtml(margin)}</span>
        <div class="chronology-info">
          <a class="chronology-main-link" href="${detail}" title="${escapeHtml(item.title)}">
            ${year ? `<span class="sr-only">${year}년 </span>` : ''}
            <span class="chronology-title">${escapeHtml(name)}</span>${context ? ` <span class="chronology-date${dual ? ' long-date' : ''}">${escapeHtml(context)}</span>` : ''}
            ${item.distinction ? `<span class="chronology-badge">${escapeHtml(item.distinction)}</span>` : ''}
            ${item.worksSummary ? `<span class="chronology-works">${escapeHtml(item.worksSummary)}</span>` : ''}
          </a>
          ${links || item.reference ? `<div class="chronology-sublinks">${links}${item.reference ? `<a href="${detail}" aria-label="${escapeHtml(item.title)} 심사평 서지">심사평 서지</a>` : ''}</div>` : ''}
        </div>
        ${sourceLink(item)}
      </li>
    `;
  }

  function sourceLink(item) {
    if (!item.url) return '';
    const title = escapeHtml(item.title + ' · ' + (item.sources?.find((s) => s.url === item.url)?.label || '외부 출처'));
    return `<a class="external-source" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" aria-label="${title}" title="${title}">↗</a>`;
  }

  function renderAbout() {
    const { profile, chronology, entries, site } = state.data;

    const chronologyHtml = CHRONOLOGY_GROUPS.filter((g) => g !== '기타').map((group) => {
      const items = chronology.filter((item) => item.group === group);
      if (!items.length) return '';
      const label = group === '수상' ? '수상 · 심사위원 특별 언급' : group;
      return `
        <section class="chronology-group" aria-label="${label}">
          <h2 class="subsection-heading">${label}</h2>
          <ul class="chronology-list">${items.map((item, i) => chronologyRow(item, items[i - 1])).join('')}</ul>
        </section>
      `;
    }).join('');

    // The middle column is the single home of residencies and other activities.
    const residencies = chronology.filter((c) => c.group === '기타');
    const residencyHtml = residencies.map((item) => `
      <li class="center-item chronology-row" data-chronology-id="${escapeHtml(item.id)}">
        <a class="chronology-main-link" href="#/chronology/${encodeURIComponent(item.id)}">
          <span class="center-item-meta">${escapeHtml(item.year)}</span>
          <span class="center-item-title">${escapeHtml(item.title)}</span>
          <span class="sr-only">${escapeHtml(item.distinction)} · ${escapeHtml(item.worksSummary)}</span>
        </a>
        ${sourceLink(item)}
      </li>
    `).join('');

    const editorialHtml = chronology.filter((c) => c.editorialNote).map((item) => `
      <div class="center-item">
        <a class="center-item-title" href="#/chronology/${encodeURIComponent(item.id)}">${escapeHtml(item.title)}</a>
        <p class="chronology-note">${escapeHtml(item.editorialNote)}</p>
      </div>
    `).join('');

    const reviewsHtml = entries.filter((e) => e.kind === 'review').map((rev) => {
      const excerpt = previewText(rev, 130);
      return `
        <div class="center-item">
          <div class="center-item-meta">${recordMeta(rev, [rev.venue, rev.year])}</div>
          <a class="center-item-title" href="#/contents/${encodeURIComponent(rev.id)}">${escapeHtml(rev.title)}</a>
          ${rev.authorOrSpeaker ? `<div class="center-item-meta">${escapeHtml(rev.authorOrSpeaker)}</div>` : ''}
          <blockquote class="center-quote">${escapeHtml(excerpt)}</blockquote>
        </div>
      `;
    }).join('');

    const linksHtml = profile.links.map((link) => (
      `<li><a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.label)} <span aria-hidden="true">↗</span></a></li>`
    )).join('');

    $app.innerHTML = `
      <div class="tri-grid about-grid">
        <section class="band-col band-left" aria-label="연보">
          <h1 class="section-heading">연보</h1>
          ${chronologyHtml}
        </section>

        <section class="band-col band-center" aria-label="입주·증명·지원 및 관련 기록">
          <h2 class="section-heading">입주 · 증명 · 지원</h2>
          <ul class="chronology-list">${residencyHtml}</ul>
          <details class="editorial-notes">
            <summary class="subsection-heading">편집 및 서지 주기</summary>
            ${editorialHtml}
          </details>
          <h3 class="subsection-heading">심사평 발췌</h3>
          ${reviewsHtml}
        </section>

        <aside class="band-col band-right" aria-label="작가 소개">
          <div class="profile">
            <h2 class="section-heading profile-name">${escapeHtml(site.author)} <span class="author-hanja">${escapeHtml(site.authorHanja)}</span></h2>
            <img class="profile-portrait" src="${escapeHtml(profile.photo)}" alt="김원호 흑백 초상" width="240" height="240">
            <div class="profile-info">
              <p class="profile-roles">${escapeHtml(site.rolesLine)} <span class="author-en">${escapeHtml(site.authorEn.toUpperCase())}</span></p>
              <p class="profile-bio-line">${escapeHtml(profile.birthOrigin)}<br>${escapeHtml(profile.affiliation)}</p>
              <a class="profile-email" href="mailto:${escapeHtml(profile.email)}">${escapeHtml(profile.email)}</a>
              <ul class="profile-contact-list socials">${linksHtml}</ul>
              <div class="action-stack">
                <a class="action-btn" href="${escapeHtml(profile.pdfResume)}" download aria-label="이력서 PDF 내려받기, A4 1쪽">이력서 PDF ↓</a>
              </div>
            </div>
          </div>
        </aside>
      </div>
    `;
  }

  function renderContents() {
    const entries = state.data.entries || [];
    const filter = state.contentsFilter;
    const groups = Object.entries(KIND_LABEL).map(([key, label]) => ({
      key, label, items: entries.filter((entry) => entry.kind === key)
    }));
    const controls = [{ key: 'all', label: '전체', items: entries }, ...groups].map(({ key, label, items }) => `
      <button type="button" class="filter-btn" data-action="filter-contents" data-filter="${key}" aria-pressed="${filter === key}">${label}<span class="sr-only"> ${items.length}편</span></button>
    `).join('');

    const renderEntry = (entry) => {
      const meta = recordMeta(entry, [entry.venue, entry.year]);
      return `
        <li class="contents-entry">
          <a class="contents-entry-link" href="#/contents/${encodeURIComponent(entry.id)}">
            <span class="contents-entry-title">${escapeHtml(entry.title)}</span>
            <span class="contents-entry-meta">${meta}</span>
            ${entry.authorOrSpeaker ? `<span class="contents-entry-byline">${escapeHtml(entry.authorOrSpeaker)}</span>` : ''}
          </a>
        </li>
      `;
    };

    const references = state.data.chronology.filter((item) => item.reference).map((item) => `
      <p class="contents-ref"><a class="inline-link" href="#/chronology/${encodeURIComponent(item.id)}">${escapeHtml(item.title)} ${escapeHtml(item.reference.title)} · 서지&nbsp;→</a></p>
    `).join('');

    const sections = groups.filter(({ key }) => filter === 'all' || key === filter)
      .map(({ key, label, items }) => `
        <section aria-label="${label}">
          <h2 class="contents-col-heading">${label} <span>(${items.length})</span></h2>
          <ul class="contents-list">${items.map(renderEntry).join('')}</ul>
          ${key === 'review' ? references : ''}
        </section>
      `).join('');
    $app.innerHTML = `
      <div class="contents-shell">
        <div class="contents-header">
          <h1 class="contents-title sr-only">심사평·소감·인터뷰 (${entries.length})</h1>
          <div class="contents-filter-bar" role="group" aria-label="기록 분류">${controls}</div>
        </div>
        <div class="contents-columns${filter !== 'all' ? ' is-single' : ''}">${sections}</div>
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
    // Editorial notes without a token belong to the entry as a whole.
    // Keep their references outside the transcribed body.
    const noteRefs = footnotes.filter((fn) => !entry.body.includes(`{{fn:${fn.number}}}`))
      .map((fn) => renderBodyTokens(`{{fn:${fn.number}}}`)).join('');
    const footnotesHtml = footnotes.map((fn) => `
      <article class="footnote-item" tabindex="-1" id="fn-${escapeHtml(fn.number)}">
        <div class="footnote-head">
          <span class="footnote-meta">${escapeHtml(fn.marker || `[${fn.number}]`)} · ${escapeHtml(FOOTNOTE_KIND_LABEL[fn.kind] || fn.kind || '각주')}</span>
          <button type="button" class="footnote-back" data-back-fn="fn-${escapeHtml(fn.number)}">본문 ↩</button>
        </div>
        ${fn.title ? `<div class="footnote-title">${escapeHtml(fn.title)}</div>` : ''}
        <p class="footnote-text">${escapeHtml(fn.text)}</p>
      </article>
    `).join('');

    const relatedEntries = (entry.relatedEntryIds || []).map(findEntry).filter(Boolean);
    const relatedHtml = relatedEntries.map((rel) => {
      const excerpt = previewText(rel, 140);
      return `
        <div class="related-card">
          <div class="related-card-kind">${recordMeta(rel, [KIND_LABEL[rel.kind], rel.year])}</div>
          <a class="related-card-title" href="#/contents/${encodeURIComponent(rel.id)}">${escapeHtml(rel.title)}</a>
          ${rel.authorOrSpeaker ? `<div class="related-card-kind">${escapeHtml(rel.authorOrSpeaker)}</div>` : ''}
          <p class="related-card-excerpt">${escapeHtml(excerpt)}</p>
        </div>
      `;
    }).join('');

    const chronSourcesHtml = (chron?.sources || []).map((src) => (
      `<li><a class="inline-link" href="${escapeHtml(src.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(src.label || src.url)}&nbsp;↗</a></li>`
    )).join('');

    const citeFormat = entry.citation?.kciFormat || `${entry.authorOrSpeaker || '김원호'}, 「${entry.title}」, ${entry.venue}, ${entry.year}.`;
    const tab = state.reader.mobileTab;
    const listLink = state.contentsFilter === 'all' ? '#/contents' : '#/contents?type=' + state.contentsFilter;
    const subtitle = entry.subtitle?.replace(entry.venue + ' · ', '');
    const showSubtitle = subtitle && subtitle !== entry.year;
    const hasNotes = footnotes.length || relatedEntries.length || chron?.editorialNote || chron?.reference;

    $app.innerHTML = `
      <div class="reader-mobile-tabs" role="tablist" aria-label="모바일 읽기 패널 전환">
        <button type="button" role="tab" id="tab-body" aria-controls="panel-body" class="reader-mobile-tab" tabindex="${tab === 'body' ? 0 : -1}" aria-selected="${tab === 'body'}" data-action="mobile-tab" data-tab="body">본문</button>
        <button type="button" role="tab" id="tab-notes" aria-controls="panel-notes" class="reader-mobile-tab" tabindex="${tab === 'notes' ? 0 : -1}" aria-selected="${tab === 'notes'}" data-action="mobile-tab" data-tab="notes">주기·연계</button>
        <button type="button" role="tab" id="tab-meta" aria-controls="panel-meta" class="reader-mobile-tab" tabindex="${tab === 'meta' ? 0 : -1}" aria-selected="${tab === 'meta'}" data-action="mobile-tab" data-tab="meta">출처·인용</button>
      </div>

      <div class="reader-layout">
        <article class="reader-col reader-col-left${tab !== 'body' ? ' is-mobile-hidden' : ''}" data-panel="body" id="panel-body" aria-label="기록 본문">
          <div class="reader-toolbar">
            <a class="reader-back-link" href="${listLink}">← <span>심사평·소감·인터뷰</span></a>
            <div class="reader-switches" role="group" aria-label="본문 조판 설정">
              <button type="button" class="switch-btn" data-action="toggle-font" aria-pressed="${state.reader.font === 'sans'}">고딕</button>
              <button type="button" class="switch-btn" data-action="toggle-direction" aria-pressed="${state.reader.direction === 'vertical'}">세로쓰기</button>
              <button type="button" class="switch-btn" data-action="toggle-linelock" aria-pressed="${state.reader.linelock}">행갈이 고정</button>
            </div>
          </div>

          <div class="reader-work-header">
            <div class="reader-work-kicker">${recordMeta(entry, [KIND_LABEL[entry.kind], entry.venue, entry.year])}</div>
            <div class="reader-heading"><h1 class="reader-work-title">${escapeHtml(entry.title)}</h1>${noteRefs}</div>
            ${showSubtitle ? `<p class="reader-work-subtitle">${escapeHtml(subtitle)}</p>` : ''}
            ${entry.authorOrSpeaker ? `<p class="reader-work-subtitle">${escapeHtml(entry.authorOrSpeaker)}</p>` : ''}
          </div>

          <div class="${bodyClasses}" id="reader-body">${readerText(entry)}</div>
          ${entry.sourceNote ? `
            <footer class="source-context">
              <p>${escapeHtml(entry.sourceNote)}</p>
              ${entry.variant ? `
                <blockquote>“${escapeHtml(entry.variant.quote)}”</blockquote>
                <a class="inline-link" href="${escapeHtml(entry.variant.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(entry.variant.label)}&nbsp;↗</a>
              ` : ''}
              ${!entry.variant && entry.citation?.sourceUrl ? `<a class="inline-link" href="${escapeHtml(entry.citation.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(entry.citation.sourceLabel)}&nbsp;↗</a>` : ''}
            </footer>
          ` : ''}
        </article>

        <aside class="reader-col reader-col-center${tab !== 'notes' ? ' is-mobile-hidden' : ''}" data-panel="notes" id="panel-notes" aria-label="각주 및 연계 기록">
          ${footnotes.length ? `<h2 class="section-heading">각주 · 서지 주기</h2>${footnotesHtml}` : ''}
          ${!hasNotes ? '<p class="muted-note">이 글에 별도 주기나 연계 기록이 없습니다.</p>' : ''}
          ${relatedEntries.length > 0 ? `<h2 class="subsection-heading">연계 기록</h2>${relatedHtml}` : ''}
          ${referenceInfo(chron)}
          ${chron?.editorialNote ? `
            <h2 class="subsection-heading">편집 주기</h2>
            <p class="muted-note">${escapeHtml(chron.editorialNote)}</p>
          ` : ''}
        </aside>

        <aside class="reader-col reader-col-right${tab !== 'meta' ? ' is-mobile-hidden' : ''}" data-panel="meta" id="panel-meta" aria-label="출처 및 학술 인용">
          <h2 class="section-heading">수록 지면 · 출처</h2>
          ${chron ? `
            <p class="profile-name"><a href="#/chronology/${encodeURIComponent(chron.id)}">${escapeHtml(chron.title)}</a></p>
            <p class="profile-roles">${escapeHtml([chron.group === '수상' && chron.distinction ? '' : chron.group, chron.title.includes(chron.year) ? '' : chron.year, chron.distinction].filter(Boolean).join(' · '))}</p>
            ${chron.worksSummary ? `<p class="profile-bio-line">${escapeHtml(chron.worksSummary)}</p>` : ''}
          ` : ''}
          ${chronSourcesHtml ? `<h3 class="subsection-heading">확인 자료</h3><ul class="profile-contact-list">${chronSourcesHtml}</ul>` : ''}
          <div class="colophon-box">
            <h3 class="subsection-heading">학술 인용 규격</h3>
            <p class="colophon-citation" id="cite-text">${escapeHtml(citeFormat)}</p>
            ${entry.citation?.sourceUrl ? `<p class="muted-note"><a class="inline-link" href="${escapeHtml(entry.citation.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(entry.citation.sourceLabel || '확인 출처')}&nbsp;↗</a></p>` : `<p class="muted-note">${escapeHtml(entry.citation?.sourceLabel || '')}</p>`}
            <button type="button" class="cite-btn" data-action="copy-cite">각주 복사</button>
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
      if (!r) return '';
      const title = r.title.includes(KIND_LABEL[r.kind]) ? r.title : KIND_LABEL[r.kind] + ' · ' + r.title;
      return `<li><a class="inline-link" href="#/contents/${encodeURIComponent(rid)}">${recordMeta(r, [title])}&nbsp;→</a></li>`;
    }).join('');

    const sourcesHtml = (item.sources || []).map((src) => (
      `<li><a class="inline-link" href="${escapeHtml(src.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(src.label || src.url)}&nbsp;↗</a></li>`
    )).join('');

    $app.innerHTML = `
      <div class="reader-layout">
        <section class="reader-col reader-col-left">
          <div class="reader-toolbar">
            <a class="reader-back-link" href="#/about">← 소개·연보</a>
            <span class="mono-tag">${escapeHtml([item.isHonoraryMention ? '' : item.group, item.year || '연도 미표기'].filter(Boolean).join(' · '))}</span>
          </div>
          <h1 class="reader-work-title">${escapeHtml(item.title)}</h1>
          ${item.distinction ? `<p class="reader-work-subtitle"><span class="chronology-badge">${escapeHtml(item.distinction)}</span></p>` : ''}
          ${item.worksSummary ? `<p class="profile-bio-line work-summary">${escapeHtml(item.worksSummary)}</p>` : ''}
          ${recordLinks ? `
            <h2 class="subsection-heading">연계 기록</h2>
            <ul class="profile-contact-list">${recordLinks}</ul>
          ` : ''}
        </section>

        <aside class="reader-col reader-col-center" aria-label="서지 및 편집 주기">
          <h2 class="section-heading">서지 및 편집 주기</h2>
          ${item.editorialNote ? `<p class="profile-bio-line">${escapeHtml(item.editorialNote)}</p>` : '<p class="muted-note">별도 주기 없음</p>'}
          ${referenceInfo(item)}
        </aside>

        <aside class="reader-col reader-col-right" aria-label="출처 및 외부 링크">
          <h2 class="section-heading">출처 · 외부 링크</h2>
          ${sourcesHtml ? `<ul class="profile-contact-list">${sourcesHtml}</ul>` : (item.url ? `<p class="muted-note"><a class="inline-link" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">외부 출처 보기 ↗</a></p>` : (item.group === '발표 예정' ? '<p class="muted-note">발표 예정인 호입니다.</p>' : '<p class="muted-note">등록된 외부 링크가 없습니다.</p>'))}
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
    const fromDetail = ['reading', 'chronology'].includes(state.route.name);
    if (route.name === 'contents') state.contentsFilter = route.param;
    if (route.name === 'reading') {
      state.reader.mobileTab = 'body';
      state.reader.scroll = {};
      state.lastReference = null;
      if (!['contents', 'reading'].includes(state.route.name)) state.contentsFilter = 'all';
    }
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

    measureNavHeight();
    // Restore the selected row, including an expanded editorial note, on return.
    const saved = state.listPosition;
    if (fromDetail && saved?.hash === location.hash) {
      const list = $app.querySelector('.editorial-notes');
      if (list) list.open = saved.open;
      const link = $app.querySelectorAll('a')[saved.index];
      if (link && link.hash === saved.target) {
        link.focus({ preventScroll: true });
        window.scrollBy(0, link.getBoundingClientRect().top - saved.offset);
        return;
      }
    }
    window.scrollTo(0, 0);
  }

  function syncReaderMobileTabDom(tab) {
    const validTab = tab === 'notes' || tab === 'meta' ? tab : 'body';
    state.reader.scroll[state.reader.mobileTab] = window.scrollY;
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
      btn.tabIndex = isSelected ? 0 : -1;
    });
    panels.forEach((panel) => {
      const isHidden = panel.getAttribute('data-panel') !== validTab;
      panel.classList.toggle('is-mobile-hidden', isHidden);
    });
    window.scrollTo(0, state.reader.scroll[validTab] || 0);
  }

  function highlightFootnote(fnId) {
    if (!fnId) return;
    if (window.innerWidth <= 980 && state.reader.mobileTab !== 'notes') {
      syncReaderMobileTabDom('notes');
    }
    const target = document.getElementById(fnId);
    if (!target) return;

    $app.querySelectorAll('.footnote-item.is-highlighted').forEach((el) => el.classList.remove('is-highlighted'));
    $app.querySelectorAll('.fn-ref.is-active').forEach((el) => el.classList.remove('is-active'));

    target.classList.add('is-highlighted');
    $app.querySelectorAll(`.fn-ref[data-fn="${CSS.escape(fnId)}"]`).forEach((btn) => btn.classList.add('is-active'));

    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  }

  document.addEventListener('keydown', (event) => {
    const tab = event.target.closest('.reader-mobile-tab');
    if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...$app.querySelectorAll('.reader-mobile-tab')];
    let index = tabs.indexOf(tab) + (event.key === 'ArrowLeft' ? -1 : 1);
    if (event.key === 'Home') index = 0;
    if (event.key === 'End') index = tabs.length - 1;
    const next = tabs[(index + tabs.length) % tabs.length];
    event.preventDefault();
    next.focus();
    next.click();
  });

  document.addEventListener('click', async (event) => {
    const link = event.target.closest('a[href^="#/"]');
    if (link && $app.contains(link) && ['about', 'contents'].includes(state.route.name)) {
      state.listPosition = {
        hash: location.hash,
        target: link.hash,
        index: [...$app.querySelectorAll('a')].indexOf(link),
        offset: link.getBoundingClientRect().top,
        open: !!$app.querySelector('.editorial-notes')?.open
      };
    } else if (link?.closest('.site-nav')) {
      state.listPosition = null;
      if (link.hash === location.hash) window.scrollTo(0, 0);
    }

    const fnBtn = event.target.closest('.fn-ref');
    if (fnBtn) {
      const fnId = fnBtn.getAttribute('data-fn');
      state.lastReference = fnBtn;
      if (fnId) highlightFootnote(fnId);
      return;
    }

    const backBtn = event.target.closest('[data-back-fn]');
    if (backBtn) {
      const fnId = backBtn.getAttribute('data-back-fn');
      if (window.innerWidth <= 980 && state.reader.mobileTab !== 'body') {
        syncReaderMobileTabDom('body');
      }
      const trigger = state.lastReference?.dataset.fn === fnId
        ? state.lastReference
        : $app.querySelector(`.fn-ref[data-fn="${CSS.escape(fnId)}"]`);
      if (trigger) {
        trigger.focus({ preventScroll: true });
        trigger.scrollIntoView({ block: 'center' });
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
      return;
    }

    if (action === 'filter-contents') {
      state.contentsFilter = actionEl.getAttribute('data-filter') || 'all';
      const key = state.contentsFilter;
      const hash = key === 'all' ? '#/contents' : '#/contents?type=' + key;
      history.replaceState(null, '', hash);
      state.route.param = key;
      renderContents();
      $app.querySelector('.filter-btn[aria-pressed="true"]').focus({ preventScroll: true });
      announce(`${KIND_LABEL[key] || '전체'} ${$app.querySelectorAll('.contents-entry').length}편`);
      return;
    }

    if (action === 'toggle-font') {
      state.reader.font = state.reader.font === 'serif' ? 'sans' : 'serif';
      const bodyEl = document.getElementById('reader-body');
      if (bodyEl) {
        bodyEl.classList.toggle('is-sans', state.reader.font === 'sans');
        actionEl.setAttribute('aria-pressed', String(state.reader.font === 'sans'));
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
      if (nextTab !== state.reader.mobileTab) {
        syncReaderMobileTabDom(nextTab);
      }
    }
  });

  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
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
      const res = await fetch('data/catalogue.json?v=20261226-2');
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
