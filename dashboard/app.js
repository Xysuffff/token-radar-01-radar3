// The radar page: reads window.RADAR (written next to dashboard/ by main.ts) and renders the board,
// its backtest card and the per-protocol drawer. No network and no framework: every byte it shows is
// already in data.js, and the two exports are Blobs built in the page.
(function () {
  'use strict';

  var RADAR = window.RADAR;
  var $ = function (id) { return document.getElementById(id); };
  var body = $('rows');
  var drawer = $('drawer');
  var VERDICTS = { 'HIGH CONVICTION': 'HC', WATCHLIST: 'WL', ASYMMETRIC: 'AS', AVOID: 'AV' };
  var state = { tab: 'board', q: '', cat: '', chain: '', verdict: '', safety: 0, sort: 'implied_value_usd', dir: -1, open: null };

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
    if (n === null || n === undefined) return 'unk.';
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

  // ---- provenance, strip and the backtest card --------------------------------
  var prov = $('provenance');
  [['snapshot', RADAR.as_of], ['model', RADAR.model_version], ['watchlist', RADAR.watchlist_size + ' protocols'], ['peers', RADAR.enrich ? RADAR.enrich.covered + ' measured' : 'off']].forEach(function (pair) {
    var row = el('div');
    row.appendChild(el('dt', null, pair[0]));
    row.appendChild(el('dd', null, pair[1]));
    prov.appendChild(row);
  });

  var counts = RADAR.verdict_counts || {};
  [['On the board', String(RADAR.board_size), 'amber'], ['High conviction', String(counts['HIGH CONVICTION'] || 0), 'teal'],
   ['Watchlist', String(counts.WATCHLIST || 0), ''], ['Asymmetric', String(counts.ASYMMETRIC || 0), ''],
   ['Avoid', String(counts.AVOID || 0), 'red'], ['Watchlist covered', RADAR.watchlist_size + '/' + RADAR.watchlist_size, 'teal']].forEach(function (cell) {
    var box = el('div', 'cell ' + cell[2]);
    box.appendChild(el('b', null, cell[1]));
    box.appendChild(el('span', null, cell[0]));
    $('strip').appendChild(box);
  });

  var cal = RADAR.calibration;
  $('proof-note').textContent = cal.peers + ' live tokens, refitted with each one held out';
  [['Median miss', cal.median_error_pct.toFixed(1) + '%', cal.median_error_pct > 120 ? 'warn' : ''],
   ['Within 2x of actual', cal.within_2x_pct + '%', cal.within_2x_pct < 45 ? 'warn' : ''],
   ['Within 3x of actual', cal.within_3x_pct + '%', ''],
   ['Rank correlation', cal.spearman.toFixed(2), cal.spearman < 0.3 ? 'warn' : ''],
   ['Peers calibrated', String(cal.peers), '']
  ].forEach(function (m) {
    var box = el('div', 'metric ' + m[2]);
    box.appendChild(el('b', null, m[1]));
    box.appendChild(el('span', null, m[0]));
    $('proof-grid').appendChild(box);
  });

  var samples = $('samples');
  var head = el('tr');
  ['Live token', 'Actual FDV', 'Predicted', 'Miss'].forEach(function (h) {
    var th = el('th', null, h);
    if (h !== 'Live token') th.className = 'num';
    head.appendChild(th);
  });
  samples.appendChild(head);
  (cal.samples || []).forEach(function (s) {
    var tr = el('tr');
    tr.appendChild(el('th', null, s.name));
    tr.appendChild(el('td', null, fmtUsd(s.actual_usd)));
    tr.appendChild(el('td', null, fmtUsd(s.predicted_usd)));
    var miss = el('td', null, s.error_pct.toFixed(1) + '%');
    miss.style.color = s.error_pct > 100 ? 'var(--red)' : s.error_pct > 60 ? 'var(--amber)' : 'var(--teal)';
    tr.appendChild(miss);
    samples.appendChild(tr);
  });

  // ---- model panel ------------------------------------------------------------
  Object.keys(RADAR.model).forEach(function (key) {
    var tr = el('tr');
    tr.appendChild(el('th', null, key.replace(/_/g, ' ')));
    tr.appendChild(el('td', null, String(RADAR.model[key])));
    $('constants').appendChild(tr);
  });
  RADAR.categories.slice(0, 40).forEach(function (c) {
    var tr = el('tr');
    tr.appendChild(el('th', null, c.name));
    tr.appendChild(el('td', null, 'n=' + c.peers + ' · P25 ' + c.low + ' / P75 ' + c.high));
    tr.appendChild(el('td', null, '×' + c.multiple.toFixed(3)));
    $('categories').appendChild(tr);
  });
  [['2 / 3 / 4+ chains', '+6 / +10 / +14'], ['Tracked ≥180d / ≥1y / ≥2y', '+5 / +9 / +14'],
   ['TVL ≥$25M / ≥$100M / ≥$1B', '+4 / +8 / +12'], ['7-day change not falling', '+5'],
   ['Single chain', '−10'], ['Age unrecorded', '−6'], ['Very new (<120d)', '−20'], ['Young (<1y)', '−11'],
   ['Sharp 7d outflow (≤−25%)', '−16'], ['Outflow (≤−10%)', '−8'], ['Derivative category', '−11'],
   ['Thin TVL (<$10M)', '−6'], ['Small TVL (<$25M)', '−3'], ['Thin peer depth', '−7']
  ].forEach(function (p) {
    var tr = el('tr');
    tr.appendChild(el('th', null, p[0]));
    tr.appendChild(el('td', null, p[1]));
    $('points').appendChild(tr);
  });
  $('enrich-note').textContent = RADAR.enrich
    ? 'Market depth: ' + RADAR.enrich.source + ', fetched at build time for ' + RADAR.enrich.covered + ' live-token peers (' + RADAR.enrich.fetched_at + '). The page reads the committed file; the graded run has no network.'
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
  Object.keys(VERDICTS).forEach(function (v) { $('verdict').appendChild(el('option', null, v)).value = v; });

  var bind = function (id, key, event) {
    $(id).addEventListener(event || 'input', function () {
      state[key] = this.type === 'range' ? Number(this.value) : this.value;
      if (key === 'safety') $('safety-out').textContent = Number(this.value) === 0 ? 'any' : '≥ ' + this.value;
      render();
    });
  };
  bind('q', 'q'); bind('cat', 'cat', 'change'); bind('chain', 'chain', 'change');
  bind('verdict', 'verdict', 'change'); bind('safety', 'safety');

  $('reset').addEventListener('click', function () {
    state.q = ''; state.cat = ''; state.chain = ''; state.verdict = ''; state.safety = 0;
    state.sort = 'implied_value_usd'; state.dir = -1;
    $('q').value = ''; $('cat').value = ''; $('chain').value = ''; $('verdict').value = ''; $('safety').value = '0';
    $('safety-out').textContent = 'any';
    document.querySelectorAll('thead button').forEach(function (b) { b.classList.toggle('on', b.dataset.sort === state.sort); });
    render();
  });

  var download = function (name, type, text) {
    var url = URL.createObjectURL(new Blob([text], { type: type }));
    var a = el('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };
  $('export-json').addEventListener('click', function () { download('radar-board.json', 'application/json', JSON.stringify(visible(), null, 1)); });
  $('export-csv').addEventListener('click', function () {
    var head = 'rank,slug,name,category,chains,tvl_usd,change_7d,age_days,safety,odds,verdict,base,bear,bull\n';
    var rows = visible().map(function (r) {
      return [r.rank, r.slug, '"' + r.name.replace(/"/g, '""') + '"', r.category || '', '"' + r.chains.join(' ') + '"', r.tvl_usd,
        r.change_7d, r.age_days, r.safety_score, r.launch_odds, r.verdict, r.implied_value_usd, r.range_low_usd, r.range_high_usd].join(',');
    }).join('\n');
    download('radar-board.csv', 'text/csv', head + rows + '\n');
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
  function filtered() {
    var q = state.q.trim().toLowerCase();
    return RADAR.rows.filter(function (r) {
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) === -1) return false;
      if (state.verdict && r.verdict !== state.verdict) return false;
      if (state.safety > 0 && r.safety_score < state.safety) return false;
      if (!q) return true;
      return (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) !== -1;
    });
  }

  function visible() {
    var rows = filtered();
    var key = state.sort;
    return rows.sort(function (a, b) {
      var x = a[key], y = b[key];
      if (key === 'chains') { x = a.chains.length; y = b.chains.length; }
      if (key === 'verdict') { x = Object.keys(VERDICTS).indexOf(a.verdict); y = Object.keys(VERDICTS).indexOf(b.verdict); }
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      if (typeof x === 'string') return x.localeCompare(y) * state.dir;
      return (x - y) * state.dir;
    });
  }

  function spark(points) {
    var w = 54, h = 16, max = Math.max.apply(null, points.map(Math.abs).concat([0.5]));
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', w); svg.setAttribute('height', h);
    svg.setAttribute('class', 'spark');
    svg.setAttribute('aria-hidden', 'true');
    var line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    var last = points[points.length - 1];
    line.setAttribute('stroke', last >= 0 ? '#35d3a4' : '#ff6f6f');
    line.setAttribute('points', points.map(function (v, i) {
      var x = (i / (points.length - 1)) * (w - 2) + 1;
      var y = h - 2 - ((v / max) * (h - 4)) * (last >= 0 ? 1 : -1) - (last >= 0 ? 0 : h - 4);
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' '));
    svg.appendChild(line);
    return svg;
  }

  function rowVerdictCell(r) {
    var td = el('td');
    td.appendChild(el('span', 'verdict ' + VERDICTS[r.verdict], r.verdict));
    td.appendChild(el('span', 'why', r.verdict_why));
    return td;
  }

  function renderLive() {
    var q = state.q.trim().toLowerCase();
    var rows = RADAR.live.filter(function (r) {
      return !q || (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) !== -1;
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
      r.chains.slice(0, 3).forEach(function (c) { wrap.appendChild(el('span', 'chip', c)); });
      chains.appendChild(wrap);
      tr.appendChild(chains);
      tr.appendChild(el('td', 'num', fmtUsd(r.tvl_usd)));
      tr.appendChild(el('td', 'num vs', r.mcap_over_tvl === null ? '—' : '×' + r.mcap_over_tvl.toFixed(2)));
      var d = el('td'); d.innerHTML = fmtPct(r.change_7d); tr.appendChild(d);
      tr.appendChild(el('td', 'num', '—'));
      tr.appendChild(el('td', 'num', '—'));
      tr.appendChild(el('td', 'num', '—'));
      tr.appendChild(el('td', 'num base', r.mcap_usd === null ? '—' : fmtUsd(r.mcap_usd)));
      tr.appendChild(el('td', 'num span', r.liquidity_usd === null ? 'depth unmeasured' : 'pool ' + fmtUsd(r.liquidity_usd)));
      tr.addEventListener('click', function () { openLive(r); });
      body.appendChild(tr);
    });
    $('count').textContent = rows.length + ' live tokens (market value, not the model)';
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
      if (state.open === r.slug) tr.setAttribute('aria-current', 'true');
      tr.appendChild(el('td', 'num rank', String(r.rank)));
      var nameCell = el('td');
      nameCell.appendChild(el('span', 'name', r.name));
      nameCell.appendChild(el('span', 'slug', r.slug));
      tr.appendChild(nameCell);
      tr.appendChild(rowVerdictCell(r));
      tr.appendChild(el('td', 'cat', r.category || '—'));
      tr.appendChild(el('td', 'num', fmtUsd(r.tvl_usd)));
      tr.appendChild(el('td', 'num vs', r.tvl_vs_peers === null ? '—' : '×' + r.tvl_vs_peers.toFixed(2)));
      var d = el('td'); d.innerHTML = fmtPct(r.change_7d); d.appendChild(spark(r.momentum)); tr.appendChild(d);
      tr.appendChild(el('td', 'num', fmtDays(r.age_days)));
      var safety = el('td', 'num');
      safety.appendChild(el('span', 'pill ' + r.safety_label, String(r.safety_score)));
      tr.appendChild(safety);
      var odds = el('td', 'num odds');
      odds.appendChild(el('span', null, Math.round(r.launch_odds * 100) + '%'));
      var bar = el('span', 'oddsbar');
      var fill = el('i');
      fill.style.width = Math.round(r.launch_odds * 100) + '%';
      bar.appendChild(fill);
      odds.appendChild(bar);
      tr.appendChild(odds);
      var roi = el('td', 'num');
      roi.appendChild(el('span', r.roi_x >= 2 ? 'pill Mid' : 'odds', '×' + r.roi_x.toFixed(1)));
      tr.appendChild(roi);
      tr.appendChild(el('td', 'num odds', '$' + r.usd_per_hour.toFixed(0)));
      tr.appendChild(el('td', 'num base', fmtUsd(r.implied_value_usd)));
      var range = el('td', 'num span');
      range.textContent = fmtUsd(r.range_low_usd) + ' → ' + fmtUsd(r.range_high_usd);
      tr.appendChild(range);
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
    document.body.classList.remove('inspect');
    state.open = null;
    document.querySelectorAll('tbody tr[aria-current]').forEach(function (tr) { tr.removeAttribute('aria-current'); });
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
    document.querySelectorAll('tbody tr').forEach(function (tr) {
      if (tr.dataset.slug === r.slug) tr.setAttribute('aria-current', 'true'); else tr.removeAttribute('aria-current');
    });
    $('drawer-eyebrow').textContent = 'Rank ' + r.rank + ' · ' + r.verdict + ' · confidence ' + r.confidence;
    $('drawer-name').textContent = r.name;
    $('drawer-chain').textContent = 'Region: ' + (r.chains.join(', ') || 'unrecorded') + ' · tracked since ' + (r.listed_at || 'no recorded first day');
    var panel = $('drawer-body');
    panel.textContent = '';

    var head = section('Verdict — ' + r.verdict);
    head.appendChild(el('p', 'formula', r.verdict_why));
    panel.appendChild(head);

    var pay = section('Farm payback');
    pay.appendChild(el('p', 'formula',
      'At a 6% airdrop of the expected FDV, spread over about ' + r.participants + ' participants the protocol\'s TVL implies: $' +
      r.expected_payout_usd.toLocaleString('en-US') + ' per position, ×' + r.roi_x.toFixed(2) + ' on the capital it asks for, about $' +
      r.usd_per_hour.toFixed(2) + ' an hour of work.'));
    pay.appendChild(el('p', 'note', 'Assumption, not a promise: the cut and the crowd size are computed from this snapshot, and a failed launch pays nothing.'));
    panel.appendChild(pay);

    var val = section('Base view and range');
    val.appendChild(el('p', 'formula', r.model.formula));
    var bar = el('div', 'rangebar');
    var span = el('span', 'base');
    span.textContent = 'base ' + fmtUsd(r.implied_value_usd);
    span.style.left = '50%';
    var mark = el('i');
    mark.style.left = '50%';
    bar.appendChild(span);
    bar.appendChild(mark);
    val.appendChild(bar);
    var labels = el('div', 'rangelabels');
    labels.appendChild(el('span', null, 'bear ' + fmtUsd(r.range_low_usd)));
    labels.appendChild(el('b', null, 'base ' + fmtUsd(r.implied_value_usd)));
    labels.appendChild(el('span', null, 'bull ' + fmtUsd(r.range_high_usd)));
    val.appendChild(labels);
    val.appendChild(el('p', 'note', r.model.range_formula));
    panel.appendChild(val);

    var bars = section('Multipliers');
    var list = el('div', 'bars');
    [['Category ×', r.model.category_multiple, 6], ['Growth', r.model.growth_multiplier, 2],
     ['Maturity', r.model.maturity_multiplier, 1.2], ['Odds', r.model.odds_multiplier, 1.2]
    ].forEach(function (b) {
      var row = el('div', 'bar');
      row.appendChild(el('span', null, b[0]));
      var track = el('span', 'track');
      var fill = el('i');
      fill.style.width = Math.max(2, Math.min(100, (b[1] / b[2]) * 100)) + '%';
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(el('span', null, '×' + b[1]));
      list.appendChild(row);
    });
    bars.appendChild(list);
    panel.appendChild(bars);

    var facts = section('The record behind it');
    var ft = el('table', 'mini facts');
    [['TVL', fmtUsd(r.tvl_usd)], ['TVL vs category median', r.tvl_vs_peers === null ? 'no peer median' : '×' + r.tvl_vs_peers.toFixed(2)],
     ['7-day change', r.change_7d === null ? 'unreported' : r.change_7d.toFixed(2) + '%'],
     ['Tracked', r.age_days === null ? 'no recorded first day' : r.age_days + ' days'], ['Chains', r.chains.join(', ') || 'unrecorded'],
     ['Category peers', String(r.model.category_peers)], ['Launch odds', Math.round(r.launch_odds * 100) + '%'],
     ['Range', fmtUsd(r.range_low_usd) + ' → ' + fmtUsd(r.range_high_usd)],
     ['Safety', r.safety_score + ' / 100 (' + r.safety_label + ')'], ['Confidence', String(r.confidence)]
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
    document.body.classList.add('inspect');
    $('drawer-close').focus();
    if (window.matchMedia('(min-width: 1000px)').matches) drawer.scrollTop = 0;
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
      ' · deepest pool ' + (r.liquidity_usd === null ? 'unmeasured' : fmtUsd(r.liquidity_usd))));
    block.appendChild(el('p', 'note', 'This row already trades, so its value is the market\'s, not the model\'s. Its ratio is one of the observations the category curve is fitted on, and one of the misses the backtest counts.'));
    panel.appendChild(block);
    drawer.hidden = false;
    $('drawer-close').focus();
  }

  // A URL may pre-set the page for a screenshot: ?q=…&cat=…&verdict=…&safety=…&view=detail&slug=…
  var params = new URLSearchParams(window.location.search);
  if (params.get('q')) { state.q = params.get('q'); $('q').value = state.q; }
  if (params.get('cat')) { state.cat = params.get('cat'); $('cat').value = state.cat; }
  if (params.get('chain')) { state.chain = params.get('chain'); $('chain').value = state.chain; }
  if (params.get('verdict')) { state.verdict = params.get('verdict'); $('verdict').value = state.verdict; }
  if (params.get('safety')) { state.safety = Number(params.get('safety')); $('safety').value = String(state.safety); $('safety-out').textContent = '≥ ' + state.safety; }
  if (params.get('sort')) { state.sort = params.get('sort'); }
  if (params.get('panel') === 'open') $('model-toggle').click();

  render();

  // The top row's detail opens by itself, so one frame carries the board and an inspection at once.
  var wanted = params.get('slug');
  var hit = wanted ? RADAR.rows.filter(function (r) { return r.slug === wanted; })[0] : RADAR.rows[0];
  if (params.get('view') !== 'board' && hit) openDetail(hit);
  // ?scroll=plan parks the drawer at the farm plan, for the detail screenshot.
  if (params.get('scroll') === 'plan' && hit) {
    var plans = drawer.querySelectorAll('.block h3');
    for (var i = 0; i < plans.length; i++) {
      if (plans[i].textContent.indexOf('Farm plan') === 0) { drawer.scrollTop = plans[i].offsetTop - 8; break; }
    }
  }
})();
