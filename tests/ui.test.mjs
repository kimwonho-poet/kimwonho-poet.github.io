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

  // Install deterministic clipboard spy before any page script executes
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

test('full headless Chrome CDP verification across desktop (1440x900), tablet (768x1024), interactions, print, and mobile (390x844)', async () => {
  assert.ok(fs.existsSync(CHROME_PATH), 'Google Chrome binary must exist');
  const CATALOGUE = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'catalogue.json'), 'utf8'));
  const { server, baseUrl, failedRequests } = await startStaticServer();
  const cdp = await launchChromeCdp();

  const waitRouteReady = async (expectedHash) => {
    if (expectedHash !== undefined) {
      await cdp.evalExpr(`window.location.hash = ${JSON.stringify(expectedHash)}`);
    }
    await sleep(300);
    // Wait for images & async data rendering
    for (let i = 0; i < 30; i++) {
      const ready = await cdp.evalExpr(`
        (() => {
          const textLen = (document.body?.innerText || '').trim().length;
          const imgs = [...document.querySelectorAll('img')];
          const allLoaded = imgs.every(img => img.complete);
          return textLen > 20 && allLoaded;
        })()
      `);
      if (ready) break;
      await sleep(150);
    }
    await sleep(100);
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

        // Zero border-radius & zero box-shadow check on structural containers & controls
        const badStyles = [];
        for (const el of document.querySelectorAll('section, article, aside, main, header, nav, button, figure')) {
          const st = getComputedStyle(el);
          if (st.display === 'none') continue;
          const r = parseFloat(st.borderTopLeftRadius || '0');
          if (r > 0) badStyles.push({ tag: el.tagName, cls: el.className, radius: st.borderRadius });
          if (st.boxShadow && st.boxShadow !== 'none') badStyles.push({ tag: el.tagName, cls: el.className, shadow: st.boxShadow });
        }

        // 6 Korean nav items, zero EN toggle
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
        };
      })()
    `);

    assert.equal(
      report.overflow,
      false,
      `${label}: horizontal overflow detected (${report.scrollWidth} > ${report.innerWidth})`
    );
    assert.deepEqual(report.brokenImgs, [], `${label}: broken images: ${JSON.stringify(report.brokenImgs)}`);
    assert.deepEqual(report.badStyles, [], `${label}: non-zero radius/shadow found: ${JSON.stringify(report.badStyles)}`);

    const expectedLabels = ['표지', '소개·연보', '목차', '연구', '도판', '색인'];
    const foundLabels = expectedLabels.map((lbl) => report.navItems.find((n) => n.text === lbl));
    for (let i = 0; i < expectedLabels.length; i++) {
      assert.ok(foundLabels[i], `${label}: missing header nav item ${expectedLabels[i]}`);
    }
    assert.equal(
      report.navItems.some((n) => n.text === 'EN'),
      false,
      `${label}: header must not contain EN toggle`
    );

    // Ensure no two visible nav items overlap each other
    for (let i = 0; i < report.navItems.length; i++) {
      for (let j = i + 1; j < report.navItems.length; j++) {
        const a = report.navItems[i];
        const b = report.navItems[j];
        const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        assert.equal(
          xOverlap > 2 && yOverlap > 2,
          false,
          `${label}: header nav items "${a.text}" and "${b.text}" overlap (${xOverlap}x${yOverlap})`
        );
      }
    }

    if (viewportWidth >= 1400) {
      // Seam alignment: Left 50% (0..720), Center 25% (720..1080), Right 25% (1080..1440)
      for (const lbl of ['표지', '소개·연보', '목차']) {
        const it = report.navItems.find((n) => n.text === lbl);
        assert.ok(it.left >= -1 && it.right <= 721, `${label}: ${lbl} straddles 50% seam (${it.left}..${it.right})`);
      }
      for (const lbl of ['연구', '도판']) {
        const it = report.navItems.find((n) => n.text === lbl);
        assert.ok(it.left >= 719 && it.right <= 1081, `${label}: ${lbl} straddles 50%/75% seam (${it.left}..${it.right})`);
      }
      const idxNav = report.navItems.find((n) => n.text === '색인');
      assert.ok(idxNav.left >= 1079 && idxNav.right <= 1441, `${label}: 색인 straddles 75% seam (${idxNav.left}..${idxNav.right})`);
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

    // JSON-LD structured data check
    const jsonLdRaw = await cdp.evalExpr(
      `document.querySelector('script[type="application/ld+json"]')?.textContent || ''`
    );
    assert.ok(jsonLdRaw.length > 20, 'JSON-LD script must exist');
    const jsonLd = JSON.parse(jsonLdRaw);
    const jsonLdStr = JSON.stringify(jsonLd);
    assert.ok(jsonLdStr.includes('김원호') && jsonLdStr.includes('Kim Wonho'), 'JSON-LD must include author names');
    assert.ok(jsonLdStr.includes('Person'), 'JSON-LD must include Person');
    const deprecatedRolePhrase = Buffer.from('7Iuc7J24IOyngOunneyDnQ==', 'base64').toString('utf8');
    assert.equal(jsonLdStr.includes(deprecatedRolePhrase), false, 'JSON-LD must not include deprecated role phrase');

    // Cover checks
    await assertRouteInvariants('desktop-cover', 1440);
    const coverInfo = await cdp.evalExpr(`
      (() => {
        const text = document.body.innerText;
        const bgAtCenter = (() => {
          for (const el of document.elementsFromPoint(360, 450)) {
            const bg = getComputedStyle(el).backgroundColor;
            if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
          }
          return '';
        })();
        return { text, bgAtCenter };
      })()
    `);
    for (const tok of ['김원호', '金元晧', '시 · 산문 · 연구', 'KIM WONHO']) {
      assert.ok(coverInfo.text.includes(tok), `Cover missing text: ${tok}`);
    }
    assert.equal(coverInfo.bgAtCenter, 'rgb(24, 24, 24)', `Cover bg must be #181818, got ${coverInfo.bgAtCenter}`);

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
        const headerEl = document.querySelector('header') || document.querySelector('nav');
        const hStyle = headerEl ? getComputedStyle(headerEl) : null;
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
          pointTag: pointEl?.tagName || '',
          pointClass: pointEl?.className || '',
          headerPos: hStyle?.position,
          headerBg: hStyle?.backgroundColor,
          headerBgImg: hStyle?.backgroundImage,
          hasResumeLink: !!document.querySelector('a[href*="문학활동이력서"]'),
          hasDossierLink: !!document.querySelector('a[href*="문학활동자료집"]'),
        };
      })()
    `);

    assert.equal(aboutCheck.leftBg, 'rgb(239, 239, 239)', `Left 50% band must be #EFEFEF, got ${aboutCheck.leftBg}`);
    assert.equal(aboutCheck.centerBg, 'rgb(226, 226, 226)', `Center 25% band must be #E2E2E2, got ${aboutCheck.centerBg}`);
    assert.equal(aboutCheck.rightBg, 'rgb(212, 212, 212)', `Right 25% band must be #D4D4D4, got ${aboutCheck.rightBg}`);
    assert.equal(aboutCheck.headerPos, 'fixed', 'Header must be position: fixed');
    assert.ok(aboutCheck.scrollYAfter > 0, 'About page must scroll when window.scrollTo(0, 400) is called');
    assert.ok(
      aboutCheck.pointInHeader,
      `Header must mask scrolled content at (360, 28); hit <${aboutCheck.pointTag} class="${aboutCheck.pointClass}">`
    );
    assert.ok(
      (aboutCheck.headerBg && aboutCheck.headerBg !== 'rgba(0, 0, 0, 0)' && aboutCheck.headerBg !== 'transparent') ||
        (aboutCheck.headerBgImg && aboutCheck.headerBgImg !== 'none'),
      'Fixed header must have opaque/gradient masking background'
    );
    assert.ok(aboutCheck.hasResumeLink, 'About page must link A4 Resume PDF');
    assert.ok(aboutCheck.hasDossierLink, 'About page must link A4 Dossier PDF');
    for (const tok of ['극중가공인물', '윤동주시문학상', '한밤의 벌초', '반장갑', '심사위원 특별 언급', '연희문학창작촌', '작품명 미확인']) {
      assert.ok(aboutCheck.text.includes(tok), `About page missing chronology detail: ${tok}`);
    }
    const legacyAdminLogin = Buffer.from('6rSA66as7J6QIOuhnOq3uOyduA==', 'base64').toString('utf8');
    const legacyGuestbook = Buffer.from('67Cp66qF66Gd', 'base64').toString('utf8');
    assert.equal(aboutCheck.text.includes(deprecatedRolePhrase), false);
    assert.equal(aboutCheck.text.includes(legacyAdminLogin), false);
    assert.equal(aboutCheck.text.includes(legacyGuestbook), false);

    // Bio copy buttons
    await cdp.evalExpr(`
      (() => {
        window.__copiedTexts = [];
        const btns = [...document.querySelectorAll('button')];
        btns.find(b => /100자/.test(b.textContent))?.click();
        btns.find(b => /300자/.test(b.textContent))?.click();
      })()
    `);
    await sleep(100);
    const copiedBios = await cdp.evalExpr(`window.__copiedTexts`);
    assert.equal(copiedBios.length, 2, `Expected 2 bio copies, got ${copiedBios.length}`);
    assert.equal(copiedBios[0], CATALOGUE.profile.bio100);
    assert.equal(copiedBios[1], CATALOGUE.profile.bio300);

    // 3. Contents (#/contents)
    await waitRouteReady('#/contents');
    await assertRouteInvariants('desktop-contents', 1440);
    const contentsText = await cdp.evalExpr(`document.body.innerText`);
    for (const tok of ['극중가공인물', '추스름', '가자 지구', '한밤의 벌초']) {
      assert.ok(contentsText.includes(tok), `Contents missing work: ${tok}`);
    }
    assert.equal(/(?:^|\n)\s*동시\s*(?:\n|$)/.test(contentsText), false, 'Contents must not have phantom 동시 column');

    // 4. 3-Column Reading View (#/contents/<entryId>)
    const samplePoem =
      CATALOGUE.entries.find(
        (e) =>
          e.kind === 'poem' &&
          (e.footnotes?.length > 0 || e.relatedEntryIds?.length > 0) &&
          e.plateIds?.length > 0
      ) || CATALOGUE.entries.find((e) => e.kind === 'poem' && e.body.includes('{{fn:'));
    assert.ok(samplePoem, 'Expected at least one poem with footnotes/plates in catalogue.json');

    await waitRouteReady(`#/contents/${encodeURIComponent(samplePoem.id)}`);
    await assertRouteInvariants('desktop-reading-view', 1440);

    // Verify 3-col bands and toggle switches ([명조/고딕], [가로/세로쓰기], [행갈이 고정])
    const readerInit = await cdp.evalExpr(`
      (() => {
        const bodyEl = document.querySelector('.reader-body, .work-body, [data-reader-body], article pre, article .poem-body') ||
                       document.querySelector('main article');
        const st = bodyEl ? getComputedStyle(bodyEl) : null;
        const buttons = [...document.querySelectorAll('button')].map(b => b.textContent.trim());
        return {
          hasBodyEl: !!bodyEl,
          fontFamily: st?.fontFamily || '',
          writingMode: st?.writingMode || '',
          whiteSpace: st?.whiteSpace || '',
          buttons,
        };
      })()
    `);
    assert.ok(readerInit.hasBodyEl, 'Reading view body element must exist');

    // Toggle 명조/고딕
    const fontAfterToggle = await cdp.evalExpr(`
      (() => {
        const getBody = () =>
          document.querySelector('.reader-body, .work-body, [data-reader-body], article pre, article .poem-body') ||
          document.querySelector('main article');
        const findBtn = () => [...document.querySelectorAll('button')].find(b => /명조|고딕/.test(b.textContent));

        const btn1 = findBtn();
        const hasBtn = !!btn1;
        btn1?.click();
        const body1 = getBody();
        const f1 = body1 ? getComputedStyle(body1).fontFamily : '';
        findBtn()?.click();
        const body2 = getBody();
        const f2 = body2 ? getComputedStyle(body2).fontFamily : '';
        return { hasBtn, f1, f2 };
      })()
    `);
    assert.ok(fontAfterToggle.hasBtn, 'Reading view must have 명조/고딕 toggle button');
    assert.notEqual(fontAfterToggle.f1, fontAfterToggle.f2, '명조/고딕 toggle must change fontFamily');

    // Toggle 가로/세로쓰기
    const writingModeResult = await cdp.evalExpr(`
      (() => {
        const getBody = () =>
          document.querySelector('.reader-body, .work-body, [data-reader-body], article pre, article .poem-body') ||
          document.querySelector('main article');
        const findBtn = () => [...document.querySelectorAll('button')].find(b => /세로쓰기|가로쓰기/.test(b.textContent));

        const btn1 = findBtn();
        const hasBtn = !!btn1;
        btn1?.click();
        const body1 = getBody();
        const m1 = body1 ? getComputedStyle(body1).writingMode : '';
        findBtn()?.click();
        const body2 = getBody();
        const m2 = body2 ? getComputedStyle(body2).writingMode : '';
        return { hasBtn, m1, m2 };
      })()
    `);
    assert.ok(writingModeResult.hasBtn, 'Reading view must have 세로쓰기 toggle button');
    assert.equal(writingModeResult.m1, 'vertical-rl', '세로쓰기 mode must set writing-mode: vertical-rl');
    assert.equal(writingModeResult.m2, 'horizontal-tb', 'Toggling back must restore horizontal-tb');

    // Toggle 행갈이 고정
    const lineLockResult = await cdp.evalExpr(`
      (() => {
        const getBody = () =>
          document.querySelector('.reader-body, .work-body, [data-reader-body], article pre, article .poem-body') ||
          document.querySelector('main article');
        const findBtn = () => [...document.querySelectorAll('button')].find(b => /행갈이/.test(b.textContent));

        const btn1 = findBtn();
        const hasBtn = !!btn1;
        btn1?.click();
        const body1 = getBody();
        const ws = body1 ? getComputedStyle(body1).whiteSpace : '';
        const overflow = document.documentElement.scrollWidth > window.innerWidth;
        findBtn()?.click();
        const body2 = getBody();
        const wsAfter = body2 ? getComputedStyle(body2).whiteSpace : '';
        return { hasBtn, ws, wsAfter, overflow };
      })()
    `);
    assert.ok(lineLockResult.hasBtn, 'Reading view must have 행갈이 고정 toggle button');
    assert.ok(['pre', 'pre-wrap'].includes(lineLockResult.ws), `Expected pre whitespace when 행갈이 고정 enabled, got ${lineLockResult.ws}`);
    assert.equal(lineLockResult.overflow, false, '행갈이 고정 must not cause horizontal viewport overflow');

    // Footnote click -> Center column alignment/highlight
    const fnSync = await cdp.evalExpr(`
      (() => {
        const ref = document.querySelector('.fn-ref, button[data-fn], sup button, sup a');
        if (!ref) return { hasRef: false };
        const targetId = ref.getAttribute('data-fn') || (ref.getAttribute('href') || '').replace(/^#/, '');
        ref.click();
        const target = targetId ? document.getElementById(targetId) : null;
        return {
          hasRef: true,
          targetId,
          hasTarget: !!target,
          targetClass: target?.className || '',
          targetBg: target ? getComputedStyle(target).backgroundColor : '',
        };
      })()
    `);
    if (fnSync.hasRef) {
      assert.ok(fnSync.hasTarget, `Footnote target ${fnSync.targetId} must exist in Center column`);
      assert.ok(
        /active|highlight|focus|is-active/i.test(fnSync.targetClass) ||
          (fnSync.targetBg && fnSync.targetBg !== 'rgba(0, 0, 0, 0)'),
        `Clicking footnote must highlight target footnote (class=${fnSync.targetClass}, bg=${fnSync.targetBg})`
      );
    }

    // CITE copy button
    await cdp.evalExpr(`
      (() => {
        window.__copiedTexts = [];
        const btn = [...document.querySelectorAll('button')].find(b => /각주 복사|CITE/i.test(b.textContent));
        btn?.click();
      })()
    `);
    await sleep(100);
    const copiedCite = await cdp.evalExpr(`window.__copiedTexts`);
    assert.ok(copiedCite.length >= 1, 'CITE button must copy KCI citation to clipboard');
    assert.ok(copiedCite[0].includes('김원호') && /[「《]/.test(copiedCite[0]), `Invalid copied citation: ${copiedCite[0]}`);

    // 5. @media print check
    await cdp.send('Emulation.setEmulatedMedia', { media: 'print' });
    await sleep(100);
    const printCheck = await cdp.evalExpr(`
      (() => {
        const header = document.querySelector('header') || document.querySelector('nav');
        const headerDisplay = header ? getComputedStyle(header).display : 'none';
        const toggleBtn = [...document.querySelectorAll('button')].find(b => /명조|고딕|세로쓰기/.test(b.textContent));
        const btnDisplay = toggleBtn ? getComputedStyle(toggleBtn).display : 'none';
        return { headerDisplay, btnDisplay };
      })()
    `);
    await cdp.send('Emulation.setEmulatedMedia', { media: 'screen' });
    assert.equal(printCheck.headerDisplay, 'none', '@media print must hide fixed header');
    assert.equal(printCheck.btnDisplay, 'none', '@media print must hide interactive reading switch controls');

    // 6. Research (#/research)
    await waitRouteReady('#/research');
    await assertRouteInvariants('desktop-research', 1440);
    const researchText = await cdp.evalExpr(`document.body.innerText`);
    assert.ok(researchText.includes('동국대학교 국어국문학과'), 'Research page must display affiliation');

    // 7. Plates (#/plates) & Dark Lightbox
    await waitRouteReady('#/plates');
    await assertRouteInvariants('desktop-plates', 1440);
    const platesInfo = await cdp.evalExpr(`
      (() => {
        const imgs = [...document.querySelectorAll('main img, .plates-grid img, figure img')];
        return {
          count: imgs.length,
          text: document.body.innerText,
        };
      })()
    `);
    assert.ok(platesInfo.count >= 35, `Expected >= 35 plate images on #/plates, got ${platesInfo.count}`);
    assert.ok(platesInfo.text.includes('Fig.'), 'Plates gallery must show museum Fig. captions');

    // Open Lightbox -> step next -> close with Escape
    const lightboxBefore = await cdp.evalExpr(`
      (() => {
        const clickable = document.querySelector('figure img, .plate-item img, .plates-grid img');
        clickable?.click();
        const lb = document.querySelector('[role="dialog"], .lightbox, [data-lightbox]');
        const lbImg = lb?.querySelector('img');
        return {
          opened: !!lb && getComputedStyle(lb).display !== 'none',
          bg: lb ? getComputedStyle(lb).backgroundColor : '',
          src1: lbImg?.getAttribute('src') || '',
        };
      })()
    `);
    assert.ok(lightboxBefore.opened, 'Clicking a plate must open fullscreen Lightbox');
    assert.ok(/rgba?\(0,\s*0,\s*0/.test(lightboxBefore.bg), `Lightbox bg must be dark/black, got ${lightboxBefore.bg}`);

    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    await sleep(150);
    const lightboxNextSrc = await cdp.evalExpr(
      `document.querySelector('[role="dialog"] img, .lightbox img, [data-lightbox] img')?.getAttribute('src') || ''`
    );
    assert.notEqual(lightboxNextSrc, lightboxBefore.src1, 'ArrowRight must advance Lightbox to next plate');

    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(150);
    const lightboxClosed = await cdp.evalExpr(`
      (() => {
        const lb = document.querySelector('[role="dialog"], .lightbox, [data-lightbox]');
        if (!lb) return true;
        const st = getComputedStyle(lb);
        return st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0' || lb.hidden || lb.getAttribute('aria-hidden') === 'true';
      })()
    `);
    assert.ok(lightboxClosed, 'Escape key must close Lightbox');

    // 8. Index (#/index) & '/' keyboard shortcut + live KWIC
    await waitRouteReady('#/index');
    await assertRouteInvariants('desktop-index', 1440);
    await cdp.evalExpr(`document.body.focus()`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '/', code: 'Slash', text: '/' });
    await sleep(100);
    const inputFocused = await cdp.evalExpr(`
      (() => {
        const inp = document.querySelector('input[type="search"], input[type="text"], [data-index-search]');
        return { hasInput: !!inp, isFocused: document.activeElement === inp };
      })()
    `);
    assert.ok(inputFocused.hasInput, 'Index page must have search input');
    assert.ok(inputFocused.isFocused, 'Pressing / must focus index search input');

    await cdp.evalExpr(`
      (() => {
        const inp = document.querySelector('input[type="search"], input[type="text"], [data-index-search]');
        inp.value = '윤동주';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()
    `);
    await sleep(200);
    const kwicResult = await cdp.evalExpr(`
      (() => {
        const marks = [...document.querySelectorAll('mark')];
        const links = [...document.querySelectorAll('a[href*="#/contents/"]')];
        return {
          markCount: marks.length,
          linkCount: links.length,
          firstMark: marks[0]?.textContent || '',
        };
      })()
    `);
    assert.ok(kwicResult.markCount >= 1, 'KWIC search must highlight matches with <mark>');
    assert.ok(kwicResult.linkCount >= 1, 'KWIC results must link to #/contents/<entryId>');

    // 9. Tablet 768x1024 checks
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 768,
      height: 1024,
      deviceScaleFactor: 2,
      mobile: false,
    });

    for (const hash of ['#/', '#/about', '#/contents', '#/research', '#/plates', '#/index', `#/contents/${encodeURIComponent(samplePoem.id)}`]) {
      await waitRouteReady(hash);
      await assertRouteInvariants(`tablet-${hash}`, 768);
      if (hash !== '#/') {
        const headerOverlap = await cdp.evalExpr(`
          (() => {
            const header = document.querySelector('header') || document.querySelector('nav');
            const heading = document.querySelector('main h1, main h2, .catalogue-main h1, .catalogue-main h2');
            if (!header || !heading) return { ok: true };
            const hr = header.getBoundingClientRect();
            const tr = heading.getBoundingClientRect();
            return { ok: tr.top >= hr.bottom - 2, headerBottom: hr.bottom, headingTop: tr.top };
          })()
        `);
        assert.ok(
          headerOverlap.ok,
          `tablet-${hash}: heading clipped under fixed header (headingTop=${headerOverlap.headingTop} < headerBottom=${headerOverlap.headerBottom})`
        );
      }
    }

    // 10. Mobile 390x844 checks
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });

    for (const hash of ['#/', '#/about', '#/contents', '#/plates', '#/index']) {
      await waitRouteReady(hash);
      await assertRouteInvariants(`mobile-${hash}`, 390);
      if (hash !== '#/') {
        const headerOverlap = await cdp.evalExpr(`
          (() => {
            const header = document.querySelector('header') || document.querySelector('nav');
            const heading = document.querySelector('main h1, main h2, .catalogue-main h1, .catalogue-main h2');
            if (!header || !heading) return { ok: true };
            const hr = header.getBoundingClientRect();
            const tr = heading.getBoundingClientRect();
            return { ok: tr.top >= hr.bottom - 2, headerBottom: hr.bottom, headingTop: tr.top };
          })()
        `);
        assert.ok(
          headerOverlap.ok,
          `mobile-${hash}: heading clipped under fixed header (headingTop=${headerOverlap.headingTop} < headerBottom=${headerOverlap.headerBottom})`
        );
      }
    }

    await waitRouteReady(`#/contents/${encodeURIComponent(samplePoem.id)}`);
    await assertRouteInvariants('mobile-reading-view', 390);
    const mobileTabs = await cdp.evalExpr(`
      (() => {
        const findVisibleBtn = (re) =>
          [...document.querySelectorAll('button')]
            .filter(b => getComputedStyle(b).display !== 'none')
            .find(b => re.test(b.textContent));

        const noteBtn = findVisibleBtn(/주석|비평/);
        const hasNoteBtn = !!noteBtn;
        noteBtn?.click();
        const notePanel = document.querySelector('.reader-col-center:not(.is-mobile-hidden)') || document.body;
        const afterNoteText = notePanel.innerText;

        const plateBtn = findVisibleBtn(/도판|서지/);
        const hasPlateBtn = !!plateBtn;
        plateBtn?.click();
        const afterPlateHasImg = [...document.querySelectorAll('img')].some(img => {
          const st = getComputedStyle(img);
          return st.display !== 'none' && img.naturalWidth > 0;
        });

        const bodyBtn = findVisibleBtn(/본문/);
        const hasBodyBtn = !!bodyBtn;
        bodyBtn?.click();
        const bodyEl = document.querySelector('.reader-body, .work-body, [data-reader-body], article pre, article .poem-body') ||
                       document.querySelector('main article');
        const bodyVisible = !!(bodyEl && getComputedStyle(bodyEl).display !== 'none' && bodyEl.innerText.trim().length > 0);

        return {
          hasNoteBtn,
          hasPlateBtn,
          hasBodyBtn,
          afterNoteLen: afterNoteText.trim().length,
          afterPlateHasImg,
          bodyVisible,
        };
      })()
    `);
    assert.ok(mobileTabs.hasNoteBtn && mobileTabs.hasPlateBtn, 'Mobile reading view must provide 주석·비평 and 도판·서지 switchers');
    assert.ok(mobileTabs.afterNoteLen > 20, 'Mobile 주석·비평 tab must display footnote/critique content');
    assert.ok(mobileTabs.afterPlateHasImg, 'Mobile 도판·서지 tab must display plate imagery');
    if (mobileTabs.hasBodyBtn) {
      assert.ok(mobileTabs.bodyVisible, 'Mobile 본문 tab must restore visible .reader-body');
    }

    assert.deepEqual(cdp.consoleErrors, [], `Console errors: ${JSON.stringify(cdp.consoleErrors)}`);
    assert.deepEqual(cdp.pageErrors, [], `Uncaught page errors: ${JSON.stringify(cdp.pageErrors)}`);
    assert.deepEqual(failedRequests, [], `Failed local HTTP requests: ${JSON.stringify(failedRequests)}`);
  } finally {
    await cdp.close();
    await new Promise((r) => server.close(r));
  }
});
