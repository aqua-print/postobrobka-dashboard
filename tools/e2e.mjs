// Dashboard checks in a real browser (headless Firefox from Playwright; tools/browser.mjs).
// Starts the local server of the worker app repository (Apps Script imitation, test data) that also serves this dashboard.
// Needs both repositories side by side:  …/postobrobka-app  and  …/postobrobka-dashboard
// Run: node tools/e2e.mjs        (APP_DIR=<path to postobrobka-app>, once: npm install && npx playwright install firefox, SHOTS=<folder for screenshots>)
import { spawn } from 'node:child_process';
import { openPage } from './browser.mjs';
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
const SHOTS = process.env.SHOTS || '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
function cleanup() { procs.forEach((p) => { try { p.kill(); } catch (e) { /* already closed */ } }); }
process.on('exit', cleanup);

procs.push(spawn(process.execPath, [devServer], {
  env: { ...process.env, PORT: String(PORT), API_DELAY_MS: '300', DASH_DIR: path.join(here, '..', 'web') }, stdio: 'ignore'
}));

async function waitHttp(url, tries = 150) {
  for (let i = 0; i < tries; i++) { try { const r = await fetch(url); if (r.ok) return r; } catch (e) { /* not ready */ } await sleep(100); }
  throw new Error('Не відповідає: ' + url);
}
await waitHttp(BASE + '/dashboard/');
const browserPage = await openPage({ touch: false }); // Firefox from Playwright (tools/browser.mjs); never Chromium or Edge
procs.push(browserPage);
const errors = browserPage.errors;
const cdp = browserPage.cdp;
const ws = { close: () => browserPage.close() };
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
/** A close-up of one block (for comparing with the mock-up). */
async function shotEl(name, sel) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await browserPage.page.locator(sel).first().screenshot({ path: path.join(SHOTS, name + '.png') });
}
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

await step('«Зараз у роботі»: під картками, числа як у сервера, не почато = «Доступні» застосунку, порядок, перші 10', async () => {
  await waitFor(`!document.getElementById('now-card').hidden`, 'блок');
  assert(await ev(`document.getElementById('now-card').previousElementSibling.classList.contains('kpis')`), 'одразу під чотирма картками');
  const tok = `localStorage.getItem('postobrobka_dash_token')`;
  const s = await ev(`fetch('/api',{method:'POST',body:JSON.stringify({action:'getStats',token:${tok},from:window.__PERIOD__.from,to:window.__PERIOD__.to})}).then(function(r){return r.json()})`);
  const c = s.data.current;
  assert(c && !c.error && c.total === c.notStarted + c.inProgress + c.paused, 'підсумок: ' + JSON.stringify(c).slice(0, 200));
  const other = await ev(`fetch('/api',{method:'POST',body:JSON.stringify({action:'getStats',token:${tok},from:'2026-01-01',to:'2026-01-31'})}).then(function(r){return r.json()})`);
  assert(JSON.stringify(other.data.current) === JSON.stringify(c), 'не залежить від періоду (і не змінюється між запитами)');
  const w = await (await fetch(BASE + '/api', { method: 'POST', body: JSON.stringify({ action: 'login', login: 'ivan', password: 'dev-pass-123', with_board: false }) })).json();
  const board = await (await fetch(BASE + '/api', { method: 'POST', body: JSON.stringify({ action: 'getBoard', token: w.data.token, refresh: false }) })).json();
  assert(c.notStarted === board.data.available.length, 'не почато ' + c.notStarted + ' ≠ «Доступні» ' + board.data.available.length);
  // Header: two big figures with captions, small split, red badge only when overdue > 0; no old sentence.
  assert(!(await ev(`!!document.getElementById('now-sum')`)), 'старого рядка-речення немає');
  assert((await text('#now-total')) === String(c.total) && (await text('#now-new')) === String(c.notStarted), 'великі цифри');
  assert((await text('#now-split')) === `в роботі ${c.inProgress} · на паузі ${c.paused}`, 'дрібно: ' + await text('#now-split'));
  assert((await ev(`!document.getElementById('now-late').hidden`)) === (c.overdue > 0), 'бейдж лише якщо прострочено > 0');
  if (c.overdue) assert((await text('#now-late')) === 'прострочено ' + c.overdue, 'бейдж: ' + await text('#now-late'));
  const fig = await ev(`(function(){var a=getComputedStyle(document.getElementById('now-total')), k=getComputedStyle(document.getElementById('k-today'));
    return {size:a.fontSize, kpi:k.fontSize, weight:Number(a.fontWeight)};})()`);
  assert(fig.size === fig.kpi && fig.weight >= 700, 'цифри як у картках, жирні: ' + JSON.stringify(fig));
  assert((await ev(`[].map.call(document.querySelectorAll('.now__cap'), function(e){return e.textContent}).join()`)) === 'у роботі всього,ще не почато', 'підписи');
  const rows = () => ev(`[].map.call(document.querySelectorAll('#now-rows .nrow'), function(r){return {num:r.querySelector('.nrow__num').textContent, late:r.querySelector('.nrow__due').classList.contains('now__late'), st:r.querySelector('.nrow__state').textContent}})`);
  let r = await rows();
  assert(r.length === Math.min(10, c.total), 'рядків ' + r.length + ' з ' + c.total);
  assert(r.map((x) => x.num).join() === c.items.slice(0, 10).map((x) => x.number).join(), 'порядок як у сервера');
  const lateIdx = r.map((x) => x.late);
  assert(lateIdx.indexOf(false) < 0 || lateIdx.lastIndexOf(true) < lateIdx.indexOf(false), 'прострочені вгорі');
  for (const x of r) assert(/^не почато$|^в роботі( · [^·]+)?( · етап [^·]+)?( · (\d+ год \d\d хв|\d+ хв|< 1 хв))$|^на паузі( · [^·]+)?( · чекає (\d+ год \d\d хв|\d+ хв|< 1 хв))$/.test(x.st), 'стан: ' + x.st);
  // The sorting itself: overdue, then by date, no date last
  const it = c.items;
  for (let i = 1; i < it.length; i++) {
    const a = it[i - 1], b = it[i];
    assert(a.overdue >= b.overdue, 'прострочені вгорі (сервер)');
    if (a.overdue === b.overdue && a.deadline_iso && b.deadline_iso) assert(a.deadline_iso <= b.deadline_iso, 'за датою: ' + a.number + ' ' + b.number);
    if (a.overdue === b.overdue && !a.deadline_iso) assert(!b.deadline_iso, 'без дати — в кінці');
  }
  if (c.total > 10) {
    assert((await text('#now-more')) === `Показати всі (${c.total})`, 'кнопка: ' + await text('#now-more'));
    await click('#now-more');
    assert((await rows()).length === c.total, 'показано всі');
    await click('#now-more');
    assert((await rows()).length === 10, 'знову перші 10');
  } else {
    assert(await ev(`document.getElementById('now-more').hidden`), 'кнопки немає, якщо до 10');
  }
});

await step('«Зараз у роботі»: понад 10 — перші 10 і «Показати всі (N)», прострочені червоним угорі', async () => {
  await fetch(BASE + '/__dev/journal-extra?n=14');
  try {
    await click('#prev');
    await waitFor(idle, 'інший період');
    await click('#next');
    await waitFor(`${idle} && document.querySelectorAll('#now-rows .nrow').length === 10`, 'перші 10');
    const total = Number(await text('#now-total'));
    assert(total >= 19, 'разом ' + total);
    assert((await text('#now-more')) === `Показати всі (${total})`, 'кнопка: ' + await text('#now-more'));
    await click('#now-more');
    assert((await ev(`document.querySelectorAll('#now-rows .nrow').length`)) === total, 'показано всі');
    const late = await ev(`[].map.call(document.querySelectorAll('#now-rows .nrow__due'), function(e){return e.classList.contains('now__late') && getComputedStyle(e).color})`);
    const n = late.indexOf(false);
    assert(late[0] && n > 0 && late.slice(n).every((x) => x === false) && late.slice(0, n).every((x) => x === late[0]), 'прострочені вгорі, червоним: ' + JSON.stringify(late));
    assert(late[0] !== await ev(`getComputedStyle(document.querySelectorAll('#now-rows .nrow__due')[${n}]).color`), 'колір відрізняється');
    const dues = await ev(`[].map.call(document.querySelectorAll('#now-rows .nrow__due'), function(e){return e.textContent})`);
    assert(dues[dues.length - 1] === '—', 'без дати — в кінці: ' + dues.join());
    await shot('06-now-all', 1440, 1700);
    await click('#now-more');
    assert((await ev(`document.querySelectorAll('#now-rows .nrow').length`)) === 10, 'згорнуто до 10');
  } finally {
    await fetch(BASE + '/__dev/journal-extra?n=0');
  }
  await click('#prev');
  await waitFor(idle, 'інший період');
  await click('#next');
  await waitFor(`${idle} && document.getElementById('now-more').hidden`, 'знову без зайвих');
});

await step('«Зараз у роботі»: шапка — кнопка, згортає/розгортає, з клавіатури, запам\'ятовується', async () => {
  const state = () => ev(`({exp: document.getElementById('now-toggle').getAttribute('aria-expanded'), body: document.getElementById('now-body').hidden,
    figs: document.getElementById('now-total').offsetHeight > 0 && document.getElementById('now-new').offsetHeight > 0,
    tag: document.getElementById('now-toggle').tagName})`);
  let s = await state();
  assert(s.tag === 'BUTTON' && s.exp === 'true' && !s.body, 'за замовчуванням розгорнуто: ' + JSON.stringify(s));
  await click('#now-toggle');
  s = await state();
  assert(s.exp === 'false' && s.body && s.figs, 'згорнуто, цифри видно: ' + JSON.stringify(s));
  await shot('07-now-collapsed', 1440, 700);
  await goto('');
  await waitFor(`!document.getElementById('now-card').hidden && ${idle}`, 'знову відкрито');
  s = await state();
  assert(s.exp === 'false' && s.body, 'після перезавантаження лишилось згорнутим');
  // Keyboard: Tab focus, Enter and Space
  await ev(`document.getElementById('now-toggle').focus(); true`);
  await browserPage.page.keyboard.press('Enter');
  s = await state();
  assert(s.exp === 'true' && !s.body, 'Enter розгортає: ' + JSON.stringify(s));
  await browserPage.page.keyboard.press(' ');
  s = await state();
  assert(s.exp === 'false', 'Пробіл згортає');
  await browserPage.page.keyboard.press(' ');
  assert((await state()).exp === 'true', 'Пробіл розгортає');
  assert(await ev(`localStorage.getItem('postobrobka_dash_now_open') === '1'`), 'запам\'ятовано');
  // A broken localStorage must not break the page
  await ev(`(function(){var s=Storage.prototype.setItem; Storage.prototype.setItem=function(){throw new Error('quota')}; try{document.getElementById('now-toggle').click()}finally{Storage.prototype.setItem=s} return true})()`);
  assert((await state()).exp === 'false', 'без localStorage теж згортає');
  await click('#now-toggle');
});

await step('рядок таблиці: розгортання з етапами і паузою посеред етапу, один відкритий, повторний клік згортає', async () => {
  const rowOf = (n) => `[].filter.call(document.querySelectorAll('button.orow'), function(b){return b.querySelector('.c-no').textContent===${JSON.stringify(n)}})[0]`;
  await ev(`${rowOf('Д23')}.click(); true`);
  await waitFor(`${rowOf('Д23')}.getAttribute('aria-expanded')==='true'`, 'розгорнуто Д23');
  const steps = await ev(`[].map.call(document.querySelectorAll('.odetail:not([hidden]) .step'), function(s){return s.querySelector('.step__mark').textContent+' '+s.querySelector('.step__name').textContent.replace(/^Етап \\d+: /,'')+' = '+s.querySelector('.step__dur').textContent})`);
  assert(steps.length === 6, 'кроків 6 (етап 3 поділено паузою): ' + steps.join(' | '));
  assert(steps[3].startsWith('‖ Пауза: сохне клей = 1 год 45 хв'), 'пауза: ' + steps[3]);
  assert((await ev(`document.querySelectorAll('.odetail:not([hidden]) .tl__seg').length`)) === 6, 'смуга з 6 відрізків');
  assert((await ev(`document.querySelectorAll('.odetail:not([hidden]) .tl__seg.sc--pause').length`)) === 1, 'одна пауза на смузі');
  assert((await text('.odetail:not([hidden])')).includes('з двох боків'), 'коментар етапу');
  assert(/\d\d\.\d\d, \d\d:\d\d – \d\d:\d\d/.test(await text('.odetail:not([hidden]) .step__time')), 'дата і час: ' + await text('.odetail:not([hidden]) .step__time'));
  await shot('02-row-open');
  await ev(`${rowOf('Д10')}.click(); true`);
  assert((await ev(`document.querySelectorAll('.odetail:not([hidden])').length`)) === 1, 'відкритий лише один');
  assert((await ev(`${rowOf('Д23')}.getAttribute('aria-expanded')`)) === 'false', 'Д23 згорнуто');
  await ev(`${rowOf('Д10')}.click(); true`);
  assert((await ev(`document.querySelectorAll('.odetail:not([hidden])').length`)) === 0, 'повторний клік згортає');
});

await step('час по етапах: підказка з кількістю, середнім, мін і макс', async () => {
  await ev(`document.querySelector('.sbar').focus(); true`);
  const tip = await ev(`getComputedStyle(document.querySelector('.sbar__tip')).display + ' ' + document.querySelector('.sbar__tip').textContent`);
  assert(/^block \d+ (раз|рази|разів) · у середньому .+ · мін .+ · макс .+$/.test(tip), tip);
  assert((await text('#h-stages')) === 'Час по етапах', 'заголовок');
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
  assert(await ev(`getComputedStyle(document.querySelector('.nrow--head')).display === 'none' && document.querySelector('.ntable').scrollWidth <= document.querySelector('.ntable').clientWidth`), '«Зараз у роботі» — картками, без прокрутки вбік');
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

await step('штуки: у «Зараз у роботі» «X/Y шт (Z%)» зі смужкою; у «Час по замовленнях» відмітки між етапами', async () => {
  const api = (body) => fetch(BASE + '/api', { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
  const it = (await api({ action: 'login', login: 'ivan', password: 'dev-pass-123', with_board: false })).data.token;
  let b = (await api({ action: 'getBoard', token: it })).data;
  const a = b.active;
  assert(a, 'в Івана є активне замовлення');
  const e = () => ({ state: b.active.state, stage_id: b.active.stage.stage_id });
  b = (await api({ action: 'progress', token: it, order_key: a.order_key, delta: 4, qty_total: 10, expected: e(), client_action_id: 'd-q1-' + Date.now() })).data;
  await goto('');
  await waitFor(`!document.getElementById('dash-view').hidden && ${idle} && document.querySelector('#now-rows .nqty')`, 'штуки в блоці');
  const row = await ev(`(function(){var r=[].filter.call(document.querySelectorAll('#now-rows .nrow'), function(x){return x.querySelector('.nrow__num').textContent===${JSON.stringify(a.number)}})[0];
    return {st:r.querySelector('.nrow__state').textContent, bar:!!r.querySelector('.nbar[role=progressbar]'), w:r.querySelector('.nbar > span').style.width};})()`);
  assert(row.st.indexOf('в роботі') === 0 && row.st.indexOf('4/10 шт (40%)') > 0 && row.bar && row.w === '40%', 'рядок: ' + JSON.stringify(row));
  await shot('08-now-qty', 1440, 900);
  // +6 and finish: the order history shows the marks between the stages, in time order
  b = (await api({ action: 'progress', token: it, order_key: a.order_key, delta: 6, note: 'решта', expected: e(), client_action_id: 'd-q2-' + Date.now() })).data;
  b = (await api({ action: 'finish', token: it, order_key: a.order_key, expected: e(), client_action_id: 'd-q3-' + Date.now() })).data;
  await goto('');
  await waitFor(`!document.getElementById('dash-view').hidden && ${idle} && document.querySelectorAll('button.orow').length`, 'огляд');
  await ev(`[].filter.call(document.querySelectorAll('button.orow'), function(x){return x.querySelector('.c-no').textContent===${JSON.stringify(a.number)}})[0].click(); true`);
  await waitFor(`document.querySelector('.odetail:not([hidden]) .step--qty')`, 'відмітки в історії');
  const steps = await ev(`[].map.call(document.querySelectorAll('.odetail:not([hidden]) .step'), function(s){return (s.classList.contains('step--qty')?'Q:':'S:') + s.querySelector('.step__name').textContent})`);
  const q = steps.filter((s) => s.startsWith('Q:'));
  assert(q.join('|') === 'Q:Готово +4 → 4/10 шт|Q:Готово +6 → 10/10 шт', 'відмітки: ' + steps.join(' | '));
  assert(steps[steps.length - 1].startsWith('Q:') || steps.indexOf(q[0]) > 0, 'між етапами: ' + steps.join(' | '));
  assert((await ev(`document.querySelectorAll('.odetail:not([hidden]) .tl__seg').length`)) === steps.length - q.length, 'у смужці часу лише етапи й паузи');
  const marks = await ev(`[].map.call(document.querySelectorAll('.odetail:not([hidden]) .tl__mark'), function(m){return m.textContent + '@' + m.style.left})`);
  assert(marks.length === 2 && marks[0].indexOf('+4@') === 0 && marks[1].indexOf('+6@') === 0 && parseFloat(marks[0].split('@')[1]) < parseFloat(marks[1].split('@')[1]), 'рамочки «+N» над смужкою по порядку: ' + marks.join(', '));
  await shot('09-order-qty', 1440, 1300);
  await shotEl('09b-timeline', '.odetail:not([hidden]) .tl');
});

await step('кольори етапів: один колір скрізь, легенда лише з видимих, «Інше» з розбивкою (часто, об\'єднання, ще N), стан згортання пам\'ятається; темна тема', async () => {
  const seeded = await (await fetch(BASE + '/__dev/demo?on=1')).json();
  assert(seeded.Orders > 25, 'демо: ' + JSON.stringify(seeded));
  await ev(`localStorage.removeItem('postobrobka_dash_other_open'); localStorage.setItem('postobrobka_theme', 'light'); true`);
  await goto('');
  await waitFor(`!document.getElementById('dash-view').hidden && ${idle} && document.querySelector('#other-toggle') && document.querySelectorAll('button.orow').length > 20`, 'огляд з демо');
  // The same type has one colour in the stage block, the legend, the mini strips and the steps.
  const col = (sel) => ev(`(function(){var e=document.querySelector(${JSON.stringify(sel)}); return e ? getComputedStyle(e).backgroundColor : 'немає ' + ${JSON.stringify(sel)};})()`);
  const tFilm = 'rgb(18, 112, 140)';
  const sbFilm = await ev(`(function(){var r=[].filter.call(document.querySelectorAll('#stages .sbar'), function(x){return x.querySelector('.sbar__name').textContent==='Поклейка плівки'})[0]; return getComputedStyle(r.querySelector('.sbar__sw')).backgroundColor + '|' + getComputedStyle(r.querySelector('.sbar__fill')).backgroundColor;})()`);
  assert(sbFilm === tFilm + '|' + tFilm, '«Час по етапах»: ' + sbFilm);
  const lg = await ev(`[].map.call(document.querySelectorAll('#legend .legend__item'), function(x){var s=x.querySelector('.legend__sw'); return x.textContent + '=' + (s ? getComputedStyle(s).backgroundColor : '')})`);
  assert(lg.indexOf('Поклейка плівки=' + tFilm) >= 0 && lg.slice(-3).map((x) => x.split('=')[0]).join('|') === 'Інше|Пауза|+NГотово частину', 'легенда: ' + lg.join(' · '));
  const shown = await ev(`(function(){var s={}; [].forEach.call(document.querySelectorAll('.mstrip__seg'), function(x){ s[(x.getAttribute('title')||'').split(' · ')[0].replace(/^Інше: .*/, 'Інше').replace(/^Пауза: .*/, 'Пауза')] = 1; }); return Object.keys(s);})()`);
  assert(lg.slice(0, -3).every((x) => shown.indexOf(x.split('=')[0]) >= 0), 'у легенді лише етапи, що є в рядках: ' + lg.join(' · ') + ' / ' + shown.join(', '));
  const mini = await ev(`(function(){var x=[].filter.call(document.querySelectorAll('.mstrip__seg'), function(e){return (e.title||'').indexOf('Поклейка плівки ·')===0})[0]; return getComputedStyle(x).backgroundColor;})()`);
  assert(mini === tFilm, 'міні-смужка: ' + mini);
  const oth = await ev(`(function(){var x=[].filter.call(document.querySelectorAll('.mstrip__seg'), function(e){return (e.title||'').indexOf('Інше: ')===0})[0]; return x ? x.title + '|' + getComputedStyle(x).backgroundImage.slice(0, 25) : 'немає';})()`);
  assert(/^Інше: .+ · .+ · .+\|repeating-linear-gradient/.test(oth), '«Інше» — сіре зі штрихуванням, підказка з текстом, часом і працівником: ' + oth);
  const pz = await ev(`(function(){var x=document.querySelector('.mstrip__seg.sc--pause'); return x ? x.title + '|' + getComputedStyle(x).backgroundColor : 'немає';})()`);
  assert(/^Пауза: .+ · .+\|rgb\(224, 138, 46\)$/.test(pz), 'пауза — помаранчева, з причиною й тривалістю: ' + pz);
  // «Інше»: expanded by default, top 5 by time, «часто» from 5, case and spaces merged.
  assert((await ev(`document.getElementById('other-toggle').getAttribute('aria-expanded')`)) === 'true', 'розгорнуто');
  const rows = await ev(`[].map.call(document.querySelectorAll('#other-list .olist__row'), function(r){return r.querySelector('.olist__name').textContent + ' ' + r.querySelector('.olist__n').textContent + (r.querySelector('.olist__often') ? ' часто' : '')})`);
  assert(rows.length <= 5 && rows.indexOf('Монтаж кріплень ×7 часто') >= 0 && rows.indexOf('Пакування ×5 часто') >= 0 && rows.indexOf('Фарбування торців ×4') >= 0, 'написи: ' + rows.join(' | '));
  const secs = await ev(`[].map.call(document.querySelectorAll('#other-list .olist__row'), function(r){return r.title})`);
  assert(secs.length >= 3, 'є підказки');
  if (await ev(`!!document.getElementById('other-more')`)) {
    const more = await text('#other-more');
    assert(/^▾ Показати всі \d+ запис(и|ів)? \(ще \d+ різн(ий|і|их)\)$/.test(more), 'кнопка: ' + more);
    await click('#other-more');
    await waitFor(`document.querySelectorAll('#other-list .olist__row').length > 5`, 'усі написи');
    const all = await ev(`[].map.call(document.querySelectorAll('#other-list .olist__row'), function(r){return r.querySelector('.olist__name').textContent + ' ' + r.querySelector('.olist__n').textContent})`);
    assert(all.filter((x) => /^свердління отворів/i.test(x)).length === 1 && all.some((x) => /^свердління отворів ×2$/i.test(x)), '«свердління отворів» різного регістру — один рядок: ' + all.join(' | '));
  }
  await shot('10-stage-colors', 1440, 2300);
  await shotEl('10b-stages', '#stages');
  await shotEl('10c-legend', '.orders');
  await click('#other-toggle');
  await waitFor(`document.getElementById('other-list').hidden`, 'згорнуто');
  await goto('');
  await waitFor(`!document.getElementById('dash-view').hidden && ${idle} && document.querySelector('#other-toggle')`, 'після оновлення');
  assert((await ev(`document.getElementById('other-toggle').getAttribute('aria-expanded') === 'false' && document.getElementById('other-list').hidden`)), 'згорнутий стан запам\'ятався');
  await click('#other-toggle');
  // An order with «Інше», a pause and marks: the timeline in the expanded row.
  await ev(`(function(){var b=[].filter.call(document.querySelectorAll('button.orow'), function(x){var s=x.querySelectorAll('.mstrip__seg'); return [].some.call(s, function(e){return e.classList.contains('sc--other')}) && [].some.call(s, function(e){return e.classList.contains('sc--pause')})})[0]
    || [].filter.call(document.querySelectorAll('button.orow'), function(x){return x.querySelector('.mstrip__seg.sc--other')})[0]; b.click(); return true;})()`);
  await waitFor(`document.querySelector('.odetail:not([hidden]) .tl__seg')`, 'таймлайн');
  const ax = await ev(`[].map.call(document.querySelectorAll('.odetail:not([hidden]) .tl__tick'), function(t){return t.textContent})`);
  assert(ax.length === 7 && ax.every((x) => /^\d\d:\d\d/.test(x)), 'вісь часу: ' + ax.join(' '));
  const stepC = await ev(`(function(){var m=[].filter.call(document.querySelectorAll('.odetail:not([hidden]) .step'), function(s){return s.querySelector('.step__name').textContent.indexOf('Поклейка плівки')>=0})[0]; return m ? getComputedStyle(m.querySelector('.step__mark')).backgroundColor : '';})()`);
  assert(!stepC || stepC === tFilm, 'номер етапу в кольорі етапу: ' + stepC);
  await shot('11-order-colors', 1440, 1400);
  await shotEl('11b-timeline', '.odetail:not([hidden])');
  await ev(`localStorage.setItem('postobrobka_theme', 'dark'); true`);
  await goto('');
  await waitFor(`!document.getElementById('dash-view').hidden && ${idle} && document.querySelector('#other-toggle')`, 'темна тема');
  const dk = await ev(`(function(){var r=[].filter.call(document.querySelectorAll('#stages .sbar'), function(x){var n=x.querySelector('.sbar__name'); return n && n.textContent==='Поклейка плівки'})[0]; return getComputedStyle(r.querySelector('.sbar__fill')).backgroundColor;})()`);
  assert(dk === 'rgb(43, 179, 221)', 'темна тема — свій відтінок: ' + dk);
  await shot('12-stage-colors-dark', 1440, 2300);
  await ev(`(function(){var b=[].filter.call(document.querySelectorAll('button.orow'), function(x){return x.querySelector('.mstrip__seg.sc--other')})[0]; b.click(); return true;})()`);
  await waitFor(`document.querySelector('.odetail:not([hidden]) .tl__seg')`, 'таймлайн у темній');
  await shot('13-order-colors-dark', 1440, 1400);
  await shotEl('13b-timeline-dark', '.odetail:not([hidden])');
  await shotEl('12b-stages-dark', '#stages');
  await shot('14-stage-colors-phone', 390, 2600);
  await ev(`localStorage.setItem('postobrobka_theme', 'light'); true`);
  await fetch(BASE + '/__dev/demo?on=0');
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
await ws.close();
cleanup();
process.exit(failed ? 1 : 0);
