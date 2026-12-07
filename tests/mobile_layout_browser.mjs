// Optional real Chromium test; no browser/test-library dependencies are installed.
// Set CHROME_PATH if Chrome/Edge is not at a standard Windows path.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, existsSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(path => path && existsSync(path));
if (!chrome) throw Error('Set CHROME_PATH to a Chromium executable.');
const temporary = mkdtempSync(join(tmpdir(), 'praise-mobile-layout-'));
const javascript = (await build({ entryPoints: [join(root, 'tests/mobile_layout_fixture.tsx')], bundle: true, write: false, format: 'iife', loader: { '.png': 'dataurl' } })).outputFiles[0].text;
const cssFile = readdirSync(join(root, 'dist/assets')).find(name => name.endsWith('.css'));
const css = readFileSync(join(root, 'dist/assets', cssFile));
const server = createServer((request, response) => {
  if (request.url === '/fixture.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(javascript); }
  else if (request.url === '/fixture.css') { response.setHeader('Content-Type', 'text/css'); response.end(css); }
  else response.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>');
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${join(temporary, 'profile')}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
let socket;
const delay = milliseconds => new Promise(ok => setTimeout(ok, milliseconds));
try {
  const activePort = join(temporary, 'profile/DevToolsActivePort');
  let port;
  for (let count = 0; count < 100; count++) {
    try {
      const candidate = readFileSync(activePort, 'utf8').split('\n')[0].trim();
      if (/^[0-9]+$/.test(candidate)) { port = candidate; break; }
    } catch { /* Chromium can briefly lock the file while writing it on Windows. */ }
    await delay(100);
  }
  if (!port) throw Error('Chromium debugging port did not become available.');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(10000) })).json();
  socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await new Promise(ok => socket.addEventListener('open', ok, { once: true }));
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const result = JSON.parse(event.data);
    if (result.id && pending.has(result.id)) { const { ok, fail } = pending.get(result.id); pending.delete(result.id); result.error ? fail(Error(result.error.message)) : ok(result.result); }
  });
  const command = (method, params = {}) => new Promise((ok, fail) => { const id = ++sequence; const timer = setTimeout(() => { pending.delete(id); fail(Error('Timed out: ' + method)); }, 10000); pending.set(id, { ok: result => { clearTimeout(timer); ok(result); }, fail: error => { clearTimeout(timer); fail(error); } }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const result = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const click = async selector => { await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); await delay(100); };
  const set = async (selector, value) => {
    await evaluate(`(() => { const input = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)}); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await delay(50);
  };
  await command('Page.enable');
  await command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  const navigate = async (view, width, height = 844) => {
    await command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 });
    await command('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?view=${view}` });
    for (let count = 0; count < 60 && !await evaluate('!!document.querySelector("#root button")'); count++) await delay(100);
    await delay(150);
  };
  const fits = async (label, scrollingControls = '') => {
    assert.equal(await evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1'), true, label + ' page overflow');
    const overflow = await evaluate(`Array.from(document.querySelectorAll('button, input:not([type=checkbox]), select, [data-mobile-list] article')).filter(el => el.getClientRects().length && !el.closest(${JSON.stringify(['[inert]', scrollingControls].filter(Boolean).join(', '))})).filter(el => { const r = el.getBoundingClientRect(); return r.left < -1 || r.right > innerWidth + 1; }).map(el => el.textContent?.trim().slice(0, 60) || el.tagName)`);
    assert.deepEqual(overflow, [], label + ' clipped controls');
  };
  const clickText = async text => {
    await evaluate(`Array.from(document.querySelectorAll('button')).find(el => el.getClientRects().length && el.textContent.trim() === ${JSON.stringify(text)}).click()`);
    await delay(100);
  };
  const conferralScreenshots = process.env.CONFERRAL_SCREENSHOT_DIR || temporary;
  mkdirSync(conferralScreenshots, { recursive: true });
  const captureConferral = async name => {
    const screenshot = await command('Page.captureScreenshot');
    writeFileSync(join(conferralScreenshots, name), Buffer.from(screenshot.data, 'base64'));
  };
  const rowButton = (name, label, property = 'click()') => evaluate(`(() => {
    const rows = [...document.querySelectorAll('#deliberation-dashboard-container tr, [data-nomination-cards] article')];
    const row = rows.find(el => el.getClientRects().length && el.textContent.includes(${JSON.stringify(name)}));
    const button = [...row.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(label)});
    return button.${property};
  })()`);
  const selectCategory = async label => {
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('[aria-label="Award category filters"] button')].find(el => el.textContent.trim() === ${JSON.stringify(label)});
      button.click();
      button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    })()`);
    await delay(100);
  };
  const deliberationScrollers = '[aria-label="Award category filters"], [aria-label="Nomination sections"]';
  await command('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: temporary });
  for (const width of [1440, 820, 390]) {
    await navigate('deliberation', width, width === 390 ? 1060 : 950);
    if (width === 1440) {
      assert.equal(await rowButton('Drew Ramos', 'Confer Award', 'disabled'), true);
      assert.match(await evaluate(`document.querySelector('table').textContent`), /already been conferred to Jamie Bautista/);
    }
    await selectCategory('Best Frontliner Conferred in 2026');
    await fits(`ranked nominees at ${width}px`, deliberationScrollers);
    const note = 'This award has already been conferred to Alex Rivera for award year 2026.';
    assert.equal(await rowButton('Jordan Reyes', 'Confer Award', 'disabled'), true);
    assert.equal(await evaluate(`[...document.querySelectorAll('p')].some(p => p.getClientRects().length && p.textContent.trim() === ${JSON.stringify(note)})`), true);
    assert.equal(await evaluate(`[...document.querySelectorAll('span')].some(span => span.getClientRects().length && span.textContent.trim() === 'Official winner')`), true);
    await captureConferral(`ranking-${width}.png`);
    await rowButton('Jordan Reyes', 'View Details');
    await delay(100);
    await fits(`locked nominee details at ${width}px`, deliberationScrollers);
    assert.equal(await evaluate(`document.querySelector('[role=dialog] footer button').disabled`), true);
    assert.match(await evaluate(`document.querySelector('[role=dialog] footer').textContent`), /already been conferred to Alex Rivera/);
    await captureConferral(`disabled-details-${width}.png`);
    if (width === 390) {
      await evaluate(`document.querySelector('[role=tab][aria-selected=true]').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))`);
      assert.equal(await evaluate('document.activeElement.textContent.trim()'), 'History');
      assert.ok(await evaluate('document.activeElement.getBoundingClientRect().right <= innerWidth'));
    }
    await click('button[aria-label="Close nomination"]');

    if (width === 1440) {
      await rowButton('Alex Rivera', 'Certificate');
      const file = join(temporary, 'PRAISE-2026-0101_Certificate_of_Recognition.pdf');
      for (let attempt = 0; attempt < 40 && !existsSync(file); attempt++) await delay(100);
      assert.equal(readFileSync(file).subarray(0, 5).toString(), '%PDF-', 'archived winner still has a downloadable certificate');
    }
    await selectCategory('Outstanding Public Service Award');
    await rowButton('Casey Flores', 'View Details');
    await delay(100);
    await evaluate(`(() => { const trigger = document.querySelector('[role=dialog] footer button'); trigger.focus(); trigger.click(); })()`);
    await delay(100);
    await fits(`confirmation at ${width}px`);
    const confirmation = await evaluate(`document.querySelector('[role=alertdialog]').textContent`);
    for (const text of ['Outstanding Public Service Award', 'Casey Flores', '2026', 'PRAISE-2026-0104', '91.35%', 'no other nominee']) {
      assert.ok(confirmation.includes(text), `confirmation includes ${text}`);
    }
    await captureConferral(`confirmation-${width}.png`);
    assert.equal(await evaluate('document.activeElement.textContent.trim()'), 'Cancel');
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))`);
    assert.equal(await evaluate('document.activeElement.textContent.trim()'), 'Confirm & Confer Award');
    await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await delay(100);
    assert.equal(await evaluate(`!!document.querySelector('[role=dialog]') && !document.querySelector('[role=alertdialog]')`), true);
    assert.equal(await evaluate(`document.activeElement === document.querySelector('[role=dialog] footer button')`), true);
    assert.equal(await evaluate('window.conferralRequested'), undefined);
    await click('[role="dialog"] footer button');
    await clickText('Cancel');
    assert.equal(await evaluate('window.conferralRequested'), undefined);
    await click('button[aria-label="Close nomination"]');

    await rowButton('Casey Flores', 'Confer Award');
    await delay(100);
    await evaluate(`(() => { const confirm = document.querySelector('[role=alertdialog] button:last-child'); confirm.click(); confirm.click(); })()`);
    await delay(100);
    assert.equal(await evaluate('window.conferralRequested'), '0104');
    assert.equal(await evaluate('window.conferralRequests'), 1);
    assert.equal(await evaluate(`[...document.querySelectorAll('[role=alertdialog] button')].every(button => button.disabled)`), true);
    await evaluate('window.completeConferral()');
    await delay(100);
    assert.equal(await rowButton('Morgan Santos', 'Confer Award', 'disabled'), true);
    assert.equal(await evaluate(`!!document.querySelector('[role=alertdialog]')`), false);

    await selectCategory('On-the-Spot Award');
    assert.equal(await rowButton('Sam Cruz', 'Confer Award', 'disabled'), false);
    await rowButton('Sam Cruz', 'Confer Award');
    await delay(100);
    assert.doesNotMatch(await evaluate(`document.querySelector('[role=alertdialog]').textContent`), /no other nominee/);
    await clickText('Cancel');
    console.log(`PASS: award conferral at ${width}px`);
  }
  console.log(`Award conferral screenshots: ${conferralScreenshots}`);
  for (const width of [320, 360, 375, 390, 393, 414, 430, 480, 640, 768, 820, 1024, 1280, 1440, 1920, 2560]) {
    const interactive = [320, 390, 768, 1280].includes(width);
    for (const view of ['login', 'signup', 'password', 'overview', 'awards', 'offices', 'users', 'reports', 'audit', 'catalog', 'certificate']) {
      await navigate(view, width);
      await fits(`${view} at ${width}`);
      if (view === 'overview' && [320, 1280].includes(width)) {
        const reference = 'PRAISE-2026-0001';
        const archive = `button[aria-label="Archive nomination ${reference}"]`;
        const restore = `button[aria-label="Restore nomination ${reference}"]`;
        const clickVisible = async selector => {
          await evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(button => button.getClientRects().length).click()`);
          await delay(100);
        };
        await clickVisible(archive);
        await fits('archive confirmation');
        await clickText('Cancel');
        assert.ok(await evaluate(`!!document.querySelector(${JSON.stringify(archive)})`));
        await clickVisible(archive);
        await clickVisible('[role="alertdialog"] button:last-child');
        assert.equal(await evaluate(`!!document.querySelector(${JSON.stringify(archive)})`), false);
        await clickText('Archived (1)');
        await fits('archived nominations');
        await clickVisible(restore);
        await clickVisible('[role="alertdialog"] button:last-child');
        assert.equal(await evaluate(`!!document.querySelector(${JSON.stringify(restore)})`), false);
        await clickText('Active (1)');
        assert.ok(await evaluate(`!!document.querySelector(${JSON.stringify(archive)})`));
      }
      if (width < 1280 && ['overview', 'offices', 'users', 'reports'].includes(view)) {
        assert.equal(await evaluate(`!!Array.from(document.querySelectorAll('[data-mobile-list]')).find(el => el.getClientRects().length)`), true, 'mobile cards visible');
        assert.equal(await evaluate(`Array.from(document.querySelectorAll('table')).some(el => el.getClientRects().length)`), false, 'wide tables hidden');
      }
      if (width < 768 && view === 'login') assert.ok(await evaluate('document.querySelector("input[type=email]").getBoundingClientRect().bottom < innerHeight'), 'login input visible without scrolling');
      if (view === 'login' && interactive) {
        await set('input[type=email]', 'synthetic@example.invalid');
        await set('input[type=password]', 'synthetic-password');
        await click('button[type=submit]');
        assert.equal(await evaluate('window.didLogin'), true, 'login form submits');
      }
      if (view === 'signup' && interactive) {
        assert.equal(await evaluate('document.querySelector("select[name=office_id]").options.length'), 13, 'office dropdown loads available offices');
        await set('input[type=text]', 'Test Nominee');
        await set('input[type=email]', 'nominee@example.invalid');
        await set('input[autocomplete=new-password]', 'nominee-password');
        await set('input[placeholder="Re-enter password"]', 'nominee-password');
        await click('button[type=submit]');
        assert.equal(await evaluate('window.signupPayload'), undefined, 'office is required before registration');
        await evaluate(`(() => { const select = document.querySelector('select[name=office_id]'); select.value = 'office-0'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        await fits(`signup with long office name at ${width}`);
        assert.match(await evaluate('document.querySelector("select[name=office_id]").previousElementSibling.previousElementSibling.textContent'), /Department of Community Development and Public Services/);
        await click('button[type=submit]');
        assert.deepEqual(await evaluate('window.signupPayload'), ['Test Nominee', 'nominee@example.invalid', 'nominee-password', 'office-0'], 'registration includes selected office');
      }
      if (view === 'password' && interactive) {
        await click('button[aria-label="Show current password"]');
        assert.equal(await evaluate('document.querySelector("input").type'), 'text');
        await click('button[aria-label="Hide current password"]');
        assert.equal(await evaluate('document.querySelector("input").type'), 'password');
      }
      if (view === 'users' && interactive && width < 768) {
        await clickText('Change role');
        await fits('role dialog');
        await set('input[type=search]', 'OFF1');
        assert.equal(await evaluate('document.querySelector("input[type=search]").closest("fieldset").querySelectorAll("input[type=checkbox]").length'), 3, 'office code filter works');
        await clickText('Cancel');
        await clickText('Create User');
        await fits('create user dialog');
        await clickText('Cancel');
      }
      if (view === 'offices' && interactive && width < 768) {
        await clickText('Add Department');
        await fits('office dialog');
        await clickText('Cancel');
        await clickText('Next');
        assert.equal(await evaluate('document.querySelectorAll("[data-mobile-list=offices] article").length'), 2, 'pagination applies to cards');
      }
      if (view === 'reports' && interactive && width < 768) {
        await click('#mobile-sidebar-toggle-btn');
        assert.equal(await evaluate('document.body.style.overflow'), 'hidden');
        await click('[aria-label="Close navigation"]');
        await click('#mobile-sidebar-toggle-btn');
        await click('#nav-tab-all-applications');
        assert.equal(await evaluate('window.navigation'), 'all-applications');
        await click('#header-notification-bell-btn');
        await fits('notifications');
        await clickText('View Task');
        assert.equal(await evaluate('window.navigation'), 'all-applications');
        await click('#user-account-menu-btn');
        await fits('account menu');
        await click('#user-account-menu-btn');
      }
      if (view === 'audit' && width === 320) {
        await clickText('Next');
        assert.match(await evaluate('document.querySelector("main").textContent'), /Page 2 of 6/);
        assert.ok(await evaluate(`document.querySelector('[aria-label="Audit records table"]').scrollWidth > 320`));
        await fits('audit pagination');
      }
      if (view === 'certificate' && width === 320) {
        await click('#certificate-tab-signatories');
        assert.equal(await evaluate('document.querySelector("#certificate-tab-signatories").getAttribute("aria-selected")'), 'true');
        await fits('certificate signatories');
      }
      if ([320, 390, 1280].includes(width) && ['login', 'signup', 'users', 'reports'].includes(view)) {
        writeFileSync(join(temporary, `${view}-${width}.png`), Buffer.from((await command('Page.captureScreenshot', { captureBeyondViewport: true })).data, 'base64'));
      }
    }
    console.log(`PASS: 11 screens at ${width}px`);
  }
  await navigate('users', 390, 400);
  await clickText('Create User');
  await fits('landscape create user');
  assert.equal(await evaluate(`(() => { const panel = Array.from(document.querySelectorAll('h3')).find(el => el.textContent === 'Create User Account').parentElement; return panel.getBoundingClientRect().height <= innerHeight; })()`), true, 'dialog fits short viewport');
  console.log('PASS: phone/tablet/desktop layouts, phone actions, office search/pagination, password visibility, navigation and short dialogs.');
  console.log(`Review artifacts: ${temporary}`);
} finally {
  socket?.close(); browser.kill(); server.closeAllConnections(); await new Promise(ok => server.close(ok));
}
