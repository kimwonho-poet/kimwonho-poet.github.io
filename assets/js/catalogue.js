(() => {
  'use strict';

  const CHRONOLOGY_GROUPS = ['발표 예정', '발표', '수상', '기타'];

  const COVER_ASSETS = [
    'assets/home-motion/landscape-black.webp',
    'assets/home-motion/sprites-black.webp'
  ];

  const state = {
    data: null,
    error: null,
    route: { name: 'cover', param: null },
    coverPaused: false,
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

  function findChronology(id) {
    return (state.data?.chronology || []).find((c) => c.id === id) || null;
  }

  function parseHash() {
    const raw = window.location.hash || '#/';
    const path = raw.replace(/^#/, '') || '/';
    if (path === '/' || path === '') return { name: 'cover', param: null };
    if (path === '/about' || path === '/about/publications' || path === '/about/awards') {
      return { name: 'about', param: path.split('/')[2] || null };
    }
    if (path === '/contents' || path.startsWith('/contents?') || path.startsWith('/contents/')) {
      history.replaceState(null, '', '#/about');
      return { name: 'about', param: null };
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
    const activeTop = routeName === 'chronology' ? 'about' : routeName;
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
    else if (route.name === 'chronology') {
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
      { cls: 'actor actor-r1 rabbit', href: '#/about', tip: '소개·연보', aria: '소개·연보로 이동' },
      { cls: 'actor actor-r2 rabbit', href: '#/about', tip: '소개·연보', aria: '연보로 이동' },
      { cls: 'actor actor-r3 rabbit', href: '#/about/publications', tip: '발표', aria: '발표 연보로 이동' },
      { cls: 'actor actor-r4 rabbit', href: '#/about/publications', tip: '발표', aria: '발표 연보로 이동' },
      { cls: 'actor actor-r5 rabbit', href: '#/about/awards', tip: '수상', aria: '수상 및 심사위원 특별 언급으로 이동' }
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

  function renderAbout(section) {
    const { profile, chronology, site } = state.data;

    const chronologyHtml = CHRONOLOGY_GROUPS.filter((g) => g !== '기타').map((group) => {
      const items = chronology.filter((item) => item.group === group);
      if (!items.length) return '';
      const label = group === '수상' ? '수상 · 심사위원 특별 언급' : group;
      return `
        <section class="chronology-group" data-group="${group}" aria-label="${label}">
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

    const linksHtml = profile.links.map((link) => (
      `<li><a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.label)} <span aria-hidden="true">↗</span></a></li>`
    )).join('');

    $app.innerHTML = `
      <div class="tri-grid about-grid">
        <section class="band-col band-left" aria-label="연보">
          <h1 class="section-heading">연보</h1>
          ${chronologyHtml}
        </section>

        <section class="band-col band-center" aria-label="입주·증명·지원">
          <h2 class="section-heading">입주 · 증명 · 지원</h2>
          <ul class="chronology-list">${residencyHtml}</ul>
        </section>

        <aside class="band-col band-right" aria-label="작가 소개">
          <div class="profile">
            <h2 class="section-heading profile-name">${escapeHtml(site.author)} <span class="author-hanja">${escapeHtml(site.authorHanja)}</span></h2>
            <img class="profile-portrait" src="${escapeHtml(profile.photo)}" alt="김원호 흑백 초상" width="240" height="240">
            <div class="profile-info">
              <p class="profile-roles">${escapeHtml(site.rolesLine)} <span class="author-en">${escapeHtml(site.authorEn.toUpperCase())}</span></p>
              <p class="profile-bio-line">${escapeHtml(profile.birthOrigin)} ${escapeHtml(profile.affiliation)}</p>
              <a class="profile-email" href="mailto:${escapeHtml(profile.email)}">${escapeHtml(profile.email)}</a>
              <ul class="profile-contact-list socials">${linksHtml}</ul>
            </div>
          </div>
        </aside>
      </div>
    `;
    if (section) {
      const group = section === 'awards' ? '수상' : '발표';
      $app.querySelector(`[data-group="${group}"]`)?.scrollIntoView();
    }
  }

  function renderChronologyDetail(chronId) {
    const item = findChronology(chronId);
    if (!item) {
      return renderAbout();
    }

    const note = item.editorialNote && item.group !== '발표 예정'
      ? `<p class="profile-bio-line">${escapeHtml(item.editorialNote)}</p>` : '';
    const sourcesHtml = (item.sources || []).map((src) => (
      `<li><a class="inline-link" href="${escapeHtml(src.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(src.label || src.url)}&nbsp;↗</a></li>`
    )).join('');

    $app.innerHTML = `
      <div class="reader-layout">
        <section class="reader-col reader-col-left">
          <div class="reader-toolbar">
            <a class="reader-back-link" href="#/about">← 소개·연보</a>
            <span class="mono-tag">${escapeHtml([item.isHonoraryMention || item.group === '발표 예정' ? '' : item.group, item.group === '발표 예정' ? item.year.replace(' (예정)', '') : item.year || '연도 미표기'].filter(Boolean).join(' · '))}</span>
          </div>
          <h1 class="reader-work-title">${escapeHtml(item.group === '발표 예정' ? item.title.split('》')[0] + '》' : item.title)}</h1>
          ${item.distinction ? `<p class="reader-work-subtitle"><span class="chronology-badge">${escapeHtml(item.distinction)}</span></p>` : ''}
          ${item.worksSummary ? `<p class="profile-bio-line work-summary">${escapeHtml(item.worksSummary)}</p>` : ''}
        </section>

        ${note ? `
          <aside class="reader-col reader-col-center" aria-label="관련 정보">
            <h2 class="section-heading">관련 정보</h2>
            ${note}
          </aside>
        ` : ''}

        ${sourcesHtml ? `
          <aside class="reader-col reader-col-right" aria-label="출처 및 외부 링크">
            <h2 class="section-heading">출처 · 외부 링크</h2>
            <ul class="profile-contact-list">${sourcesHtml}</ul>
          </aside>
        ` : ''}
      </div>
    `;
  }

  /* =====================================================================
     ROUTER & EVENT WIRING
     ===================================================================== */

  function renderCurrentRoute() {
    cleanupCoverMotion();
    const route = parseHash();
    const fromDetail = state.route.name === 'chronology';
    if (state.data && route.name === 'chronology' && !findChronology(route.param)) {
      route.name = 'about';
      route.param = null;
      history.replaceState(null, '', '#/about');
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
    else if (route.name === 'about') renderAbout(route.param);
    else if (route.name === 'chronology') renderChronologyDetail(route.param);

    measureNavHeight();
    // Restore the selected row on return.
    const saved = state.listPosition;
    if (fromDetail && saved?.hash === location.hash) {
      const link = $app.querySelectorAll('a')[saved.index];
      if (link && link.hash === saved.target) {
        link.focus({ preventScroll: true });
        window.scrollBy(0, link.getBoundingClientRect().top - saved.offset);
        return;
      }
    }
    if (route.name !== 'about' || !route.param) window.scrollTo(0, 0);
  }

  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[href^="#/"]');
    if (link && $app.contains(link) && state.route.name === 'about') {
      state.listPosition = {
        hash: location.hash,
        target: link.hash,
        index: [...$app.querySelectorAll('a')].indexOf(link),
        offset: link.getBoundingClientRect().top
      };
    } else if (link?.closest('.site-nav')) {
      state.listPosition = null;
      if (link.hash === location.hash) window.scrollTo(0, 0);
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
      const res = await fetch('data/catalogue.json?v=20261229-2');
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
