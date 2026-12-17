// Dashboard checks in a real browser (headless Edge/Chrome over the DevTools Protocol).
// Starts the local server of the worker app repository (Apps Script imitation, test data) that also serves this dashboard.
// Needs both repositories side by side:  …/postobrobka-app  and  …/postobrobka-dashboard
// Run: node tools/e2e.mjs        (APP_DIR=<path to postobrobka-app>, BROWSER=<chrome/msedge>, SHOTS=<folder for screenshots>)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(process.env.APP_DIR || path.join(here, '..', '..', 'postobrobka-app'));
const devServer = path.join(appDir, 'tools', 'dev-server.mjs');
if (!fs.existsSync(devServer)) { console.error('Не знайдено ' + devServer + '. Покладіть postobrobka-app поруч або вкажіть APP_DIR=…'); process.exit(2); }
const PORT = 8792, DBG = 9343;
const BASE = `http://localhost:${PORT}`;
const browserPath = process.env.BROWSER || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Не знайдено Chrome/Edge. Вкажіть BROWSER=…'); process.exit(2); }
const SHOTS = process.env.SHOTS || '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
function cleanup() { procs.forEach((p) => { try { p.kill(); } catch (e) { /* already closed */ } }); }
process.on('exit', cleanup);

procs.push(spawn(process.execPath, [devServer], {
  env: { ...process.env, PORT: String(PORT), API_DELAY_MS: '300', DASH_DIR: path.join(here, '..', 'web') }, stdio: 'ignore'
}));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-dash-e2e-'));
procs.push(spawn(browserPath, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${DBG}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' }));

async function waitHttp(url, tries = 150) {
  for (let i = 0; i < tries; i++) { try { const r = await fetch(url); if (r.ok) return r; } catch (e) { /* not ready */ } await sleep(100); }
  throw new Error('Не відповідає: ' + url);
}
await waitHttp(BASE + '/dashboard/');
const page = (await (await waitHttp(`http://127.0.0.1:${DBG}/json/list`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let msgId = 0;
const pending = new Map(), errors = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value || a.description).join(' '));
});
const cdp = (method, params = {}) => new Promise((res, rej) => {
  const id = ++msgId;
  pending.set(id, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
async function ev(expr) {
  const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('JS: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text) + '\n  у ' + expr.slice(0, 120));
  return r.result.value;
}
async function waitFor(expr, what, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await ev(`!!(${expr})`)) return; await sleep(80); }
  const st = await ev(`JSON.stringify({login: !document.getElementById('login-view').hidden, err: document.getElementById('login-error').textContent,
    dash: !document.getElementById('dash-view').hidden, rows: document.querySelectorAll('button.orow').length, banner: document.getElementById('err-text').textContent})`).catch(() => '');
  throw new Error('Не дочекались: ' + what + ' ' + st);
}
async function goto(q) {
  await cdp('Page.navigate', { url: BASE + '/dashboard/' + q });
  await sleep(300);
  await waitFor(`document.readyState === 'complete'`, 'завантаження');
}
const click = (sel) => ev(`(function(){var e=document.querySelector(${JSON.stringify(sel)}); if(!e) throw new Error('немає ' + ${JSON.stringify(sel)}); e.click(); return true;})()`);
const text = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)})||{}).textContent||''`);
const idle = `!document.getElementById('main').classList.contains('is-loading')`;
const calls = async (reset) => (await fetch(BASE + '/__dev/calls' + (reset ? '?reset=1' : ''))).json();
const setDelay = (ms) => fetch(BASE + '/__dev/delay?ms=' + ms);
async function shot(name, width = 1440, height = 1300) {
  if (!SHOTS) return;
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await sleep(200);
  const r = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64'));
}

let failed = 0;
async function step(name, fn) {
  try { await fn(); console.log('✓ ' + name); } catch (e) { failed++; console.log('✗ ' + name + '\n   ' + e.message); }
}
function assert(c, m) { if (!c) throw new Error(m); }

await cdp('Runtime.enable');
await cdp('Page.enable');
await cdp('Emulation.setFocusEmulationEnabled', { enabled: true }); // :focus works in a window without focus
await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

const login = async (l, p) => {
  await ev(`document.getElementById('login-login').value=${JSON.stringify(l)}; document.getElementById('login-password').value=${JSON.stringify(p)}; true`);
  await click('#login-submit');
};

await step('вхід: екран з логотипом; невірний пароль → помилка', async () => {
  await goto('');
  await waitFor(`!document.getElementById('login-view').hidden`, 'форма входу');
  assert(await ev(`[].some.call(document.querySelectorAll('.login__logo'), function(i){return i.offsetWidth===200})`), 'логотип 200 px');
  await login('boss', 'wrong');
  await waitFor(`!document.getElementById('login-error').hidden`, 'помилка');
  assert((await text('#login-error')) === 'Невірний логін або пароль', await text('#login-error'));
});

await step('працівник не пускається: посилання на застосунок, вхід не збережено', async () => {
  await login('ivan', 'dev-pass-123');
  await waitFor(`document.getElementById('login-error').textContent.indexOf('для керівників')>=0`, 'повідомлення');
  assert(await ev(`!!document.querySelector('#login-error a[href="/"]')`), 'посилання на застосунок');
  assert(!(await ev(`localStorage.getItem('postobrobka_dash_token')`)), 'токен не збережено');
});

await step('керівник: вхід одним викликом, підсумки збігаються з сервером', async () => {
  await calls(true);
  await login('boss', 'dev-pass-123');
  await waitFor(`!document.getElementById('dash-view').hidden && document.getElementById('k-period').textContent !== '—'`, 'дашборд');
  await sleep(300);
  const c = (await calls(true)).filter((a) => a !== 'perf.log');
  assert(c.join(',') === 'login', 'виклики: ' + c.join(','));
  assert(await ev(`localStorage.getItem('postobrobka_dash_token') && !localStorage.getItem('postobrobka_token')`), 'окремий вхід дашборда');
  const s = await ev(`fetch('/api',{method:'POST',body:JSON.stringify({action:'getStats',token:localStorage.getItem('postobrobka_dash_token'),from:window.__PERIOD__.from,to:window.__PERIOD__.to})}).then(function(r){return r.json()})`);
  const k = s.data.kpi;
  assert((await text('#k-period')) === String(k.donePeriod) && (await text('#k-today')) === String(k.doneToday), 'числа');
  assert((await text('#k-period-label')) === 'Завершено за грудень', await text('#k-period-label'));
  assert((await text('#k-period-sub')) === `ще в роботі — ${k.inProgress}, на паузі — ${k.paused}`, await text('#k-period-sub'));
  assert((await text('#k-wait')) === Math.round(k.waitShare * 100) + '%', 'очікування ' + await text('#k-wait'));
  assert(/^\d+ год \d\d хв$|^\d+ хв$/.test(await text('#k-avg')), 'формат часу: ' + await text('#k-avg'));
  assert((await ev(`document.querySelectorAll('button.orow').length`)) === s.data.orders.length, 'рядків у таблиці');
  assert((await text('button.orow .c-no')) === s.data.orders[0].number, 'новіші зверху');
  assert(await ev(`[].some.call(document.querySelectorAll('.head__logo'), function(i){return i.offsetWidth>0})`), 'логотип у шапці');
  await shot('01-month-light');
});

await step('рядок таблиці: розгортання з етапами і паузою посеред етапу, один відкритий, повторний клік згортає', async () => {
  const rowOf = (n) => `[].filter.call(document.querySelectorAll('button.orow'), function(b){return b.querySelector('.c-no').textContent===${JSON.stringify(n)}})[0]`;
  await ev(`${rowOf('Д23')}.click(); true`);
  await waitFor(`${rowOf('Д23')}.getAttribute('aria-expanded')==='true'`, 'розгорнуто Д23');
  const steps = await ev(`[].map.call(document.querySelectorAll('.odetail:not([hidden]) .step'), function(s){return s.querySelector('.step__mark').textContent+' '+s.querySelector('.step__name').textContent.replace(/^Етап \\d+: /,'')+' = '+s.querySelector('.step__dur').textContent})`);
  assert(steps.length === 6, 'кроків 6 (етап 3 поділено паузою): ' + steps.join(' | '));
  assert(steps[3].startsWith('‖ Пауза: сохне клей = 1 год 45 хв'), 'пауза: ' + steps[3]);
  assert((await ev(`document.querySelectorAll('.odetail:not([hidden]) .strip__seg').length`)) === 6, 'смуга з 6 відрізків');
  assert((await ev(`document.querySelectorAll('.odetail:not([hidden]) .strip__seg--pause').length`)) === 1, 'одна пауза на смузі');
  assert((await text('.odetail:not([hidden])')).includes('з двох боків'), 'коментар етапу');
  assert(/\d\d\.\d\d, \d\d:\d\d – \d\d:\d\d/.test(await text('.odetail:not([hidden]) .step__time')), 'дата і час: ' + await text('.odetail:not([hidden]) .step__time'));
  await shot('02-row-open');
  await ev(`${rowOf('Д10')}.click(); true`);
  assert((await ev(`document.querySelectorAll('.odetail:not([hidden])').length`)) === 1, 'відкритий лише один');
  assert((await ev(`${rowOf('Д23')}.getAttribute('aria-expanded')`)) === 'false', 'Д23 згорнуто');
  await ev(`${rowOf('Д10')}.click(); true`);
  assert((await ev(`document.querySelectorAll('.odetail:not([hidden])').length`)) === 0, 'повторний клік згортає');
});

await step('середній час етапу: підказка з кількістю, мін і макс', async () => {
  await ev(`document.querySelector('.sbar').focus(); true`);
  const tip = await ev(`getComputedStyle(document.querySelector('.sbar__tip')).display + ' ' + document.querySelector('.sbar__tip').textContent`);
  assert(/^block \d+ (раз|рази|разів) · мін .+ · макс .+$/.test(tip), tip);
});

await step('період: місяць ← → (майбутнього немає), тиждень, день', async () => {
  assert((await text('#period-label')) === 'Грудень 2026', await text('#period-label'));
  assert(await ev(`document.getElementById('next').disabled`), 'наступного місяця немає');
  await click('#prev');
  assert((await text('#period-label')) === 'Листопад 2026', 'одразу підпис: ' + await text('#period-label'));
  await waitFor(idle, 'листопад');
  assert((await text('#k-period')) === '0' && (await text('#k-period-label')) === 'Завершено за листопад', 'листопад порожній');
  assert((await text('#orders')).includes('завершених замовлень немає'), 'порожня таблиця');
  assert((await text('#days')) === 'Ще немає завершених замовлень за цей період' && !(await ev(`document.querySelectorAll('.bar').length`)), 'графік без ряду нулів: ' + await text('#days'));
  await click('#next');
  await waitFor(idle + ` && document.getElementById('period-label').textContent==='Грудень 2026'`, 'грудень');

  await click('[data-mode=week]');
  await waitFor(idle, 'тиждень');
  const today = await ev('window.__PERIOD__.today');
  const wl = await text('#period-label');
  assert(/^\d+–\d+ грудня 2026$|грудня .* – /.test(wl), 'тиждень: ' + wl);
  const dates = await ev(`[].map.call(document.querySelectorAll('.bar__d'), function(d){return d.textContent})`);
  assert(dates.length >= 1 && dates.length <= 7 && dates[dates.length - 1] === today.slice(8, 10) + '.' + today.slice(5, 7), 'дні тижня до сьогодні: ' + dates.join(','));

  await click('[data-mode=day]');
  await waitFor(idle, 'день');
  assert((await text('#period-label')).endsWith(', сьогодні'), await text('#period-label'));
  assert((await ev(`document.querySelectorAll('.bar--sel').length`)) === 1, 'обраний день виділено');
  assert((await text('.bar--sel .bar__d')) === today.slice(8, 10) + '.' + today.slice(5, 7), 'виділено сьогодні');
  assert((await text('#k-period-label')) === 'У середньому за день цього тижня', 'обрано сьогодні → середнє тижня: ' + await text('#k-period-label'));
  assert(/^\d+(,\d)?$/.test(await text('#k-period')), 'середнє: ' + await text('#k-period'));
  assert((await text('#k-today-sub')).startsWith('вчора — '), await text('#k-today-sub'));
  await shot('03-day');
  await click('#prev');
  await waitFor(idle + ` && !document.getElementById('period-label').textContent.endsWith('сьогодні')`, 'вчора');
  assert((await text('#k-period-label')).startsWith('Завершено вчора, '), await text('#k-period-label'));
  assert((await text('#k-today-sub')).startsWith('за цей тиждень — '), 'вчора обрано → підпис першої — тиждень: ' + await text('#k-today-sub'));
  assert((await text('#k-period-sub')).startsWith('у середньому за день цього тижня — '), await text('#k-period-sub'));
  await click('#prev');
  await waitFor(idle, 'позавчора');
  assert((await text('#k-today-sub')).startsWith('вчора — ') && /^Завершено \d\d\.\d\d$/.test(await text('#k-period-label')), 'позавчора: ' + await text('#k-period-label'));
  await click('#next');
  await waitFor(idle, 'вчора');
  assert((await ev(`document.querySelectorAll('.bar__d')[document.querySelectorAll('.bar__d').length-1].textContent`)) === (await text('.bar--sel .bar__d')), 'виділено останній стовпчик');
  await click('[data-mode=month]');
  await waitFor(idle + ` && document.getElementById('period-label').textContent==='Грудень 2026'`, 'назад до місяця');
});

await step('картки: жодна величина не показується двічі (місяць, тиждень, день)', async () => {
  // Same quantity = same label wording; compare the «what» of each number on the first two cards.
  const what = async () => [await text('#k-today-sub'), await text('#k-period-label'), await text('#k-period-sub')];
  const check = (w, mode) => {
    const words = ['тиждень', 'вчора', 'сьогодні'];
    for (const x of words) {
      const n = w.filter((t) => t.toLowerCase().includes(x) && !t.includes('цього тижня') && !t.includes('того тижня')).length;
      assert(n <= 1, mode + ': «' + x + '» двічі: ' + w.join(' | '));
    }
  };
  for (const m of ['month', 'week', 'day']) {
    await click('[data-mode=' + m + ']');
    await waitFor(idle, m);
    check(await what(), m);
  }
  await click('[data-mode=week]');
  await waitFor(idle, 'тиждень');
  assert((await text('#k-period-label')) === 'Завершено за цей тиждень' && (await text('#k-today-sub')).startsWith('вчора — '), 'тиждень: ' + (await what()).join(' | '));
  await click('[data-mode=month]');
  await waitFor(idle + ` && document.getElementById('period-label').textContent==='Грудень 2026'`, 'місяць');
});

await step('швидка зміна періоду: показується останній вибраний', async () => {
  await setDelay(800);
  await click('#prev');
  await sleep(100);
  await click('#next');
  await waitFor(idle, 'завантажено', 6000);
  await sleep(1000);
  assert((await text('#period-label')) === 'Грудень 2026' && (await text('#k-period-label')) === 'Завершено за грудень', 'запізніла відповідь за листопад не перемалювала');
  await setDelay(300);
});

await step('повторне відкриття: одразу з пам\'яті, свіже без перемальовування, один виклик', async () => {
  await setDelay(2500);
  await calls(true);
  await cdp('Page.navigate', { url: BASE + '/dashboard/' });
  await waitFor(`document.querySelectorAll('button.orow').length > 0`, 'таблиця з пам\'яті', 1500);
  assert((await ev('performance.now()')) < 1500, 'до відповіді сервера');
  await ev(`window.__mut=0; new MutationObserver(function(){window.__mut++}).observe(document.getElementById('orders'), {childList:true}); true`);
  await waitFor(idle, 'свіжі дані', 6000);
  assert((await ev('window.__mut')) === 0, 'таблицю не перемальовано');
  const c = (await calls(true)).filter((a) => a !== 'perf.log');
  assert(c.join(',') === 'getStats', 'виклики: ' + c.join(','));
  await setDelay(300);
});

await step('тема: перемикач, логотип білий у темній, запам\'ятовується', async () => {
  const before = await ev(`document.documentElement.getAttribute('data-theme') || ''`);
  await click('#btn-theme');
  const t = await ev(`document.documentElement.getAttribute('data-theme')`);
  const visible = await ev(`[].filter.call(document.querySelectorAll('.head__logo'), function(i){return i.offsetWidth>0}).map(function(i){return i.getAttribute('src')}).join()`);
  assert(visible === (t === 'dark' ? 'logo/aqua-print_white.png' : 'logo/aqua-print_black.png'), t + ': ' + visible);
  assert((await ev(`localStorage.getItem('postobrobka_theme')`)) === t, 'збережено');
  if (t === 'dark') await shot('04-month-dark');
  await click('#btn-theme');
  if (!before) await ev(`document.documentElement.removeAttribute('data-theme'); localStorage.removeItem('postobrobka_theme'); true`);
});

await step('телефон 390 px: без прокрутки сторінки вбік, таблиця гортається всередині', async () => {
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(300);
  assert(await ev(`document.documentElement.scrollWidth <= 390`), 'ширина ' + await ev('document.documentElement.scrollWidth'));
  assert(await ev(`document.querySelector('.otable').scrollWidth > document.querySelector('.otable').clientWidth`), 'таблиця гортається');
  await sleep(400);
  // Chart opens scrolled to the latest days; no date label is cut by the edge (scrolled to either end).
  // The left edge (where the eye starts reading) must not cut a date label.
  const cut = () => ev(`(function(){var w=document.querySelector('.bars-wrap').getBoundingClientRect(); return [].filter.call(document.querySelectorAll('.bar__d'), function(d){var r=d.getBoundingClientRect(); return r.right>w.left && r.left<w.left-0.5}).map(function(d){return d.textContent}).join()})()`);
  assert(await ev(`(function(){var w=document.querySelector('.bars-wrap'); return w.scrollWidth<=w.clientWidth || w.scrollLeft>0})()`), 'графік прокручено до останніх днів');
  assert(!(await cut()), 'обрізані підписи (кінець): ' + await cut());
  await ev(`document.querySelector('.bars-wrap').scrollLeft = 0; true`);
  assert(!(await cut()), 'обрізані підписи (початок): ' + await cut());
  await shot('05-mobile', 390, 2200);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
});

await step('сесія закінчилась → форма входу', async () => {
  await ev(`localStorage.setItem('postobrobka_dash_token','nonsense'); true`);
  await goto('');
  await waitFor(`!document.getElementById('login-view').hidden && document.getElementById('login-error').textContent.indexOf('Сесія')===0`, 'повідомлення');
  assert(!(await ev(`localStorage.getItem('postobrobka_dash_board')`)), 'пам\'ять витерто');
});

const pageState = async () => JSON.parse(await ev(`JSON.stringify({cls: document.getElementById('main').className, busy: document.getElementById('main').getAttribute('aria-busy'),
    op: getComputedStyle(document.getElementById('main')).opacity, login: !document.getElementById('login-view').hidden})`));

await step('вихід → відмова працівнику → вхід керівника: сторінка активна, не бліда', async () => {
  await goto('?as=boss');
  await waitFor(`!document.getElementById('dash-view').hidden && document.querySelectorAll('button.orow').length`, 'дашборд');
  await waitFor(idle, 'дані');
  await click('#btn-logout');
  await waitFor(`!document.getElementById('login-view').hidden`, 'форма');
  // The reported path: the page is reopened with the old (already revoked) login → «Сесія закінчилась».
  await goto('?as=boss');
  await waitFor(`!document.getElementById('login-view').hidden && document.getElementById('login-error').textContent.indexOf('Сесія')===0`, 'сесія закінчилась');
  await login('ivan', 'dev-pass-123');
  await waitFor(`!document.getElementById('login-error').hidden && document.getElementById('login-error').textContent.indexOf('для керівників')>=0 && !document.getElementById('login-submit').disabled`, 'відмова');
  await login('boss', 'dev-pass-123');
  await waitFor(`!document.getElementById('dash-view').hidden && document.querySelectorAll('button.orow').length`, 'дашборд після входу');
  await sleep(1500);
  const o = await pageState();
  assert(o.cls === 'main' && o.busy === 'false' && o.op === '1' && !o.login, 'стан сторінки: ' + JSON.stringify(o));
  // The same without reopening: logout → worker refused → manager.
  await click('#btn-logout');
  await waitFor(`!document.getElementById('login-view').hidden`, 'форма');
  await login('ivan', 'dev-pass-123');
  await waitFor(`!document.getElementById('login-error').hidden && document.getElementById('login-error').textContent.indexOf('для керівників')>=0 && !document.getElementById('login-submit').disabled`, 'відмова');
  await login('boss', 'dev-pass-123');
  await waitFor(`!document.getElementById('dash-view').hidden && document.querySelectorAll('button.orow').length`, 'дашборд після входу');
  await sleep(800);
  const o2 = await pageState();
  assert(o2.cls === 'main' && o2.busy === 'false' && o2.op === '1', 'стан сторінки: ' + JSON.stringify(o2));
  // interaction works: a row expands
  await click('button.orow');
  assert((await ev(`document.querySelectorAll('.odetail:not([hidden])').length`)) === 1, 'рядок розгортається');
  await click('button.orow');
});

await step('вийти → форма входу, вхід і пам\'ять витерто', async () => {
  await waitFor(`!document.getElementById('dash-view').hidden && document.querySelectorAll('button.orow').length`, 'дашборд');
  await waitFor(idle, 'дані');
  await click('#btn-logout');
  await waitFor(`!document.getElementById('login-view').hidden`, 'форма');
  assert(!(await ev(`localStorage.getItem('postobrobka_dash_token')`)) && !(await ev(`localStorage.getItem('postobrobka_dash_board')`)), 'витерто');
});

await step('без помилок JavaScript у консолі', async () => {
  const real = errors.filter((e) => !/Failed to load resource|ERR_|fonts\.g/.test(e));
  assert(!real.length, real.join('\n   '));
});

console.log(failed ? `\n${failed} перевірок НЕ пройдено` : '\nУсі перевірки дашборда пройдено');
ws.close();
cleanup();
process.exit(failed ? 1 : 0);
