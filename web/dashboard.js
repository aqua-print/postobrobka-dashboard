// dashboard.js — management dashboard: login, period, KPI, charts, orders table.
// Read-only: data is loaded on open and when the period changes (one getStats call each time).
(function () {
  'use strict';

  var THEME_KEY = 'postobrobka_theme'; // shared with the worker app
  var ROLES = ['manager', 'admin'];

  var $ = function (id) { return document.getElementById(id); };
  var P0 = window.__PERIOD__;
  var S = {
    mode: 'month',
    anchor: P0.today,     // any day inside the period
    today: P0.today,      // Kyiv «today»; the server's value wins once known
    stats: null,
    sig: '',
    seq: 0,               // late responses for an old period are dropped
    openKey: null,        // expanded order row
    retry: null
  };

  // ---------- Formatting ----------
  function pad(n) { return String(n).padStart(2, '0'); }
  /** «35 хв»; from one hour — «2 год 05 хв». */
  function dur(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60);
    if (!h && !m && sec > 0) return '< 1 хв';
    return h ? h + ' год ' + pad(m) + ' хв' : m + ' хв';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function times(n) {
    var a = n % 10, b = n % 100;
    return n + (a === 1 && b !== 11 ? ' раз' : a >= 2 && a <= 4 && (b < 12 || b > 14) ? ' рази' : ' разів');
  }
  var MONTHS = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень', 'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень'];
  var MONTHS_GEN = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
  var TZ = (function () { try { new Intl.DateTimeFormat('uk', { timeZone: 'Europe/Kyiv' }); return 'Europe/Kyiv'; } catch (e) { return 'Europe/Kiev'; } })();
  function kyiv(iso) {
    var p = {};
    new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(iso)).forEach(function (x) { p[x.type] = x.value; });
    return p;
  }
  function ddmm(ymd) { return ymd.slice(8, 10) + '.' + ymd.slice(5, 7); }
  function stamp(iso) { var p = kyiv(iso); return p.day + '.' + p.month + ', ' + p.hour + ':' + p.minute; }
  function span(a, b) {
    var x = kyiv(a), y = kyiv(b);
    var sameDay = x.day === y.day && x.month === y.month;
    return x.day + '.' + x.month + ', ' + x.hour + ':' + x.minute + ' – ' + (sameDay ? '' : y.day + '.' + y.month + ', ') + y.hour + ':' + y.minute;
  }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

  // ---------- Dates (yyyy-MM-dd strings, calendar math in UTC) ----------
  function parts(ymd) { return ymd.split('-').map(Number); }
  function addDays(ymd, n) { var p = parts(ymd); return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10); }
  function weekday(ymd) { var p = parts(ymd); var w = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay(); return w === 0 ? 7 : w; }
  function monthEnd(ymd) { var p = parts(ymd); return ymd.slice(0, 8) + pad(new Date(Date.UTC(p[0], p[1], 0)).getUTCDate()); }

  /** {from, to} for a mode around the anchor day. Week = Monday–Sunday, month = calendar month. */
  function range(mode, anchor) {
    if (mode === 'day') return { from: anchor, to: anchor };
    if (mode === 'week') { var mon = addDays(anchor, 1 - weekday(anchor)); return { from: mon, to: addDays(mon, 6) }; }
    return { from: anchor.slice(0, 8) + '01', to: monthEnd(anchor) };
  }
  function shift(dir) {
    if (S.mode === 'day') return addDays(S.anchor, dir);
    if (S.mode === 'week') return addDays(S.anchor, 7 * dir);
    var p = parts(S.anchor);
    return new Date(Date.UTC(p[0], p[1] - 1 + dir, 1)).toISOString().slice(0, 10);
  }
  function label(mode, r) {
    var a = parts(r.from), b = parts(r.to);
    if (mode === 'month') return cap(MONTHS[a[1] - 1]) + ' ' + a[0];
    if (mode === 'day') return a[2] + ' ' + MONTHS_GEN[a[1] - 1] + ' ' + a[0] + (r.from === S.today ? ', сьогодні' : '');
    if (a[1] === b[1]) return a[2] + '–' + b[2] + ' ' + MONTHS_GEN[a[1] - 1] + ' ' + a[0];
    return a[2] + ' ' + MONTHS_GEN[a[1] - 1] + (a[0] !== b[0] ? ' ' + a[0] : '') + ' – ' + b[2] + ' ' + MONTHS_GEN[b[1] - 1] + ' ' + b[0];
  }
  function periodWord(mode, r) {
    if (mode === 'month') return 'за ' + MONTHS[parts(r.from)[1] - 1];
    if (mode === 'week') return r.from <= S.today && S.today <= r.to ? 'за цей тиждень' : 'за тиждень';
    return r.from === S.today ? 'за сьогодні' : 'за ' + ddmm(r.from);
  }

  // ---------- Theme ----------
  function effectiveTheme() {
    var t = document.documentElement.getAttribute('data-theme');
    if (t) return t;
    return window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function paintThemeIcon() {
    var dark = effectiveTheme() === 'dark';
    $('theme-icon').innerHTML = dark
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
    $('btn-theme').setAttribute('aria-label', dark ? 'Світла тема' : 'Темна тема');
  }
  function toggleTheme() {
    var next = effectiveTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* ok */ }
    paintThemeIcon();
  }

  // ---------- Login ----------
  /** Pale «loading» state of the page. Always cleared when a load ends, is cancelled or data is shown. */
  function busy(on) {
    $('main').classList.toggle('is-loading', on);
    $('main').setAttribute('aria-busy', on ? 'true' : 'false');
  }

  // ---------- Who is logged in: header label and the «Налаштування» tab ----------
  var USER_KEY = (window.STORAGE_PREFIX || 'postobrobka_dash') + '_user';
  var ROLE_NAMES = { worker: 'worker', manager: 'manager', admin: 'admin' };
  function loadUser() { try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch (e) { return null; } }
  function saveUser(u) {
    if (!u) return;
    var cur = loadUser() || {};
    var next = { name: u.name || cur.name || '', role: u.role || cur.role || '', can_admin: u.can_admin == null ? !!cur.can_admin : !!u.can_admin };
    try { localStorage.setItem(USER_KEY, JSON.stringify(next)); } catch (e) { /* ok */ }
    paintUser();
  }
  function clearUser() { try { localStorage.removeItem(USER_KEY); } catch (e) { /* ok */ } }
  function paintUser() {
    var u = loadUser() || {};
    $('user-label').textContent = u.name ? u.name + ' · ' + (ROLE_NAMES[u.role] || u.role || '') : '';
    $('tabs').hidden = !u.can_admin;
    if (!$('dash-view').hidden) route(); // rights may have arrived (or gone) with this answer
  }

  // ---------- Tabs: #admin/... — settings, anything else — overview ----------
  function isAdminRoute() { return /^#admin(\/|$)/.test(location.hash); }
  var routed = '';
  /** Shows the view for the hash. force — on hashchange (a click on the same section reloads it). */
  function route(force) {
    var u = loadUser() || {};
    var admin = isAdminRoute() && !!u.can_admin;
    var key = admin ? location.hash : 'overview';
    if (!force && key === routed) return;
    routed = key;
    $('overview-view').hidden = admin;
    $('admin-view').hidden = !admin;
    [].forEach.call(document.querySelectorAll('[data-tab]'), function (a) {
      if ((a.getAttribute('data-tab') === 'admin') === admin) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    if (admin && window.Admin && !$('dash-view').hidden) window.Admin.open(location.hash.split('/')[1] || 'people');
    if (!admin && isAdminRoute() && u.role) history.replaceState(null, '', location.pathname + location.search); // no rights
  }

  // ---------- Temporary password ----------
  function showPass() {
    busy(false);
    $('dash-view').hidden = true;
    $('login-view').hidden = true;
    $('pass-view').hidden = false;
    $('pass-error').hidden = true;
    $('pass-user').value = (loadUser() || {}).login || '';
    setTimeout(function () { $('pass-new').focus(); }, 0);
  }
  function onPassSubmit(ev) {
    ev.preventDefault();
    var a = $('pass-new').value, b = $('pass-again').value, err = $('pass-error'), btn = $('pass-submit');
    function show(t) { err.textContent = t; err.hidden = false; }
    if (a.length < 8) return show('Щонайменше 8 символів.');
    if (a !== b) return show('Паролі не збігаються.');
    err.hidden = true;
    setLoading(btn, true);
    Api.call('changePassword', { password: a }).then(function (d) {
      $('pass-new').value = ''; $('pass-again').value = '';
      if (d && d.user) saveUser(d.user);
      $('pass-view').hidden = true;
      showDash();
      load();
    }, function (e) {
      if (e.code === 'auth') { showError(e); return; }
      show(e.code === 'network' ? 'Немає зв\'язку. Спробуйте ще раз.' : e.message);
    }).then(function () { setLoading(btn, false); });
  }

  function showLogin(message, html) {
    busy(false); // a cancelled load (logout, expired session) must not leave the page pale
    $('dash-view').hidden = true;
    $('pass-view').hidden = true;
    $('login-view').hidden = false;
    var e = $('login-error');
    if (message) { if (html) e.innerHTML = message; else e.textContent = message; e.hidden = false; } else e.hidden = true;
    setTimeout(function () { $('login-login').focus(); }, 0);
  }
  function showDash() {
    $('login-view').hidden = true;
    $('pass-view').hidden = true;
    $('dash-view').hidden = false;
    routed = '';
    paintUser();
  }
  function setLoading(btn, on) { btn.disabled = on; btn.classList.toggle('is-loading', on); }

  function noAccess() {
    var url = window.APP_URL;
    return 'Дашборд — для керівників. ' + (url ? '<a href="' + esc(url) + '">Відкрити застосунок працівника</a>' : '');
  }

  function onLoginSubmit(ev) {
    ev.preventDefault();
    var login = $('login-login').value.trim(), password = $('login-password').value;
    var err = $('login-error'), btn = $('login-submit');
    if (!login || !password) { err.textContent = 'Введіть логін і пароль'; err.hidden = false; return; }
    err.hidden = true;
    setLoading(btn, true);
    var t0 = performance.now();
    var r = range(S.mode, S.anchor);
    Api.call('login', { login: login, password: password, with_board: false, with_stats: r }).then(function (d) {
      if (ROLES.indexOf(d.role) < 0) {
        Api.setToken(d.token);
        Api.call('logout').catch(function () {});
        Api.lockAndClear();
        showLogin(noAccess(), true);
        return;
      }
      Api.setToken(d.token);
      $('login-password').value = '';
      saveUser({ name: d.name, role: d.role, can_admin: d.can_admin, login: login });
      if (d.must_change) { showPass(); return; }
      showDash();
      S.seq++; // anything still in flight from before the login is stale now
      busy(false);
      if (d.stats) { setStats(d.stats, r); Api.perfMark('open:login', performance.now() - t0); } else load();
    }).catch(function (e) {
      err.textContent = e.code === 'network' ? 'Немає зв\'язку. Перевірте інтернет і спробуйте ще раз.' : e.message;
      err.hidden = false;
    }).then(function () { setLoading(btn, false); });
  }

  function logout() {
    Api.call('logout').catch(function () {});
    S.seq++;
    Api.lockAndClear();
    clearUser();
    if (window.Admin) window.Admin.reset();
    $('demo-banner').hidden = true;
    S.stats = null; S.sig = '';
    showLogin();
  }

  // ---------- Data ----------
  function showError(e) {
    if (e.code === 'must_change') { showPass(); return; }
    if (e.code === 'auth') { S.seq++; Api.lockAndClear(); clearUser(); if (window.Admin) window.Admin.reset(); S.stats = null; showLogin(e.message && e.message.indexOf('вимкнено') >= 0 ? e.message : 'Сесія закінчилась. Увійдіть знову.'); return; }
    if (e.code === 'forbidden') { S.seq++; Api.lockAndClear(); showLogin(noAccess(), true); return; }
    $('err-text').textContent = e.code === 'network' ? 'Немає зв\'язку. Дані не оновлено.' : e.message;
    $('err-banner').hidden = false;
  }

  /** Loads the current period. promise — a request already in flight (from <head>). */
  function load(promise) {
    var r = range(S.mode, S.anchor);
    var seq = ++S.seq;
    busy(true);
    S.retry = function () { load(); };
    return (promise || Api.call('getStats', r)).then(function (d) {
      if (seq !== S.seq) return;
      $('err-banner').hidden = true;
      setStats(d, r);
    }, function (e) {
      if (seq !== S.seq) return;
      showError(e);
    }).then(function () {
      if (seq === S.seq) busy(false); // a newer load keeps the page pale until it ends
    });
  }

  /** Signature without serverTime: an identical fresh answer does not redraw the page. */
  function sig(d) { return JSON.stringify(d, function (k, v) { return k === 'serverTime' ? undefined : v; }); }

  function setStats(d, r, cached) {
    if (d.today) S.today = d.today;
    if (d.user && !cached) saveUser(d.user);
    $('demo-banner').hidden = !d.demo; // demo rows exist (Demo.gs): a yellow strip on every tab
    if (!cached) Api.saveBoard(d, Date.now());
    var s = sig(d);
    if (S.stats && s === S.sig) return;
    S.stats = d;
    S.sig = s;
    render(r);
  }

  // ---------- Render ----------
  function render(r) {
    var d = S.stats;
    renderPeriod();
    if (!d) return;
    renderCounts(d, r || range(S.mode, S.anchor));
    var k = d.kpi;
    $('k-avg').textContent = k.donePeriod ? dur(k.avgWorkSec) : '—';
    $('k-wait').textContent = k.donePeriod ? Math.round(k.waitShare * 100) + '%' : '—';
    renderNow(d);
    renderDays(d);
    renderStages(d);
    renderLegend(d);
    renderOrders(d);
  }

  // ---------- «Зараз у роботі»: current state, the same for every period ----------
  var NOW_FIRST = 10;
  var NOW_OPEN_KEY = (window.STORAGE_PREFIX || 'postobrobka_dash') + '_now_open';
  /** Collapsed / expanded is remembered in this browser; expanded by default. */
  function nowOpen() { try { return localStorage.getItem(NOW_OPEN_KEY) !== '0'; } catch (e) { return true; } }
  function paintNowOpen(open) {
    $('now-toggle').setAttribute('aria-expanded', open ? 'true' : 'false');
    $('now-body').hidden = !open;
  }
  function toggleNow() {
    var open = $('now-toggle').getAttribute('aria-expanded') !== 'true';
    try { localStorage.setItem(NOW_OPEN_KEY, open ? '1' : '0'); } catch (e) { /* private mode: only for this page */ }
    paintNowOpen(open);
  }
  function renderNow(d) {
    var c = d.current;
    $('now-card').hidden = !c; // an older server without the block
    if (!c) return;
    $('now-error').hidden = !c.error;
    $('now-table').hidden = !!c.error;
    $('now-more').hidden = true;
    $('now-total').textContent = c.error ? '—' : c.total;
    $('now-new').textContent = c.error ? '—' : c.notStarted;
    $('now-split').textContent = c.error ? '' : 'в роботі ' + c.inProgress + ' · на паузі ' + c.paused;
    $('now-late').hidden = !!c.error || !c.overdue;
    $('now-late').textContent = 'прострочено ' + (c.overdue || 0);
    if (c.error) return;
    if (!c.items.length) {
      $('now-rows').innerHTML = '<p class="empty">Зараз немає замовлень, прийнятих у роботу.</p>';
      return;
    }
    var since = function (iso) { return iso ? Math.max(0, (Date.now() - Date.parse(iso)) / 1000) : 0; };
    var list = S.nowAll ? c.items : c.items.slice(0, NOW_FIRST);
    $('now-rows').innerHTML = list.map(function (o) {
      var due = o.deadline_iso ? ddmm(o.deadline_iso) : (o.deadline || '—');
      var st;
      if (o.state === 'in_progress') {
        st = '<span class="nstate nstate--work">в роботі</span>' + (o.worker ? ' · ' + esc(o.worker) : '') +
          (o.stage ? ' · етап ' + esc(o.stage) : '') + (o.stage_from ? ' · ' + dur(since(o.stage_from)) : '');
      } else if (o.state === 'paused') {
        st = '<span class="nstate nstate--wait">на паузі</span>' + (o.pause ? ' · ' + esc(o.pause) : '') +
          (o.pause_from ? ' · чекає ' + dur(since(o.pause_from)) : '');
      } else {
        st = '<span class="nstate">не почато</span>';
      }
      if (o.qty_total) {
        var pc = Math.round(o.qty_done / o.qty_total * 100);
        st += ' · <span class="nqty">' + o.qty_done + '/' + o.qty_total + ' шт' + (o.state === 'in_progress' ? ' (' + pc + '%)' : '') + '</span>' +
          '<span class="nbar' + (o.state === 'paused' ? ' nbar--wait' : '') + '" role="progressbar" aria-label="Готово штук" aria-valuemin="0" aria-valuemax="' + o.qty_total +
          '" aria-valuenow="' + o.qty_done + '"><span style="width:' + pc + '%"></span></span>';
      }
      return '<div class="nrow" role="row" data-key="' + esc(o.order_key) + '">' +
        '<span role="cell" class="nrow__num">' + esc(o.number) + '</span>' +
        '<span role="cell" class="nrow__client">' + esc(o.client) + '</span>' +
        '<span role="cell" class="c-item" data-label="Виріб">' + esc(o.item) + '</span>' +
        '<span role="cell" class="nrow__due' + (o.overdue ? ' now__late' : '') + '" data-label="Здати до">' + esc(due) +
          (o.overdue ? '<span class="sr-only"> (прострочено)</span>' : '') + '</span>' +
        '<span role="cell" class="nrow__state" data-label="Стан">' + st + '</span>' +
      '</div>';
    }).join('');
    if (c.items.length > NOW_FIRST) {
      $('now-more').hidden = false;
      $('now-more').textContent = S.nowAll ? 'Показати перші ' + NOW_FIRST : 'Показати всі (' + c.items.length + ')';
    }
  }

  function num(x) { return String(x).replace('.', ','); }

  /**
   * The first two cards never show the same figure twice:
   * card 1 — always «today», note «yesterday» (or the week when «yesterday» is the chosen day);
   * card 2 — the chosen period; for «Day» the chosen day, and when that is today — the daily average of its week.
   */
  function renderCounts(d, r) {
    var k = d.kpi, yesterday = addDays(S.today, -1);
    // Older server (before doneYesterday / dayAvgWeek): take «yesterday» from the chart when it is there, else «—».
    if (k.doneYesterday == null) {
      var yb = (d.byDay || []).filter(function (x) { return x.date === yesterday; })[0];
      k.doneYesterday = yb ? yb.done : '—';
    }
    if (k.dayAvgWeek == null) k.dayAvgWeek = '—';
    var wk = k.weekOfPeriod || {};
    var thisWeek = wk.from && wk.from <= S.today && S.today <= wk.to;
    var avgText = 'у середньому за день ' + (thisWeek ? 'цього' : 'того') + ' тижня';
    var inWork = 'ще в роботі — ' + k.inProgress + ', на паузі — ' + k.paused;
    var dayMode = S.mode === 'day', chosen = r.from;

    $('k-today').textContent = k.doneToday;
    $('k-today-sub').textContent = dayMode && chosen === yesterday ? 'за цей тиждень — ' + k.doneWeek : 'вчора — ' + k.doneYesterday;

    if (dayMode && chosen === S.today) {
      $('k-period-label').textContent = cap(avgText);
      $('k-period').textContent = num(k.dayAvgWeek);
      $('k-period-sub').textContent = inWork;
    } else if (dayMode) {
      $('k-period-label').textContent = 'Завершено ' + (chosen === yesterday ? 'вчора, ' : '') + ddmm(chosen);
      $('k-period').textContent = k.donePeriod;
      $('k-period-sub').textContent = avgText + ' — ' + num(k.dayAvgWeek);
    } else {
      $('k-period-label').textContent = 'Завершено ' + periodWord(S.mode, r);
      $('k-period').textContent = k.donePeriod;
      $('k-period-sub').textContent = inWork;
    }
  }

  function renderPeriod() {
    var r = range(S.mode, S.anchor);
    $('period-label').textContent = label(S.mode, r);
    $('next').disabled = range(S.mode, shift(1)).from > S.today; // no future periods
    document.querySelectorAll('[data-mode]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-mode') === S.mode)); });
  }

  /** Bars: future days and weekends without completions are left out (as on the approved mockup). */
  function renderDays(d) {
    var sel = S.mode === 'day' ? d.period.to : '';
    var days = d.byDay.filter(function (x) { return !x.future && (x.done > 0 || !x.weekend || x.date === sel); });
    if (!days.length) { $('days').innerHTML = '<p class="empty">У цьому періоді ще немає днів.</p>'; return; }
    // Nothing finished in the period at all — a message instead of a row of zeros.
    var periodDays = days.filter(function (x) { return x.date >= d.period.from && x.date <= d.period.to; });
    if (!periodDays.some(function (x) { return x.done > 0; }) && !days.some(function (x) { return x.done > 0; })) {
      $('days').innerHTML = '<p class="empty bars__empty">Ще немає завершених замовлень за цей період</p>';
      return;
    }
    var max = Math.max.apply(null, days.map(function (x) { return x.done; }).concat([1]));
    $('days').innerHTML = days.map(function (x) {
      var cls = 'bar' + (x.done ? '' : ' bar--zero') + (sel && x.date !== sel ? ' bar--dim' : '') + (x.date === sel ? ' bar--sel' : '');
      var h = Math.round(x.done / max * 100);
      return '<div class="' + cls + '" title="' + esc(ddmm(x.date) + ': завершено ' + x.done) + '">' +
        '<span class="bar__n">' + x.done + '</span>' +
        '<span class="bar__col" style="height:' + h + '%"></span>' +
        '<span class="bar__d">' + ddmm(x.date) + '</span></div>';
    }).join('');
    alignDays();
  }

  /**
   * Narrow screens: the chart scrolls sideways and opens at the latest days. The left edge must not cut
   * a bar (and its date) in half: extra space after the last bar lets the first visible bar start at the edge.
   */
  function alignDays() {
    var el = $('days'), wrap = el.parentNode, PAD = 10, GAP = 6;
    el.style.paddingRight = '';
    wrap.scrollLeft = wrap.scrollWidth;
    if (wrap.scrollWidth <= wrap.clientWidth) return;
    var edge = wrap.getBoundingClientRect().left;
    var bars = el.querySelectorAll('.bar');
    for (var i = 0; i < bars.length; i++) {
      var r = bars[i].getBoundingClientRect();
      if (r.right <= edge) continue;
      if (r.left < edge - 0.5 && bars[i + 1]) {
        var shift = bars[i + 1].getBoundingClientRect().left - (edge + GAP); // next bar starts just after the edge
        el.style.paddingRight = (PAD + Math.ceil(shift)) + 'px';
        wrap.scrollLeft = wrap.scrollWidth;
      }
      break;
    }
  }

  var resizeTimer = 0;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { if ($('days').querySelector('.bar')) alignDays(); }, 150);
  });

  // ---------- Stage colours ----------
  // The server gives the light-theme colour of every stage type; the dark one comes from this map (CSS picks).
  var OTHER = 'Інше';
  var DARK_OF = { '#12708C': '#2BB3DD', '#4E9EB6': '#86D0E6', '#2F5F9E': '#5B8FD6', '#7193C6': '#9DB8E4', '#545C9C': '#9095DA',
    '#3F7F6E': '#5FB39C', '#84B2A4': '#A6D4C6', '#2B4F6B': '#4F7C9E', '#9DBBD9': '#B9CDE6', '#89C3D1': '#B3E2EC' };
  function colorOf(type) { return type && type !== OTHER && S.stats && S.stats.stageColors ? S.stats.stageColors[type] || '' : ''; }
  /** class + style for a coloured mark of a stage type («Інше» — grey hatched). */
  function paint(type) {
    var c = colorOf(type);
    return c ? { cls: 'sc', style: '--c:' + c + ';--cd:' + (DARK_OF[c] || c) } : { cls: 'sc sc--other', style: '' };
  }
  function attrs(p, extra) { return ' class="' + p.cls + (extra ? ' ' + extra : '') + '"' + (p.style ? ' style="' + p.style + (p.more || '') + '"' : (p.more ? ' style="' + p.more + '"' : '')); }
  function segTitle(x) {
    if (x.kind === 'pause') return 'Пауза: ' + x.name + ' · ' + dur(x.sec);
    return (x.type === OTHER ? 'Інше: ' + x.name : x.name) + ' · ' + dur(x.sec) + (x.worker ? ' · ' + x.worker : '');
  }
  function segPaint(x) { return x.kind === 'pause' ? { cls: 'sc sc--pause', style: '' } : paint(x.type || x.name); }

  /** Legend over the orders: the stage types in the shown orders (list order) + Інше, Пауза, «+N». */
  function renderLegend(d) {
    var seen = {};
    d.orders.forEach(function (o) { (o.timeline || []).forEach(function (x) { if (x.kind === 'stage') seen[x.type || x.name] = true; }); });
    var names = Object.keys(d.stageColors || {}).filter(function (n) { return seen[n]; });
    $('legend').innerHTML = names.map(function (n) {
      return '<span class="legend__item"><i' + attrs(paint(n), 'legend__sw') + '></i>' + esc(n) + '</span>';
    }).join('') +
      '<span class="legend__item"><i class="sc sc--other legend__sw"></i>Інше</span>' +
      '<span class="legend__item"><i class="sc sc--pause legend__sw"></i>Пауза</span>' +
      '<span class="legend__item"><i class="legend__n">+N</i>Готово частину</span>';
  }

  // ---------- «Час по етапах» ----------
  var OTHER_FIRST = 5;
  var OTHER_OPEN_KEY = (window.STORAGE_PREFIX || 'postobrobka_dash') + '_other_open';
  function otherOpen() { try { return localStorage.getItem(OTHER_OPEN_KEY) !== '0'; } catch (e) { return true; } }

  function renderStages(d) {
    if (!d.byStage.length) { $('stages').innerHTML = '<p class="empty">Закритих етапів за цей період немає.</p>'; return; }
    d.byStage.forEach(function (x) { if (x.totalSec == null) x.totalSec = (x.avgSec || 0) * (x.count || 0); }); // an answer saved before the update
    var max = Math.max.apply(null, d.byStage.map(function (x) { return x.totalSec; }).concat([1]));
    var w = function (sec) { return Math.max(2, Math.round(sec / max * 100)); };
    var hasOther = false;
    $('stages').innerHTML = d.byStage.map(function (x) {
      var tip = times(x.count) + ' · у середньому ' + dur(x.avgSec) + ' · мін ' + dur(x.minSec) + ' · макс ' + dur(x.maxSec);
      var p = paint(x.type);
      if (x.type !== OTHER) {
        return '<div class="sbar" tabindex="0" aria-label="' + esc(x.type + ': разом ' + dur(x.totalSec) + ', ' + tip) + '">' +
          '<i' + attrs(p, 'sbar__sw') + '></i><span class="sbar__name">' + esc(x.type) + '</span>' +
          '<span class="sbar__track"><span' + attrs({ cls: p.cls, style: p.style, more: ';width:' + w(x.totalSec) + '%' }, 'sbar__fill') + '></span></span>' +
          '<span class="sbar__val">' + dur(x.totalSec) + '</span>' +
          '<span class="sbar__tip" aria-hidden="true">' + esc(tip) + '</span></div>';
      }
      hasOther = true;
      var open = otherOpen(), list = x.other || [], all = S.otherAll;
      var shown = all ? list : list.slice(0, OTHER_FIRST);
      var subMax = Math.max.apply(null, list.map(function (o) { return o.totalSec; }).concat([1]));
      return '<div class="sbar sbar--other">' +
        '<button type="button" class="sbar__btn" id="other-toggle" aria-expanded="' + open + '" aria-controls="other-list">' +
        '<i class="sc sc--other sbar__sw"></i><span class="sbar__name"><b>Інше</b> <span class="sbar__cnt">' + recs(x.count) + '</span> <span class="sbar__chev" aria-hidden="true">▾</span></span>' +
        '<span class="sbar__track"><span class="sc sc--other sbar__fill" style="width:' + w(x.totalSec) + '%"></span></span>' +
        '<span class="sbar__val">' + dur(x.totalSec) + '</span></button>' +
        '<div class="olist" id="other-list"' + (open ? '' : ' hidden') + '>' + shown.map(function (o) {
          return '<div class="olist__row" title="' + esc(o.text + ': ' + times(o.count) + ', разом ' + dur(o.totalSec)) + '">' +
            '<span class="olist__text"><span class="olist__name">' + esc(o.text) + '</span> <span class="olist__n">×' + o.count + '</span>' +
            (o.frequent ? ' <span class="olist__often">часто</span>' : '') + '</span>' +
            '<span class="olist__track"><span class="olist__fill" style="width:' + Math.max(3, Math.round(o.totalSec / subMax * 100)) + '%"></span></span>' +
            '<span class="olist__val">' + dur(o.totalSec) + '</span></div>';
        }).join('') +
        (list.length > OTHER_FIRST ? '<button type="button" class="olist__more" id="other-more" aria-expanded="' + !!all + '">' +
          (all ? '▴ Показати перші ' + OTHER_FIRST : '▾ Показати всі ' + recs(x.count) + ' (ще ' + (list.length - OTHER_FIRST) + ' ' + plural(list.length - OTHER_FIRST, 'різний', 'різні', 'різних') + ')') + '</button>' : '') +
        '</div></div>';
    }).join('') + (hasOther ? '<p class="card__hint stage-note">Схожі написи «Інше» об\'єднуються без урахування регістру й пробілів. Сортування за часом.</p>' : '');
  }
  function plural(n, one, few, many) {
    var a = n % 10, b = n % 100;
    return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
  }
  function recs(n) { return n + ' ' + plural(n, 'запис', 'записи', 'записів'); }
  function onStagesClick(ev) {
    if (ev.target.closest('#other-toggle')) {
      var open = !otherOpen();
      try { localStorage.setItem(OTHER_OPEN_KEY, open ? '1' : '0'); } catch (e) { /* без пам'яті */ }
      renderStages(S.stats);
      $('other-toggle').focus();
    } else if (ev.target.closest('#other-more')) {
      S.otherAll = !S.otherAll;
      renderStages(S.stats);
      $('other-more').focus();
    }
  }

  var CHEV = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function renderOrders(d) {
    if (!d.orders.length) {
      $('orders').innerHTML = '<p class="empty" style="padding:0 8px">За цей період завершених замовлень немає.</p>';
      return;
    }
    if (!d.orders.some(function (o) { return o.order_key + '|' + o.finishedAt === S.openKey; })) S.openKey = null;
    $('orders').innerHTML = d.orders.map(function (o, i) {
      var key = o.order_key + '|' + o.finishedAt;
      var open = key === S.openKey;
      var total = o.workSec + o.waitSec;
      return '<button type="button" class="orow" role="row" data-i="' + i + '" aria-expanded="' + open + '" aria-controls="od-' + i + '">' +
        '<span class="c-chev" role="cell">' + CHEV + '</span>' +
        '<span class="c-no" role="cell">' + esc(o.number) + '</span>' +
        '<span class="c-client" role="cell">' + esc(o.client) + '</span>' +
        '<span class="c-item" role="cell">' + esc(o.item) + '</span>' +
        '<span class="c-num" role="cell">' + o.stages + '</span>' +
        '<span class="ww" role="cell">' + miniStrip(o) +
        '<span class="ww__label">' + dur(o.workSec) + ' / ' + (o.waitSec ? dur(o.waitSec) : '—') + '</span></span>' +
        '<span class="c-total" role="cell">' + dur(total) + '</span>' +
        '<span class="c-done" role="cell">' + stamp(o.finishedAt) + '</span>' +
        '</button>' +
        '<div class="odetail" id="od-' + i + '"' + (open ? '' : ' hidden') + '>' + (open ? detailHtml(o) : '') + '</div>';
    }).join('');
  }

  /**
   * Stages and pauses laid out on one line by their duration (gaps between them, e.g. nights, are left out);
   * a short piece still gets a visible width. pos(iso) — where a moment falls on that line, 0…1.
   */
  function layout(tl, minShare) {
    var segs = tl.filter(function (x) { return x.kind !== 'progress'; });
    var total = segs.reduce(function (s, x) { return s + x.sec; }, 0) || 1;
    var ws = segs.map(function (x) { return Math.max(x.sec, total * minShare); });
    var sum = ws.reduce(function (s, x) { return s + x; }, 0) || 1;
    var at = 0;
    var out = segs.map(function (x, i) { var r = { x: x, left: at / sum, width: ws[i] / sum }; at += ws[i]; return r; });
    function pos(iso) {
      var t = Date.parse(iso);
      for (var i = 0; i < out.length; i++) {
        var a = Date.parse(out[i].x.from), b = Date.parse(out[i].x.to);
        if (t <= b || i === out.length - 1) return t <= a ? out[i].left : out[i].left + out[i].width * Math.min(1, (t - a) / Math.max(1, b - a));
      }
      return 0;
    }
    /** The moment at a point of the line (for the time axis). */
    function timeAt(f) {
      for (var i = 0; i < out.length; i++) {
        if (f <= out[i].left + out[i].width || i === out.length - 1) {
          var a = Date.parse(out[i].x.from), b = Date.parse(out[i].x.to);
          return new Date(a + (b - a) * Math.max(0, Math.min(1, (f - out[i].left) / (out[i].width || 1)))).toISOString();
        }
      }
      return null;
    }
    return { segs: out, pos: pos, timeAt: timeAt };
  }
  function pct(f) { return (Math.round(f * 10000) / 100) + '%'; }
  function segHtml(r, cls) {
    var p = segPaint(r.x);
    return '<span class="' + cls + ' ' + p.cls + (r.x.open ? ' is-now' : '') + '" style="' + (p.style ? p.style + ';' : '') +
      'left:' + pct(r.left) + ';width:' + pct(r.width) + '" title="' + esc(segTitle(r.x)) + '"></span>';
  }
  function miniStrip(o) {
    var L = layout(o.timeline || [], 0.012);
    return '<span class="mstrip" aria-hidden="true">' + L.segs.map(function (r) { return segHtml(r, 'mstrip__seg'); }).join('') + '</span>';
  }

  function detailHtml(o) {
    var tl = o.timeline || [];
    var L = layout(tl, 0.006);
    var prevAt = -1, prevUp = true, anyUp = false;
    var marks = tl.filter(function (x) { return x.kind === 'progress'; }).map(function (x) {
      var label = x.delta > 0 ? '+' + x.delta : x.delta < 0 ? '−' + (-x.delta) : '=' + x.qtyTotal;
      var title = (x.delta ? (x.delta > 0 ? 'Готово +' + x.delta : 'Виправлено −' + (-x.delta)) : 'Усього змінено') + ' → ' + x.totalAfter + '/' + x.qtyTotal +
        ' шт · ' + stamp(x.from) + (x.worker ? ' · ' + x.worker : '') + (x.note ? ' · ' + x.note : '');
      var at = L.pos(x.from);
      // Marks close to each other: every second one goes a row higher, so the labels do not cover each other.
      var up = prevAt >= 0 && at - prevAt < 0.06 && !prevUp;
      prevAt = at; prevUp = up; anyUp = anyUp || up;
      return '<span class="tl__mark' + (up ? ' tl__mark--up' : '') + (x.delta < 0 ? ' tl__mark--minus' : '') + (at < 0.03 ? ' tl__mark--start' : at > 0.97 ? ' tl__mark--end' : '') + '" style="left:' + pct(at) + '" title="' + esc(title) + '"><b>' + label + '</b></span>';
    }).join('');
    var ticks = '';
    if (L.segs.length) {
      var N = 6;
      for (var k = 0; k <= N; k++) {
        var iso = L.timeAt(k / N), p = iso ? kyiv(iso) : null;
        var last = k === N && L.segs[L.segs.length - 1].x.open;
        ticks += '<span class="tl__tick" style="left:' + pct(k / N) + '">' + (p ? p.hour + ':' + p.minute : '') + (last ? ' · зараз' : '') + '</span>';
      }
    }
    var days = L.segs.length && kyiv(L.segs[0].x.from).day !== kyiv(L.segs[L.segs.length - 1].x.to).day;
    var qty = o.qtyTotal ? '<div class="tl__qty"><b>' + o.qtyDone + '/' + o.qtyTotal + ' шт</b><span class="tl__qbar"><span style="width:' +
      Math.min(100, Math.round(o.qtyDone / o.qtyTotal * 100)) + '%"></span></span><span class="amuted">' + Math.round(o.qtyDone / o.qtyTotal * 100) + '%</span></div>' : '';
    var strip = '<div class="tl' + (marks ? ' tl--marks' : '') + (anyUp ? ' tl--marks2' : '') + '" aria-hidden="true">' + marks +
      '<div class="tl__bar">' + L.segs.map(function (r) { return segHtml(r, 'tl__seg'); }).join('') + '</div>' +
      '<div class="tl__axis">' + ticks + '</div>' +
      (days ? '<p class="tl__note">Лише час етапів і пауз — перерви між ними (ніч, вихідні) не показано.</p>' : '') + qty + '</div>';
    var steps = '<ol class="steps">' + tl.map(function (x) {
      if (x.kind === 'progress') {
        // A mark of pieces done: a point in time between the stages.
        var what = x.delta ? (x.delta > 0 ? 'Готово +' + x.delta : 'Виправлено −' + (-x.delta)) : 'Усього змінено';
        return '<li class="step step--qty">' +
          '<span class="step__mark" aria-hidden="true">✓</span>' +
          '<div class="step__body"><p class="step__name">' + what + ' → ' + x.totalAfter + '/' + x.qtyTotal + ' шт</p>' +
          (x.note ? '<p class="step__comment">' + esc(x.note) + '</p>' : '') +
          '<p class="step__time">' + stamp(x.from) + (x.worker ? ' · ' + esc(x.worker) : '') + '</p></div>' +
          '<span class="step__dur">' + Math.round(x.totalAfter / (x.qtyTotal || 1) * 100) + '%</span></li>';
      }
      var pause = x.kind === 'pause';
      var name = pause ? 'Пауза: ' + x.name.charAt(0).toLowerCase() + x.name.slice(1) : x.name + (x.part ? ' (продовження)' : '');
      var mp = pause ? null : paint(x.type || x.name);
      return '<li class="step' + (pause ? ' step--pause' : '') + '">' +
        '<span' + (pause ? ' class="step__mark"' : attrs(mp, 'step__mark step__mark--c')) + ' aria-hidden="true">' + (pause ? '‖' : x.seq) + '</span>' +
        '<div class="step__body"><p class="step__name">' + (pause ? '' : '<span class="visually-hidden">Етап ' + x.seq + ': </span>') + esc(name) + '</p>' +
        (x.comment ? '<p class="step__comment">' + esc(x.comment) + '</p>' : '') +
        '<p class="step__time">' + span(x.from, x.to) + (x.worker ? ' · ' + esc(x.worker) : '') + '</p></div>' +
        '<span class="step__dur">' + dur(x.sec) + '</span></li>';
    }).join('') + '</ol>';
    return tl.length ? strip + steps : '<p class="empty">Етапів не записано.</p>';
  }

  function onOrderClick(ev) {
    var b = ev.target.closest('button.orow');
    if (!b) return;
    var o = S.stats.orders[Number(b.getAttribute('data-i'))];
    var key = o.order_key + '|' + o.finishedAt;
    S.openKey = S.openKey === key ? null : key; // one row at a time; a second click closes it
    renderOrders(S.stats);
    var again = document.querySelector('button.orow[data-i="' + b.getAttribute('data-i') + '"]');
    if (again) again.focus();
  }

  // ---------- Period controls ----------
  /** Logo: «Огляд» with the default period (this month), from anywhere — the settings tab included. */
  function goHome(ev) {
    if (ev.button || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return; // a new tab / window: let the link work
    ev.preventDefault();
    if (location.hash) history.pushState(null, '', location.pathname + location.search);
    route(true);
    window.scrollTo(0, 0);
    setPeriod('month', S.today);
  }

  function setPeriod(mode, anchor) {
    S.otherAll = false;
    S.mode = mode;
    S.anchor = anchor;
    S.openKey = null;
    renderPeriod();
    load();
  }

  // ---------- Start ----------
  function init() {
    paintThemeIcon();
    if (window.matchMedia) {
      var mq = matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) mq.addEventListener('change', paintThemeIcon);
    }
    $('btn-theme').addEventListener('click', toggleTheme);
    $('btn-logout').addEventListener('click', logout);
    $('login-form').addEventListener('submit', onLoginSubmit);
    $('err-retry').addEventListener('click', function () { $('err-banner').hidden = true; if (S.retry) S.retry(); });
    $('prev').addEventListener('click', function () { setPeriod(S.mode, shift(-1)); });
    $('next').addEventListener('click', function () { if (!$('next').disabled) setPeriod(S.mode, shift(1)); });
    document.querySelectorAll('[data-mode]').forEach(function (b) {
      b.addEventListener('click', function () {
        var m = b.getAttribute('data-mode');
        if (m === S.mode) return;
        // Switching the length keeps today if it is inside the shown period, else the period start.
        var r = range(S.mode, S.anchor);
        setPeriod(m, r.from <= S.today && S.today <= r.to ? S.today : r.from);
      });
    });
    $('orders').addEventListener('click', onOrderClick);
    $('stages').addEventListener('click', onStagesClick);
    paintNowOpen(nowOpen());
    $('now-toggle').addEventListener('click', toggleNow);
    $('now-more').addEventListener('click', function () { S.nowAll = !S.nowAll; if (S.stats) renderNow(S.stats); });
    $('pass-form').addEventListener('submit', onPassSubmit);
    $('logo-home').addEventListener('click', goHome);
    $('pass-cancel').addEventListener('click', logout);
    window.addEventListener('hashchange', function () { route(true); });
    renderPeriod();

    if (!window.API_URL) { showLogin('Не налаштовано адресу сервера (config.js).'); return; }
    if (!Api.getToken()) { showLogin(); return; }
    showDash();
    var r = range(S.mode, S.anchor);
    // 1) at once from memory, if it is the same period; 2) the fresh answer replaces it quietly.
    var cached = Api.loadBoard();
    if (cached && cached.board && cached.board.period && cached.board.period.from === r.from && cached.board.period.to === r.to) {
      setStats(cached.board, r, true);
      Api.perfMark('open:cache', performance.now());
    }
    var p = window.__STATS__ || Api.call('getStats', r);
    window.__STATS__ = null;
    load(p).then(function () { if (S.stats) Api.perfMark(cached ? 'open:fresh_after_cache' : 'open:fresh', performance.now()); });
  }

  // Shared with admin.js
  window.Dash = {
    esc: esc, dur: dur, times: times, kyiv: kyiv, stamp: stamp, pad: pad, setLoading: setLoading,
    user: loadUser, saveUser: saveUser,
    /** admin.js is loaded after this file: it asks for the route again once it is ready. */
    reroute: function () { routed = ''; if (!$('dash-view').hidden) route(); },
    /** admin.js replaced an old address by the merged page's one: it is already shown. */
    routedTo: function (hash) { routed = hash; }, today: function () { return S.today; },
    /** Errors every admin call can get: session gone, temporary password, rights taken away. */
    fatal: function (e) {
      if (e.code === 'auth' || e.code === 'must_change') { showError(e); return true; }
      if (e.code === 'forbidden') { saveUser({ can_admin: false }); return true; }
      return false;
    }
  };

  init();
})();
