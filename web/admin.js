// admin.js — the «Налаштування» tab: people, stage types and pause reasons, journals, orders, parameters, audit log.
// Everything is checked on the server (requireAdmin_); this page only shows what the server allows.
(function () {
  'use strict';

  var D = window.Dash;
  var $ = function (id) { return document.getElementById(id); };
  var esc = D.esc, dur = D.dur, times = D.times;
  var root = $('admin-view');

  // One menu item — one page. Old and partial addresses lead to the page that holds that section.
  var NAV = [
    ['people', 'Люди'],
    ['lists', 'Етапи / причини паузи'],
    ['orders', 'Замовлення'],
    ['journals', 'Журнали і параметри']
  ];
  var ALIASES = { stages: 'lists', reasons: 'lists', custom: 'lists', other: 'lists',
    params: 'journals', settings: 'journals', audit: 'journals', log: 'journals' };
  /** Section inside the page to scroll to, for the old addresses. */
  var ANCHORS = { reasons: 'reasons', custom: 'custom', other: 'other', params: 'params', settings: 'params', audit: 'audit', log: 'audit' };
  var ROLE_LABEL = { worker: 'Працівник — застосунок', manager: 'Менеджер — дашборд', admin: 'Адмін — усе' };
  var STATE_LABEL = { in_progress: 'в роботі', paused: 'на паузі', done: 'завершено' };

  var A = { section: '', page: '', people: null, me: '', form: null, pass: null, lists: null, renaming: null,
    journals: null, check: null, settings: null, audit: null, auditFilter: { from: '', to: '', login: '' },
    found: null, order: null, fixing: null, resetting: false, seq: 0, colorFor: null };

  // Stage palette (from the server, light value); the dark theme shows its own pair.
  var PALETTE_ORDER = ['#12708C', '#4E9EB6', '#89C3D1', '#2F5F9E', '#7193C6', '#9DBBD9', '#2B4F6B', '#545C9C', '#3F7F6E', '#84B2A4']; // by family, as in the picker
  function swatchStyle(hex) {
    var p = (A.lists && A.lists.palette || []).filter(function (x) { return x.hex === hex; })[0];
    return '--c:' + hex + ';--cd:' + (p ? p.dark : hex);
  }
  function colorName(hex) {
    var p = (A.lists && A.lists.palette || []).filter(function (x) { return x.hex === hex; })[0];
    return p ? p.name : hex;
  }

  // ---------- Small helpers ----------
  function pad(n) { return String(n).padStart(2, '0'); }
  function k(iso) { return D.kyiv(iso); }
  function dm(iso) { if (!iso) return '—'; var p = k(iso); return p.day + '.' + p.month; }
  function hm(iso) { if (!iso) return ''; var p = k(iso); return p.hour + ':' + p.minute; }
  function stamp(iso) { return iso ? dm(iso) + ', ' + hm(iso) : '—'; }
  function full(iso) { if (!iso) return ''; var p = k(iso); return p.day + '.' + p.month + '.' + p.year + ' ' + p.hour + ':' + p.minute; }
  function ymd(iso) { var p = k(iso); return p.year + '-' + p.month + '-' + p.day; }
  /** «сьогодні 10:40», «вчора 17:55», «15.12, 09:40». */
  function lastSeen(iso) {
    if (!iso) return '—';
    var today = D.today() || ymd(new Date().toISOString());
    var d = ymd(iso);
    var y = new Date(Date.parse(today + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
    if (d === today) return 'сьогодні ' + hm(iso);
    if (d === y) return 'вчора ' + hm(iso);
    return stamp(iso);
  }
  /** «Кубай Олександр» → «Кубай О.» */
  function shortName(n) {
    var p = String(n || '').trim().split(/\s+/);
    return p.length > 1 ? p[0] + ' ' + p[1].charAt(0) + '.' : (p[0] || '');
  }
  /** «16.12.2026 17:45» (Kyiv) → ISO UTC, or null. */
  function parseKyiv(text) {
    var m = String(text || '').trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    var want = [Number(m[3]), Number(m[2]), Number(m[1]), Number(m[4]), Number(m[5])];
    if (want[1] < 1 || want[1] > 12 || want[2] < 1 || want[2] > 31 || want[3] > 23 || want[4] > 59) return null;
    var guess = Date.UTC(want[0], want[1] - 1, want[2], want[3], want[4]);
    for (var i = 0; i < 3; i++) {
      var p = k(new Date(guess).toISOString());
      var shown = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
      var target = Date.UTC(want[0], want[1] - 1, want[2], want[3], want[4]);
      if (shown === target) break;
      guess += target - shown;
    }
    var check = k(new Date(guess).toISOString());
    if (Number(check.day) !== want[2] || Number(check.hour) !== want[3]) return null;
    return new Date(guess).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  function secs(a, b) { return Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000)); }
  function toggle(attrs, on, label, disabled) {
    return '<button type="button" class="switch" role="switch" aria-checked="' + (on ? 'true' : 'false') + '"' +
      (label ? ' aria-label="' + esc(label) + '"' : '') + (disabled ? ' disabled' : '') + ' ' + attrs + '><span class="switch__knob"></span></button>';
  }
  function flash(text, kind) {
    var b = $('a-flash');
    if (!b) return;
    b.className = 'banner' + (kind ? ' banner--' + kind : '');
    b.textContent = text;
    b.hidden = false;
    clearTimeout(flash.t);
    if (kind !== 'danger') flash.t = setTimeout(function () { b.hidden = true; }, 5000);
  }

  /** Server call; session / rights problems are handled by the dashboard. Returns a promise of data. */
  function call(action, params, btn) {
    if (btn) D.setLoading(btn, true);
    return Api.call(action, params || {}).then(function (d) {
      if (btn) D.setLoading(btn, false);
      return d;
    }, function (e) {
      if (btn) D.setLoading(btn, false);
      if (D.fatal(e)) throw e;
      throw e;
    });
  }
  function errText(e) { return e.code === 'network' ? 'Немає зв\'язку. Спробуйте ще раз.' : e.message; }

  // ---------- Frame ----------
  function frame() {
    if ($('a-main')) return;
    root.innerHTML =
      '<nav class="anav" aria-label="Налаштування">' + NAV.map(function (n) {
        return '<a class="anav__item" href="#admin/' + n[0] + '" data-sec="' + n[0] + '">' + esc(n[1]) + '</a>';
      }).join('') + '</nav>' +
      '<div class="amain"><div id="a-flash" class="banner" role="status" hidden></div><div id="a-main"></div></div>';
    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    root.addEventListener('submit', onSubmit);
    root.addEventListener('keydown', onKey);
    root.addEventListener('input', onInput);
    bindDrag();
  }

  function open(section) {
    frame();
    var anchor = ANCHORS[section] || '';
    var page = ALIASES[section] || section;
    if (!NAV.some(function (n) { return n[0] === page; })) page = 'people';
    if (page !== section) {
      // Show the address of the merged page (the old one keeps working as a link).
      history.replaceState(null, '', location.pathname + location.search + '#admin/' + page);
      D.routedTo('#admin/' + page);
    }
    A.section = page;
    [].forEach.call(root.querySelectorAll('.anav__item'), function (a) {
      if (a.getAttribute('data-sec') === page) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    var samePage = A.page === page;
    A.page = page;
    if (!samePage) $('a-main').innerHTML = '<p class="amuted">Завантаження…</p>';
    load(page).then(function () { scrollToSection(anchor); });
  }

  function scrollToSection(anchor) {
    var el = anchor && $('a-sec-' + anchor);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' }); else window.scrollTo(0, 0);
  }

  function load(page) {
    var seq = ++A.seq;
    var p;
    if (page === 'people') p = call('adminPeople').then(function (d) { A.people = d.people; A.me = d.me; });
    else if (page === 'lists') p = call('adminLists').then(function (d) { A.lists = d; });
    else if (page === 'journals') {
      p = Promise.all([call('adminJournals'), call('adminSettings'), call('adminAudit', A.auditFilter)]).then(function (r) {
        A.journals = r[0]; A.settings = r[1].values; A.audit = r[2];
      });
    } else p = Promise.resolve();
    return p.then(function () { if (seq === A.seq) render(); }, function (e) {
      if (seq !== A.seq) return;
      if (e.code === 'auth' || e.code === 'must_change' || e.code === 'forbidden') return;
      $('a-main').innerHTML = '<div class="card"><p class="aerr">' + esc(errText(e)) + '</p><button type="button" class="ctl" data-act="reload">Повторити</button></div>';
    });
  }

  function render() {
    if (!$('a-main')) return; // logged out meanwhile
    var h = '';
    if (A.page === 'people') h = peopleHtml();
    else if (A.page === 'lists') h = listsHtml();
    else if (A.page === 'journals') h = journalsHtml() + paramsHtml() + auditHtml();
    else if (A.page === 'orders') h = ordersHtml();
    $('a-main').innerHTML = h;
  }

  // ---------- People ----------
  function peopleHtml() {
    var rows = (A.people || []).map(function (p) {
      var self = p.login === A.me;
      var access = p.role === 'admin' ? '<span class="pill pill--info">завжди</span>'
        : toggle('data-act="access" data-login="' + esc(p.login) + '"', p.can_admin, 'Доступ до налаштувань: ' + p.name, p.role !== 'manager' || self);
      var h = '<div class="prow' + (p.active ? '' : ' prow--off') + '" role="row">' +
        '<span class="prow__name" role="cell">' + esc(p.name) + (self ? ' <span class="amuted">(ви)</span>' : '') + '</span>' +
        '<span role="cell" class="amuted" data-label="Логін">' + esc(p.login) + '</span>' +
        '<span role="cell" data-label="Роль">' + esc(p.role) + '</span>' +
        '<span role="cell" data-label="Налаштування">' + access + '</span>' +
        '<span role="cell" data-label="Стан">' + (p.active ? '<span class="pill pill--ok">активний</span>' : '<span class="pill">вимкнено</span>') +
        (p.must_change ? ' <span class="pill pill--warn" title="Змінить пароль при вході">тимч. пароль</span>' : '') + '</span>' +
        '<span role="cell" class="amuted small" data-label="Вхід">' + lastSeen(p.last_login) + '</span>' +
        '<span role="cell" class="prow__acts"><button type="button" class="ctl ctl--small" data-act="edit-person" data-login="' + esc(p.login) + '">Змінити</button>' +
        '<button type="button" class="ctl ctl--small" data-act="pass-person" data-login="' + esc(p.login) + '">Пароль</button></span></div>';
      if (A.pass && A.pass.login === p.login) h += passFormHtml(p);
      return h;
    }).join('');
    return '<section class="card" id="a-sec-people"><div class="acard__head"><div><h2 class="card__title">Люди</h2>' +
      '<p class="card__hint">Хто може входити в застосунок і дашборд</p></div>' +
      '<button type="button" class="btn btn--primary btn--sm" data-act="add-person">+ Додати людину</button></div>' +
      '<div class="ptable" role="table" aria-label="Люди"><div class="prow prow--head" role="row">' +
      '<span role="columnheader">Ім\'я</span><span role="columnheader">Логін</span><span role="columnheader">Роль</span>' +
      '<span role="columnheader">Доступ до<br>налаштувань</span><span role="columnheader">Стан</span><span role="columnheader">Останній вхід</span><span></span></div>' +
      rows + '</div><p class="amuted small anote">Людей не видаляємо, а вимикаємо: вимкнений не може увійти, але його етапи лишаються в статистиці.</p></section>' +
      (A.form ? personFormHtml() : '');
  }

  function personFormHtml() {
    var f = A.form, isNew = f.create;
    var self = !isNew && f.login === A.me;
    return '<section class="card" id="a-person-form"><h2 class="card__title">' + (isNew ? 'Нова людина' : 'Змінити: ' + esc(f.origName)) + '</h2>' +
      '<form data-form="person" novalidate><div class="agrid2">' +
      '<label class="field"><span class="field__label">Ім\'я та прізвище *</span><input class="input" name="name" value="' + esc(f.name) + '" maxlength="100" required></label>' +
      '<label class="field"><span class="field__label">Логін *</span><input class="input" name="login" value="' + esc(f.login) + '" autocapitalize="none" spellcheck="false"' +
      (isNew ? '' : ' readonly') + ' required></label></div>' +
      '<p class="field__label">Роль *</p><div class="seg" role="group" aria-label="Роль">' + ['worker', 'manager', 'admin'].map(function (r) {
        return '<button type="button" class="seg__btn" data-act="role" data-role="' + r + '" aria-pressed="' + (f.role === r) + '"' + (self ? ' disabled' : '') + '>' + ROLE_LABEL[r] + '</button>';
      }).join('') + '</div>' +
      '<div class="arow">' + toggle('data-act="form-access"', f.role === 'admin' || (f.role === 'manager' && f.can_admin), 'Доступ до налаштувань', f.role !== 'manager' || self) +
      '<span>Доступ до налаштувань</span><span class="amuted small">(лише для менеджерів; адмін має завжди)</span></div>' +
      (isNew
        ? '<label class="field"><span class="field__label">Тимчасовий пароль *</span><span class="arow arow--tight">' +
          '<input class="input input--md" name="password" value="' + esc(f.password) + '" autocomplete="off" spellcheck="false">' +
          '<button type="button" class="ctl" data-act="gen">Згенерувати</button><span class="amuted small">Людина змінить його при першому вході</span></span></label>'
        : '<div class="arow">' + toggle('data-act="form-active"', f.active, 'Активний', self) + '<span>Активний — може входити</span>' +
          (self ? '<span class="amuted small">(себе вимкнути не можна)</span>' : '') + '</div>') +
      '<p class="aerr" data-err hidden></p>' +
      '<div class="aactions"><button type="button" class="ctl" data-act="cancel-form">Скасувати</button>' +
      '<button type="submit" class="btn btn--primary btn--sm">Зберегти</button></div></form></section>';
  }

  function passFormHtml(p) {
    return '<form class="prow prow--sub" data-form="pass" novalidate><div class="psub">' +
      '<p class="psub__title">Новий тимчасовий пароль для ' + esc(p.name) + '</p>' +
      '<span class="arow arow--tight"><input class="input input--md" name="password" value="' + esc(A.pass.password) + '" autocomplete="off" spellcheck="false" aria-label="Тимчасовий пароль">' +
      '<button type="button" class="ctl" data-act="gen">Згенерувати</button>' +
      '<button type="submit" class="btn btn--primary btn--sm">Зберегти</button>' +
      '<button type="button" class="ctl" data-act="cancel-pass">Скасувати</button></span>' +
      '<p class="amuted small">Усі входи людини закриються; при вході вона змінить пароль.</p><p class="aerr" data-err hidden></p></div></form>';
  }

  var WORDS = ['Kvitka', 'Sonce', 'Rybka', 'Dub', 'Hora', 'Richka', 'Zirka', 'Lypa', 'Kalyna', 'Hmara', 'Vitrylo', 'Stezhka'];
  function genPassword() {
    var r = new Uint32Array(2);
    (window.crypto || window.msCrypto).getRandomValues(r);
    return WORDS[r[0] % WORDS.length] + '-' + String(1000 + (r[1] % 9000));
  }

  function savePerson(form) {
    var f = A.form;
    f.name = form.name.value.trim();
    if (f.create) { f.login = form.login.value.trim().toLowerCase(); f.password = form.password.value; }
    var err = form.querySelector('[data-err]');
    function bad(t) { err.textContent = t; err.hidden = false; }
    if (!f.name) return bad('Вкажіть ім\'я.');
    if (f.create && !/^[a-z0-9][a-z0-9._-]{1,31}$/.test(f.login)) return bad('Логін: латиниця, цифри, крапка, дефіс чи підкреслення, 2–32 символи, без пробілів.');
    if (f.create && f.password.length < 8) return bad('Тимчасовий пароль — щонайменше 8 символів (натисніть «Згенерувати»).');
    var p = { login: f.login, name: f.name, role: f.role, can_admin: f.role === 'manager' && f.can_admin };
    if (f.create) { p.create = true; p.password = f.password; } else p.active = f.active;
    call('adminUserSave', p, form.querySelector('[type=submit]')).then(function () {
      var msg = f.create ? 'Додано: ' + f.name + '. Передайте логін «' + f.login + '» і тимчасовий пароль «' + f.password + '».' : 'Збережено: ' + f.name + '.';
      A.form = null;
      flash(msg, 'ok');
      load('people');
    }, function (e) { if (!D.fatal(e)) bad(errText(e)); });
  }

  // ---------- Lists ----------
  function listCard(kind) {
    var items = A.lists[kind];
    var isStages = kind === 'stages';
    return '<section class="card" id="a-sec-' + kind + '"><h2 class="card__title">' + (isStages ? 'Етапи' : 'Причини паузи') + '</h2>' +
      '<p class="card__hint">' + (isStages ? 'Перетягніть, щоб змінити порядок у застосунку' : 'Вимкнене зникає зі списку вибору, історія лишається') + '</p>' +
      '<ul class="litems" data-list="' + kind + '">' + items.map(function (it, i) {
        var editing = A.renaming && A.renaming.kind === kind && A.renaming.name === it.name;
        var picking = isStages && A.colorFor === it.name;
        return '<li class="litem' + (it.active ? '' : ' litem--off') + (picking ? ' litem--pick' : '') + '" draggable="true" data-name="' + esc(it.name) + '">' +
          '<button type="button" class="litem__grip" data-act="grip" aria-label="Перемістити «' + esc(it.name) + '» (стрілки вгору / вниз)" title="Перетягніть або стрілки ↑ ↓">⋮⋮</button>' +
          (isStages ? '<button type="button" class="swatch sc" data-act="color" style="' + swatchStyle(it.color) + '" aria-expanded="' + picking + '" aria-haspopup="true" ' +
            'aria-label="Колір етапу «' + esc(it.name) + '»: ' + esc(colorName(it.color)) + '. Змінити" title="Колір: ' + esc(colorName(it.color)) + ' — змінити"></button>' : '') +
          (editing
            ? '<form class="litem__edit" data-form="rename"><input class="input input--sm" name="name" value="' + esc(it.name) + '" maxlength="80" aria-label="Нова назва">' +
              '<button type="submit" class="btn btn--primary btn--sm">Зберегти</button><button type="button" class="ctl ctl--small" data-act="cancel-rename">Скасувати</button>' +
              (it.uses ? '<span class="amuted small">назва зміниться і в історії (' + times(it.uses) + ')</span>' : '') + '</form>'
            : '<span class="litem__name">' + esc(it.name) + '</span><span class="litem__uses">' + times(it.uses) +
              (it.fromOther ? ' <span class="amuted" title="Записи «Інше» з такою самою назвою, зараховані в цей етап">+ з «Інше» ' + it.fromOther + '</span>' : '') + '</span>' +
              '<button type="button" class="ctl ctl--icon ctl--small" data-act="rename" aria-label="Перейменувати «' + esc(it.name) + '»">✎</button>' +
              (isStages && !it.uses ? '<button type="button" class="ctl ctl--icon ctl--small" data-act="remove-item" aria-label="Видалити «' + esc(it.name) + '»" title="Видалити (етап ще ніде не використано' +
                (it.fromOther ? '; записи «Інше» повернуться в «Інше»' : '') + ')">✕</button>' : '')) +
          toggle('data-act="item-toggle"', it.active, (it.active ? 'Вимкнути' : 'Увімкнути') + ' «' + it.name + '»') +
          (picking ? paletteHtml(it) : '') + '</li>';
      }).join('') + '</ul>' +
      '<form class="arow arow--tight aadd" data-form="add-item" data-kind="' + kind + '"><input class="input input--sm" name="name" maxlength="80" placeholder="' +
      (isStages ? 'Назва нового етапу' : 'Нова причина') + '" aria-label="' + (isStages ? 'Назва нового етапу' : 'Нова причина') + '">' +
      '<button type="submit" class="btn btn--primary btn--sm">Додати</button></form><p class="aerr" data-err hidden></p></section>';
  }

  function paletteHtml(it) {
    var used = {};
    A.lists.stages.forEach(function (x) { if (x.name !== it.name) used[x.color] = x.name; });
    return '<div class="palette" role="group" aria-label="Палітра для «' + esc(it.name) + '»"><p class="palette__hint">Палітра (крапка — колір уже зайнятий)</p>' +
      (A.lists.colorColumn ? '' : '<p class="aerr">Щоб змінювати кольори, адміністратору треба запустити setup() — він додасть стовпець color у StageTypes.</p>') +
      '<div class="palette__grid">' + PALETTE_ORDER.map(function (hex) {
        var on = hex === it.color;
        return '<button type="button" class="palette__c sc' + (on ? ' is-on' : '') + (used[hex] ? ' is-used' : '') + '" data-act="pick-color" data-color="' + hex + '" style="' + swatchStyle(hex) + '"' +
          ' aria-pressed="' + on + '" aria-label="' + esc(colorName(hex)) + (used[hex] ? ' — у «' + esc(used[hex]) + '»' : '') + '" title="' + esc(colorName(hex)) + (used[hex] ? ' — у «' + esc(used[hex]) + '»' : '') + '"' +
          (A.lists.colorColumn ? '' : ' disabled') + '></button>';
      }).join('') + '</div></div>';
  }

  /** «Часто вписують в «Інше»» (за 30 днів): from the threshold — suggested, with a colour; a few more below it. */
  function suggestHtml() {
    var s = A.lists.otherSuggest || { items: [], min: 5 };
    return '<section class="card" id="a-sec-other"><div class="acard__head"><div><h2 class="card__title">Часто вписують в «Інше»</h2>' +
      '<p class="card__hint">За 30 днів. Пропонуються написи, що трапились ≥ ' + s.min + ' ' + plural(s.min, 'раз', 'рази', 'разів') + ' (поріг — у Параметрах)</p></div></div>' +
      (s.items.length ? '<ul class="osug">' + s.items.map(function (x) {
        var t = esc(x.text);
        return '<li class="osug__item' + (x.suggest ? ' osug__item--on' : '') + '">' +
          (x.suggest && x.color ? '<i class="swatch swatch--still sc" style="' + swatchStyle(x.color) + '" aria-hidden="true"></i>' : '') +
          '<div class="osug__body"><p class="osug__text">' + t + '</p><p class="amuted small">' + x.count + ' ' + plural(x.count, 'раз', 'рази', 'разів') + ' · ' + D.dur(x.totalSec) +
          (x.suggest && x.color ? ' · запропонований колір: ' + esc(colorName(x.color)) : '') + '</p></div>' +
          '<button type="button" class="' + (x.suggest ? 'btn btn--primary btn--sm' : 'linkbtn') + '" data-act="promote-stage" data-text="' + t + '"' + (x.color ? ' data-color="' + x.color + '"' : '') + '>' +
          (x.suggest ? '+ Додати як етап' : 'Додати як етап') + '</button></li>';
      }).join('') + '</ul>' : '<p class="amuted">Поки нічого: за 30 днів «Інше» вписували рідше ніж двічі на один напис.</p>') +
      '<p class="card__hint">Колір — перший вільний з палітри, його можна змінити. Після додавання етап з\'являється у списку працівника; старі записи «Інше» з таким текстом рахуються в новий етап (самі записи не змінюються: перейменуйте чи видаліть етап — вони знову будуть «Інше»).</p>' +
      '<p class="aerr" data-err hidden></p></section>';
  }
  function plural(n, one, few, many) {
    var a = n % 10, b = n % 100;
    return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
  }

  function listsHtml() {
    var c = A.lists.custom || [];
    return '<div class="alists"><div class="acol">' + listCard('stages') + suggestHtml() + '</div><div class="acol">' + listCard('reasons') +
      '<section class="card" id="a-sec-custom"><h2 class="card__title">Причини, вписані вручну («Інше»)</h2>' +
      '<p class="card__hint">Часто повторюване варто додати до списку причин</p>' +
      (c.length ? '<ul class="customs">' + c.map(function (x) {
        return '<li class="custom"><span class="custom__text">' + esc(x.text) + '</span><span class="amuted small">' + times(x.count) + ' · ' + (x.kind === 'stages' ? 'етап' : 'пауза') + '</span>' +
          '<button type="button" class="ctl ctl--small" data-act="promote" data-kind="' + x.kind + '" data-text="' + esc(x.text) + '">' + (x.kind === 'stages' ? '+ До етапів' : '+ До причин') + '</button></li>';
      }).join('') + '</ul>' : '<p class="amuted">Поки нічого — причину «Інше» ніхто не вписував.</p>') +
      '</section></div></div>';
  }

  function listCall(params, btn, card) {
    return call(params.text != null ? 'adminPromote' : 'adminListSave', params, btn).then(function (d) {
      A.lists = d; A.renaming = null; render(); return d;
    }, function (e) {
      if (D.fatal(e)) return;
      var box = card && card.querySelector('[data-err]');
      if (box) { box.textContent = errText(e); box.hidden = false; } else flash(errText(e), 'danger');
      if (e.code === 'bad_state') load('lists');
    });
  }

  // Drag to reorder (mouse); arrows on the grip for the keyboard.
  var drag = null;
  function bindDrag() {
    root.addEventListener('dragstart', function (ev) {
      var li = ev.target.closest && ev.target.closest('.litem');
      if (!li) return;
      drag = li;
      li.classList.add('is-drag');
      try { ev.dataTransfer.setData('text/plain', li.getAttribute('data-name')); ev.dataTransfer.effectAllowed = 'move'; } catch (e) { /* ok */ }
    });
    root.addEventListener('dragover', function (ev) {
      if (!drag) return;
      var li = ev.target.closest && ev.target.closest('.litem');
      if (!li || li === drag || li.parentNode !== drag.parentNode) return;
      ev.preventDefault();
      var r = li.getBoundingClientRect();
      li.parentNode.insertBefore(drag, ev.clientY < r.top + r.height / 2 ? li : li.nextSibling);
    });
    root.addEventListener('dragend', function () {
      if (!drag) return;
      var ul = drag.parentNode;
      drag.classList.remove('is-drag');
      drag = null;
      saveOrder(ul);
    });
  }
  function saveOrder(ul) {
    var kind = ul.getAttribute('data-list');
    var order = [].map.call(ul.querySelectorAll('.litem'), function (li) { return li.getAttribute('data-name'); });
    var before = A.lists[kind].map(function (x) { return x.name; });
    if (order.join('|') === before.join('|')) return;
    listCall({ kind: kind, op: 'reorder', order: order }, null, ul.closest('.card'));
  }

  // ---------- Journals, parameters, audit ----------
  function journalBox(j, title) {
    var who = j.changedBy ? 'додав ' + esc(shortName(String(j.changedBy).replace(/\s*\(.*\)$/, ''))) + (j.changedAt ? ', ' + dm(j.changedAt) : '') : '';
    // «Прийнято в роботу» — статус у журналі; «почато» — є в обліку; решта — серед доступних у застосунку.
    var counts = j.accepted == null
      ? '<p class="amuted small">«Прийнято в роботу»: журнал зараз не читається</p>'
      : '<p class="jbox__count"><b data-accepted>' + j.accepted + '</b> «Прийнято в роботу» в журналі</p>' +
        '<p class="amuted small">почато в застосунку — ' + j.started + ', ще не почато — ' + j.notStarted + '</p>';
    return '<div class="jbox"><p class="jbox__eyebrow">' + title + '</p>' +
      '<p class="jbox__title">' + (j.month ? 'журнал ' + esc(j.label.toUpperCase()) : '—') + '</p>' + counts +
      (who ? '<p class="amuted small">' + who + '</p>' : '') +
      (j.url ? '<a class="alink small" href="' + esc(j.url) + '" target="_blank" rel="noopener">Відкрити таблицю ↗</a>' : '<span class="amuted small">посилання не задано</span>') + '</div>';
  }

  function journalsHtml() {
    var j = A.journals, c = A.check;
    var check = '';
    if (c) {
      var monthField = c.needMonth || c.editMonth
        ? '<label class="field"><span class="field__label">Місяць журналу' + (c.needMonth ? ' (з назви файлу не визначено)' : '') + '</span>' +
          '<input class="input input--md" type="month" name="month" value="' + esc(c.month || c.suggestMonth || '') + '"></label>'
        : '';
      check = '<ul class="check-list">' +
        '<li><span class="ok">✓</span><span>Файл: <b>' + esc(c.fileName) + '</b></span></li>' +
        (c.needMonth || c.editMonth ? '' : '<li><span class="ok">✓</span><span>Місяць: <b>' + esc(c.monthLabel) + '</b> (з назви файлу) <button type="button" class="alink small" data-act="edit-month">змінити</button></span></li>') +
        '<li><span class="ok">✓</span><span>Вкладка «' + esc(c.sheetName) + '» є</span></li>' +
        '<li><span class="ok">✓</span><span>Заголовки такі самі, як у поточному журналі</span></li>' +
        '<li><span class="ok">✓</span><span>«Прийнято в роботу»: <b>' + c.activeCount + '</b></span></li></ul>' + monthField +
        '<div class="aactions"><button type="button" class="ctl" data-act="cancel-check">Скасувати</button>' +
        '<button type="submit" class="btn btn--primary btn--sm">Додати журнал' + (c.monthLabel && !c.editMonth ? ' за ' + esc(c.monthLabel) : '') + '</button></div>';
    }
    return '<section class="card" id="a-sec-journals"><h2 class="card__title">Журнали</h2><p class="card__hint">Звідки беруться замовлення</p>' +
      '<div class="agrid2">' + journalBox(j.current, 'Поточний') + journalBox(j.previous, 'Попередній') + '</div>' +
      '<form data-form="journal" novalidate><div class="arow arow--tight"><input class="input input--sm" name="url" placeholder="Посилання на журнал нового місяця" aria-label="Посилання на журнал нового місяця" value="' +
      esc(c ? c.url : (A.journalUrl || '')) + '"' + (c ? ' readonly' : '') + '>' +
      (c ? '' : '<button type="submit" class="btn btn--primary btn--sm">Перевірити</button>') + '</div>' + check +
      '<p class="aerr" data-err hidden></p></form></section>';
  }

  function paramsHtml() {
    var v = A.settings;
    function num(name, label, min, max) {
      return '<label class="field"><span class="field__label">' + label + ' <span class="amuted small">(' + min + '–' + max + ')</span></span>' +
        '<input class="input input--sm" name="' + name + '" type="number" inputmode="numeric" step="1" min="' + min + '" max="' + max + '" value="' + esc(String(v[name])) + '"></label>';
    }
    return '<section class="card" id="a-sec-params"><h2 class="card__title">Параметри</h2><form data-form="params" novalidate><div class="agrid2">' +
      num('long_stage_warn_hours', 'Попереджати про довгий етап, год', 1, 24) + num('session_hours', 'Вхід діє, днів', 1, 90) +
      num('app_poll_seconds', 'Автооновлення застосунку, с', 10, 300) +
      num('other_suggest_min', 'Пропонувати «Інше» як етап, від разів', 1, 50) +
      '<label class="field"><span class="field__label">Часовий пояс <span class="amuted small">(назва IANA, напр. Europe/Kyiv)</span></span>' +
      '<input class="input input--sm" name="timezone" value="' + esc(v.timezone) + '" spellcheck="false" autocapitalize="none"></label></div>' +
      '<div class="arow">' + toggle('data-act="param-writeback"', !!v.write_back_enabled, 'Ставити «Виконано» в журнал при завершенні') +
      '<span>Ставити «Виконано» в журнал при завершенні</span><span class="amuted small">(потрібне право редагування журналу для облікового запису скрипта)</span></div>' +
      '<p class="aerr" data-err hidden></p><div class="aactions"><button type="submit" class="btn btn--primary btn--sm">Зберегти</button></div></form></section>';
  }

  function auditHtml() {
    var a = A.audit, f = A.auditFilter;
    var rows = a.rows.map(function (r) {
      var details = esc(r.object || '');
      if (r.before || r.after) details += (details ? ': ' : '') + esc(r.before || '—') + ' → ' + esc(r.after || '—');
      if (r.reason) details += '<br><span class="amuted">Причина: ' + esc(r.reason) + '</span>';
      return '<div class="lrow" role="row"><span role="cell" class="amuted">' + stamp(r.ts) + '</span><span role="cell">' + esc(shortName(r.name || r.login)) + '</span>' +
        '<span role="cell"><b>' + esc(r.action) + '</b></span><span role="cell">' + details + '</span></div>';
    }).join('');
    return '<section class="card" id="a-sec-audit"><h2 class="card__title">Журнал змін</h2><p class="card__hint">Усе, що змінено в налаштуваннях і вручну в замовленнях</p>' +
      '<form class="afilters" data-form="audit"><label class="field"><span class="field__label">Від</span><input class="input input--sm" type="date" name="from" value="' + esc(f.from) + '"></label>' +
      '<label class="field"><span class="field__label">До</span><input class="input input--sm" type="date" name="to" value="' + esc(f.to) + '"></label>' +
      '<label class="field"><span class="field__label">Хто</span><select class="input input--sm" name="login"><option value="">усі</option>' + a.people.map(function (p) {
        return '<option value="' + esc(p.login) + '"' + (f.login === p.login ? ' selected' : '') + '>' + esc(p.name) + '</option>';
      }).join('') + '</select></label><button type="submit" class="ctl">Показати</button></form>' +
      (rows ? '<div class="ltable" role="table" aria-label="Журнал змін"><div class="lrow lrow--head" role="row"><span role="columnheader">Коли</span><span role="columnheader">Хто</span><span role="columnheader">Що</span><span role="columnheader">Деталі</span></div>' + rows + '</div>'
        : '<p class="amuted">Змін за цей час немає.</p>') + '</section>';
  }

  // ---------- Orders ----------
  function ordersHtml() {
    var h = '<section class="card" id="a-sec-orders"><h2 class="card__title">Замовлення</h2><p class="card__hint">Пошук за номером, перегляд і виправлення часу та кількості</p>' +
      '<form class="arow arow--tight" data-form="find" novalidate><input class="input input--sm" name="q" placeholder="Номер, напр. Д44" aria-label="Номер замовлення" value="' + esc(A.q || '') + '">' +
      '<button type="submit" class="btn btn--primary btn--sm">Знайти</button></form><p class="aerr" data-err hidden></p>';
    if (A.found && A.found.length > 1 && !A.order) {
      h += '<p class="amuted">Знайдено в кількох місяцях — оберіть:</p><div class="achoices">' + A.found.map(function (o) {
        return '<button type="button" class="ctl" data-act="pick-order" data-key="' + esc(o.order_key) + '">' + esc(o.order_key) + ' · ' + esc(o.client) + ' · ' + (STATE_LABEL[o.state] || o.state) + '</button>';
      }).join('') + '</div>';
    } else if (A.found && !A.found.length) {
      h += '<p class="amuted">Не знайдено. Замовлення з\'являється тут, коли його почали в застосунку.</p>';
    }
    if (A.order) h += orderHtml();
    h += '</section>';
    if (A.order) h += resetHtml();
    return h;
  }

  function steps() {
    var v = A.order;
    var list = v.stages.map(function (s) { return { kind: 'stage', x: s, at: s.started_at }; })
      .concat(v.pauses.map(function (p) { return { kind: 'pause', x: p, at: p.started_at }; }));
    return list.sort(function (a, b) { return String(a.at).localeCompare(String(b.at)) || (a.kind === 'stage' ? -1 : 1); });
  }

  function orderHtml() {
    var v = A.order, o = v.order;
    var first = v.stages[0];
    var head = '<div class="ohead"><p class="ohead__title">' + esc(o.order_key) + ' · ' + esc(o.client) + (o.item ? ' · ' + esc(o.item) : '') + '</p>' +
      '<span class="pill pill--' + (o.state === 'done' ? 'ok' : o.state === 'paused' ? 'warn' : 'info') + '">' + (STATE_LABEL[o.state] || o.state) + '</span>' +
      '<span class="amuted small">почав ' + esc(o.worker || (first ? first.worker : '')) + ' ' + stamp(o.started_at) + (o.state === 'done' ? ' · завершено ' + stamp(o.finished_at) : '') + '</span></div>';
    var body = steps().map(function (st) {
      var x = st.x, isStage = st.kind === 'stage';
      var key = st.kind + ':' + x.id;
      var to = x.ended_at || v.serverTime;
      var long = isStage && x.long;
      var shownSec = isStage ? x.work_sec : x.sec; // a stage: pure work, its pauses are shown as their own rows
      var h = '<div class="ostep' + (long ? ' ostep--long' : '') + (isStage ? '' : ' ostep--pause') + '">' +
        '<span class="ostep__mark">' + (isStage ? x.seq : '‖') + '</span>' +
        '<div class="ostep__main"><p class="ostep__name">' + (isStage ? esc(x.name) : 'Пауза: ' + esc(x.name)) + '</p>' +
        '<p class="amuted small">' + stamp(x.started_at) + ' – ' + (x.ended_at ? (dm(x.started_at) === dm(x.ended_at) ? hm(x.ended_at) : stamp(x.ended_at)) : 'зараз') +
        ' · ' + esc(x.worker || '') + (isStage && x.comment ? ' · «' + esc(x.comment) + '»' : '') + '</p></div>' +
        (long ? '<span class="pill pill--warn">схоже, забули завершити</span>' : '') +
        '<span class="ostep__dur' + (long ? ' ostep__dur--long' : '') + '">' + dur(shownSec) + (x.open ? ' …' : '') + '</span>' +
        '<button type="button" class="ctl ctl--small" data-act="fix" data-key="' + esc(key) + '">' + (long ? 'Виправити' : 'Змінити') + '</button></div>';
      if (A.fixing && A.fixing.key === key) h += fixFormHtml(st, to);
      return h;
    }).join('');
    return head + qtyHtml(v) + '<div class="osteps">' + (body || '<p class="amuted">Етапів немає.</p>') + '</div>';
  }

  /** Pieces of the order: X/Y with a bar, history of marks, «Виправити кількість» (reason → «Журнал змін»). */
  function qtyHtml(v) {
    var f = A.qtyFix;
    var h = '<div class="oqty" id="a-qty">';
    if (v.qty_total) {
      var pc = Math.round(v.qty_done / v.qty_total * 100);
      h += '<div class="oqty__head"><p class="oqty__title">Кількість: <b>' + v.qty_done + '/' + v.qty_total + ' шт</b> · ' + pc + '%</p>' +
        (f ? '' : '<button type="button" class="ctl ctl--small" data-act="qty-fix">Виправити кількість</button>') + '</div>' +
        '<div class="oqty__bar" role="progressbar" aria-label="Готово штук" aria-valuemin="0" aria-valuemax="' + v.qty_total + '" aria-valuenow="' + v.qty_done + '"><span style="width:' + pc + '%"></span></div>';
    } else {
      h += '<div class="oqty__head"><p class="amuted small">Кількість штук не задано.</p>' +
        (f ? '' : '<button type="button" class="ctl ctl--small" data-act="qty-fix">Задати кількість</button>') + '</div>';
    }
    if (f) {
      h += '<form class="fixform" data-form="qty" novalidate><p class="fixform__title">' + (v.qty_total ? 'Виправити кількість' : 'Задати кількість') + '</p>' +
        '<div class="arow arow--top"><label class="field"><span class="field__label">Усього штук *</span><input class="input input--sm" name="total" inputmode="numeric" value="' + esc(f.total) + '"></label>' +
        '<label class="field"><span class="field__label">Готово *</span><input class="input input--sm" name="done" inputmode="numeric" value="' + esc(f.done) + '"></label></div>' +
        '<label class="field"><span class="field__label">Причина виправлення *</span><input class="input input--sm" name="reason" maxlength="300" value="' + esc(f.reason) + '" placeholder="напр. «двоє браковані, переробляємо»"></label>' +
        '<p class="amuted small">Запишеться окремою відміткою в історії та в «Журнал змін»: хто, коли, що було і що стало.</p>' +
        '<p class="aerr" data-err hidden></p><div class="aactions"><button type="button" class="ctl" data-act="cancel-qty">Скасувати</button>' +
        '<button type="submit" class="btn btn--primary btn--sm">Зберегти</button></div></form>';
    }
    var hist = (v.progress || []).slice().reverse();
    if (hist.length) {
      h += '<details class="oqty__hist"><summary>Історія відміток · ' + hist.length + '</summary>' + hist.map(function (x) {
        var what = x.delta ? (x.delta > 0 ? '+' : '−') + Math.abs(x.delta) : 'усього ' + x.qty_total;
        return '<div class="oqty__row"><span class="amuted">' + stamp(x.at) + '</span><b class="' + (x.delta < 0 ? 'oqty__minus' : '') + '">' + what + '</b>' +
          '<span>' + esc(x.worker || '') + (x.note ? ' · «' + esc(x.note) + '»' : '') + '</span><span class="amuted">' + x.total_after + '/' + x.qty_total + '</span></div>';
      }).join('') + '</details>';
    }
    return h + '</div>';
  }

  function fixFormHtml(st, to) {
    var x = st.x, f = A.fixing, isStage = st.kind === 'stage';
    var openStage = isStage && x.open;
    var title = isStage ? 'Виправити етап ' + x.seq + ' · ' + esc(x.name) : 'Виправити паузу · ' + esc(x.name);
    var canEnd = !(st.kind === 'pause' && x.open);
    return '<form class="fixform" data-form="fix" novalidate><p class="fixform__title">' + title + '</p>' +
      '<div class="arow arow--top"><label class="field"><span class="field__label">Початок</span><input class="input input--sm" name="start" value="' + esc(f.start) + '" placeholder="дд.мм.рррр гг:хх"></label>' +
      '<label class="field"><span class="field__label">Кінець' + (x.open ? '' : ' *') + '</span><input class="input input--sm" name="end" value="' + esc(f.end) + '" placeholder="' +
      (canEnd ? (x.open ? 'ще триває' : 'дд.мм.рррр гг:хх') : 'триває — закриє «Продовжити»') + '"' + (canEnd ? '' : ' disabled') + '></label>' +
      '<p class="fixform__diff small" data-diff>' + diffText(st) + '</p></div>' +
      (openStage ? '<fieldset class="fixform__then" data-then' + (f.end ? '' : ' hidden') + '><legend class="field__label">Етап ще йде. Що далі після цього часу? *</legend>' +
        '<label class="radio"><input type="radio" name="then" value="finish"' + (f.then === 'finish' ? ' checked' : '') + '> завершити замовлення</label>' +
        '<label class="radio"><input type="radio" name="then" value="pause"' + (f.then === 'pause' ? ' checked' : '') + '> поставити на паузу</label></fieldset>' : '') +
      '<label class="field"><span class="field__label">Причина виправлення *</span><input class="input input--sm" name="reason" value="' + esc(f.reason) + '" maxlength="300" placeholder="напр. «Працівник забув натиснути «Завершити» ввечері»"></label>' +
      '<p class="amuted small">Зміна запишеться в «Журнал змін»: хто, коли, що було і що стало. Підсумки замовлення перерахуються.</p>' +
      '<p class="aerr" data-err hidden></p><div class="aactions"><button type="button" class="ctl" data-act="cancel-fix">Скасувати</button>' +
      '<button type="submit" class="btn btn--primary btn--sm">Зберегти виправлення</button></div></form>';
  }

  /** «Було 14 год 20 хв → стане 45 хв» for the span start–end. */
  function diffText(st) {
    var x = st.x, f = A.fixing;
    var now = A.order.serverTime;
    var was = secs(x.started_at, x.ended_at || now);
    var s = parseKyiv(f.start), e = f.end ? parseKyiv(f.end) : (x.open ? now : null);
    if (!s || (f.end && !e)) return 'Формат: 16.12.2026 17:45';
    if (e <= s) return '<span class="aerr-inline">Кінець має бути пізніше за початок</span>';
    return 'Було ' + dur(was) + ' → стане<br><b>' + dur(secs(s, e)) + '</b>';
  }

  function resetHtml() {
    var o = A.order.order;
    return '<section class="card areset"><div class="acard__head"><div><h2 class="card__title areset__title">Скинути замовлення</h2>' +
      '<p class="card__hint">Видаляє всі етапи, паузи й відмітки кількості цього замовлення — для тестових проходів. Журнал не змінюється.</p></div>' +
      (A.resetting ? '' : '<button type="button" class="btn btn--danger-outline btn--sm" data-act="reset">Скинути ' + esc(o.number) + '…</button>') + '</div>' +
      (A.resetting ? '<form class="arow arow--tight" data-form="reset" novalidate><input class="input input--sm" name="confirm" placeholder="Введіть ' + esc(o.number) + ' для підтвердження" aria-label="Номер для підтвердження">' +
        '<button type="submit" class="btn btn--danger btn--sm">Скинути назавжди</button><button type="button" class="ctl" data-act="cancel-reset">Скасувати</button></form><p class="aerr" data-err hidden></p>' : '') +
      '</section>';
  }

  function findStep(key) {
    var p = key.split(':');
    var arr = p[0] === 'stage' ? A.order.stages : A.order.pauses;
    var x = arr.filter(function (y) { return y.id === p[1]; })[0];
    return x ? { kind: p[0], x: x } : null;
  }

  function loadOrder(key) {
    return call('adminOrder', { order_key: key }).then(function (v) { A.order = v; A.fixing = null; A.qtyFix = null; A.resetting = false; render(); });
  }

  // ---------- Events ----------
  function cardErr(el, text) {
    var f = el.closest('form'), c = el.closest('.card');
    var box = (f && f.querySelector('[data-err]')) || (c && c.querySelector('[data-err]'));
    if (box) { box.textContent = text; box.hidden = !text; } else if (text) flash(text, 'danger');
  }

  function onClick(ev) {
    var b = ev.target.closest('[data-act]');
    if (!b || !root.contains(b) || b.disabled) return;
    var act = b.getAttribute('data-act');
    var login = b.getAttribute('data-login');
    if (act === 'reload') { load(A.page); return; }
    // People
    if (act === 'add-person') { A.form = { create: true, name: '', login: '', role: 'worker', can_admin: false, password: genPassword() }; A.pass = null; render(); focusForm(); return; }
    if (act === 'edit-person') {
      var p = A.people.filter(function (x) { return x.login === login; })[0];
      A.form = { create: false, origName: p.name, name: p.name, login: p.login, role: p.role, can_admin: p.can_admin, active: p.active };
      A.pass = null; render(); focusForm(); return;
    }
    if (act === 'cancel-form') { A.form = null; render(); return; }
    if (act === 'role') { syncForm(); A.form.role = b.getAttribute('data-role'); render(); return; }
    if (act === 'form-access') { syncForm(); A.form.can_admin = !A.form.can_admin; render(); return; }
    if (act === 'form-active') { syncForm(); A.form.active = !A.form.active; render(); return; }
    if (act === 'gen') {
      var input = b.parentNode.querySelector('[name=password]');
      input.value = genPassword();
      if (A.form && A.form.create) A.form.password = input.value;
      if (A.pass) A.pass.password = input.value;
      return;
    }
    if (act === 'pass-person') { A.pass = { login: login, password: genPassword() }; A.form = null; render(); return; }
    if (act === 'cancel-pass') { A.pass = null; render(); return; }
    if (act === 'access') {
      var on = b.getAttribute('aria-checked') !== 'true';
      b.setAttribute('aria-checked', String(on));
      call('adminUserSave', { login: login, can_admin: on }).then(function (d) {
        flash((on ? 'Доступ до налаштувань надано: ' : 'Доступ до налаштувань забрано: ') + d.person.name + '.', 'ok');
        load('people');
      }, function (e) { b.setAttribute('aria-checked', String(!on)); if (!D.fatal(e)) flash(errText(e), 'danger'); });
      return;
    }
    // Lists
    var li = b.closest('.litem'), ul = b.closest('[data-list]');
    if (act === 'rename') { A.renaming = { kind: ul.getAttribute('data-list'), name: li.getAttribute('data-name') }; render(); var i = root.querySelector('[data-form=rename] input'); if (i) { i.focus(); i.select(); } return; }
    if (act === 'cancel-rename') { A.renaming = null; render(); return; }
    if (act === 'item-toggle') {
      listCall({ kind: ul.getAttribute('data-list'), op: 'toggle', name: li.getAttribute('data-name'), active: b.getAttribute('aria-checked') !== 'true' }, null, b.closest('.card'));
      return;
    }
    if (act === 'color') {
      var nm = li.getAttribute('data-name');
      A.colorFor = A.colorFor === nm ? null : nm;
      render();
      var pick = root.querySelector(A.colorFor ? '.palette [aria-pressed=true]' : '.litem[data-name="' + (window.CSS && CSS.escape ? CSS.escape(nm) : nm) + '"] [data-act=color]');
      if (pick) pick.focus();
      return;
    }
    if (act === 'pick-color') {
      var who = li.getAttribute('data-name'), color = b.getAttribute('data-color');
      listCall({ kind: 'stages', op: 'color', name: who, color: color }, null, b.closest('.card')).then(function (d) {
        if (d) { A.colorFor = null; render(); flash('Колір «' + who + '»: ' + colorName(color) + '. Записано в «Журнал змін».', 'ok'); }
      });
      return;
    }
    if (act === 'remove-item') {
      var rn = li.getAttribute('data-name');
      if (!window.confirm('Видалити етап «' + rn + '»? Записи «Інше» з такою назвою знову рахуватимуться як «Інше».')) return;
      listCall({ kind: 'stages', op: 'remove', name: rn }, b, b.closest('.card')).then(function (d) {
        if (d) flash('Етап «' + rn + '» видалено. Записано в «Журнал змін».', 'ok');
      });
      return;
    }
    if (act === 'promote-stage') {
      var text = b.getAttribute('data-text');
      call('adminPromote', { kind: 'stages', text: text, color: b.getAttribute('data-color') || '' }, b).then(function (d) {
        A.lists = d; A.renaming = null; A.colorFor = text; render();
        flash('«' + text + '» додано як етап — він уже у списку працівника; записи «Інше» з таким текстом рахуються в нього. Колір можна змінити нижче.', 'ok');
        var pc = root.querySelector('.palette [aria-pressed=true]');
        if (pc) pc.focus();
      }, function (e) { if (!D.fatal(e)) { var box = b.closest('.card').querySelector('[data-err]'); box.textContent = errText(e); box.hidden = false; } });
      return;
    }
    if (act === 'promote') {
      var kind = b.getAttribute('data-kind'), text = b.getAttribute('data-text');
      listCall({ kind: kind, text: text }, b, b.closest('.card')).then(function (d) {
        if (d) flash('«' + text + '» додано до ' + (kind === 'stages' ? 'етапів' : 'причин паузи') + '; записи з «Інше» перенесено.', 'ok');
      });
      return;
    }
    // Journals
    if (act === 'edit-month') { A.check.editMonth = true; render(); return; }
    if (act === 'cancel-check') { A.check = null; render(); return; }
    if (act === 'param-writeback') { b.setAttribute('aria-checked', String(b.getAttribute('aria-checked') !== 'true')); return; }
    // Orders
    if (act === 'pick-order') { A.q = b.getAttribute('data-key'); loadOrder(b.getAttribute('data-key')); return; }
    if (act === 'fix') {
      var key = b.getAttribute('data-key'), st = findStep(key);
      if (A.fixing && A.fixing.key === key) { A.fixing = null; render(); return; }
      A.fixing = { key: key, start: full(st.x.started_at), end: st.x.ended_at ? full(st.x.ended_at) : '', reason: '', then: '' };
      render();
      var fi = root.querySelector('[data-form=fix] [name=' + (st.x.long ? 'end' : 'start') + ']');
      if (fi) fi.focus();
      return;
    }
    if (act === 'cancel-fix') { A.fixing = null; render(); return; }
    if (act === 'qty-fix') {
      A.qtyFix = { total: A.order.qty_total ? String(A.order.qty_total) : '', done: String(A.order.qty_done || 0), reason: '' };
      render();
      var qi = root.querySelector('[data-form=qty] [name=' + (A.order.qty_total ? 'done' : 'total') + ']');
      if (qi) qi.focus();
      return;
    }
    if (act === 'cancel-qty') { A.qtyFix = null; render(); return; }
    if (act === 'reset') { A.resetting = true; render(); var ri = root.querySelector('[data-form=reset] input'); if (ri) ri.focus(); return; }
    if (act === 'cancel-reset') { A.resetting = false; render(); return; }
  }

  function syncForm() {
    var f = root.querySelector('[data-form=person]');
    if (!f || !A.form) return;
    A.form.name = f.name.value;
    if (A.form.create) { A.form.login = f.login.value; A.form.password = f.password.value; }
  }
  function focusForm() {
    var f = $('a-person-form');
    if (f) { f.scrollIntoView({ block: 'start' }); var i = f.querySelector('[name=name]'); if (i) i.focus(); }
  }

  function onInput(ev) {
    var f = ev.target.form;
    if (!f) return;
    if (f.getAttribute('data-form') === 'fix' && A.fixing) {
      A.fixing.start = f.start.value; A.fixing.end = f.end.value; A.fixing.reason = f.reason.value;
      var st = findStep(A.fixing.key);
      f.querySelector('[data-diff]').innerHTML = diffText(st);
      var then = f.querySelector('[data-then]');
      if (then) then.hidden = !A.fixing.end.trim();
    }
    if (f.getAttribute('data-form') === 'journal' && !A.check) A.journalUrl = f.url.value;
    if (f.getAttribute('data-form') === 'qty' && A.qtyFix) { A.qtyFix.total = f.total.value; A.qtyFix.done = f.done.value; A.qtyFix.reason = f.reason.value; }
  }
  function onChange(ev) {
    var f = ev.target.form;
    if (f && f.getAttribute('data-form') === 'fix' && ev.target.name === 'then' && A.fixing) A.fixing.then = ev.target.value;
  }

  function onKey(ev) {
    var g = ev.target.closest && ev.target.closest('[data-act=grip]');
    if (g && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
      ev.preventDefault();
      var li = g.closest('.litem'), ul = li.parentNode;
      var other = ev.key === 'ArrowUp' ? li.previousElementSibling : li.nextElementSibling;
      if (!other) return;
      ul.insertBefore(li, ev.key === 'ArrowUp' ? other : other.nextSibling);
      var name = li.getAttribute('data-name');
      saveOrder(ul);
      setTimeout(function () { var x = root.querySelector('.litem[data-name="' + (window.CSS && CSS.escape ? CSS.escape(name) : name) + '"] [data-act=grip]'); if (x) x.focus(); }, 0);
      return;
    }
    if (ev.key === 'Escape') {
      if (A.colorFor) { var cf = A.colorFor; A.colorFor = null; render(); var sw = root.querySelector('.litem[data-name="' + (window.CSS && CSS.escape ? CSS.escape(cf) : cf) + '"] [data-act=color]'); if (sw) sw.focus(); }
      else if (A.renaming) { A.renaming = null; render(); }
      else if (A.fixing) { A.fixing = null; render(); }
    }
  }

  function onSubmit(ev) {
    var f = ev.target;
    var kind = f.getAttribute('data-form');
    if (!kind) return;
    ev.preventDefault();
    var btn = f.querySelector('[type=submit]');
    cardErr(f, '');
    if (kind === 'person') { savePerson(f); return; }
    if (kind === 'pass') {
      var pw = f.password.value;
      if (pw.length < 8) { cardErr(f, 'Щонайменше 8 символів (натисніть «Згенерувати»).'); return; }
      var who = A.people.filter(function (x) { return x.login === A.pass.login; })[0];
      call('adminUserPassword', { login: A.pass.login, password: pw }, btn).then(function () {
        A.pass = null;
        flash('Тимчасовий пароль для ' + who.name + ': «' + pw + '». Людина змінить його при вході.', 'ok');
        load('people');
      }, function (e) { if (!D.fatal(e)) cardErr(f, errText(e)); });
      return;
    }
    if (kind === 'add-item') {
      var name = f.name.value.trim();
      if (!name) { cardErr(f.closest('.card').querySelector('[data-err]') ? f : f, 'Вкажіть назву.'); return; }
      listCall({ kind: f.getAttribute('data-kind'), op: 'add', name: name }, btn, f.closest('.card'));
      return;
    }
    if (kind === 'rename') {
      listCall({ kind: A.renaming.kind, op: 'rename', name: A.renaming.name, newName: f.name.value.trim() }, btn, f.closest('.card'));
      return;
    }
    if (kind === 'journal') {
      if (!A.check) {
        var url = f.url.value.trim();
        if (!url) { cardErr(f, 'Вставте посилання на журнал.'); return; }
        call('adminJournalCheck', { url: url }, btn).then(function (d) { A.check = d; render(); }, function (e) { if (!D.fatal(e)) cardErr(f, errText(e)); });
      } else {
        var month = f.month ? f.month.value : A.check.month;
        if (!month) { cardErr(f, 'Оберіть місяць журналу.'); return; }
        call('adminJournalConfirm', { url: A.check.url, month: month }, btn).then(function (d) {
          A.journals = d; A.check = null; A.journalUrl = '';
          flash('Журнал за ' + d.current.label + ' додано. Застосунок бере замовлення з нього.', 'ok');
          load('journals');
        }, function (e) { if (!D.fatal(e)) cardErr(f, errText(e)); });
      }
      return;
    }
    if (kind === 'params') {
      var values = {
        long_stage_warn_hours: f.long_stage_warn_hours.value.trim(),
        session_hours: f.session_hours.value.trim(),
        app_poll_seconds: f.app_poll_seconds.value.trim(),
        other_suggest_min: f.other_suggest_min.value.trim(),
        timezone: f.timezone.value.trim(),
        write_back_enabled: f.querySelector('[data-act=param-writeback]').getAttribute('aria-checked') === 'true'
      };
      call('adminSettingsSave', { values: values }, btn).then(function (d) {
        A.settings = d.values; flash('Параметри збережено.', 'ok');
        return call('adminAudit', A.auditFilter).then(function (a) { A.audit = a; render(); });
      }, function (e) { if (!D.fatal(e)) cardErr(f, errText(e)); });
      return;
    }
    if (kind === 'audit') {
      A.auditFilter = { from: f.from.value, to: f.to.value, login: f.login.value };
      call('adminAudit', A.auditFilter, btn).then(function (a) { A.audit = a; render(); }, function (e) { if (!D.fatal(e)) flash(errText(e), 'danger'); });
      return;
    }
    if (kind === 'find') {
      var q = f.q.value.trim();
      if (!q) { cardErr(f, 'Вкажіть номер замовлення.'); return; }
      A.q = q; A.order = null; A.found = null; A.fixing = null;
      call('adminFindOrders', { q: q }, btn).then(function (d) {
        A.found = d.orders;
        if (d.orders.length === 1) return loadOrder(d.orders[0].order_key);
        render();
      }, function (e) { if (!D.fatal(e)) cardErr(f, errText(e)); });
      return;
    }
    if (kind === 'fix') {
      var fx = A.fixing, st = findStep(fx.key);
      var s = parseKyiv(fx.start), e = fx.end.trim() ? parseKyiv(fx.end) : '';
      if (!s) { cardErr(f, 'Початок: формат 16.12.2026 17:45.'); return; }
      if (e === null) { cardErr(f, 'Кінець: формат 16.12.2026 17:45.'); return; }
      if (!st.x.open && !e) { cardErr(f, 'Вкажіть кінець.'); return; }
      if (e && e <= s) { cardErr(f, 'Кінець має бути пізніше за початок.'); return; }
      if (st.kind === 'stage' && st.x.open && e && !fx.then) { cardErr(f, 'Етап ще йде: оберіть, що далі — завершити замовлення чи поставити на паузу.'); return; }
      if (fx.reason.trim().length < 3) { cardErr(f, 'Вкажіть причину виправлення.'); return; }
      call('adminFixTime', { order_key: A.order.order.order_key, kind: st.kind, id: st.x.id, started_at: s, ended_at: e || '',
        then: fx.then || '', reason: fx.reason.trim() }, btn).then(function (v) {
        A.order = v; A.fixing = null; render(); flash('Виправлено. Підсумки замовлення перераховано, зміну записано в «Журнал змін».', 'ok');
      }, function (er) { if (!D.fatal(er)) cardErr(f, errText(er)); });
      return;
    }
    if (kind === 'qty') {
      var q = A.qtyFix, isInt = function (x) { return /^\d+$/.test(String(x).trim()); };
      if (!isInt(q.total) || Number(q.total) < 1) { cardErr(f, 'Усього штук — ціле число більше 0.'); return; }
      if (!isInt(q.done)) { cardErr(f, 'Готово — ціле число від 0.'); return; }
      if (Number(q.done) > Number(q.total)) { cardErr(f, 'Готово не може бути більше, ніж усього.'); return; }
      if (q.reason.trim().length < 3) { cardErr(f, 'Вкажіть причину виправлення.'); return; }
      call('adminFixProgress', { order_key: A.order.order.order_key, qty_total: Number(q.total), qty_done: Number(q.done), reason: q.reason.trim() }, btn).then(function (v) {
        A.order = v; A.qtyFix = null; render(); flash('Кількість виправлено, зміну записано в «Журнал змін».', 'ok');
      }, function (er) { if (!D.fatal(er)) cardErr(f, errText(er)); });
      return;
    }
    if (kind === 'reset') {
      var o = A.order.order;
      call('adminResetOrder', { order_key: o.order_key, confirm: f.confirm.value.trim() }, btn).then(function (d) {
        flash('Скинуто ' + o.order_key + ' (Orders ' + d.reset.Orders + ', Stages ' + d.reset.Stages + ', Pauses ' + d.reset.Pauses + '). Замовлення знову серед доступних, якщо в журналі воно «Прийнято в роботу».', 'ok');
        A.order = null; A.found = null; A.resetting = false; render();
      }, function (e) { if (!D.fatal(e)) cardErr(f, errText(e)); });
      return;
    }
  }

  window.Admin = {
    open: open,
    /** After logout / another login: forget everything loaded. */
    reset: function () {
      A.people = A.lists = A.journals = A.settings = A.audit = A.order = A.found = A.form = A.pass = A.check = A.fixing = A.renaming = A.qtyFix = A.colorFor = null;
      A.page = ''; A.section = ''; A.q = ''; A.resetting = false; A.seq++;
      root.innerHTML = '';
    }
  };
  D.reroute();
})();
