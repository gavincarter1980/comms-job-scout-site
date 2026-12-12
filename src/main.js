import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import outputs from '../amplify_outputs.json';

Amplify.configure(outputs);
const client = generateClient({ authMode: 'identityPool' });

/* ---------- state ---------- */
let DATA = null, ROLES = [], secFilter = 'all', intOnly = false, soonOnly = false, newOnly = false;
const SECTORS = ['Sport', 'Government', 'Other sectors'];
const STORE_KEY = 'cjs-tags-v1';
let STATE = {};            // roleId -> {tag, applied}
let KNOWN = {};            // roleIds that already have a record in the database
let ONLINE = false;        // true once the shared tags have loaded
const chains = {};         // roleId -> promise chain, so saves for one role run in order

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
// Stable id from title + employer, so tags survive the twice-daily refresh
const rid = (r) => (r.title + '|' + r.employer).toLowerCase().replace(/[^a-z0-9|]+/g, '-');
// New = first added to the list within the last 24 hours (measured from now)
const isNew = (r) => !!r.first_seen && (Date.now() - new Date(r.first_seen)) <= 24 * 3600 * 1000;
// Closing date: the agent's closes_on (YYYY-MM-DD) if present, otherwise the earliest date found in the text.
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
function closesOn(r) {
  if (r._closes !== undefined) return r._closes;
  let best = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(r.closes_on || '')) best = new Date(r.closes_on + 'T23:59:59');
  else {
    const re = /(\d{1,2})(?:st|nd|rd|th)?\s+(?:or\s+\d{1,2}\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+(\d{4}))?/gi;
    const ref = new Date(DATA.updated || Date.now());
    let mt;
    while ((mt = re.exec(r.closes || ''))) {
      let y = mt[3] ? +mt[3] : ref.getFullYear();
      let d = new Date(y, MONTHS[mt[2].toLowerCase()], +mt[1], 23, 59, 59);
      if (!mt[3] && d < ref - 60 * 864e5) d = new Date(y + 1, d.getMonth(), d.getDate(), 23, 59, 59);
      if (!best || d < best) best = d;
    }
  }
  r._closes = best;
  return best;
}
// Closing this week = closes between now and the end of the 7th day from today
function closingSoon(r) {
  const d = closesOn(r); if (!d) return false;
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + 7 * 864e5 - 1);
  return d >= start && d <= end;
}
// Order within a sector: New first, then untagged, then Interested (not yet applied), then Applied, Not Interested last.
function rank(r) {
  const t = (STATE[r.id] || {}).tag || '', a = !!(STATE[r.id] || {}).applied;
  if (t === 'not') return 4;
  if (isNew(r)) return 0;
  if (!t) return 1;
  return a ? 3 : 2;
}
function fmtUpdated(iso) {
  try {
    return new Date(iso).toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' London time';
  } catch (e) { return iso; }
}

/* ---------- local copy ---------- */
function loadLocal() { try { const o = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; } }
function saveLocal() { try { localStorage.setItem(STORE_KEY, JSON.stringify(STATE)); } catch (e) { /* private mode */ } }

function setStatus(t) { $('tagStatus').textContent = t; }
function summary() {
  let i = 0, a = 0;
  ROLES.forEach((r) => { const s = STATE[r.id]; if (s && s.tag === 'interested') { i++; if (s.applied) a++; } });
  return i + ' interested, ' + a + ' applied';
}
function where() { return ONLINE ? 'shared across your devices' : 'saved in this browser only for now'; }

/* ---------- database sync ---------- */
async function listAll() {
  const out = []; let nextToken = null;
  do {
    const res = await client.models.SharedTag.list({ limit: 1000, nextToken });
    if (res.errors && res.errors.length) throw new Error(res.errors[0].message);
    out.push(...res.data); nextToken = res.nextToken;
  } while (nextToken);
  return out;
}

function pushOne(roleId) {
  const run = async () => {
    const s = STATE[roleId] || { tag: '', applied: false };
    const body = { roleId, tag: s.tag || '', applied: !!s.applied };
    let res = KNOWN[roleId] ? await client.models.SharedTag.update(body) : await client.models.SharedTag.create(body);
    if ((res.errors && res.errors.length) || !res.data) {
      // another device may have created or removed it meanwhile; try the other operation once
      res = KNOWN[roleId] ? await client.models.SharedTag.create(body) : await client.models.SharedTag.update(body);
    }
    if (res.errors && res.errors.length) throw new Error(res.errors[0].message);
    KNOWN[roleId] = true;
  };
  chains[roleId] = (chains[roleId] || Promise.resolve()).then(run, run);
  return chains[roleId];
}

async function syncShared() {
  setStatus('Loading saved tags…');
  try {
    const rows = await listAll();
    KNOWN = {}; const merged = {};
    rows.forEach((r) => { KNOWN[r.roleId] = true; merged[r.roleId] = { tag: r.tag || '', applied: !!r.applied }; });
    // tags set in this browser that the shared list doesn't have yet get uploaded
    const toUpload = Object.keys(STATE).filter((k) => !KNOWN[k] && (STATE[k].tag || STATE[k].applied));
    toUpload.forEach((k) => { merged[k] = STATE[k]; });
    STATE = merged; ONLINE = true; saveLocal(); renderRoles(); tiles();
    await Promise.all(toUpload.map(pushOne));
    setStatus(summary() + ' · ' + where());
  } catch (e) {
    ONLINE = false;
    setStatus('Could not load the shared tags (' + (e.message || 'error') + '). Showing this browser’s copy. ' + summary());
  }
}

/* ---------- rendering ---------- */
function ctl(id) {
  const s = STATE[id] || {};
  return '<div class="tagrow" data-id="' + esc(id) + '"><label class="sr" for="tag-' + esc(id) + '">Tag this role</label>'
    + '<select class="tagsel" id="tag-' + esc(id) + '"><option value="">Tag this role</option>'
    + '<option value="interested"' + (s.tag === 'interested' ? ' selected' : '') + '>Interested</option>'
    + '<option value="not"' + (s.tag === 'not' ? ' selected' : '') + '>Not Interested</option></select>'
    + '<label class="applied"' + (s.tag === 'interested' ? '' : ' hidden') + '><input type="checkbox" class="appchk"' + (s.applied ? ' checked' : '') + '> I have applied</label></div>';
}
function paint(box) {
  const s = STATE[box.dataset.id] || {};
  const host = box.closest('.card');
  if (host) { host.dataset.tag = s.tag || ''; host.dataset.applied = s.applied ? '1' : '0'; }
  box.querySelector('.tagsel').value = s.tag || '';
  box.querySelector('.applied').hidden = s.tag !== 'interested';
  box.querySelector('.appchk').checked = !!s.applied;
}
function paintAll() { document.querySelectorAll('.tagrow').forEach(paint); if (intOnly) renderRoles(); }

function renderRoles() {
  let out = '';
  SECTORS.forEach((sec) => {
    if (secFilter !== 'all' && secFilter !== sec) return;
    const rs = ROLES.filter((r) => r.sector === sec && (!intOnly || (STATE[r.id] || {}).tag === 'interested') && (!soonOnly || closingSoon(r)) && (!newOnly || isNew(r)))
      .map((r, i) => [r, i]).sort((x, y) => rank(x[0]) - rank(y[0]) || x[1] - y[1]).map((x) => x[0]);
    out += '<section><h2>' + sec + '</h2>';
    if (!rs.length) {
      const msg = (intOnly || soonOnly || newOnly) ? 'No role in this sector matches the filter.' : ((DATA.empty_notes && DATA.empty_notes[sec]) || 'Nothing listed in London.');
      out += '<div class="empty">' + esc(msg) + '</div>';
    }
    rs.forEach((r) => {
      out += '<article class="card" data-id="' + esc(r.id) + '">'
        + (isNew(r) ? '<span class="pill new">New</span>' : '')
        + '<h3>' + esc(r.title) + '</h3><div class="emp">' + esc(r.employer) + ' · ' + esc(r.location) + '</div>'
        + '<p>' + esc(r.brief) + '</p>'
        + '<dl><dt>Salary</dt><dd>' + esc(r.salary) + '</dd><dt>Closes</dt><dd>' + esc(r.closes) + '</dd></dl>'
        + (r.note ? '<p class="note">' + esc(r.note) + '</p>' : '')
        + (r.link ? '<a class="go" href="' + esc(safeUrl(r.link)) + '" target="_blank" rel="noopener">' + esc(r.link_label || 'View posting') + ' &rarr;</a>' : '<p class="note">No usable link found.</p>')
        + ctl(r.id) + '</article>';
    });
    out += '</section>';
  });
  $('roles').innerHTML = out;
  renderLists();
  document.querySelectorAll('.tagrow').forEach(paint);
}
function list(id, rows, bySector) {
  const rs = (rows || []).filter((r) => !bySector || !r.sector || secFilter === 'all' || r.sector === secFilter);
  $(id).innerHTML = rs.length ? rs.map((r) => '<li><span class="t">' + esc(r.label) + (r.note ? '<span class="n">' + esc(r.note) + '</span>' : '') + '</span><span class="d">' + esc(r.date || '') + '</span></li>').join('')
    : '<li><span class="t">' + (bySector && secFilter !== 'all' ? 'Nothing in this sector.' : 'None this run.') + '</span></li>';
}
function renderLists() { list('soonList', DATA.closing_soon, true); list('closedList', DATA.recently_closed, true); }
function tiles() {
  if (!DATA) return;
  let interested = 0, applied = 0, discarded = 0;
  ROLES.forEach((r) => { const s = STATE[r.id] || {}; if (s.tag === 'interested') { interested++; if (s.applied) applied++; } else if (s.tag === 'not') discarded++; });
  const t = [
    [ROLES.length, 'Roles listed'], [ROLES.filter(isNew).length, 'New in last 24h'],
    [interested, 'Interested'], [applied, 'Applied'], [discarded, 'Not interested'],
    [(DATA.closing_soon || []).length, 'Closing this week'], [(DATA.recently_closed || []).length, 'Stale or closed'],
  ];
  $('tiles').innerHTML = t.map((x) => '<div class="tile"><b>' + x[0] + '</b><span>' + x[1] + '</span></div>').join('');
}

/* ---------- tag changes ---------- */
document.addEventListener('change', (e) => {
  const box = e.target.closest && e.target.closest('.tagrow');
  if (!box) return;
  const id = box.dataset.id; const s = STATE[id] || (STATE[id] = { tag: '', applied: false });
  if (e.target.classList.contains('tagsel')) { s.tag = e.target.value; if (s.tag !== 'interested') s.applied = false; }
  else if (e.target.classList.contains('appchk')) { s.applied = e.target.checked; }
  paint(box); saveLocal(); tiles();
  if (e.target.classList.contains('tagsel')) { const y = window.scrollY; renderRoles(); window.scrollTo(0, y); }
  setStatus('Saving… ' + summary());
  pushOne(id).then(() => { ONLINE = true; setStatus('Saved. ' + summary() + ' · ' + where()); },
    (err) => setStatus('Saved in this browser, but the shared save failed (' + (err.message || 'error') + '). It will retry next time you change a tag. ' + summary()));
});

document.querySelectorAll('.chip').forEach((b) => {
  b.addEventListener('click', () => {
    if (!DATA) return;
    if (b.dataset.sec) {
      secFilter = b.dataset.sec;
      document.querySelectorAll('.chip[data-sec]').forEach((c) => c.setAttribute('aria-pressed', c === b ? 'true' : 'false'));
    } else if (b.dataset.st === 'new') { newOnly = !newOnly; b.setAttribute('aria-pressed', String(newOnly)); }
    else if (b.dataset.st === 'soon') { soonOnly = !soonOnly; b.setAttribute('aria-pressed', String(soonOnly)); }
    else { intOnly = !intOnly; b.setAttribute('aria-pressed', String(intOnly)); }
    renderRoles();
  });
});

/* ---------- start ---------- */
STATE = loadLocal();
const jobsReady = fetch('jobs.json', { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
  .then((d) => {
    DATA = d; ROLES = (d.roles || []).map((r) => { r.id = rid(r); return r; });
    $('kicker').textContent = 'Updated ' + fmtUpdated(d.updated) + ' · London only · Head, Director, Lead and senior Manager';
    $('lede').textContent = 'Senior communications, PR, media relations and corporate affairs roles based in London, plus senior fan engagement, brand and campaigns roles, which the brief marks as adjacent. Checked against the employer page or a full copy of the advert where possible. Tag each role Interested or Not Interested and tick it once you have applied.';
    tiles(); renderRoles(); list('checkedList', d.checked, false);
  })
  .catch(() => {
    $('kicker').textContent = 'Could not load the latest list';
    $('roles').innerHTML = '<div class="err">The job list could not be loaded. Refresh in a minute; if it persists, the last update may have failed.</div>';
  });

jobsReady.then(syncShared);
