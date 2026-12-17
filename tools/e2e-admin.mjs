// Checks of the «Налаштування» tab (admin panel) in a real browser (headless Firefox from Playwright; tools/browser.mjs).
// Starts the local server of the worker app repository (Apps Script imitation, test data) that also serves this dashboard.
// Needs both repositories side by side:  …/postobrobka-app  and  …/postobrobka-dashboard
// Run: node tools/e2e-admin.mjs        (APP_DIR=<path to postobrobka-app>, once: npm install && npx playwright install firefox, SHOTS=<folder for screenshots>)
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
const PORT = 8793, DBG = 9344;
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.SHOTS || '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
function cleanup() { procs.forEach((p) => { try { p.kill(); } catch (e) { /* already closed */ } }); }
process.on('exit', cleanup);

procs.push(spawn(process.execPath, [devServer], {
  env: { ...process.env, PORT: String(PORT), API_DELAY_MS: 50, DASH_DIR: path.join(here, '..', 'web') }, stdio: 'ignore'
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

const PASS = 'dev-pass-123';
const login = async (l, p) => {
  await ev(`document.getElementById('login-login').value=${JSON.stringify(l)}; document.getElementById('login-password').value=${JSON.stringify(p)}; true`);
  await click('#login-submit');
};
const api = (body) => fetch(BASE + '/api', { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
async function tokenOf(l, p = PASS) { return (await api({ action: 'login', login: l, password: p, with_board: false })).data.token; }
const idleMain = `!document.getElementById('main').classList.contains('is-loading')`;
const adminView = `!document.getElementById('admin-view').hidden`;
const amain = (sel) => `document.querySelector('#a-main ${sel}')`;
async function logoutUi() { await click('#btn-logout'); await waitFor(`!document.getElementById('login-view').hidden`, 'форма входу'); }
async function setVal(sel, v) {
  await ev(`(function(){var e=document.querySelector(${JSON.stringify(sel)}); if(!e) throw new Error('немає ' + ${JSON.stringify(sel)});
    e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true})); return true;})()`);
}
async function submit(sel) { await ev(`(function(){var f=document.querySelector(${JSON.stringify(sel)}); f.requestSubmit(); return true;})()`); }
/** «16.12.2026 17:45» in Kyiv time for a moment (ms), computed by the browser. */
const kyivStr = (ms) => ev(`(function(){var p={}; new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
  .formatToParts(new Date(${ms})).forEach(function(x){p[x.type]=x.value}); return p.day+'.'+p.month+'.'+p.year+' '+p.hour+':'+p.minute;})()`);

await step('менеджер без доступу: вкладки «Налаштування» немає, #admin веде на огляд', async () => {
  await goto('');
  await waitFor(`!document.getElementById('login-view').hidden`, 'форма');
  await login('boss', PASS);
  await waitFor(`!document.getElementById('dash-view').hidden`, 'дашборд');
  assert(await ev(`document.getElementById('tabs').hidden`), 'вкладки сховано');
  await ev(`location.hash = '#admin/people'; true`);
  await sleep(300);
  assert(await ev(`!document.getElementById('overview-view').hidden && document.getElementById('admin-view').hidden`), 'адмінку не показано');
  const r = await api({ action: 'adminPeople', token: await ev(`localStorage.getItem('postobrobka_dash_token')`) });
  assert(r.error === 'forbidden', 'сервер відмовляє: ' + JSON.stringify(r));
  await logoutUi();
});

await step('адмін: вкладка є, «Люди» — таблиця, себе вимкнути не можна', async () => {
  await login('admin', PASS);
  await waitFor(`!document.getElementById('tabs').hidden`, 'вкладки');
  assert((await text('#user-label')).indexOf('admin') > 0, 'хто увійшов: ' + await text('#user-label'));
  await click('[data-tab=admin]');
  await waitFor(`${adminView} && document.querySelectorAll('#a-main .prow:not(.prow--head)').length >= 4`, 'люди');
  await shot('admin-people');
  await click('[data-act=edit-person][data-login=admin]');
  assert(await ev(`document.querySelector('[data-act=form-active]').disabled && document.querySelector('[data-act=role][data-role=worker]').disabled`), 'власні роль і стан заблоковано');
  await click('[data-act=cancel-form]');
});

let tmpPass = '';
await step('адмін додає менеджера з доступом; той входить з тимчасовим паролем → новий пароль', async () => {
  await click('[data-act=add-person]');
  await setVal('[data-form=person] [name=name]', 'Тест Менеджер');
  await setVal('[data-form=person] [name=login]', 'e2e_mgr');
  await click('[data-act=role][data-role=manager]');
  await click('[data-act=form-access]');
  tmpPass = await ev(`document.querySelector('[data-form=person] [name=password]').value`);
  assert(tmpPass.length >= 8, 'згенеровано: ' + tmpPass);
  await shot('admin-person-form');
  await submit('[data-form=person]');
  await waitFor(`[].some.call(document.querySelectorAll('#a-main .prow'), function(r){return r.textContent.indexOf('e2e_mgr')>=0 && r.textContent.indexOf('тимч. пароль')>=0})`, 'новий рядок');
  assert((await text('#a-flash')).indexOf(tmpPass) > 0, 'пароль показано адміну');
  await logoutUi();
  await login('e2e_mgr', tmpPass);
  await waitFor(`!document.getElementById('pass-view').hidden`, 'екран нового пароля');
  await shot('admin-pass-view', 1440, 900);
  await setVal('#pass-new', 'short'); await setVal('#pass-again', 'short');
  await submit('#pass-form');
  await waitFor(`!document.getElementById('pass-error').hidden`, 'помилка короткого');
  await setVal('#pass-new', 'NewPass-2026'); await setVal('#pass-again', 'NewPass-2026');
  await submit('#pass-form');
  await waitFor(`!document.getElementById('dash-view').hidden && !document.getElementById('tabs').hidden`, 'дашборд з вкладкою');
  await logoutUi();
  await login('e2e_mgr', tmpPass);
  await waitFor(`!document.getElementById('login-error').hidden`, 'старий пароль не діє');
  await login('e2e_mgr', 'NewPass-2026');
  await waitFor(`!document.getElementById('dash-view').hidden`, 'вхід новим паролем');
  await ev(`location.hash = '#admin/stages'; true`);
  await waitFor(`${adminView} && document.querySelectorAll('#a-main .litem').length`, 'менеджер з доступом бачить етапи');
});

await step('меню: 4 пункти; старі адреси ведуть на об\'єднані сторінки', async () => {
  const items = await ev(`[].map.call(document.querySelectorAll('.anav__item'), function(a){return a.textContent}).join('|')`);
  assert(items === 'Люди|Етапи / причини паузи|Замовлення|Журнали і параметри', 'пункти: ' + items);
  const cases = [['stages', 'lists', '#a-sec-stages'], ['reasons', 'lists', '#a-sec-reasons'], ['custom', 'lists', '#a-sec-custom'], ['other', 'lists', '#a-sec-other'],
    ['params', 'journals', '#a-sec-params'], ['audit', 'journals', '#a-sec-audit'], ['log', 'journals', '#a-sec-audit'], ['journals', 'journals', '#a-sec-journals']];
  for (const [old, page, sec] of cases) {
    await ev(`location.hash = '#admin/${old}'; true`);
    await waitFor(`location.hash === '#admin/${page}' && document.querySelector('${sec}') && document.querySelector('.anav__item[aria-current=page]').getAttribute('data-sec') === '${page}'`, old + ' → ' + page);
  }
  // the journals page holds all three cards
  assert(await ev(`!!(document.querySelector('#a-sec-journals') && document.querySelector('#a-sec-params') && document.querySelector('#a-sec-audit'))`), 'журнали, параметри, журнал змін на одній сторінці');
});

await step('картка журналу: «Прийнято в роботу» з журналу; не почато = доступні в застосунку', async () => {
  const tok = await ev(`localStorage.getItem('postobrobka_dash_token')`);
  const j = (await api({ action: 'adminJournals', token: tok })).data;
  const board = (await api({ action: 'getBoard', token: await tokenOf('ivan') })).data;
  const avail = board.available.filter((o) => o.month === j.current.month).length;
  assert(j.current.accepted > 0 && j.current.accepted === j.current.started + j.current.notStarted, 'числа: ' + JSON.stringify(j.current));
  assert(j.current.notStarted === avail, 'ще не почато ' + j.current.notStarted + ' = доступних у застосунку ' + avail);
  const shown = await ev(`document.querySelector('#a-sec-journals [data-accepted]').textContent`);
  assert(shown === String(j.current.accepted), 'на картці ' + shown);
});

await step('етапи: додати, перейменувати (історія теж), вимкнути, змінити порядок', async () => {
  await ev(`location.hash = '#admin/lists'; true`);
  await waitFor(`${adminView} && document.querySelectorAll('[data-list=stages] .litem').length`, 'етапи');
  const before = await ev(`[].map.call(document.querySelectorAll('[data-list=stages] .litem'), function(l){return l.getAttribute('data-name')})`);
  await setVal('[data-form=add-item][data-kind=stages] [name=name]', 'Е2Е етап');
  await submit('[data-form=add-item][data-kind=stages]');
  await waitFor(`document.querySelector('[data-list=stages] .litem[data-name="Е2Е етап"]')`, 'додано');
  await click('[data-list=stages] .litem[data-name="Е2Е етап"] [data-act=rename]');
  await setVal('[data-form=rename] [name=name]', 'Е2Е етап 2');
  await submit('[data-form=rename]');
  await waitFor(`document.querySelector('[data-list=stages] .litem[data-name="Е2Е етап 2"]')`, 'перейменовано');
  await click('[data-list=stages] .litem[data-name="Е2Е етап 2"] [data-act=item-toggle]');
  await waitFor(`document.querySelector('[data-list=stages] .litem--off[data-name="Е2Е етап 2"]')`, 'вимкнено');
  // keyboard reorder: the first stage goes one down
  await ev(`document.querySelector('[data-list=stages] .litem [data-act=grip]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true})); true`);
  await waitFor(`document.querySelectorAll('[data-list=stages] .litem')[1].getAttribute('data-name') === ${JSON.stringify(before[0])}`, 'порядок');
  await sleep(400);
  const lists = await api({ action: 'adminLists', token: await ev(`localStorage.getItem('postobrobka_dash_token')`) });
  assert(lists.data.stages[1].name === before[0], 'порядок збережено на сервері');
  const board = await api({ action: 'getBoard', token: await tokenOf('ivan') });
  const names = (board.data.stageTypes || board.data.lists?.stages || []).map((x) => x.name || x);
  assert(names.length && names.indexOf('Е2Е етап 2') < 0, 'вимкненого немає у виборі застосунку: ' + names.join(', '));
  await shot('admin-lists');
});

const KEY = '2026-12/Д31';
await step('замовлення: «схоже, забули завершити» → виправити кінець, пауза, перерахунок і журнал змін', async () => {
  await fetch(BASE + '/__dev/reset?key=' + encodeURIComponent(KEY));
  const st = await api({ action: 'start', token: await tokenOf('olena'), order_key: KEY, stage_type: 'Поклейка плівки', client_action_id: 'e2e-' + Date.now() });
  assert(st.ok, 'старт: ' + JSON.stringify(st));
  await logoutUi();
  await login('admin', PASS);
  await waitFor(`!document.getElementById('dash-view').hidden`, 'дашборд');
  await ev(`location.hash = '#admin/orders'; true`);
  await waitFor(`${amain('[data-form=find]')}`, 'пошук');
  await setVal('[data-form=find] [name=q]', 'Д31');
  await submit('[data-form=find]');
  await waitFor(`${amain('.ostep')}`, 'етапи замовлення');
  // the stage is 5 h long → warning
  await click('[data-act=fix][data-key^="stage:"]');
  const start5 = await kyivStr(Date.now() - 5 * 3600e3);
  await setVal('[data-form=fix] [name=start]', start5);
  await setVal('[data-form=fix] [name=reason]', 'е2е: почали раніше');
  await submit('[data-form=fix]');
  await waitFor(`${amain('.ostep--long')} && ${amain('.ostep--long')}.textContent.indexOf('схоже, забули завершити')>=0`, 'попередження про довгий етап');
  await shot('admin-order-long');
  // overlap/validation in the form: end before start
  await click('.ostep--long [data-act=fix]');
  await setVal('[data-form=fix] [name=end]', await kyivStr(Date.now() - 6 * 3600e3));
  assert((await ev(`document.querySelector('[data-diff]').textContent`)).indexOf('пізніше') >= 0, 'було → стане бачить помилку');
  const end = await kyivStr(Date.now() - 4 * 3600e3);
  await setVal('[data-form=fix] [name=end]', end);
  const diff = await ev(`document.querySelector('[data-diff]').textContent`);
  assert(/Було 5 год.*стане1 год 00 хв/.test(diff), 'було → стане: ' + diff);
  await setVal('[data-form=fix] [name=reason]', 'е2е: забув натиснути');
  await submit('[data-form=fix]');
  await waitFor(`document.querySelector('[data-form=fix] [data-err]:not([hidden])')`, 'потрібен вибір «що далі»');
  await shot('admin-order-fix');
  await ev(`document.querySelector('[data-form=fix] [name=then][value=pause]').click(); true`);
  await submit('[data-form=fix]');
  await waitFor(`!${amain('[data-form=fix]')} && ${amain('.ohead')}.textContent.indexOf('на паузі')>=0`, 'на паузі після виправлення');
  const v = await api({ action: 'adminOrder', token: await ev(`localStorage.getItem('postobrobka_dash_token')`), order_key: KEY });
  assert(!(await ev(`!!${amain('.ostep--long')}`)), 'попередження зникло: ' + JSON.stringify(v.data.stages.concat(v.data.pauses)));
  assert(v.data.stages[0].work_sec === 3600 && v.data.order.state === 'paused', 'робота етапу = ' + v.data.stages[0].work_sec);
  // reset with confirmation
  await click('[data-act=reset]');
  await setVal('[data-form=reset] [name=confirm]', 'Д30');
  await submit('[data-form=reset]');
  await waitFor(`document.querySelector('.areset [data-err]:not([hidden])')`, 'неправильне підтвердження');
  await setVal('[data-form=reset] [name=confirm]', 'Д31');
  await submit('[data-form=reset]');
  await waitFor(`!${amain('.ohead')} && document.getElementById('a-flash').textContent.indexOf('Скинуто')>=0`, 'скинуто');
});

await step('журнал змін: записи адміна, фільтр за людиною', async () => {
  await ev(`location.hash = '#admin/audit'; true`);
  await waitFor(`${amain('#a-sec-audit .lrow:not(.lrow--head)')}`, 'журнал змін');
  const all = await ev(`document.querySelector('#a-sec-audit').textContent`);
  ['Додано людину', 'Виправлено час', 'Скинуто замовлення', 'Перейменовано етап', 'Причина: е2е: забув натиснути'].forEach((s) => assert(all.indexOf(s) >= 0, 'немає «' + s + '»'));
  await ev(`document.querySelector('[data-form=audit] [name=login]').value = 'e2e_mgr'; true`);
  await submit('[data-form=audit]');
  await waitFor(`document.querySelector('#a-sec-audit').textContent.indexOf('Скинуто замовлення') < 0`, 'фільтр');
  assert((await ev(`document.querySelector('#a-sec-audit').textContent`)).indexOf('Перейменовано етап') >= 0, 'дії e2e_mgr лишились');
  await shot('admin-journals');
});

await step('параметри: збереження й перевірка значень', async () => {
  await setVal('[data-form=params] [name=app_poll_seconds]', '5');
  await submit('[data-form=params]');
  await waitFor(`document.querySelector('[data-form=params] [data-err]:not([hidden])')`, 'відмова для 5 с');
  await setVal('[data-form=params] [name=app_poll_seconds]', '45');
  await setVal('[data-form=params] [name=timezone]', 'Mars/Base');
  await submit('[data-form=params]');
  await waitFor(`((document.querySelector('[data-form=params] [data-err]:not([hidden])')||{}).textContent||'').indexOf('не часовий пояс')>=0`, 'відмова для Mars/Base');
  const tz = (await api({ action: 'adminSettings', token: await ev(`localStorage.getItem('postobrobka_dash_token')`) })).data.values;
  assert(tz.timezone === 'Europe/Kyiv' && tz.app_poll_seconds === 30, 'нічого не збережено: ' + JSON.stringify(tz));
  await setVal('[data-form=params] [name=timezone]', 'Europe/Kyiv');
  await submit('[data-form=params]');
  await waitFor(`document.getElementById('a-flash').textContent.indexOf('Параметри збережено')>=0`, 'збережено');
  const b = await api({ action: 'getBoard', token: await tokenOf('ivan') });
  assert(b.data.pollSec === 45, 'pollSec у застосунку: ' + b.data.pollSec);
});

await step('вимкнена людина не входить і втрачає сесію', async () => {
  const t = await tokenOf('e2e_mgr', 'NewPass-2026');
  await ev(`location.hash = '#admin/people'; true`);
  await waitFor(`document.querySelector('[data-act=edit-person][data-login=e2e_mgr]')`, 'люди');
  await click('[data-act=edit-person][data-login=e2e_mgr]');
  await click('[data-act=form-active]');
  await submit('[data-form=person]');
  await waitFor(`[].some.call(document.querySelectorAll('#a-main .prow--off'), function(r){return r.textContent.indexOf('e2e_mgr')>=0})`, 'вимкнено');
  const r = await api({ action: 'getStats', token: t, from: '2026-12-01', to: '2026-12-31' });
  assert(r.error === 'auth', 'сесію закрито: ' + JSON.stringify(r));
  const l = await api({ action: 'login', login: 'e2e_mgr', password: 'NewPass-2026' });
  assert(l.error, 'вхід заборонено');
});

await step('темна тема і телефон: адмінка без горизонтальної прокрутки сторінки', async () => {
  await ev(`document.documentElement.setAttribute('data-theme','dark'); location.hash = '#admin/stages'; true`);
  await waitFor(`${amain('.litem')}`, 'етапи');
  await shot('admin-lists-dark');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  assert(await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`), 'ширина ' + await ev(`document.documentElement.scrollWidth`));
  await shot('admin-lists-phone', 390, 844);
  await ev(`location.hash = '#admin/people'; true`);
  await waitFor(`${amain('.prow')}`, 'люди');
  assert(await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`), 'люди: ширина ' + await ev(`document.documentElement.scrollWidth`));
  await shot('admin-people-phone', 390, 844);
});

await step('логотип → «Огляд» з поточним місяцем, з будь-якого місця', async () => {
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const link = await ev(`(function(){var a=document.getElementById('logo-home'), s=getComputedStyle(a);
    return {tag:a.tagName, label:a.getAttribute('aria-label'), href:a.getAttribute('href'), cursor:s.cursor, deco:s.textDecorationLine};})()`);
  assert(link.tag === 'A' && link.label === 'На головну' && link.href && link.cursor === 'pointer' && link.deco === 'none', 'посилання: ' + JSON.stringify(link));
  // from settings, after moving to another period
  await ev(`location.hash = '#admin/orders'; true`);
  await waitFor(`${adminView}`, 'налаштування');
  await click('#logo-home');
  await waitFor(`!document.getElementById('overview-view').hidden && document.getElementById('admin-view').hidden && !location.hash`, 'огляд після логотипа');
  await click('[data-mode=week]');
  await click('#prev');
  await waitFor(idleMain, 'інший період');
  await click('#logo-home');
  await waitFor(`document.querySelector('[data-mode=month]').getAttribute('aria-pressed') === 'true' && document.getElementById('next').disabled`, 'поточний місяць');
  assert(await ev(`document.querySelector('[data-tab=overview]').getAttribute('aria-current') === 'page'`), 'вкладка «Огляд»');
});

await step('демо-дані: жовта стрічка на обох вкладках, у застосунку працівника їх немає', async () => {
  const seeded = await (await fetch(BASE + '/__dev/demo?on=1')).json();
  assert(seeded.Orders === 39 && seeded.live === 14 && !seeded.skipped.length, 'додано: ' + JSON.stringify(seeded));
  await goto('');
  await waitFor(`!document.getElementById('dash-view').hidden && !document.getElementById('demo-banner').hidden`, 'стрічка на огляді');
  assert((await text('#demo-banner')).indexOf('Постобробка → Видалити демо-дані') >= 0, 'текст стрічки');
  await ev(`window.__P = true`).catch(() => {});
  await waitFor(`document.querySelectorAll('button.orow').length >= 20 && !document.getElementById('main').classList.contains('is-loading')`, 'демо на огляді');
  // «Зараз у роботі»: the live demo orders with every kind of count
  await waitFor(`document.querySelectorAll('#now-rows .nrow').length >= 6`, 'живі демо в «Зараз у роботі»');
  if (await ev(`!!document.querySelector('#now-more:not([hidden])')`)) { await click('#now-more'); await waitFor(`document.querySelectorAll('#now-rows .nrow').length > 10`, 'усі рядки'); }
  const now = await ev(`[].map.call(document.querySelectorAll('#now-rows .nrow'), function(r){return r.querySelector('.nrow__num').textContent + ' ' + r.querySelector('.nrow__state').textContent})`);
  const has = (num, s) => now.some((x) => x.indexOf(num + ' ') === 0 && x.indexOf(s) >= 0);
  assert(has('Д926', '35/120 шт (29%)') && has('Д927', '25/25 шт (100%)') && has('Д929', 'на паузі') && has('Д929', '20/50 шт') &&
    has('Д930', 'Чекаємо матеріал') && has('Д932', '0/30 шт') && has('Д928', '38/40 шт (95%)') &&
    has('Д939', '0/60 шт (0%)') && has('Д938', 'Демо-працівник') && has('Д938', 'в роботі'), 'рядки: ' + now.join(' | '));
  assert(!now.some((x) => (x.indexOf('Д930 ') === 0 || x.indexOf('Д938 ') === 0) && x.indexOf('шт') >= 0), 'без кількості — без штук');
  await shot('overview-demo', 1440, 2300);
  await click('#btn-theme');
  await waitFor(`document.documentElement.getAttribute('data-theme') === 'dark'`, 'темна тема');
  await shot('overview-demo-dark', 1440, 2300);
  await shot('overview-demo-phone', 390, 1800);
  // Admin → Orders: a demo order is shown with its count and history, but cannot be changed
  await ev(`location.hash = '#admin/orders'; true`);
  await waitFor(`${amain('[data-form=find]')}`, 'пошук');
  await setVal('[data-form=find] [name=q]', 'Д926');
  await submit('[data-form=find]');
  await waitFor(`${amain('.oqty__title')}`, 'кількість демо');
  assert((await text('#a-main .oqty__title')) === 'Кількість: 35/120 шт · 29%', await text('#a-main .oqty__title'));
  assert((await ev(`document.querySelectorAll('#a-main .oqty__row').length`)) === 3, 'три відмітки');
  await ev(`document.querySelector('#a-main .oqty__hist').open = true; true`);
  await shot('admin-demo-order-dark');
  await click('#btn-theme');
  await click('[data-act=qty-fix]');
  await setVal('[data-form=qty] [name=done]', '36');
  await setVal('[data-form=qty] [name=reason]', 'е2е: спроба змінити демо');
  await submit('[data-form=qty]');
  await waitFor(`((document.querySelector('[data-form=qty] [data-err]:not([hidden])')||document.getElementById('a-flash')||{}).textContent||'').indexOf('демо-замовлення')>=0`, 'демо змінити не можна');
  await shot('admin-demo-order');
  await setVal('[data-form=find] [name=q]', 'Д935');
  await submit('[data-form=find]');
  await waitFor(`${amain('.oqty__title')} && ${amain('.oqty__title')}.textContent.indexOf('60/60')>=0`, 'змінена загальна кількість');
  await ev(`document.querySelector('#a-main .oqty__hist').open = true; true`);
  await shot('admin-demo-order-total');
  await ev(`location.hash = ''; true`);
  await goto('');
  await waitFor(`!document.getElementById('dash-view').hidden && !document.getElementById('demo-banner').hidden`, 'огляд знову');
  await ev(`location.hash = '#admin/lists'; true`);
  await waitFor(`${adminView} && !document.getElementById('demo-banner').hidden && document.getElementById('demo-banner').offsetHeight > 0`, 'стрічка в налаштуваннях');
  await waitFor(`document.querySelectorAll('#a-sec-other .osug__item').length >= 3`, '«Часто вписують в «Інше»» з демо');
  const tok = await ev(`localStorage.getItem('postobrobka_dash_token')`);
  const ls0 = (await api({ action: 'adminLists', token: tok })).data;
  const taken = ls0.stages.map((x) => x.color);
  const free = ls0.palette.filter((p) => taken.indexOf(p.hex) < 0);
  assert(free.length >= 2, 'вільні кольори: ' + JSON.stringify(free));
  const sug = await ev(`[].map.call(document.querySelectorAll('#a-sec-other .osug__item'), function(li){return (li.classList.contains('osug__item--on') ? 'ON ' : '') + li.querySelector('.osug__text').textContent + ' | ' + li.querySelector('.amuted').textContent})`);
  assert(sug[0] === 'ON Монтаж кріплень | 7 разів · ' + sug[0].split(' · ')[1] + ' · запропонований колір: ' + free[0].name &&
    sug[1].indexOf('ON Пакування | 5 разів') === 0 && sug[1].endsWith('запропонований колір: ' + free[1].name) &&
    sug.some((x) => x.indexOf('Фарбування торців | 4 рази') === 0), 'пропозиції: ' + sug.join(' / '));
  await shotEl('admin-other-suggest', '#a-sec-other');
  // Palette: 10 colours, the taken ones with a dot, the current one marked; a pick is logged.
  await click('.litem[data-name="Поклейка плівки"] [data-act=color]');
  await waitFor(`document.querySelectorAll('.palette .palette__c').length === 10`, 'палітра');
  const pal = await ev(`({on: document.querySelector('.palette .is-on').getAttribute('data-color'), used: document.querySelectorAll('.palette .is-used').length})`);
  assert(pal.on === '#12708C' && pal.used >= 6, 'палітра: ' + JSON.stringify(pal));
  await shot('admin-palette');
  await shotEl('admin-palette-close', '#a-sec-stages');
  await click('.palette [data-color="#2B4F6B"]');
  await waitFor(`!document.querySelector('.palette') && document.getElementById('a-flash').textContent.indexOf('Колір «Поклейка плівки»: темний сланцевий')>=0`, 'колір змінено');
  let au = (await api({ action: 'adminAudit', token: tok })).data.rows.filter((r) => r.action === 'Змінено колір етапу')[0];
  assert(au && au.before === 'бірюзовий #12708C' && au.after === 'темний сланцевий #2B4F6B', 'журнал змін: ' + JSON.stringify(au));
  let st = (await api({ action: 'getStats', token: tok, from: '2026-12-01', to: '2026-12-31' })).data;
  assert(st.stageColors['Поклейка плівки'] === '#2B4F6B', 'дашборд отримує новий колір');
  await click('.litem[data-name="Поклейка плівки"] [data-act=color]');
  await click('.palette [data-color="#12708C"]');
  await waitFor(`!document.querySelector('.palette') && document.getElementById('a-flash').textContent.indexOf('бірюзовий')>=0`, 'колір назад');
  // Threshold: 51 refused, 4 → «Фарбування торців» is suggested too; back to 5.
  let r = await api({ action: 'adminSettingsSave', token: tok, values: { other_suggest_min: 51 } });
  assert(!r.ok && /від 1 до 50/.test(r.message), 'поріг 51: ' + JSON.stringify(r));
  r = await api({ action: 'adminSettingsSave', token: tok, values: { other_suggest_min: 4 } });
  assert(r.ok, 'поріг 4');
  let ls = (await api({ action: 'adminLists', token: tok })).data;
  assert(ls.otherSuggest.items.some((x) => x.text === 'Фарбування торців' && x.suggest), 'з порогом 4 — «Фарбування торців» пропонується');
  await api({ action: 'adminSettingsSave', token: tok, values: { other_suggest_min: 5 } });
  // «Додати як етап»: a new stage with the suggested colour, the «Інше» records count in it; delete → «Інше» again.
  await ev(`location.hash = '#admin/journals'; true`);
  await waitFor(`document.querySelector('#a-sec-params')`, 'параметри');
  await ev(`location.hash = '#admin/lists'; true`);
  await waitFor(`document.querySelector('#a-sec-other [data-act=promote-stage][data-text="Монтаж кріплень"]')`, 'кнопка');
  await click('#a-sec-other [data-act=promote-stage][data-text="Монтаж кріплень"]');
  await waitFor(`document.querySelector('.litem[data-name="Монтаж кріплень"]') && document.querySelector('.palette') && document.getElementById('a-flash').textContent.indexOf('додано як етап')>=0`, 'етап додано, палітра відкрита');
  const li = await ev(`(function(){var l=document.querySelector('.litem[data-name="Монтаж кріплень"]'); return l.querySelector('.litem__uses').textContent + '|' + getComputedStyle(l.querySelector('[data-act=color]')).backgroundColor;})()`);
  const rgb = 'rgb(' + [1, 3, 5].map((i) => parseInt(free[0].hex.slice(i, i + 2), 16)).join(', ') + ')';
  assert(li === '0 разів + з «Інше» 7|' + rgb, 'новий етап: ' + li + ' (чекали ' + rgb + ')');
  assert(!(await ev(`!!document.querySelector('#a-sec-other [data-text="Монтаж кріплень"]')`)), 'більше не пропонується');
  await shot('admin-promoted');
  const ib = (await api({ action: 'getBoard', token: await tokenOf('ivan') })).data;
  assert(ib.stageTypes.indexOf('Монтаж кріплень') >= 0, 'етап у списку працівника');
  st = (await api({ action: 'getStats', token: tok, from: '2026-12-01', to: '2026-12-31' })).data;
  const mk = st.byStage.filter((x) => x.type === 'Монтаж кріплень')[0];
  assert(mk && mk.count === 7 && mk.color === free[0].hex && !st.byStage.filter((x) => x.type === 'Інше')[0].other.some((o) => /монтаж/i.test(o.text)), '«Час по етапах»: Монтаж кріплень окремо: ' + JSON.stringify(mk));
  au = (await api({ action: 'adminAudit', token: tok })).data.rows.filter((x) => x.action === 'Додано етап з «Інше»')[0];
  assert(au && au.after.indexOf('зараховано: 7') >= 0, 'журнал змін: ' + JSON.stringify(au));
  await ev(`window.confirm = function(){ return true; }; true`);
  await click('.litem[data-name="Монтаж кріплень"] [data-act=remove-item]');
  await waitFor(`!document.querySelector('.litem[data-name="Монтаж кріплень"]') && document.querySelector('#a-sec-other [data-text="Монтаж кріплень"]')`, 'видалено — знову пропонується');
  st = (await api({ action: 'getStats', token: tok, from: '2026-12-01', to: '2026-12-31' })).data;
  assert(st.byStage.filter((x) => x.type === 'Інше')[0].other.some((o) => o.text === 'Монтаж кріплень' && o.count === 7), 'після видалення — знову «Інше»');
  await shot('admin-demo-lists');
  await click('#btn-theme');
  await shot('admin-demo-lists-dark');
  await click('.litem[data-name="Нарізання конструкції"] [data-act=color]');
  await shotEl('admin-palette-dark', '#a-sec-stages');
  await shot('admin-demo-lists-phone', 390, 2400);
  await ev(`document.querySelector('.palette .is-on').dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true})); true`);
  await waitFor(`!document.querySelector('.palette')`, 'Esc закриває палітру');
  await click('#btn-theme');
  const board = (await api({ action: 'getBoard', token: await tokenOf('ivan') })).data;
  assert(!/Д9[0-3]\d/.test(JSON.stringify(board)), 'getBoard без демо');
  const cleared = await (await fetch(BASE + '/__dev/demo?on=0')).json();
  assert(cleared.Orders === 39 && cleared.Progress === seeded.Progress && cleared.Pauses === seeded.Pauses, 'видалено: ' + JSON.stringify(cleared));
  await ev(`location.hash = ''; true`);
  await goto('');
  await waitFor(`!document.getElementById('dash-view').hidden && document.querySelectorAll('button.orow').length`, 'огляд');
  await waitFor(`document.getElementById('demo-banner').hidden`, 'стрічки немає після видалення');
});

await step('замовлення: кількість штук — видно X/Y та історію, виправлення з причиною → історія і журнал змін', async () => {
  await fetch(BASE + '/__dev/reset?key=' + encodeURIComponent(KEY));
  const ot = await tokenOf('olena');
  let b = await api({ action: 'start', token: ot, order_key: KEY, stage_type: 'Поклейка плівки', client_action_id: 'e2e-q-' + Date.now() });
  assert(b.ok, 'старт: ' + JSON.stringify(b));
  b = await api({ action: 'progress', token: ot, order_key: KEY, delta: 6, qty_total: 10, note: 'перші шість', expected: { state: 'in_progress', stage_id: b.data.active.stage.stage_id }, client_action_id: 'e2e-q1-' + Date.now() });
  assert(b.ok && b.data.active.qty_done === 6, 'відмітка: ' + JSON.stringify(b).slice(0, 200));
  await ev(`location.hash = '#admin/orders'; true`);
  await waitFor(`${amain('[data-form=find]')}`, 'пошук');
  await setVal('[data-form=find] [name=q]', 'Д31');
  await submit('[data-form=find]');
  await waitFor(`${amain('.oqty__title')}`, 'кількість');
  assert((await text('#a-main .oqty__title')) === 'Кількість: 6/10 шт · 60%', await text('#a-main .oqty__title'));
  assert((await text('#a-main .oqty__hist')).indexOf('перші шість') >= 0 && (await text('#a-main .oqty__hist')).indexOf('Олена') >= 0, 'історія');
  await click('[data-act=qty-fix]');
  await setVal('[data-form=qty] [name=done]', '11');
  await setVal('[data-form=qty] [name=reason]', 'е2е');
  await submit('[data-form=qty]');
  await waitFor(`document.querySelector('[data-form=qty] [data-err]:not([hidden])')`, 'готово > усього — помилка');
  await setVal('[data-form=qty] [name=done]', '5');
  await setVal('[data-form=qty] [name=reason]', '');
  await submit('[data-form=qty]');
  await waitFor(`(document.querySelector('[data-form=qty] [data-err]:not([hidden])')||{}).textContent === 'Вкажіть причину виправлення.'`, 'без причини — помилка');
  await setVal('[data-form=qty] [name=reason]', 'е2е: одна бракована');
  await shot('admin-order-qty-fix');
  await submit('[data-form=qty]');
  await waitFor(`!${amain('[data-form=qty]')} && document.getElementById('a-flash').textContent.indexOf('Кількість виправлено')>=0`, 'збережено');
  assert((await text('#a-main .oqty__title')) === 'Кількість: 5/10 шт · 50%', await text('#a-main .oqty__title'));
  assert((await text('#a-main .oqty__row')).indexOf('−1') >= 0 && (await text('#a-main .oqty__row')).indexOf('Виправлення: е2е: одна бракована') >= 0, 'історія: ' + await text('#a-main .oqty__row'));
  const tok = await ev(`localStorage.getItem('postobrobka_dash_token')`);
  const au = await api({ action: 'adminAudit', token: tok });
  const row = (au.data.rows || []).filter((r) => r.action === 'Виправлено кількість')[0];
  assert(row && row.before === '6/10 шт' && row.after === '5/10 шт' && row.reason === 'е2е: одна бракована', 'журнал змін: ' + JSON.stringify(row || au.data).slice(0, 300));
  await shot('admin-order-qty');
  await fetch(BASE + '/__dev/reset?key=' + encodeURIComponent(KEY));
});

await step('без помилок JavaScript у консолі', async () => {
  const real = errors.filter((e) => !/Failed to load resource|ERR_|fonts\.g/.test(e));
  assert(!real.length, real.join('\n   '));
});

console.log(failed ? `\n${failed} перевірок НЕ пройдено` : '\nУсі перевірки адмінки пройдено');
await ws.close();
cleanup();
process.exit(failed ? 1 : 0);
