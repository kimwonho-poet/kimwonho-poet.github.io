import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

function startStaticServer() {
  const failedRequests = [];
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    let relPath = decodeURIComponent(reqUrl.pathname);
    if (relPath === '/') relPath = '/index.html';
    const absPath = path.resolve(ROOT, '.' + relPath);
    if (!absPath.startsWith(ROOT)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fs.existsSync(absPath) || fs.statSync(absPath).isDirectory()) {
      if (relPath !== '/favicon.ico') {
        failedRequests.push({ url: req.url, status: 404 });
      }
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(absPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(absPath).pipe(res);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, failedRequests });
    });
  });
}

async function launchChromeCdp() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimwonho-cdp-'));
  const proc = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  const port = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Chrome DevTools startup timeout: ${stderr}`)), 15000);
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      const m = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely (${code}): ${stderr}`));
    });
  });

  const listRes = await fetch(`http://127.0.0.1:${port}/json/list`);
  let targets = await listRes.json();
  let pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pageTarget) {
    const newRes = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
    pageTarget = await newRes.json();
  }

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', (err) => reject(new Error(`WebSocket error: ${err.message || err}`)), { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const consoleErrors = [];
  const pageErrors = [];

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      consoleErrors.push(msg.params.args?.map((a) => a.value ?? a.description ?? '').join(' ') || 'console.error');
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const det = msg.params?.exceptionDetails;
      pageErrors.push(det?.exception?.description || det?.text || 'Runtime exception');
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout calling ${method}`));
      }, 15000);
      pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evalExpr = async (expression) => {
    const res = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
      );
    }
    return res.result?.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('DOM.enable');

  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      window.__copiedTexts = [];
      (() => {
        const fakeClipboard = {
          writeText: async (text) => {
            window.__copiedTexts.push(String(text));
          },
          readText: async () => window.__copiedTexts[window.__copiedTexts.length - 1] || ''
        };
        try {
          Object.defineProperty(Navigator.prototype, 'clipboard', {
            configurable: true,
            get() { return fakeClipboard; }
          });
        } catch {}
        try {
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: fakeClipboard
          });
        } catch {}
      })();
    `,
  });

  const close = async () => {
    try {
      ws.close();
    } catch {}
    try {
      proc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
      if (!proc.killed) proc.kill('SIGKILL');
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  };

  return { send, evalExpr, consoleErrors, pageErrors, close };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('full headless Chrome CDP verification across black animated cover, 3-item nav, about, reviews/speeches/interviews, reader, print, tablet, and mobile', async () => {
  assert.ok(fs.existsSync(CHROME_PATH), 'Google Chrome binary must exist');
  const { server, baseUrl, failedRequests } = await startStaticServer();
  const cdp = await launchChromeCdp();

  const waitRouteReady = async (expectedHash) => {
    if (expectedHash !== undefined) {
      await cdp.evalExpr(`window.location.hash = ${JSON.stringify(expectedHash)}`);
    }
    await sleep(180);
    for (let i = 0; i < 40; i++) {
      const ready = await cdp.evalExpr(`
        (() => {
          const app = document.getElementById('app');
          if (app?.dataset.hydrated !== 'true') return false;
          const textLen = (document.body?.innerText || '').trim().length;
          const imgs = [...document.querySelectorAll('img')];
          const allLoaded = imgs.every(img => img.complete);
          const isCover = document.body.dataset.route === 'cover';
          const coverOk = !isCover || !!document.querySelector('.cover-scene-shell.scene-ready');
          return textLen > 10 && allLoaded && coverOk;
        })()
      `);
      if (ready) break;
      await sleep(120);
    }
    await sleep(120);
  };

  const assertRouteInvariants = async (label, viewportWidth) => {
    const report = await cdp.evalExpr(`
      (() => {
        const overflow = document.documentElement.scrollWidth > window.innerWidth;
        const brokenImgs = [...document.querySelectorAll('img')]
          .filter(img => {
            const st = getComputedStyle(img);
            return st.display !== 'none' && (!img.complete || img.naturalWidth === 0);
          })
          .map(img => img.getAttribute('src'));

        const badStyles = [];
        for (const el of document.querySelectorAll('section, article, aside, main, header, nav, button, figure')) {
          const st = getComputedStyle(el);
          if (st.display === 'none') continue;
          const r = parseFloat(st.borderTopLeftRadius || '0');
          if (r > 0) badStyles.push({ tag: el.tagName, cls: el.className, radius: st.borderRadius });
          if (st.boxShadow && st.boxShadow !== 'none') badStyles.push({ tag: el.tagName, cls: el.className, shadow: st.boxShadow });
        }

        const navItems = [...document.querySelectorAll('header a, header button, nav a, nav button')]
          .filter(el => {
            const st = getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden';
          })
          .map(el => {
            const r = el.getBoundingClientRect();
            return { text: el.textContent.trim(), left: r.left, right: r.right, top: r.top, bottom: r.bottom };
          })
          .filter(it => it.text.length > 0);

        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          overflow,
          brokenImgs,
          badStyles: badStyles.slice(0, 5),
          navItems,
          hasLightbox: !!document.getElementById('lightbox'),
        };
      })()
    `);

    assert.equal(report.overflow, false, `${label}: horizontal overflow (${report.scrollWidth} > ${report.innerWidth})`);
    assert.deepEqual(report.brokenImgs, [], `${label}: broken images: ${JSON.stringify(report.brokenImgs)}`);
    assert.deepEqual(report.badStyles, [], `${label}: non-zero radius/shadow found: ${JSON.stringify(report.badStyles)}`);
    assert.equal(report.hasLightbox, false, `${label}: removed lightbox DOM must not exist`);

    const expectedLabels = ['표지', '소개·연보', '심사평·소감·인터뷰'];
    assert.deepEqual(
      report.navItems.map((n) => n.text),
      expectedLabels,
      `${label}: nav items must be strictly ${JSON.stringify(expectedLabels)}`
    );

    // Ensure no two visible nav items overlap
    for (let i = 0; i < report.navItems.length; i++) {
      for (let j = i + 1; j < report.navItems.length; j++) {
        const a = report.navItems[i];
        const b = report.navItems[j];
        const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        assert.equal(
          xOverlap > 2 && yOverlap > 2,
          false,
          `${label}: nav items "${a.text}" and "${b.text}" overlap (${xOverlap}x${yOverlap})`
        );
      }
    }

    if (viewportWidth >= 1400) {
      const [coverNav, aboutNav, contentsNav] = report.navItems;
      assert.ok(coverNav.left >= -1 && coverNav.right <= 721, `${label}: 표지 straddles 50% seam`);
      assert.ok(aboutNav.left >= 719 && aboutNav.right <= 1081, `${label}: 소개·연보 straddles 50%/75% seam`);
      assert.ok(contentsNav.left >= 1079 && contentsNav.right <= 1441, `${label}: 심사평·소감·인터뷰 straddles 75% seam`);
    }
  };

  try {
    // 1. Desktop 1440x900
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await cdp.send('Page.navigate', { url: `${baseUrl}/#/` });
    await waitRouteReady();

    // JSON-LD check
    const jsonLdRaw = await cdp.evalExpr(`document.querySelector('script[type="application/ld+json"]')?.textContent || ''`);
    const jsonLd = JSON.parse(jsonLdRaw);
    const jsonLdStr = JSON.stringify(jsonLd);
    assert.ok(jsonLdStr.includes('김원호') && jsonLdStr.includes('Kim Wonho'));
    assert.equal(jsonLdStr.includes('현대시 연구'), false, 'JSON-LD must not contain 현대시 연구');
    const collectionPart = jsonLd['@graph'].find((g) => g['@type'] === 'CollectionPage');
    assert.equal(collectionPart.hasPart.length, 21, 'JSON-LD hasPart must list only the 21 records');

    // Cover checks: black meadow + running person & 5 hopping rabbits animation
    await assertRouteInvariants('desktop-cover', 1440);
    const coverInfo = await cdp.evalExpr(`
      (() => {
        const shell = document.querySelector('.cover-scene-shell');
        const bgImg = document.querySelector('.cover-bg');
        const person = document.querySelector('.actor.person');
        const rabbits = [...document.querySelectorAll('.actor.rabbit')];
        const sprite = document.querySelector('.actor.person .actor-sprite');
        const personBody = document.querySelector('.actor.person .actor-body');
        const rabbitBody = document.querySelector('.actor.rabbit .actor-body');
        const shadow = document.querySelector('.actor.person .actor-shadow');
        const toggle = document.querySelector('.scene-toggle');
        const spStyle = sprite ? getComputedStyle(sprite) : null;
        const pbStyle = personBody ? getComputedStyle(personBody) : null;
        const rbStyle = rabbitBody ? getComputedStyle(rabbitBody) : null;
        const shStyle = shadow ? getComputedStyle(shadow) : null;
        return {
          bodyBg: getComputedStyle(document.body).backgroundColor,
          shellClasses: shell ? [...shell.classList] : [],
          bgNaturalWidth: bgImg?.naturalWidth || 0,
          bgSrc: bgImg?.getAttribute('src') || '',
          hasPerson: !!person,
          rabbitCount: rabbits.length,
          spriteAnim: spStyle?.animationName || '',
          spritePlayState: spStyle?.animationPlayState || '',
          personAnim: pbStyle?.animationName || '',
          rabbitAnim: rbStyle?.animationName || '',
          shadowAnim: shStyle?.animationName || '',
          toggleHidden: toggle?.hidden ?? true,
          text: document.body.innerText,
        };
      })()
    `);

    assert.equal(coverInfo.bodyBg, 'rgb(13, 13, 15)', `Cover background must be black (#0D0D0F), got ${coverInfo.bodyBg}`);
    assert.ok(coverInfo.bgSrc.includes('landscape-black.webp') && coverInfo.bgNaturalWidth === 1586);
    assert.ok(coverInfo.hasPerson, 'Cover must render running person actor');
    assert.equal(coverInfo.rabbitCount, 5, 'Cover must render 5 hopping rabbit actors');
    assert.ok(coverInfo.shellClasses.includes('scene-ready'), 'Cover scene must be scene-ready');
    assert.ok(coverInfo.shellClasses.includes('is-playing'), 'Cover scene must be is-playing');
    assert.ok(coverInfo.shellClasses.includes('motion-requested'), 'Cover scene must be motion-requested');
    assert.equal(coverInfo.spriteAnim, 'stride');
    assert.equal(coverInfo.spritePlayState, 'running');
    assert.equal(coverInfo.personAnim, 'jog');
    assert.equal(coverInfo.rabbitAnim, 'bound');
    assert.equal(coverInfo.shadowAnim, 'footfall');
    assert.equal(coverInfo.toggleHidden, false, 'Cover pause/play toggle must be visible');
    assert.ok(coverInfo.text.includes('김원호') && coverInfo.text.includes('시 · 산문'));
    assert.equal(coverInfo.text.includes('연구'), false, 'Cover must not mention 연구');

    // Pause / Resume animation toggle
    const toggleCheck = await cdp.evalExpr(`
      (() => {
        const toggle = document.querySelector('.scene-toggle');
        const sprite = document.querySelector('.actor.person .actor-sprite');
        const shell = document.querySelector('.cover-scene-shell');
        toggle.click();
        const pausedState = getComputedStyle(sprite).animationPlayState;
        const hasPausedClass = shell.classList.contains('is-paused');
        toggle.click();
        const resumedState = getComputedStyle(sprite).animationPlayState;
        const hasPlayingClass = shell.classList.contains('is-playing');
        return { pausedState, hasPausedClass, resumedState, hasPlayingClass };
      })()
    `);
    assert.equal(toggleCheck.pausedState, 'paused');
    assert.equal(toggleCheck.hasPausedClass, true);
    assert.equal(toggleCheck.resumedState, 'running');
    assert.equal(toggleCheck.hasPlayingClass, true);

    // 2. About (#/about)
    await waitRouteReady('#/about');
    await assertRouteInvariants('desktop-about', 1440);

    const aboutCheck = await cdp.evalExpr(`
      (() => {
        const text = document.body.innerText;
        const findBandBg = (x) => {
          for (const el of document.elementsFromPoint(x, 320)) {
            const bg = getComputedStyle(el).backgroundColor;
            if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
          }
          return '';
        };
        window.scrollTo(0, 400);
        const scrollYAfter = window.scrollY;
        const pointEl = document.elementFromPoint(360, 28);
        const pointInHeader = !!(pointEl && (pointEl.closest('header') || pointEl.closest('nav')));
        window.scrollTo(0, 0);
        return {
          text,
          leftBg: findBandBg(360),
          centerBg: findBandBg(900),
          rightBg: findBandBg(1260),
          scrollYAfter,
          pointInHeader,
          chronCount: document.querySelectorAll('.chronology-row').length,
          hasResumeLink: !!document.querySelector('a[href*="문학활동이력서"]'),
          hasDossierLink: !!document.querySelector('a[href*="문학활동자료집"]'),
          hasBioCopyBtn: !![...document.querySelectorAll('button')].find(b => /100자|300자|약력/.test(b.textContent)),
        };
      })()
    `);

    assert.equal(aboutCheck.leftBg, 'rgb(239, 239, 239)');
    assert.equal(aboutCheck.centerBg, 'rgb(226, 226, 226)');
    assert.equal(aboutCheck.rightBg, 'rgb(212, 212, 212)');
    assert.ok(aboutCheck.scrollYAfter > 0);
    assert.ok(aboutCheck.pointInHeader);
    assert.equal(aboutCheck.chronCount, 38, `Expected 38 chronology items on #/about, got ${aboutCheck.chronCount}`);
    assert.equal(aboutCheck.hasResumeLink, true, 'About page must link 1-page A4 Resume PDF');
    assert.equal(aboutCheck.hasDossierLink, false, 'About page must NOT link removed Dossier PDF');
    assert.equal(aboutCheck.hasBioCopyBtn, false, 'About page must NOT contain 100자/300자 bio copy buttons');
    assert.equal(aboutCheck.text.includes('현대시 연구'), false, 'About page must NOT mention 현대시 연구');
    assert.equal(aboutCheck.text.includes('서지·도판'), false, 'About page must NOT mention 서지·도판');
    for (const tok of ['극중가공인물', '윤동주시문학상', '한밤의 벌초', '반장갑', '심사위원 특별 언급', '연희문학창작촌', '작품명 미확인', '시결', '미네르바']) {
      assert.ok(aboutCheck.text.includes(tok), `About page missing chronology detail: ${tok}`);
    }

    // Re-enter cover from #/about -> animation must cleanly re-mount and run
    await waitRouteReady('#/');
    const coverReenter = await cdp.evalExpr(`
      (() => {
        const shell = document.querySelector('.cover-scene-shell');
        const sprite = document.querySelector('.actor.person .actor-sprite');
        return {
          ready: shell?.classList.contains('scene-ready') || false,
          playing: shell?.classList.contains('is-playing') || false,
          playState: sprite ? getComputedStyle(sprite).animationPlayState : '',
        };
      })()
    `);
    assert.equal(coverReenter.ready, true, 'Cover must re-mount scene-ready after SPA navigation');
    assert.equal(coverReenter.playing, true, 'Cover must re-mount is-playing after SPA navigation');
    assert.equal(coverReenter.playState, 'running', 'Cover animation must be running after SPA re-entry');

    // 3. Reviews / Speeches / Interviews (#/contents)
    await waitRouteReady('#/contents');
    await assertRouteInvariants('desktop-contents', 1440);
    const contentsCheck = await cdp.evalExpr(`
      (() => {
        const title = document.querySelector('.contents-title')?.textContent?.trim() || '';
        const colHeadings = [...document.querySelectorAll('.contents-col-heading')].map(h => h.textContent.trim());
        const totalEntries = document.querySelectorAll('.contents-entry').length;
        const clickFilter = (f) => {
          document.querySelector(\`[data-action="filter-contents"][data-filter="\${f}"]\`)?.click();
          return document.querySelectorAll('.contents-entry').length;
        };
        const reviewCount = clickFilter('review');
        const speechCount = clickFilter('speech');
        const interviewCount = clickFilter('interview');
        const allCount = clickFilter('all');
        return {
          title,
          colHeadings,
          totalEntries,
          reviewCount,
          speechCount,
          interviewCount,
          allCount,
          text: document.body.innerText,
        };
      })()
    `);
    assert.equal(contentsCheck.title, '심사평·소감·인터뷰 (21)');
    assert.deepEqual(contentsCheck.colHeadings, ['심사평 (9)', '수상소감 (7)', '인터뷰 (5)']);
    assert.equal(contentsCheck.totalEntries, 21);
    assert.equal(contentsCheck.reviewCount, 9);
    assert.equal(contentsCheck.speechCount, 7);
    assert.equal(contentsCheck.interviewCount, 5);
    assert.equal(contentsCheck.allCount, 21);
    assert.equal(contentsCheck.text.includes('현대시 연구'), false);
    assert.equal(contentsCheck.text.includes('산문 · 희곡'), false);

    await waitRouteReady('#/chronology/gyeongnam-2022');
    assert.ok(await cdp.evalExpr("document.querySelector('.reference-info')?.innerText.includes('87쪽')"));
    await waitRouteReady('#/contents/rec-jeonju-review');
    assert.ok(await cdp.evalExpr("document.querySelector('.reader-work-kicker')?.innerText.includes('발췌')"));
    assert.ok(await cdp.evalExpr("document.querySelector('.source-context a')?.href.endsWith('222615557100')"));
    await waitRouteReady('#/contents/rec-uihyeol-written');
    assert.ok(await cdp.evalExpr("document.querySelector('.reader-work-kicker')?.innerText.includes('서면 원고')"));
    assert.ok(await cdp.evalExpr("document.querySelector('.colophon-box')?.innerText.includes('작가 보관')"));

    // 4. 3-Column Reading View (#/contents/rec-gagul-interview — has footnote [1])
    await waitRouteReady('#/contents/rec-gagul-interview');
    await assertRouteInvariants('desktop-reading-view', 1440);

    const readerCheck = await cdp.evalExpr(`
      (() => {
        const backText = document.querySelector('.reader-back-link')?.textContent?.trim() || '';
        const hasFig = document.body.innerText.includes('Fig.');
        const hasBody = !!document.getElementById('reader-body');
        return { backText, hasFig, hasBody };
      })()
    `);
    assert.equal(readerCheck.backText, '← 심사평·소감·인터뷰');
    assert.equal(readerCheck.hasFig, false, 'Reading view must not contain Fig. plates');
    assert.equal(readerCheck.hasBody, true);

    // Reading switches: 명조/고딕, 가로/세로쓰기, 행갈이 고정
    const switchResult = await cdp.evalExpr(`
      (() => {
        const body = document.getElementById('reader-body');
        const fontBtn = document.querySelector('[data-action="toggle-font"]');
        const dirBtn = document.querySelector('[data-action="toggle-direction"]');
        const lockBtn = document.querySelector('[data-action="toggle-linelock"]');
        const f0 = getComputedStyle(body).fontFamily;
        fontBtn.click();
        const f1 = getComputedStyle(body).fontFamily;
        fontBtn.click();

        dirBtn.click();
        const m1 = getComputedStyle(body).writingMode;
        dirBtn.click();
        const m2 = getComputedStyle(body).writingMode;

        lockBtn.click();
        const ws1 = getComputedStyle(body).whiteSpace;
        const overflow = document.documentElement.scrollWidth > window.innerWidth;
        lockBtn.click();
        return { f0, f1, m1, m2, ws1, overflow };
      })()
    `);
    assert.notEqual(switchResult.f0, switchResult.f1);
    assert.equal(switchResult.m1, 'vertical-rl');
    assert.equal(switchResult.m2, 'horizontal-tb');
    assert.equal(switchResult.ws1, 'pre');
    assert.equal(switchResult.overflow, false);

    // Footnote click highlight & CITE copy
    const citeAndFn = await cdp.evalExpr(`
      (async () => {
        const fnBtn = document.querySelector('.fn-ref');
        let fnHighlighted = false;
        if (fnBtn) {
          fnBtn.click();
          const target = document.getElementById(fnBtn.getAttribute('data-fn'));
          fnHighlighted = !!target?.classList.contains('is-highlighted');
        }
        window.__copiedTexts = [];
        document.querySelector('[data-action="copy-cite"]')?.click();
        await new Promise(r => setTimeout(r, 80));
        return { fnHighlighted, copied: window.__copiedTexts };
      })()
    `);
    assert.ok(citeAndFn.copied.length >= 1 && citeAndFn.copied[0].includes('김원호'));

    // 5. @media print check
    await cdp.send('Emulation.setEmulatedMedia', { media: 'print' });
    await sleep(100);
    const printCheck = await cdp.evalExpr(`
      (() => {
        const header = document.querySelector('header');
        const btn = document.querySelector('.switch-btn');
        return {
          headerDisplay: header ? getComputedStyle(header).display : 'none',
          btnDisplay: btn ? getComputedStyle(btn).display : 'none',
        };
      })()
    `);
    await cdp.send('Emulation.setEmulatedMedia', { media: 'screen' });
    assert.equal(printCheck.headerDisplay, 'none');
    assert.equal(printCheck.btnDisplay, 'none');

    // 6. Removed routes gracefully fall back to 소개·연보
    for (const removedHash of ['#/research', '#/plates', '#/index']) {
      await waitRouteReady(removedHash);
      await assertRouteInvariants(`fallback-${removedHash}`, 1440);
      const fallbackHeading = await cdp.evalExpr(`document.querySelector('.section-heading')?.textContent || ''`);
      assert.ok(fallbackHeading.includes('연보'), `${removedHash} should fall back to 소개·연보`);
    }

    // 7. Tablet 768x1024
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 768,
      height: 1024,
      deviceScaleFactor: 2,
      mobile: false,
    });
    for (const hash of ['#/', '#/about', '#/contents', '#/contents/rec-pearl-review']) {
      await waitRouteReady(hash);
      await assertRouteInvariants(`tablet-${hash}`, 768);
    }

    // 8. Mobile 390x844
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    for (const hash of ['#/', '#/about', '#/contents']) {
      await waitRouteReady(hash);
      await assertRouteInvariants(`mobile-${hash}`, 390);
      if (hash !== '#/') {
        const headerOverlap = await cdp.evalExpr(`
          (() => {
            const hr = document.querySelector('header').getBoundingClientRect();
            const heading = document.querySelector('main h1, main h2');
            if (!heading) return { ok: true };
            const tr = heading.getBoundingClientRect();
            return { ok: tr.top >= hr.bottom - 2, headerBottom: hr.bottom, headingTop: tr.top };
          })()
        `);
        assert.ok(headerOverlap.ok, `mobile-${hash}: heading clipped under header (${headerOverlap.headingTop} < ${headerOverlap.headerBottom})`);
      }
    }

    await waitRouteReady('#/contents/rec-pearl-review');
    await assertRouteInvariants('mobile-reading-view', 390);
    const mobileTabs = await cdp.evalExpr(`
      (() => {
        const noteBtn = document.querySelector('[data-action="mobile-tab"][data-tab="notes"]');
        const metaBtn = document.querySelector('[data-action="mobile-tab"][data-tab="meta"]');
        const bodyBtn = document.querySelector('[data-action="mobile-tab"][data-tab="body"]');
        noteBtn?.click();
        const noteText = document.querySelector('.reader-col-center:not(.is-mobile-hidden)')?.innerText?.trim() || '';
        metaBtn?.click();
        const metaText = document.querySelector('.reader-col-right:not(.is-mobile-hidden)')?.innerText?.trim() || '';
        bodyBtn?.click();
        const bodyVisible = !document.querySelector('.reader-col-left')?.classList.contains('is-mobile-hidden');
        return {
          hasTabs: !!(noteBtn && metaBtn && bodyBtn),
          noteLen: noteText.length,
          metaHasCite: metaText.includes('학술 인용 규격'),
          bodyVisible,
        };
      })()
    `);
    assert.ok(mobileTabs.hasTabs);
    assert.ok(mobileTabs.noteLen > 10);
    assert.equal(mobileTabs.metaHasCite, true);
    assert.equal(mobileTabs.bodyVisible, true);

    assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${JSON.stringify(cdp.consoleErrors)}`);
    assert.deepEqual(cdp.pageErrors, [], `Uncaught page errors: ${JSON.stringify(cdp.pageErrors)}`);
    assert.deepEqual(failedRequests, [], `Failed local HTTP requests: ${JSON.stringify(failedRequests)}`);
  } finally {
    await cdp.close();
    await new Promise((r) => server.close(r));
  }
});
