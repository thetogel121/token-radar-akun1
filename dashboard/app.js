'use strict';
const R = window.RADAR;
const $ = (s) => document.querySelector(s);
const fmt$ = (n) => n == null ? '—' : '$' + Math.round(n).toLocaleString('en-US');
const fmtPct = (n) => n == null ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%';
const fmtAge = (n) => n == null ? 'unknown' : n >= 365 ? (n / 365).toFixed(1) + 'y' : n + 'd';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const state = { q: '', cat: '', chain: '', verdict: '', watch: false, sort: 'rank', dir: 1 };
const params = new URLSearchParams(location.search);
if (params.get('slug')) state.slug = params.get('slug');
if (params.get('verdict')) state.verdict = params.get('verdict');
if (params.get('category')) state.cat = params.get('category');
if (params.get('q')) state.q = params.get('q');

// ---- header + integrity strip ----
$('#topmeta').innerHTML = `Snapshot <b>${esc(R.as_of)}</b><br>Board <b>${R.board_size} rows</b> · Watchlist <b>${R.watchlist_size}</b><br>Model <b>${esc(R.model_version)}</b> · peer median <b>${R.model.peer_overall}</b>`;
const ig = R.integrity;
$('#integrity-strip').innerHTML =
  `<span><b>INTEGRITY STRIP</b> — the snapshot as received, nothing added:</span>` +
  `<span>Source: ${esc(R.source.replace(/^DefiLlama /, ''))}</span>` +
  `<span>Protocols: <b>${ig.protocols}</b> · pre-token records: <b>${ig.pre_token}</b></span>` +
  `<span>Complete fields (growth + listing date + category): <b>${ig.complete_pct}%</b> (${ig.complete_fields}/${ig.protocols})</span>` +
  `<span><i class="dot full"></i>full record</span><span><i class="dot partial"></i>1 gap</span><span><i class="dot thin"></i>2+ gaps</span>` +
  `<span>Rows below carry their own flags — a gap is shown, never filled in.</span>`;

// ---- model audit panel ----
const a = R.audit.timeSplit, al = R.audit.alphaSplit;
const card = (v, l) => `<div class="card"><b>${v}</b><span>${l}</span></div>`;
$('#audit-grid').innerHTML =
  card(R.model.peer_overall.toFixed(3), 'All-peer median mcap/TVL — the fallback multiple') +
  card(a.aToB.fitMultiple.toFixed(3) + ' → ' + (a.aToB.medAPE * 100).toFixed(0) + '% / ' + a.bToA.fitMultiple.toFixed(3) + ' → ' + (a.bToA.medAPE * 100).toFixed(0) + '%', `Held-out test 1 — split by listing date (n=${a.aToB.nFit}/${a.aToB.nTest}), fitted one way then the other; median error both ways`) +
  card(al.aToB.fitMultiple.toFixed(3) + ' → ' + (al.aToB.medAPE * 100).toFixed(0) + '% / ' + al.bToA.fitMultiple.toFixed(3) + ' → ' + (al.bToA.medAPE * 100).toFixed(0) + '%', `Held-out test 2 — split alphabetically by slug (n=${al.aToB.nFit}/${al.aToB.nTest}), fitted one way then the other; median error both ways`) +
  card(R.rows.filter((r) => r.verdict === 'FARM').length + ' FARM', `${R.rows.filter((r) => r.verdict === 'WAIT').length} WAIT · ${R.rows.filter((r) => r.verdict === 'SKIP').length} SKIP — verdicts from peer odds, growth and record completeness`);

// ---- filters ----
const cats = [...new Set(R.rows.map((r) => r.category).filter(Boolean))].sort();
const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
for (const c of cats) $('#f-cat').insertAdjacentHTML('beforeend', `<option>${esc(c)}</option>`);
for (const c of chains) $('#f-chain').insertAdjacentHTML('beforeend', `<option>${esc(c)}</option>`);
$('#q').value = state.q; $('#f-cat').value = state.cat; $('#f-verdict').value = state.verdict;
$('#f-chain').value = params.get('chain') || '';
if (params.get('chain')) state.chain = params.get('chain');

function visible() {
  let rows = R.rows.filter((r) =>
    (!state.q || (r.name + ' ' + r.slug).toLowerCase().includes(state.q.toLowerCase())) &&
    (!state.cat || r.category === state.cat) &&
    (!state.chain || r.chains.includes(state.chain)) &&
    (!state.verdict || r.verdict === state.verdict) &&
    (!state.watch || r.on_watchlist));
  const k = state.sort, d = state.dir;
  rows = [...rows].sort((x, y) => {
    const vx = x[k], vy = y[k];
    if (vx == null && vy == null) return (x.rank - y.rank) * d;
    if (vx == null) return 1; if (vy == null) return -1;
    if (typeof vx === 'string') return vx.localeCompare(vy) * d;
    return (vx - vy) * d;
  });
  return rows;
}

function dot(r) { return `<i class="dot ${r.integrity_level}" title="${esc(r.integrity_flags.join('; ') || 'full record')}"></i>`; }

function render() {
  const rows = visible();
  $('#count').textContent = `${rows.length} of ${R.rows.length} rows`;
  $('#rows').innerHTML = rows.map((r) => `<tr data-slug="${esc(r.slug)}">
    <td>${r.rank}</td>
    <td class="name">${esc(r.name)} <span class="slug">${esc(r.slug)}</span>${r.on_watchlist ? ' <span class="wl">WATCHLIST</span>' : ''}</td>
    <td>${esc(r.category || '—')}</td>
    <td>${r.chains.slice(0, 2).map(esc).join(', ')}${r.chains.length > 2 ? ' +' + (r.chains.length - 2) : ''}</td>
    <td>${fmt$(r.tvl_usd)}</td><td>${fmtPct(r.change_7d)}</td><td>${fmtAge(r.age_days)}</td>
    <td>${(r.odds * 100).toFixed(0)}% <span class="slug">n=${r.odds_n}</span></td>
    <td><b>${fmt$(r.implied_value_usd)}</b></td>
    <td><span class="pill ${r.verdict}">${r.verdict}</span></td>
    <td>${dot(r)}</td></tr>`).join('');
  document.querySelectorAll('#rows tr').forEach((tr) => tr.addEventListener('click', () => openDetail(tr.dataset.slug, false)));
}

function openDetail(slug, scroll) {
  const r = R.rows.find((x) => x.slug === slug);
  if (!r) return;
  const el = $('#detail');
  el.hidden = false;
  el.innerHTML = `<h2>${esc(r.name)} <span class="slug">#${r.rank} · ${esc(r.slug)}</span> ${r.on_watchlist ? '<span class="wl">WATCHLIST</span>' : ''}</h2>
  <div class="meta">${esc(r.category || 'Category unreported')} · ${r.chains.map(esc).join(', ') || 'no chains listed'} · TVL ${fmt$(r.tvl_usd)} · 7d ${fmtPct(r.change_7d)} · listed ${esc(r.listed_at || 'unknown')} (${fmtAge(r.age_days)}) · records no token in the snapshot</div>
  <div class="dgrid">
    <div><h3>Value model — every input shown</h3><dl class="kv">
      <dt>Implied value</dt><dd><b>${fmt$(r.implied_value_usd)}</b></dd>
      <dt>TVL × peer multiple</dt><dd>${fmt$(r.tvl_usd)} × ${r.peer_multiple}</dd>
      <dt>Peer basis</dt><dd>${esc(r.peer_basis)}</dd>
      <dt>Growth factor</dt><dd>${r.growth_factor} (${r.growth_pct > 0 ? '+' : ''}${r.growth_pct}% clamped)</dd>
      <dt>Seasoning factor</dt><dd>${r.seasoning_factor}</dd>
      <dt>Token odds</dt><dd>${(r.odds * 100).toFixed(0)}% of ${r.odds_n} peers</dd>
      <dt>Odds basis</dt><dd>${esc(r.odds_basis)}</dd>
    </dl></div>
    <div><h3>Integrity strip — this row's record</h3>
      <p>${r.integrity_flags.length ? r.integrity_flags.map((f) => `<span class="flag">⚠ ${esc(f)}</span>`).join('<br>') : '<span class="flag" style="color:var(--grn)">Full record: growth, listing date, category and chains all present.</span>'}</p>
      <p>Level: <b>${r.integrity_level}</b>. Gaps are shown, never estimated away: unreported growth counts as zero in the model, an unknown listing date as a 0.85 seasoning factor — both stated in the audit panel.</p>
      <h3>Costed farm verdict — ${r.verdict}</h3>
      <p>Estimated gas/fees for the plan: <b>about $${r.est_gas_usd}</b> plus the position capital, over about <b>${r.est_weeks} weeks</b>. Verdict follows peer odds, growth and record completeness; it is a reading of the record, not a promise.</p>
    </div>
    <div><h3>Farm plan — costed steps</h3><ol class="steps">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div>
  </div>`;
  if (scroll) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 64, behavior: 'instant' });
}

// ---- live (already trading) ----
$('#liverows').innerHTML = R.live.map((p) => `<tr><td class="name">${esc(p.name)} <span class="slug">${esc(p.slug)}${p.symbol ? ' · ' + esc(p.symbol) : ''}</span></td><td>${esc(p.category || '—')}</td><td>${fmt$(p.tvl_usd)}</td><td>${fmt$(p.mcap_usd)}</td><td>${fmtPct(p.change_7d)}</td></tr>`).join('');

// ---- events ----
$('#q').addEventListener('input', (e) => { state.q = e.target.value; render(); });
$('#f-cat').addEventListener('change', (e) => { state.cat = e.target.value; render(); });
$('#f-chain').addEventListener('change', (e) => { state.chain = e.target.value; render(); });
$('#f-verdict').addEventListener('change', (e) => { state.verdict = e.target.value; render(); });
$('#f-watch').addEventListener('change', (e) => { state.watch = e.target.checked; render(); });
document.querySelectorAll('#board th[data-sort]').forEach((th) => th.addEventListener('click', () => {
  const k = th.dataset.sort;
  if (state.sort === k) state.dir *= -1; else { state.sort = k; state.dir = 1; }
  render();
}));

render();
if (state.slug) openDetail(state.slug, true);
