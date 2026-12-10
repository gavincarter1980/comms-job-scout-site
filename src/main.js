import { Amplify } from 'aws-amplify';
import {
  getCurrentUser, signIn, signUp, confirmSignUp, signOut,
  resetPassword, confirmResetPassword, autoSignIn,
} from 'aws-amplify/auth';
import { generateClient } from 'aws-amplify/data';
import { Hub } from 'aws-amplify/utils';
import outputs from '../amplify_outputs.json';

Amplify.configure(outputs);
const client = generateClient({ authMode: 'userPool' });

/* ---------- state ---------- */
let DATA = null, ROLES = [], secFilter = 'all', intOnly = false;
const SECTORS = ['Sport', 'Government', 'Other sectors'];
const STORE_KEY = 'cjs-tags-v1';
let STATE = {};            // roleId -> {tag, applied}
let REMOTE = {};           // roleId -> record id in the database
let USER = null;           // signed-in user or null
const chains = {};         // roleId -> promise chain, so saves for one role run in order

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
// Stable id from title + employer, so tags survive the twice-daily refresh
const rid = (r) => (r.title + '|' + r.employer).toLowerCase().replace(/[^a-z0-9|]+/g, '-');
const isNew = (r) => r.first_seen && DATA.updated && (new Date(DATA.updated) - new Date(r.first_seen)) <= 36 * 3600 * 1000;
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
function where() { return USER ? 'saved to your account' : 'saved in this browser only — sign in to keep them on every device'; }

/* ---------- database sync ---------- */
async function listAll() {
  const out = []; let nextToken = null;
  do {
    const res = await client.models.RoleTag.list({ limit: 1000, nextToken });
    if (res.errors && res.errors.length) throw new Error(res.errors[0].message);
    out.push(...res.data); nextToken = res.nextToken;
  } while (nextToken);
  return out;
}

function pushOne(roleId) {
  const run = async () => {
    const s = STATE[roleId] || { tag: '', applied: false };
    const body = { tag: s.tag || '', applied: !!s.applied };
    let res;
    if (REMOTE[roleId]) res = await client.models.RoleTag.update({ id: REMOTE[roleId], ...body });
    else {
      res = await client.models.RoleTag.create({ roleId, ...body });
      if (res.data) REMOTE[roleId] = res.data.id;
    }
    if (res.errors && res.errors.length) throw new Error(res.errors[0].message);
  };
  chains[roleId] = (chains[roleId] || Promise.resolve()).then(run, run);
  return chains[roleId];
}

async function syncFromAccount() {
  setStatus('Loading your saved tags…');
  try {
    const rows = await listAll();
    REMOTE = {};
    const fromDb = {};
    rows.forEach((r) => {
      // keep the newest record if duplicates ever exist
      if (!fromDb[r.roleId] || new Date(r.updatedAt) > new Date(fromDb[r.roleId].updatedAt)) fromDb[r.roleId] = r;
    });
    Object.values(fromDb).forEach((r) => { REMOTE[r.roleId] = r.id; });
    // tags made in this browser before signing in, and not yet in the account, get uploaded
    const toUpload = Object.keys(STATE).filter((k) => !fromDb[k] && (STATE[k].tag || STATE[k].applied));
    const merged = {};
    Object.values(fromDb).forEach((r) => { merged[r.roleId] = { tag: r.tag || '', applied: !!r.applied }; });
    toUpload.forEach((k) => { merged[k] = STATE[k]; });
    STATE = merged; saveLocal(); paintAll();
    await Promise.all(toUpload.map(pushOne));
    setStatus(summary() + ' · ' + where());
  } catch (e) {
    setStatus('Could not load your account tags (' + (e.message || 'error') + '). Showing this browser’s copy. ' + summary());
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
    const rs = ROLES.filter((r) => r.sector === sec && (!intOnly || (STATE[r.id] || {}).tag === 'interested'));
    out += '<section><h2>' + sec + '</h2>';
    if (!rs.length) {
      const msg = intOnly ? 'No role in this sector is tagged Interested.' : ((DATA.empty_notes && DATA.empty_notes[sec]) || 'Nothing listed in London.');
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
  const t = [[ROLES.length, 'Roles listed'], [(DATA.closing_soon || []).length, 'Closing this week'], [(DATA.recently_closed || []).length, 'Stale or closed']];
  $('tiles').innerHTML = t.map((x) => '<div class="tile"><b>' + x[0] + '</b><span>' + x[1] + '</span></div>').join('');
}

/* ---------- tag changes ---------- */
document.addEventListener('change', (e) => {
  const box = e.target.closest && e.target.closest('.tagrow');
  if (!box) return;
  const id = box.dataset.id; const s = STATE[id] || (STATE[id] = { tag: '', applied: false });
  if (e.target.classList.contains('tagsel')) { s.tag = e.target.value; if (s.tag !== 'interested') s.applied = false; }
  else if (e.target.classList.contains('appchk')) { s.applied = e.target.checked; }
  paint(box); saveLocal();
  if (!USER) { setStatus('Saved. ' + summary() + ' · ' + where()); return; }
  setStatus('Saving… ' + summary());
  pushOne(id).then(() => setStatus('Saved. ' + summary() + ' · ' + where()),
    (err) => setStatus('Saved in this browser, but the account save failed (' + (err.message || 'error') + '). ' + summary()));
});

document.querySelectorAll('.chip').forEach((b) => {
  b.addEventListener('click', () => {
    if (!DATA) return;
    if (b.dataset.sec) {
      secFilter = b.dataset.sec;
      document.querySelectorAll('.chip[data-sec]').forEach((c) => c.setAttribute('aria-pressed', c === b ? 'true' : 'false'));
    } else { intOnly = !intOnly; b.setAttribute('aria-pressed', String(intOnly)); }
    renderRoles();
  });
});

/* ---------- account panel ---------- */
let codeMode = null; // 'signup' | 'reset'
function authErr(t) { $('authErr').textContent = t || ''; }
function showCreds() { $('authStepCreds').hidden = false; $('authStepCode').hidden = true; codeMode = null; }
function showCode(mode, hint) {
  codeMode = mode; $('authStepCreds').hidden = true; $('authStepCode').hidden = false;
  $('newPassWrap').hidden = mode !== 'reset'; $('codeHint').textContent = hint; $('authCode').value = ''; $('authCode').focus();
}
function renderAccount() {
  const btn = $('acctBtn'); btn.hidden = false;
  if (USER) {
    $('acctText').textContent = 'Signed in as ' + (USER.signInDetails?.loginId || USER.username) + '. Tags are saved to your account.';
    btn.textContent = 'Sign out'; btn.className = 'btn'; $('authForm').hidden = true;
  } else {
    $('acctText').textContent = 'Sign in to keep your tags on every device.';
    btn.textContent = $('authForm').hidden ? 'Sign in' : 'Close'; btn.className = 'btn primary';
  }
}
$('acctBtn').addEventListener('click', async () => {
  if (USER) {
    await signOut(); USER = null; REMOTE = {}; STATE = {}; saveLocal(); paintAll();
    setStatus('Signed out. ' + summary()); renderAccount(); return;
  }
  $('authForm').hidden = !$('authForm').hidden; authErr(''); showCreds(); renderAccount();
  if (!$('authForm').hidden) $('authEmail').focus();
});
async function busy(fn) {
  const btns = $('authForm').querySelectorAll('button'); btns.forEach((b) => (b.disabled = true)); authErr('');
  try { await fn(); } catch (e) { authErr(e.message || 'Something went wrong.'); } finally { btns.forEach((b) => (b.disabled = false)); }
}
async function afterSignIn() {
  USER = await getCurrentUser(); $('authForm').hidden = true; renderAccount(); await syncFromAccount();
}
$('authForm').addEventListener('submit', (e) => { e.preventDefault(); doSignIn(); });
function creds() {
  const email = $('authEmail').value.trim(), pass = $('authPass').value;
  if (!email) throw new Error('Enter your email.');
  return { email, pass };
}
function doSignIn() {
  busy(async () => {
    const { email, pass } = creds(); if (!pass) throw new Error('Enter your password.');
    const res = await signIn({ username: email, password: pass });
    if (res.nextStep?.signInStep === 'CONFIRM_SIGN_UP') { showCode('signup', 'Your account is not confirmed yet. Enter the code we emailed to ' + email + '.'); return; }
    if (!res.isSignedIn) throw new Error('Sign-in needs another step: ' + (res.nextStep?.signInStep || 'unknown'));
    await afterSignIn();
  });
}
$('authForm').addEventListener('click', (e) => {
  const act = e.target.dataset && e.target.dataset.act; if (!act || act === 'signin') return;
  if (act === 'signup') busy(async () => {
    const { email, pass } = creds();
    const res = await signUp({ username: email, password: pass, options: { userAttributes: { email }, autoSignIn: true } });
    if (res.nextStep?.signUpStep === 'CONFIRM_SIGN_UP') showCode('signup', 'We emailed a code to ' + email + '. Enter it to finish creating your account.');
    else if (res.isSignUpComplete) await doSignIn();
  });
  if (act === 'forgot') busy(async () => {
    const { email } = creds();
    await resetPassword({ username: email });
    showCode('reset', 'We emailed a code to ' + email + '. Enter it with a new password.');
  });
  if (act === 'back') { authErr(''); showCreds(); }
  if (act === 'confirm') busy(async () => {
    const email = $('authEmail').value.trim(), code = $('authCode').value.trim();
    if (!code) throw new Error('Enter the code.');
    if (codeMode === 'signup') {
      const res = await confirmSignUp({ username: email, confirmationCode: code });
      if (res.nextStep?.signUpStep === 'COMPLETE_AUTO_SIGN_IN') { await autoSignIn(); await afterSignIn(); }
      else { showCreds(); await doSignIn(); }
    } else {
      const np = $('authNewPass').value; if (!np) throw new Error('Enter a new password.');
      await confirmResetPassword({ username: email, confirmationCode: code, newPassword: np });
      $('authPass').value = np; showCreds(); await doSignIn();
    }
  });
});
Hub.listen('auth', ({ payload }) => { if (payload.event === 'tokenRefresh_failure') { USER = null; renderAccount(); } });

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

jobsReady.then(async () => {
  try { USER = await getCurrentUser(); } catch (e) { USER = null; }
  renderAccount();
  if (USER) await syncFromAccount(); else setStatus(summary() + ' · ' + where());
});
