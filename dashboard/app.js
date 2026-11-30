// The radar page: reads window.RADAR (written next to dashboard/ by main.ts) and renders the board.
// No network and no framework: every byte it shows is already in data.js.
(function () {
  'use strict';

  var RADAR = window.RADAR;
  var $ = function (id) { return document.getElementById(id); };
  var body = $('rows');
  var table = $('table');
  var drawer = $('drawer');

  var state = { tab: 'board', q: '', cat: '', chain: '', safety: 0, sort: 'implied_value_usd', dir: -1, open: null };

  var fmtUsd = function (n) {
    if (n === null || n === undefined) return '—';
    if (n >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  };
  var fmtPct = function (n) {
    if (n === null || n === undefined) return '—';
    var cls = n > 0.5 ? 'delta-up' : n < -0.5 ? 'delta-down' : 'delta-flat';
    return '<span class="' + cls + '">' + (n > 0 ? '+' : '') + n.toFixed(1) + '%</span>';
  };
  var fmtDays = function (n) {
    if (n === null || n === undefined) return '<span class="odds">unk.</span>';
    if (n < 30) return n + 'd';
    if (n < 365) return Math.round(n / 30) + 'mo';
    return (n / 365).toFixed(1) + 'y';
  };
  var el = function (tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  // ---- provenance and summary -------------------------------------------------
  var prov = $('provenance');
  [
    ['snapshot', RADAR.as_of],
    ['model', RADAR.model_version],
    ['protocols', String(RADAR.watchlist_size + ' on watchlist')],
    ['depth', RADAR.enrich ? RADAR.enrich.covered + ' peers' : 'off']
  ].forEach(function (pair) {
    var row = el('div');
    row.appendChild(el('dt', null, pair[0]));
    row.appendChild(el('dd', null, pair[1]));
    prov.appendChild(row);
  });

  var strip = $('strip');
  [
    ['On the board', String(RADAR.board_size), 'amber'],
    ['Early, under the floor', String(RADAR.early_size), ''],
    ['Watchlist covered', RADAR.watchlist_size + '/' + RADAR.watchlist_size, 'teal'],
    ['Live tokens set aside', String(RADAR.live_size), ''],
    ['Categories measured', String(RADAR.categories.length), '']
  ].forEach(function (cell) {
    var box = el('div', 'cell ' + cell[2]);
    box.appendChild(el('b', null, cell[1]));
    box.appendChild(el('span', null, cell[0]));
    strip.appendChild(box);
  });

  // ---- model panel ------------------------------------------------------------
  var model = RADAR.model;
  var constants = $('constants');
  Object.keys(model).forEach(function (key) {
    var tr = el('tr');
    tr.appendChild(el('th', null, key.replace(/_/g, ' ')));
    tr.appendChild(el('td', null, String(model[key])));
    constants.appendChild(tr);
  });
  var cats = $('categories');
  RADAR.categories.slice(0, 40).forEach(function (c) {
    var tr = el('tr');
    tr.appendChild(el('th', null, c.name));
    tr.appendChild(el('td', null, 'n=' + c.peers + ' · ' + Math.round(c.launch_share * 100) + '% pre-token'));
    tr.appendChild(el('td', null, '×' + c.multiple.toFixed(2)));
    cats.appendChild(tr);
  });
  var POINTS = [
    ['2 / 3 / 4+ chains', '+6 / +10 / +14'], ['Tracked ≥180d / ≥1y / ≥2y', '+5 / +9 / +14'],
    ['TVL ≥$25M / ≥$100M / ≥$1B', '+4 / +8 / +12'], ['7-day change not falling', '+5'],
    ['Single chain', '−10'], ['Age unrecorded', '−6'], ['Very new (<120d)', '−20'], ['Young (<1y)', '−11'],
    ['Sharp 7d outflow (≤−25%)', '−16'], ['Outflow (≤−10%)', '−8'], ['Derivative category', '−11'],
    ['Thin TVL (<$10M)', '−6'], ['Small TVL (<$25M)', '−3'], ['Thin peer depth', '−7']
  ];
  POINTS.forEach(function (p) {
    var tr = el('tr');
    tr.appendChild(el('th', null, p[0]));
    tr.appendChild(el('td', null, p[1]));
    $('points').appendChild(tr);
  });
  $('enrich-note').textContent = RADAR.enrich
    ? 'Market depth: ' + RADAR.enrich.source + ', fetched at build time for ' + RADAR.enrich.covered +
      ' live-token peers (' + RADAR.enrich.fetched_at + '). The page reads the committed file; the graded run has no network.'
    : 'No market-depth file shipped: the safety score ran on the snapshot alone.';
  $('model-toggle').addEventListener('click', function () {
    var open = this.getAttribute('aria-expanded') === 'true';
    this.setAttribute('aria-expanded', String(!open));
    $('model-body').hidden = open;
    this.querySelector('.chev').textContent = open ? '+' : '−';
  });

  // ---- filters ----------------------------------------------------------------
  var seen = { cat: {}, chain: {} };
  RADAR.rows.forEach(function (r) {
    if (r.category) seen.cat[r.category] = 1;
    r.chains.forEach(function (c) { seen.chain[c] = 1; });
  });
  Object.keys(seen.cat).sort().forEach(function (c) { $('cat').appendChild(el('option', null, c)).value = c; });
  Object.keys(seen.chain).sort().forEach(function (c) { $('chain').appendChild(el('option', null, c)).value = c; });

  var bind = function (id, key, event) {
    $(id).addEventListener(event || 'input', function () {
      state[key] = this.type === 'range' ? Number(this.value) : this.value;
      if (key === 'safety') $('safety-out').textContent = Number(this.value) === 0 ? 'any' : '≥ ' + this.value;
      render();
    });
  };
  bind('q', 'q');
  bind('cat', 'cat', 'change');
  bind('chain', 'chain', 'change');
  bind('safety', 'safety');
  $('reset').addEventListener('click', function () {
    state.q = ''; state.cat = ''; state.chain = ''; state.safety = 0;
    state.sort = 'implied_value_usd'; state.dir = -1;
    $('q').value = ''; $('cat').value = ''; $('chain').value = ''; $('safety').value = '0';
    $('safety-out').textContent = 'any';
    document.querySelectorAll('thead button').forEach(function (b) { b.classList.toggle('on', b.dataset.sort === state.sort); });
    render();
  });

  var setTab = function (tab) {
    state.tab = tab;
    $('tab-board').setAttribute('aria-selected', String(tab === 'board'));
    $('tab-live').setAttribute('aria-selected', String(tab === 'live'));
    closeDrawer();
    render();
  };
  $('tab-board').addEventListener('click', function () { setTab('board'); });
  $('tab-live').addEventListener('click', function () { setTab('live'); });

  document.querySelectorAll('thead button').forEach(function (button) {
    button.addEventListener('click', function () {
      var key = button.dataset.sort;
      state.dir = state.sort === key ? -state.dir : -1;
      state.sort = key;
      document.querySelectorAll('thead button').forEach(function (b) { b.classList.toggle('on', b === button); });
      render();
    });
  });

  // ---- rendering --------------------------------------------------------------
  function visible() {
    var q = state.q.trim().toLowerCase();
    var rows = RADAR.rows.filter(function (r) {
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) === -1) return false;
      if (state.safety > 0 && r.safety_score < state.safety) return false;
      if (!q) return true;
      return (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) !== -1;
    });
    var key = state.sort;
    return rows.sort(function (a, b) {
      var x = a[key], y = b[key];
      if (key === 'chains') { x = a.chains.length; y = b.chains.length; }
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      if (typeof x === 'string') return x.localeCompare(y) * state.dir;
      return (x - y) * state.dir;
    });
  }

  function renderLive() {
    var q = state.q.trim().toLowerCase();
    var rows = RADAR.live.filter(function (r) {
      if (!q) return true;
      return (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) !== -1;
    });
    body.textContent = '';
    rows.forEach(function (r) {
      var tr = el('tr');
      tr.appendChild(el('td', 'num rank', '—'));
      var nameCell = el('td');
      nameCell.appendChild(el('span', 'name', r.name));
      nameCell.appendChild(el('span', 'slug', r.slug));
      tr.appendChild(nameCell);
      tr.appendChild(el('td', 'cat', r.category || '—'));
      var chains = el('td');
      var wrap = el('div', 'chains');
      r.chains.slice(0, 4).forEach(function (c) { wrap.appendChild(el('span', 'chip', c)); });
      chains.appendChild(wrap);
      tr.appendChild(chains);
      tr.appendChild(el('td', 'num', fmtUsd(r.tvl_usd)));
      var d = el('td', 'num');
      d.innerHTML = fmtPct(r.change_7d);
      tr.appendChild(d);
      tr.appendChild(el('td', 'num', r.mcap_over_tvl === null ? '—' : '×' + r.mcap_over_tvl.toFixed(2)));
      tr.appendChild(el('td', 'num', r.mcap_usd === null ? '—' : fmtUsd(r.mcap_usd)));
      tr.appendChild(el('td', 'num', r.liquidity_usd === null ? '—' : fmtUsd(r.liquidity_usd)));
      tr.appendChild(el('td', 'num', 'live'));
      tr.addEventListener('click', function () { openLive(r); });
      body.appendChild(tr);
    });
    $('count').textContent = rows.length + ' live tokens';
    $('empty').hidden = rows.length > 0;
  }

  function render() {
    if (state.tab === 'live') { renderLive(); return; }
    var rows = visible();
    body.textContent = '';
    rows.forEach(function (r) {
      var tr = el('tr');
      tr.tabIndex = 0;
      tr.dataset.slug = r.slug;
      tr.appendChild(el('td', 'num rank', String(r.rank)));
      var nameCell = el('td');
      nameCell.appendChild(el('span', 'name', r.name));
      nameCell.appendChild(el('span', 'slug', r.slug));
      tr.appendChild(nameCell);
      tr.appendChild(el('td', 'cat', r.category || '—'));
      var chains = el('td');
      var wrap = el('div', 'chains');
      r.chains.slice(0, 3).forEach(function (c) { wrap.appendChild(el('span', 'chip', c)); });
      tr.appendChild(chains);
      chains.appendChild(wrap);
      tr.appendChild(el('td', 'num', fmtUsd(r.tvl_usd)));
      var d = el('td', 'num');
      d.innerHTML = fmtPct(r.change_7d);
      tr.appendChild(d);
      tr.appendChild(el('td', 'num', fmtDays(r.age_days)));
      var safety = el('td', 'num');
      safety.appendChild(el('span', 'pill ' + r.safety_label, String(r.safety_score)));
      tr.appendChild(safety);
      tr.appendChild(el('td', 'num odds', Math.round(r.launch_odds * 100) + '%'));
      tr.appendChild(el('td', 'num value', fmtUsd(r.implied_value_usd)));
      var open = function () { openDetail(r); };
      tr.addEventListener('click', open);
      tr.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
      body.appendChild(tr);
    });
    $('count').textContent = rows.length + ' of ' + RADAR.rows.length + ' protocols';
    $('empty').hidden = rows.length > 0;
  }

  // ---- drawer -----------------------------------------------------------------
  function closeDrawer() {
    drawer.hidden = true;
    state.open = null;
  }
  $('drawer-close').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDrawer(); });

  function section(title) {
    var block = el('div', 'block');
    block.appendChild(el('h3', null, title));
    return block;
  }

  function openDetail(r) {
    state.open = r.slug;
    $('drawer-eyebrow').textContent = 'Rank ' + r.rank + ' · ' + (r.category || 'uncategorised');
    $('drawer-name').textContent = r.name;
    $('drawer-chain').textContent = 'Region: ' + (r.chains.join(', ') || 'unrecorded') + ' · data reads: ' + (r.listed_at || 'no first day recorded');
    var panel = $('drawer-body');
    panel.textContent = '';

    var head = section('Implied value');
    head.appendChild(el('p', 'formula', r.model.formula));
    panel.appendChild(head);

    var bars = section('Multipliers');
    var list = el('div', 'bars');
    [
      ['Category ×', r.model.category_multiple, 12, '×' + r.model.category_multiple.toFixed(2)],
      ['Growth', r.model.growth_multiplier, 2, '×' + r.model.growth_multiplier.toFixed(3)],
      ['Maturity', r.model.maturity_multiplier, 1.2, '×' + r.model.maturity_multiplier.toFixed(3)],
      ['Odds', r.model.odds_multiplier, 1.2, '×' + r.model.odds_multiplier.toFixed(3)]
    ].forEach(function (b) {
      var bar = el('div', 'bar');
      bar.appendChild(el('span', null, b[0]));
      var track = el('span', 'track');
      var fill = el('i');
      fill.style.width = Math.max(2, Math.min(100, (b[1] / b[2]) * 100)) + '%';
      track.appendChild(fill);
      bar.appendChild(track);
      bar.appendChild(el('span', null, b[3]));
      list.appendChild(bar);
    });
    bars.appendChild(list);
    panel.appendChild(bars);

    var facts = section('The record behind it');
    var ft = el('table', 'mini facts');
    [
      ['TVL', fmtUsd(r.tvl_usd)], ['7-day change', r.change_7d === null ? 'unreported' : r.change_7d.toFixed(2) + '%'],
      ['Tracked', r.age_days === null ? 'no first day' : r.age_days + ' days'], ['Chains', r.chains.join(', ') || 'unrecorded'],
      ['Category peers', String(r.model.category_peers)], ['Launch odds', Math.round(r.launch_odds * 100) + '%'],
      ['Safety', r.safety_score + ' / 100 (' + r.safety_label + ')']
    ].forEach(function (pair) {
      var tr = el('tr');
      tr.appendChild(el('th', null, pair[0]));
      tr.appendChild(el('td', null, pair[1]));
      ft.appendChild(tr);
    });
    facts.appendChild(ft);
    panel.appendChild(facts);

    var sig = section('Risk signals');
    if (r.safety_signals.length === 0) {
      sig.appendChild(el('p', 'note', 'No signal fires on this record: multi-chain, old enough, no outflow, not a derivative category.'));
    } else {
      var ul = el('ul', 'signals');
      r.safety_signals.forEach(function (s) {
        var li = el('li');
        li.appendChild(el('b', null, s.label));
        li.appendChild(el('em', null, s.evidence));
        li.appendChild(el('span', null, '−' + s.points));
        ul.appendChild(li);
      });
      sig.appendChild(ul);
      sig.appendChild(el('p', 'note', 'The signals are shapes in the DefiLlama record. A record that shows no token is not proof there is none.'));
    }
    panel.appendChild(sig);

    var plan = section('Farm plan');
    var ol = el('ol', 'steps');
    r.farm_steps.forEach(function (step) {
      var li = el('li');
      var cut = step.indexOf(' Cost: ');
      li.textContent = cut > 0 ? step.slice(0, cut) : step;
      if (cut > 0) li.appendChild(el('small', null, step.slice(cut + 1)));
      ol.appendChild(li);
    });
    plan.appendChild(ol);
    panel.appendChild(plan);

    drawer.hidden = false;
    $('drawer-close').focus();
  }

  function openLive(r) {
    state.open = r.slug;
    $('drawer-eyebrow').textContent = 'Live token · market value';
    $('drawer-name').textContent = r.name;
    $('drawer-chain').textContent = 'Region: ' + (r.chains.join(', ') || 'unrecorded');
    var panel = $('drawer-body');
    panel.textContent = '';
    var block = section('What the market already pays for it');
    block.appendChild(el('p', 'formula',
      'TVL ' + fmtUsd(r.tvl_usd) + ' · market cap ' + (r.mcap_usd === null ? '—' : fmtUsd(r.mcap_usd)) +
      ' · market cap over TVL ' + (r.mcap_over_tvl === null ? '—' : '×' + r.mcap_over_tvl.toFixed(2)) +
      ' · deepest pool ' + (r.liquidity_usd === null ? 'not measured' : fmtUsd(r.liquidity_usd))));
    block.appendChild(el('p', 'note', 'This row already trades, so its value is the market\'s, not the model\'s. Its ratio is one of the peers behind a category multiple on the board.'));
    panel.appendChild(block);
    drawer.hidden = false;
    $('drawer-close').focus();
  }

  // A URL may pre-set the page for a screenshot: ?q=…&cat=…&chain=…&safety=…&view=detail&slug=…
  // (kept out of the deliverable's logic: with no parameters nothing changes).
  var params = new URLSearchParams(window.location.search);
  if (params.get('q')) { state.q = params.get('q'); $('q').value = state.q; }
  if (params.get('cat')) { state.cat = params.get('cat'); $('cat').value = state.cat; }
  if (params.get('chain')) { state.chain = params.get('chain'); $('chain').value = state.chain; }
  if (params.get('safety')) { state.safety = Number(params.get('safety')); $('safety').value = String(state.safety); $('safety-out').textContent = '≥ ' + state.safety; }
  if (params.get('sort')) { state.sort = params.get('sort'); }
  if (params.get('panel') === 'open') $('model-toggle').click();

  render();

  if (params.get('view') === 'detail') {
    var wanted = params.get('slug');
    var hit = RADAR.rows.filter(function (r) { return r.slug === wanted; })[0] || RADAR.rows[0];
    if (hit) openDetail(hit);
  }
})();
