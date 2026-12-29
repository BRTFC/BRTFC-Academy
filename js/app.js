import { db, auth, ref, set, get, push, update, remove, onValue, child, query, orderByChild, equalTo,
         signInWithEmailAndPassword, signOut, sendPasswordResetEmail, onAuthStateChanged }
  from './firebase.js';
import { planHTML, fitSheets, strengthOptions, focusOptions } from './idp-plan.js';

// ── STATE ────────────────────────────────────────────────────────
let currentCoach = null;
let allPlayers   = {};
let allPotential = {};
let allCoaches   = {};
let allTraining  = {};
let allMatches   = {};
let allMonthly   = {};
let allGoals     = {};
let allFitness   = {};
let halfTerms    = {};
let termDates    = {
  1: { start: '', end: '' },
  2: { start: '', end: '' },
  3: { start: '', end: '' }
};
let activePlayerFilter = 'all';

const POSITIONS = ['GK','CB','RB','LB','CDM','CM','CAM','RW','LW','CF','ST'];

function generatePlayerPIN() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

const PHASE_GROUPS = {
  '1':    ['U14','U15'],
  '2':    ['U16','U18'],
  'both': ['U14','U15','U16','U18']
};

// Role helpers
function coachRole()        { return currentCoach?.role_type || 'phase_lead'; }
function isAdmin()          { return currentCoach?.admin === true; }
function isPhaseLead()      { return coachRole() === 'phase_lead' || isAdmin(); }
function isManager()        { return coachRole() === 'manager'; }
function coachAgeGroup()    { return currentCoach?.ageGroup || ''; }

// Which age groups this coach may look at. Admins and phase leads see everyone, managers only their own.
function visibleGroups() {
  if (isAdmin() || !isManager()) return PHASE_GROUPS.both;
  return coachAgeGroup() ? [coachAgeGroup()] : [];
}
function canSeePlayer(pid) { return !!allPlayers[pid] && visibleGroups().includes(allPlayers[pid].group); }

// Limits every "view" menu to the age groups this coach may see
function applyGroupLimits() {
  const groups = visibleGroups();
  const limited = groups.length < PHASE_GROUPS.both.length;
  ['idp-group', 'ins-group'].forEach(id => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const first = id === 'ins-group' ? (limited ? '' : '<option value="all">All age groups</option>') : '<option value="">Select group...</option>';
    sel.innerHTML = first + groups.map(g => `<option>${g}</option>`).join('');
    if (limited && groups.length) sel.value = groups[0];
  });
  document.getElementById('players-group-filter').classList.toggle('hidden', limited);
  document.getElementById('ins-cohort-card').classList.toggle('hidden', limited);
  if (limited) window.loadIDPPlayers();
}

// Seasons run July to June, so January still belongs to the season that started last year
function seasonStartYear(d = new Date()) { return d.getMonth() >= 6 ? d.getFullYear() : d.getFullYear() - 1; }
function currentSeason() { const y = seasonStartYear(); return `${y}/${y + 1}`; }

function coachPhaseGroups() {
  if (isAdmin()) return PHASE_GROUPS.both;
  if (isManager()) {
    const ag = coachAgeGroup();
    return ag ? [ag] : [];
  }
  const phase = currentCoach?.phase || 'both';
  return PHASE_GROUPS[phase] || PHASE_GROUPS['both'];
}

function canAccessNav(view) {
  if (isAdmin())     return true;
  if (isPhaseLead()) return ['players','training','match','monthly','idp','dashboard','insights','potential','teamreview','fitness','weekly','editsessions'].includes(view);
  if (isManager())   return ['players','match','idp','insights'].includes(view);
  return false;
}

// ── BOOT ─────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  setTodayDates();
  initTheme();

  // Listen for Firebase Auth state changes
  let dataListening = false;
  onAuthStateChanged(auth, async (user) => {
    if (user) {
      // Only start listeners once — prevents duplicate onValue registrations
      if (!dataListening) {
        dataListening = true;
        const access = await readAccess(user.email);
        const coach = access && await readOwnCoach(access);
        if (coach) {
          if (access.level === 'manager') listenAsManager(access.group);
          else listenData();
          openAppAs(coach);
          return;
        }
        listenData();   // access list not set up yet: load the way the app always has
      }
      await resolveCoachFromEmail(user.email);
    } else {
      // Not signed in — show login screen
      dataListening = false;
      if (appOpened) { location.reload(); return; }   // clears the last coach's data from this device
      currentCoach = null;
      document.getElementById('screen-app')?.classList.add('hidden');
      document.getElementById('screen-login')?.classList.remove('hidden');
      document.querySelectorAll('.nav-btn').forEach(el => el.classList.add('hidden'));
    }
  });

  document.getElementById('login-email')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') document.getElementById('login-password')?.focus();
  });
  document.getElementById('login-password')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') doLogin();
  });
});

function setTodayDates() {
  const today = new Date().toISOString().split('T')[0];
  const nowMonth = today.slice(0, 7);
  ['tr-date','mr-date'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = today;
  });
  const mo = document.getElementById('mo-month');
  if (mo) mo.value = nowMonth;
}

// ── ACCESS LIST ──────────────────────────────────────────────────
// The database rules cannot search the coaches list by email, so an admin's app keeps a copy they can
// read directly: access/<email with commas for dots> = { level, group, coachId }.
// The coaches list stays the only place anyone edits.
const accessKey = email => email.toLowerCase().trim().replace(/\./g, ',');

async function readAccess(email) {
  try { return (await get(ref(db, `access/${accessKey(email)}`))).val(); } catch (e) { return null; }
}
async function readOwnCoach(access) {
  try {
    const c = (await get(ref(db, `coaches/${access.coachId}`))).val();
    // The access list decides what loads, so the screens follow it too
    return c && { ...c, id: access.coachId, admin: access.level === 'admin',
      role_type: access.level === 'manager' ? 'manager' : 'phase_lead', ageGroup: access.group };
  } catch (e) { return null; }
}

function wantedAccess() {
  const list = {};
  Object.entries(allCoaches).forEach(([id, c]) => {
    const key = accessKey(c.email || '');
    if (!key || /[#$\[\]\/]/.test(key) || list[key]) return;
    list[key] = { level: coachLevel(c), group: coachLevel(c) === 'manager' ? c.ageGroup || '' : '', coachId: id };
  });
  return list;
}

let accessSync = Promise.resolve();
function syncAccess() {
  if (!isAdmin() || !allCoaches[currentCoach.id]) return;
  accessSync = accessSync.then(async () => {
    const el = document.getElementById('access-state');
    try {
      const have = (await get(ref(db, 'access'))).val() || {};
      const want = wantedAccess();
      const changes = {};
      const same = (a, b) => a && a.level === b.level && (a.group || '') === b.group && a.coachId === b.coachId;
      Object.keys(want).forEach(k => { if (!same(have[k], want[k])) changes[k] = want[k]; });
      Object.keys(have).forEach(k => { if (!want[k]) changes[k] = null; });
      if (Object.keys(changes).length) await update(ref(db, 'access'), changes);
      const n = Object.keys(want).length, total = Object.keys(allCoaches).length;
      const noGroup = Object.values(want).filter(a => a.level === 'manager' && !a.group).length;
      if (el) el.textContent = `Access list saved for ${n} of ${total} coaches.`
        + (n < total ? ' Coaches with a missing or repeated email are left out.' : '')
        + (noGroup ? ` ${noGroup} manager${noGroup !== 1 ? 's have' : ' has'} no age group.` : '');
    } catch (e) {
      if (el) el.textContent = 'Access list not saved. Refresh the app and check again.';
    }
  });
}

// ── FIREBASE LISTENERS ───────────────────────────────────────────
// A manager's app asks only for their own age group. The database refuses anything wider.
function listenAsManager(group) {
  const byGroup = (path, done) =>
    onValue(query(ref(db, path), orderByChild('group'), equalTo(group)), s => done(s.val() || {}), () => done({}));
  const store = { monthly: {}, goals: {}, fitness: {} };
  const watched = new Set();
  const merge = path => Object.assign({}, ...Object.values(store[path]));
  const watchPlayer = pid => {
    if (watched.has(pid)) return;
    watched.add(pid);
    Object.keys(store).forEach(path =>
      onValue(query(ref(db, path), orderByChild('pid'), equalTo(pid)), s => {
        store[path][pid] = s.val() || {};
        if (path === 'monthly') allMonthly = merge(path);
        if (path === 'goals')   allGoals   = merge(path);
        if (path === 'fitness') allFitness = merge(path);
      }, () => watched.delete(pid)));
  };
  byGroup('players', v => {
    allPlayers = v;
    renderPlayersView();
    loadIDPPlayers();
    Object.keys(v).forEach(watchPlayer);
  });
  byGroup('training', v => { allTraining = v; });
  byGroup('matches',  v => { allMatches  = v; });
  listenDates();
}

function listenData() {
  onValue(ref(db, 'players'),   s => { allPlayers  = s.val() || {}; renderPlayersView(); });
  onValue(ref(db, 'coaches'),   s => { allCoaches  = s.val() || {}; renderCoachesList(); syncAccess(); });
  onValue(ref(db, 'training'),  s => { allTraining = s.val() || {}; });
  onValue(ref(db, 'matches'),   s => { allMatches  = s.val() || {}; });
  onValue(ref(db, 'monthly'),   s => { allMonthly  = s.val() || {}; });
  onValue(ref(db, 'goals'),     s => { allGoals    = s.val() || {}; });
  onValue(ref(db, 'fitness'),   s => { allFitness  = s.val() || {}; });
  listenDates();
}

function listenDates() {
  onValue(ref(db, 'halfTerms'), s => { halfTerms = s.val() || {}; populateHalfTermSelects(); renderHalfTermFields(); });
  onValue(ref(db, 'termDates'), s => {
    if (s.val()) { termDates = s.val(); }
    renderTermFields();
  });
}

// ── AUTH ─────────────────────────────────────────────────────────
window.doLogin = async function() {
  const email    = document.getElementById('login-email')?.value.trim();
  const password = document.getElementById('login-password')?.value;
  const errEl    = document.getElementById('login-error');
  const btn      = document.getElementById('login-btn');

  if (!email || !password) {
    if (errEl) errEl.textContent = 'Please enter your email and password.';
    return;
  }
  if (btn) { btn.textContent = 'Signing in...'; btn.disabled = true; }
  if (errEl) errEl.textContent = '';

  try {
    await signInWithEmailAndPassword(auth, email, password);
    // onAuthStateChanged will handle the rest
    if (document.getElementById('login-password')) document.getElementById('login-password').value = '';
  } catch(err) {
    let msg = 'Sign in failed. Check your email and password.';
    if (err.code === 'auth/user-not-found' || err.code === 'auth/wrong-password' || err.code === 'auth/invalid-credential') {
      msg = 'Incorrect email or password.';
    } else if (err.code === 'auth/too-many-requests') {
      msg = 'Too many attempts. Try again in a few minutes.';
    }
    if (errEl) errEl.textContent = msg;
    if (btn) { btn.textContent = 'Sign in'; btn.disabled = false; }
  }
};

window.doPasswordReset = async function() {
  const email = document.getElementById('login-email')?.value.trim();
  const errEl = document.getElementById('login-error');
  if (!email) {
    if (errEl) errEl.textContent = 'Enter your email address first, then click Forgot password.';
    return;
  }
  try {
    await sendPasswordResetEmail(auth, email);
    if (errEl) { errEl.style.color = 'var(--green)'; errEl.textContent = `Password reset email sent to ${email}.`; }
  } catch(err) {
    if (errEl) errEl.textContent = 'Could not send reset email. Check the address is correct.';
  }
};

let potentialListening = false;

// Open every term menu on the term we are in now
function setCurrentTerm() {
  const today = isoDate(new Date());
  const term = [1, 2, 3].find(t => inTermRange(today, getTermRange(t)));
  if (!term) return;
  ['idp-term', 'ins-term', 'dash-term', 'bulk-term'].forEach(id => {
    const sel = document.getElementById(id);
    if (sel) sel.value = String(term);
  });
}

async function resolveCoachFromEmail(email) {
  // Wait for both coaches and players data to be available
  let attempts = 0;
  while ((Object.keys(allCoaches).length === 0 || Object.keys(allPlayers).length === 0) && attempts < 40) {
    await new Promise(r => setTimeout(r, 250));
    attempts++;
  }

  const coach = Object.entries(allCoaches).find(([id, c]) =>
    c.email && c.email.toLowerCase().trim() === email.toLowerCase().trim()
  );

  if (!coach) {
    // Email authenticated but no matching coach record
    document.getElementById('login-error').textContent =
      'Account found but no coach profile linked to ' + email + '. Contact your administrator.';
    document.getElementById('screen-login').classList.remove('hidden');
    document.getElementById('screen-app').classList.add('hidden');
    await signOut(auth);
    return;
  }

  openAppAs({ id: coach[0], ...coach[1] });
}

let appOpened = false;
function openAppAs(coach) {
  currentCoach = coach;
  appOpened = true;
  document.getElementById('login-error').textContent = '';
  const nameEl = document.getElementById('header-coach-name');
  if (nameEl) nameEl.textContent = currentCoach.name;
  const loginBtn = document.getElementById('login-btn');
  if (loginBtn) { loginBtn.textContent = 'Sign in'; loginBtn.disabled = false; }

  // Show permitted nav items
  const navViews = ['players','training','match','monthly','idp','admin','dashboard','insights','potential','fitness','teamreview','weekly','editsessions'];
  navViews.forEach(v => {
    const btn = document.querySelector(`[data-view="${v}"]`);
    if (!btn) return;
    if (canAccessNav(v)) btn.classList.remove('hidden');
    else btn.classList.add('hidden');
  });

  applyGroupLimits();
  setCurrentTerm();
  // Potential is for phase leads and admins only
  if (isPhaseLead() && !potentialListening) {
    potentialListening = true;
    onValue(ref(db, 'potential'), s => { allPotential = s.val() || {}; renderPotentialHistory(); },
      () => { potentialListening = false; });
  }

  document.getElementById('screen-login').classList.add('hidden');
  document.getElementById('screen-app').classList.remove('hidden');

  syncAccess();
  renderPlayersView();
  if (isManager() && !isAdmin()) switchView('match', document.querySelector('[data-view="match"]'));
}

// ── THEME ─────────────────────────────────────────────────────────
window.toggleTheme = function() {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const newTheme = isDark ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', newTheme);
  localStorage.setItem('brtfc_theme', newTheme);
  document.getElementById('theme-btn').textContent = newTheme === 'dark' ? '☀️' : '🌙';
};

function initTheme() {
  const saved = localStorage.getItem('brtfc_theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
  const btn = document.getElementById('theme-btn');
  if (btn) btn.textContent = saved === 'dark' ? '☀️' : '🌙';
}

window.doLogout = async function() {
  await signOut(auth);
  // onAuthStateChanged handles the rest
};

// ── VIEW SWITCHING ────────────────────────────────────────────────
window.switchView = function(v, btn) {
  if (currentCoach && !canAccessNav(v)) { toast('You do not have access to that page.'); return; }
  document.querySelectorAll('.view').forEach(el => {
    el.classList.remove('active');
    el.classList.add('hidden');
  });
  const el = document.getElementById('view-' + v);
  if (el) { el.classList.remove('hidden'); el.classList.add('active'); }
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');

  if (v === 'training')  initTrainingView();
  if (v === 'fitness')   initFitnessView();
  if (v === 'weekly')    initWeeklyView();
  if (v === 'editsessions') initEditSessionsView();
  if (v === 'teamreview') { document.getElementById('tr-review-output').innerHTML = ''; window.checkMissingSessions(); window.auditAttendance(); }
  if (v === 'match')     initMatchView();
  if (v === 'monthly')   initMonthlyView();
  if (v === 'admin')     window.switchAdminTab('coaches', document.querySelector('.admin-tab'));
  if (v === 'dashboard') renderDashboard();
  if (v === 'insights')  renderInsights();
  if (v === 'potential') initPotentialView();
};

// ── PLAYERS VIEW ──────────────────────────────────────────────────
window.filterPlayers = function(g, btn) {
  activePlayerFilter = g;
  document.querySelectorAll('#players-group-filter .filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderPlayersView();
};

function renderPlayersView() {
  const list = document.getElementById('players-list');
  if (!list) return;
  const filtered = Object.entries(allPlayers).filter(([id, p]) =>
    visibleGroups().includes(p.group) && (activePlayerFilter === 'all' || p.group === activePlayerFilter)
  );
  if (!filtered.length) {
    list.innerHTML = visibleGroups().length ? '<div class="empty-state">No players found.</div>'
      : '<div class="empty-state">You have no age group yet. Ask an admin to set one for you.</div>';
    return;
  }
  filtered.sort((a, b) => a[1].lname.localeCompare(b[1].lname));
  list.innerHTML = filtered.map(([id, p]) => {
    const avg = getPlayerOverallAvg(id);
    const sessions = Object.values(allTraining).filter(t => t.entries?.[id]).length;
    return `<div class="player-card" onclick="openPlayerModal('${id}')">
      <div class="player-avatar">${initials(p)}</div>
      <div class="player-card-info">
        <div class="player-card-name">${p.fname} ${p.lname}</div>
        <div class="player-card-meta">
          <span class="badge badge-group">${p.group}</span>
          <span class="badge badge-pos">${p.pos}${p.pos2 ? ' / '+p.pos2 : ''}</span>
          ${sessions ? `<span style="font-size:11px;color:var(--text3);">${sessions} sessions</span>` : ''}
        </div>
      </div>
      ${avg ? `<div class="player-score"><div class="score-num">${avg}</div><div class="score-lbl">/ 5</div></div>` : ''}
      <div class="chevron-right">›</div>
    </div>`;
  }).join('');
}

// ── PLAYER MODAL ──────────────────────────────────────────────────
window.openPlayerModal = function(pid) {
  const p = allPlayers[pid];
  if (!canSeePlayer(pid)) return;
  document.getElementById('modal-player-name').textContent = `${p.fname} ${p.lname}`;

  const trainingSessions = Object.values(allTraining).filter(t =>
    t.entries && t.entries[pid]
  );
  const matchSessions = Object.values(allMatches).filter(m =>
    m.entries && m.entries[pid]
  );

  const trainAvg = calcAvg(trainingSessions.map(t => {
    const e = t.entries[pid];
    return (e.performance + e.attitude) / 2;
  }));
  const matchAvg = calcAvg(matchSessions.map(m => {
    const e = m.entries[pid];
    return (e.mindset + e.physical + e.impact) / 3;
  }));

  const age = p.dob ? calcAge(p.dob) : 'N/A';
  const goals = Object.values(allGoals).filter(g => g.pid === pid);

  document.getElementById('modal-player-content').innerHTML = `
    <div class="modal-body">
      <div style="display:flex;gap:10px;margin-bottom:1.25rem;flex-wrap:wrap;">
        <span class="badge badge-group" style="font-size:13px;padding:4px 10px;">${p.group}</span>
        <span style="font-size:13px;color:var(--text2);">DOB: ${p.dob || 'N/A'}</span>
        <span style="font-size:13px;color:var(--text2);">Age: ${age}</span>
      </div>
      <div class="form-row">
        <div class="form-group"><label>Main position</label>
          <select onchange="setPlayerPosition('${pid}','pos',this.value)">${positionOptions(p.pos)}</select></div>
        <div class="form-group"><label>Second position</label>
          <select onchange="setPlayerPosition('${pid}','pos2',this.value)"><option value="">None</option>${positionOptions(p.pos2)}</select></div>
      </div>
      ${positionsPlayed(pid) ? `<div style="font-size:13px;color:var(--text2);margin-bottom:1rem;">In match reports this season: <strong>${positionsPlayed(pid)}</strong></div>` : ''}
      <div class="modal-stat-grid">
        <div class="modal-stat"><div class="modal-stat-val">${trainingSessions.length}</div><div class="modal-stat-lbl">Training sessions</div></div>
        <div class="modal-stat"><div class="modal-stat-val">${matchSessions.length}</div><div class="modal-stat-lbl">Matches</div></div>
        <div class="modal-stat"><div class="modal-stat-val">${goals.filter(g => g.achieved).length}/${goals.length}</div><div class="modal-stat-lbl">Goals met</div></div>
      </div>
      ${trainAvg ? `<div style="font-size:13px;color:var(--text2);margin-bottom:6px;">Training avg: <strong>${trainAvg}/5</strong> &nbsp;|&nbsp; Match avg: <strong>${matchAvg || 'N/A'}/5</strong></div>` : ''}
      <div style="margin-top:1rem;display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn-primary" onclick="closeModal('modal-player');openIDPForPlayer('${pid}');">
          View full IDP
        </button>
        ${canAccessNav('fitness') ? `<button class="btn-secondary" onclick="closeModal('modal-player');switchView('fitness',document.querySelector('[data-view=fitness]'));setTimeout(()=>{const g=allPlayers['${pid}']?.group;if(g){document.getElementById('fit-group').value=g;loadFitnessPlayers();setTimeout(()=>{document.getElementById('fit-player').value='${pid}';loadFitnessForm();},200);}},100);">
          Fitness data
        </button>` : ''}
      </div>
    </div>
  `;
  document.getElementById('modal-player').classList.remove('hidden');
};

function positionOptions(current) {
  return (POSITIONS.includes(current) ? '' : '<option value="" disabled selected hidden>Choose</option>')
    + POSITIONS.map(x => `<option${x === current ? ' selected' : ''}>${x}</option>`).join('');
}

// Where the player lined up in this season's match reports, most often first: "RB 6, CB 2"
function positionsPlayed(pid) {
  const from = `${seasonStartYear()}-07-01`;
  const counts = {};
  Object.values(allMatches).forEach(m => {
    const e = m.entries?.[pid];
    if (m.date >= from && e && (e.attendance || 'present') === 'present' && POSITIONS.includes(e.position))
      counts[e.position] = (counts[e.position] || 0) + 1;
  });
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([x, n]) => `${x} ${n}`).join(', ');
}

// Changes only the position on the player's record. Saved matches keep the position played on the day.
window.setPlayerPosition = async function(pid, field, value) {
  if (!canSeePlayer(pid) || !['pos', 'pos2'].includes(field) || (value && !POSITIONS.includes(value))) return;
  const p = allPlayers[pid];
  const changes = { [field]: value };
  if (field === 'pos' && p.pos2 === value) changes.pos2 = POSITIONS.includes(p.pos) ? p.pos : '';  // swap the two
  if (field === 'pos2' && value && value === p.pos) { toast('That is already the main position.'); openPlayerModal(pid); return; }
  try {
    await update(ref(db, `players/${pid}`), changes);
    if (allPlayers[pid]) Object.assign(allPlayers[pid], changes);
    toast(field === 'pos' ? `${p.fname} is now ${value}. Check their IDP picks.` : 'Second position saved.');
  } catch (e) {
    toast('Not saved. Check your connection and try again.');
  }
  if (document.body.classList.contains('plan-open')) {
    const pages = document.getElementById('plan-pages'), top = pages.scrollTop;
    renderPlans();
    pages.scrollTop = top;
  } else openPlayerModal(pid);
};

window.closeModal = function(id) {
  document.getElementById(id).classList.add('hidden');
};

window.openIDPForPlayer = function(pid) {
  const p = allPlayers[pid];
  if (!p) { toast('Player data not loaded yet. Try again in a moment.'); return; }
  // Switch to IDP view
  switchView('idp', document.querySelector('[data-view=idp]'));
  // Set group then populate player select then set player
  setTimeout(() => {
    const grpSel = document.getElementById('idp-group');
    if (!grpSel) return;
    grpSel.value = p.group;
    loadIDPPlayers();
    setTimeout(() => {
      const playerSel = document.getElementById('idp-player');
      if (playerSel) playerSel.value = pid;
      renderIDP();
    }, 150);
  }, 150);
};

// ── DATE HELPERS ──────────────────────────────────────────────────
function isoDate(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function addDaysISO(dateStr, n) {
  const d = new Date(dateStr + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return isoDate(d);
}
// Monday of the week containing dateStr (weeks run Monday to Sunday)
function weekStartOf(dateStr) {
  const d = new Date(dateStr + 'T12:00:00');
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return isoDate(d);
}
function fmtDay(dateStr) {
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

// ── TRAINING VIEW ─────────────────────────────────────────────────
function initTrainingView() {
  resetAttendance();
  const grpSel = document.getElementById('tr-group');
  const groups = coachPhaseGroups();
  grpSel.innerHTML = '<option value="">Select group...</option>' +
    groups.map(g => `<option>${g}</option>`).join('');

  // Block/cycle will auto-fill once a group is selected (see loadTrainingPlayers / group onchange)
  const trDateEl = document.getElementById('tr-date');
  if (trDateEl) trDateEl.onchange = () => window.loadTrainingPlayers();
  loadTrainingPlayers();
}

const BLOCK_INFO = {
  '1': { title: 'Block 1: Build and Progress', focus: 'Controlled possession, play through the thirds, forward-first mindset.', behaviours: 'Scanning, communication, support angles.' },
  '2': { title: 'Block 2: Create and Exploit Space', focus: 'High ball speed, switch play when compact, create overloads.', behaviours: 'Support movement, communication, engagement.' },
  '3': { title: 'Block 3: Final Third Effectiveness', focus: 'Every entry ends with a cross or shot, fast decisions under pressure.', behaviours: 'Scanning, reaction, engagement.' },
  '4': { title: 'Block 4: Press and Regain', focus: 'High pressing, win the ball high up the pitch.', behaviours: 'Reaction, communication, work rate.' },
  '5': { title: 'Block 5: Defend and Transition', focus: 'Compact shape, win first contact, dominate second balls.', behaviours: 'Reaction, engagement, support.' },
  '6': { title: 'Block 6: Game Control and Compete', focus: 'Reset when needed, control tempo, manage risk.', behaviours: 'Communication, engagement, accountability.' }
};

// Ordered progression through blocks and cycles — used to work out "what comes next"
const CYCLE_SEQUENCE = [
  { block: '1', cycle: 'recognition' }, { block: '1', cycle: 'execution' }, { block: '1', cycle: 'application' },
  { block: '2', cycle: 'recognition' }, { block: '2', cycle: 'execution' }, { block: '2', cycle: 'application' },
  { block: '3', cycle: 'recognition' }, { block: '3', cycle: 'execution' }, { block: '3', cycle: 'application' },
  { block: '4', cycle: 'recognition' }, { block: '4', cycle: 'execution' }, { block: '4', cycle: 'application' },
  { block: '5', cycle: 'recognition' }, { block: '5', cycle: 'execution' }, { block: '5', cycle: 'application' },
  { block: '6', cycle: 'recognition' }, { block: '6', cycle: 'execution' }, { block: '6', cycle: 'application' },
  { block: '1', cycle: 'execution+' }, { block: '1', cycle: 'application2' }, { block: '1', cycle: 'integration' },
  { block: '2', cycle: 'execution+' }, { block: '2', cycle: 'application2' }, { block: '2', cycle: 'integration' },
  { block: '3', cycle: 'execution+' }, { block: '3', cycle: 'application2' }, { block: '3', cycle: 'integration' },
  { block: '4', cycle: 'execution+' }, { block: '4', cycle: 'application2' }, { block: '4', cycle: 'integration' },
  { block: '5', cycle: 'execution+' }, { block: '5', cycle: 'application2' }, { block: '5', cycle: 'integration' },
  { block: '6', cycle: 'execution+' }, { block: '6', cycle: 'application2' }, { block: '6', cycle: 'integration' }
];

// Finds the group's most recently SAVED session (by date, across training + matches)
// and returns what block/cycle should come NEXT for that group. This replaces the old
// calendar-formula approach, which drifted further from reality every week it wasn't
// manually corrected. This method only ever moves forward from what was actually delivered.
function autoDetectBlock(dateStr, group) {
  if (!group) return null;

  const allSessions = [
    ...Object.values(allTraining).filter(t => t.group === group && t.date && t.block),
    ...Object.values(allMatches).filter(m => m.group === group && m.date && m.block)
  ].sort((a, b) => a.date.localeCompare(b.date));

  if (!allSessions.length) return { block: '1', cycle: 'recognition' }; // no history yet — start at the beginning

  const last = allSessions[allSessions.length - 1];
  const lastIdx = CYCLE_SEQUENCE.findIndex(s => s.block === last.block && s.cycle === last.cycle);

  // If the last saved cycle isn't recognised (e.g. blank/legacy data), just repeat it rather than guess
  if (lastIdx === -1) return { block: last.block, cycle: last.cycle || 'recognition' };

  // Same training week (Monday to Sunday) as the last session? Keep the same block/cycle.
  // The cycle moves on weekly, so Tuesday and Friday sessions share it.
  if (dateStr && weekStartOf(dateStr) === weekStartOf(last.date)) return { block: last.block, cycle: last.cycle };

  const nextIdx = Math.min(lastIdx + 1, CYCLE_SEQUENCE.length - 1);
  return CYCLE_SEQUENCE[nextIdx];
}

// Called when training date changes
window.onTrainingDateChange = function() {
  const date  = document.getElementById('tr-date')?.value;
  const group = document.getElementById('tr-group')?.value;
  const saved = (date && group) ? allTraining[`${date}_${group}`] : null;
  const next  = (saved && saved.block) ? { block: saved.block, cycle: saved.cycle || 'recognition' } : autoDetectBlock(date, group);
  if (next) {
    const blockSel = document.getElementById('tr-block');
    const cycleSel = document.getElementById('tr-cycle');
    if (blockSel) blockSel.value = next.block;
    if (cycleSel) cycleSel.value = next.cycle;
    showBlockInfo('tr-block', 'tr-block-info');
  }
};

// Called when match date changes
window.onMatchDateChange = function() {
  // Keep what the coach has entered for a new match if they only correct the date
  if (!matchKey && matchReady && matchFormTouched()) { autoFillMatchBlock(); showMatchBanner(); return; }
  if (matchKey && !confirm('Leave this saved match? Changes you have not saved will be cleared.')) {
    document.getElementById('mr-date').value = allMatches[matchKey]?.date || '';
    return;
  }
  window.loadMatchPlayers();
};

function autoFillMatchBlock() {
  const date  = document.getElementById('mr-date')?.value;
  const group = document.getElementById('mr-group')?.value;
  const next  = autoDetectBlock(date, group);
  if (next) {
    const blockSel = document.getElementById('mr-block');
    const cycleSel = document.getElementById('mr-cycle');
    if (blockSel) blockSel.value = next.block;
    if (cycleSel) cycleSel.value = next.cycle;
    showBlockInfo('mr-block', 'mr-block-info');
  }
}

window.showBlockInfo = function(selectId, infoId) {
  const sId = selectId || 'tr-block';
  const iId = infoId   || 'tr-block-info';
  const val = document.getElementById(sId)?.value;
  const el  = document.getElementById(iId);
  if (!el) return;
  if (!val || !BLOCK_INFO[val]) { el.style.display = 'none'; return; }
  const b = BLOCK_INFO[val];
  el.innerHTML = `<div style="font-weight:700;margin-bottom:4px;">${b.title}</div><div>Focus: ${b.focus}</div><div>Key behaviours: ${b.behaviours}</div>`;
  el.style.display = 'block';
};

window.loadTrainingPlayers = function() {
  const group = document.getElementById('tr-group').value;
  const date  = document.getElementById('tr-date').value;
  const container = document.getElementById('tr-players-container');
  if (!group) { container.innerHTML = '<div class="empty-state">Select an age group to load players.</div>'; return; }

  // Auto-fill block/cycle now that we know the group
  window.onTrainingDateChange();
  resetAttendance();

  const players = Object.entries(allPlayers).filter(([id, p]) => p.group === group)
    .sort((a, b) => a[1].lname.localeCompare(b[1].lname));

  if (!players.length) { container.innerHTML = '<div class="empty-state">No players in this group.</div>'; return; }

  const existing = date ? allTraining[`${date}_${group}`] : null;

  container.innerHTML =
    (existing
      ? '<div class="block-info-panel" style="display:block;margin-bottom:10px;">This session is already saved. Changes you make here update it. Weekly ratings stay as they are.</div>'
      : '') +
    '<div style="font-size:12px;color:var(--text2);margin-bottom:8px;">Everyone starts as present. Tap only the players who were injured, absent or not selected. Ratings are entered once a week in the Weekly tab.</div>' +
    players.map(([id, p]) => `
    <div class="report-player-row" id="row_${id}">
      <div class="report-player-header">
        <div class="player-avatar" style="width:34px;height:34px;font-size:12px;">${initials(p)}</div>
        <div class="report-player-name">${p.fname} ${p.lname}</div>
        <span class="badge badge-pos">${p.pos}</span>
        <div class="attendance-btns">
          <button class="att-btn" id="att_injured_${id}" onclick="setAttendance('${id}','injured','tr')"     title="Injured">🤕</button>
          <button class="att-btn" id="att_absent_${id}"  onclick="setAttendance('${id}','absent','tr')"      title="Absent">❌</button>
          <button class="att-btn" id="att_ns_${id}"      onclick="setAttendance('${id}','notselected','tr')" title="Not Selected">🔵</button>
        </div>
      </div>
    </div>
  `).join('');

  // Restore saved statuses when editing an existing session
  if (existing?.entries) {
    Object.entries(existing.entries).forEach(([pid, e]) => {
      if (e.attendance && e.attendance !== 'present' && document.getElementById(`row_${pid}`)) {
        window.setAttendance(pid, e.attendance, 'tr');
      }
    });
  }
};

window.saveTrainingReport = async function() {
  const date  = document.getElementById('tr-date').value;
  const group = document.getElementById('tr-group').value;
  if (!date || !group) { toast('Select a date and age group.'); return; }

  const players = Object.entries(allPlayers).filter(([id, p]) => p.group === group);
  if (!players.length) { toast('No players loaded.'); return; }

  const key  = `${date}_${group}`;
  const prev = allTraining[key]?.entries || {};
  const entries = { ...prev };
  players.forEach(([id]) => {
    const status = getAttendanceForPlayer(id);
    const e = { attendance: status };
    // Keep any weekly ratings already saved for a player who was present
    if (status === 'present' && prev[id]) {
      ['attitude', 'communication', 'performance', 'weekly'].forEach(k => {
        if (prev[id][k] !== undefined) e[k] = prev[id][k];
      });
    }
    entries[id] = e;
  });

  const block = document.getElementById('tr-block')?.value || '';
  const cycle = document.getElementById('tr-cycle')?.value || '';
  await set(ref(db, `training/${key}`), {
    date, group, block, cycle,
    coach: currentCoach.name,
    coachId: currentCoach.id,
    entries
  });
  toast('Attendance saved. Add weekly ratings in the Weekly tab.');
};

// ── MATCH VIEW ────────────────────────────────────────────────────
window.onMatchGroupChange = function() {
  const group = document.getElementById('mr-group').value;
  const compRow = document.getElementById('mr-competition-row');
  if (compRow) compRow.style.display = group === 'U18' ? 'flex' : 'none';
  loadMatchPlayers();
};

function initMatchView() {
  resetAttendance();
  const grpSel = document.getElementById('mr-group');
  const groups = coachPhaseGroups();
  grpSel.innerHTML = '<option value="">Select group...</option>' +
    groups.map(g => `<option>${g}</option>`).join('');
  // Hide competition row initially
  const compRow = document.getElementById('mr-competition-row');
  if (compRow) compRow.style.display = 'none';

  loadMatchPlayers();

  // Block/cycle will auto-fill once a group is selected (see onMatchGroupChange)
  // Wire date change
  const mrDateEl = document.getElementById('mr-date');
  if (mrDateEl) mrDateEl.onchange = window.onMatchDateChange;
}

const DNA_KEYS = ['forward', 'ballspeed', 'finalthird', 'press', 'recovery'];
let matchKey = null;      // the saved match being edited, or null for a new one
let matchReady = false;   // false while the coach still has to choose between saved matches and a new one

function savedMatchesOn(date, group) {
  return Object.entries(allMatches).filter(([, m]) => m.date === date && m.group === group)
    .sort((a, b) => a[0].localeCompare(b[0]));
}

// True once the coach has typed or tapped something worth keeping
function matchFormTouched() {
  return !!document.getElementById('mr-opposition').value.trim()
    || !!document.getElementById('mr-block-review').value.trim()
    || [...document.querySelectorAll('#view-match .stars')].some(el => parseInt(el.dataset.val) > 0)
    || Object.values(attendanceStatus()).some(v => v && v !== 'present');
}

function showMatchBanner() {
  const el = document.getElementById('mr-saved');
  const date = document.getElementById('mr-date').value;
  const group = document.getElementById('mr-group').value;
  const saved = group ? savedMatchesOn(date, group) : [];
  const name = m => sfEsc(m.opposition ? 'v ' + m.opposition : 'no opposition entered') + (m.competition ? ` (${sfEsc(m.competition)})` : '');
  if (!saved.length) { el.innerHTML = ''; return; }
  const buttons = saved.filter(([k]) => k !== matchKey)
    .map(([k, m]) => `<button class="btn-secondary" onclick="editSavedMatch('${k}')">Open ${name(m)}</button>`).join('')
    + (matchKey || !matchReady ? '<button class="btn-secondary" onclick="startNewMatch()">Add another match</button>' : '');
  const text = matchKey ? `You are editing the saved match ${name(allMatches[matchKey])}.`
    : matchReady ? `${group} already has a match saved on this date. Saving this adds another one.`
    : `${group} already has a match saved on this date. Open it, or add another.`;
  el.innerHTML = `<div class="block-info-panel" style="display:block;margin-bottom:12px;"><div style="margin-bottom:8px;">${text}</div><div class="btn-row">${buttons}</div></div>`;
}

function clearMatchForm() {
  document.getElementById('mr-opposition').value = '';
  document.getElementById('mr-block-review').value = '';
  document.getElementById('mr-venue').value = 'Home';
  DNA_KEYS.forEach(k => window.setStar('dna_' + k, 0));
}

window.startNewMatch = function() {
  matchKey = null;
  matchReady = true;
  clearMatchForm();
  renderMatchPlayers();
  autoFillMatchBlock();
  showMatchBanner();
};

window.editSavedMatch = function(key) {
  const m = allMatches[key];
  if (!m) return;
  if (!matchKey && matchReady && matchFormTouched() && !confirm('Open the saved match? What you have entered here will be cleared.')) return;
  matchKey = key;
  matchReady = true;
  clearMatchForm();
  renderMatchPlayers();
  document.getElementById('mr-opposition').value = m.opposition || '';
  document.getElementById('mr-block-review').value = m.blockReview || '';
  if (m.venue) document.getElementById('mr-venue').value = m.venue;
  if (m.competition) document.getElementById('mr-competition').value = m.competition;
  document.getElementById('mr-block').value = m.block || '';
  showBlockInfo('mr-block', 'mr-block-info');
  DNA_KEYS.forEach(k => window.setStar('dna_' + k, parseInt(m.dna?.[k]) || 0));
  Object.entries(m.entries || {}).forEach(([pid, e]) => {
    if (!document.getElementById(`mr_row_${pid}`)) return;
    ['mindset', 'physical', 'impact'].forEach(k => window.setStar(`mr_${k}_${pid}`, parseInt(e[k]) || 0));
    if (POSITIONS.includes(e.position)) document.getElementById(`mr_pos_${pid}`).value = e.position;
    if (e.attendance && e.attendance !== 'present') window.setAttendance(pid, e.attendance, 'mr');
  });
  showMatchBanner();
};

// Runs when the age group is chosen, and when the date changes with nothing entered yet
window.loadMatchPlayers = function() {
  const group = document.getElementById('mr-group').value;
  const date  = document.getElementById('mr-date').value;
  matchKey = null;
  matchReady = !savedMatchesOn(date, group).length;
  clearMatchForm();
  if (matchReady) renderMatchPlayers();
  else {
    resetAttendance();
    document.getElementById('mr-players-container').innerHTML = '<div class="empty-state">Choose a saved match above, or add another.</div>';
  }
  autoFillMatchBlock();
  showMatchBanner();
};

function renderMatchPlayers() {
  const group = document.getElementById('mr-group').value;
  const container = document.getElementById('mr-players-container');
  resetAttendance();
  if (!group) { container.innerHTML = '<div class="empty-state">Select an age group to load players.</div>'; return; }

  const players = Object.entries(allPlayers).filter(([id, p]) => p.group === group)
    .sort((a, b) => a[1].lname.localeCompare(b[1].lname));

  if (!players.length) { container.innerHTML = '<div class="empty-state">No players in this group.</div>'; return; }

  container.innerHTML = players.map(([id, p]) => `
    <div class="report-player-row" id="mr_row_${id}">
      <div class="report-player-header">
        <div class="player-avatar" style="width:34px;height:34px;font-size:12px;">${initials(p)}</div>
        <div class="report-player-name">${p.fname} ${p.lname}</div>
        <select class="match-pos-select" id="mr_pos_${id}">
          ${POSITIONS.map(pos => `<option ${pos === p.pos ? 'selected' : ''}>${pos}</option>`).join('')}
        </select>
        <div class="attendance-btns">
          <button class="att-btn" id="mr_att_injured_${id}" onclick="setAttendance('${id}','injured','mr')"     title="Injured">🤕</button>
          <button class="att-btn" id="mr_att_absent_${id}"  onclick="setAttendance('${id}','absent','mr')"      title="Absent">❌</button>
          <button class="att-btn" id="mr_att_ns_${id}"      onclick="setAttendance('${id}','notselected','mr')" title="Not Selected">🔵</button>
        </div>
      </div>
      <div class="rating-group" id="mr_ratings_${id}">
        <div class="rating-item">
          <div class="rating-label">Mindset</div>
          <div class="rating-hint">Aggressive without the ball, calm on the ball, selfless movement</div>
          <div class="stars" id="mr_mindset_${id}" data-val="0">${buildStars(`mr_mindset_${id}`, 0)}</div>
        </div>
        <div class="rating-item">
          <div class="rating-label">Physical</div>
          <div class="rating-hint">Repeated sprints, aggressive ball recovery, winning first contacts</div>
          <div class="stars" id="mr_physical_${id}" data-val="0">${buildStars(`mr_physical_${id}`, 0)}</div>
        </div>
        <div class="rating-item">
          <div class="rating-label">Impact</div>
          <div class="rating-hint">How effective were they in their position in supporting team performance?</div>
          <div class="stars" id="mr_impact_${id}" data-val="0">${buildStars(`mr_impact_${id}`, 0)}</div>
        </div>
      </div>
    </div>
  `).join('');
}

window.saveMatchReport = async function() {
  const date        = document.getElementById('mr-date').value;
  const group       = document.getElementById('mr-group').value;
  const opposition  = document.getElementById('mr-opposition').value.trim();
  const venue       = document.getElementById('mr-venue').value;
  const competition = group === 'U18' ? (document.getElementById('mr-competition')?.value || '') : '';
  if (!date || !group) { toast('Select a date and age group.'); return; }
  if (!matchReady) { toast('Open the saved match or add another first.'); return; }

  const players = Object.entries(allPlayers).filter(([id, p]) => p.group === group);
  const before  = matchKey ? allMatches[matchKey] || {} : {};
  const entries = { ...(before.entries || {}) };
  let unrated = 0;
  players.forEach(([id]) => {
    const attendance = getAttendanceForPlayer(id);
    if (attendance !== 'present') {
      entries[id] = { attendance, position: 'N/A' };
      return;
    }
    if (!document.getElementById(`mr_mindset_${id}`)) return;
    const scores = ratedOnly({ mindset: `mr_mindset_${id}`, physical: `mr_physical_${id}`, impact: `mr_impact_${id}` });
    if (Object.keys(scores).length < 3) unrated++;
    entries[id] = { attendance: 'present', ...scores, position: document.getElementById(`mr_pos_${id}`)?.value || 'N/A' };
  });

  const dna = ratedOnly(Object.fromEntries(DNA_KEYS.map(k => [k, 'dna_' + k])));

  const block       = document.getElementById('mr-block')?.value       || '';
  const blockReview = document.getElementById('mr-block-review')?.value.trim() || '';

  // A second match on the same date gets its own record: 2026-12-06_U18, then 2026-12-06_U18_2
  let key = matchKey;
  if (!key) {
    const base = `${date}_${group}`;
    key = base;
    for (let n = 2; allMatches[key]; n++) key = `${base}_${n}`;
  }
  await set(ref(db, `matches/${key}`), {
    ...before,
    date, group, opposition, venue, competition, block, blockReview,
    coach: before.coach || currentCoach.name,
    coachId: before.coachId || currentCoach.id,
    dna, entries
  });
  matchKey = key;
  if (allMatches[key]) showMatchBanner();
  toast(unrated ? `Match saved. ${unrated} player${unrated !== 1 ? 's' : ''} not fully rated yet.` : 'Match report saved.');
};

// ── MONTHLY VIEW ──────────────────────────────────────────────────
function initMonthlyView() {
  populateHalfTermSelects();
  const grpSel = document.getElementById('mo-group');
  const groups = coachPhaseGroups();
  grpSel.innerHTML = '<option value="">Select group...</option>' +
    groups.map(g => `<option>${g}</option>`).join('');
  // Show phase notice
  const notice = document.getElementById('ht-phase-notice');
  const phase = currentCoach?.phase || 'both';
  if (notice) {
    const label = phase === '1' ? 'Phase 1 (U14 and U15)' : phase === '2' ? 'Phase 2 (U16 and U18)' : 'All phases';
    notice.textContent = `You can add reviews for: ${label}`;
    notice.style.display = 'block';
  }
  loadMonthlyPlayers();
}

function populateHalfTermSelects() {
  const sel = document.getElementById('mo-month');
  if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = '<option value="">Select half term...</option>';
  Object.entries(halfTerms)
    .sort((a,b) => a[1].start.localeCompare(b[1].start))
    .forEach(([key, ht]) => {
      sel.innerHTML += `<option value="${key}">${ht.label} (${ht.start} to ${ht.end})</option>`;
    });
  if (cur) sel.value = cur;
}

window.loadMonthlyPlayers = function() {
  const group = document.getElementById('mo-group').value;
  const sel   = document.getElementById('mo-player');
  sel.innerHTML = '<option value="">Select player...</option>';
  document.getElementById('mo-form-container').innerHTML = '';
  if (!group) return;
  Object.entries(allPlayers)
    .filter(([id, p]) => p.group === group)
    .sort((a, b) => a[1].lname.localeCompare(b[1].lname))
    .forEach(([id, p]) => {
      sel.innerHTML += `<option value="${id}">${p.fname} ${p.lname}</option>`;
    });
};

window.loadMonthlyForm = function() {
  const pid   = document.getElementById('mo-player').value;
  const month = document.getElementById('mo-month').value;
  const container = document.getElementById('mo-form-container');
  if (!pid) { container.innerHTML = ''; return; }

  const existing = allMonthly[`${month}_${pid}`] || {};

  const categories = [
    { key: 'technical',  label: 'On the Ball', sub: 'Calm, controlled, forward-first mindset', placeholder: 'Composure under pressure, first touch, half-turn receiving, playing forward first...' },
    { key: 'tactical',   label: 'Game Understanding', sub: 'Recognise situations, react, exploit space', placeholder: 'Scanning before receiving, reading overloads, switching play, exploiting space...' },
    { key: 'behaviours', label: 'Compete and Commit', sub: 'Press, win first contact, work rate', placeholder: 'Pressing intensity and triggers, recovery runs, first contacts, second balls, counter-press speed...' },
    { key: 'physical',   label: 'Physical Execution', sub: 'Sprint, recover, support at intensity', placeholder: 'Sprint recovery, repeated high-intensity efforts, physical duels, intensity in the closing stages...' }
  ];

  container.innerHTML = categories.map(cat => `
    <div class="monthly-category">
      <div class="monthly-cat-title">${cat.label}</div>
      <div style="font-size:12px;color:var(--text3);margin-bottom:12px;">${cat.sub}</div>
      <div class="rating-item" style="margin-bottom:12px;">
        <div class="rating-label">Rating</div>
        <div class="stars" id="mo_${cat.key}_stars" data-val="${existing[cat.key]?.rating || 0}">
          ${buildStars(`mo_${cat.key}_stars`, existing[cat.key]?.rating || 0)}
        </div>
      </div>
      <div class="form-group">
        <label>Comments</label>
        <textarea id="mo_${cat.key}_comments" placeholder="${cat.placeholder}">${existing[cat.key]?.comments || ''}</textarea>
      </div>
    </div>
  `).join('') + `
    <div class="monthly-category" style="border-left:4px solid #2A8C3F;">
      <div class="monthly-cat-title" style="color:#1a5c28;">BRTFC Non-Negotiables</div>
      <div style="font-size:12px;color:var(--text3);margin-bottom:12px;">Relentless effort. Communicate early, specific, and constantly. Play forward — be brave with the ball.</div>
      <div class="rating-item" style="margin-bottom:12px;">
        <div class="rating-label">How consistently did this player show relentless effort, communicate early and specifically, and play forward with courage this term?</div>
        <div class="stars" id="mo_nonneg_stars" data-val="${existing.nonNegotiables?.rating || 0}">
          ${buildStars('mo_nonneg_stars', existing.nonNegotiables?.rating || 0)}
        </div>
      </div>
      <div class="form-group">
        <label>Comments</label>
        <textarea id="mo_nonneg_comments" placeholder="Effort: pressing without being asked, chasing lost causes. Communication: calling for the ball early, organising others. Forward play: taking the brave option rather than recycling...">${existing.nonNegotiables?.comments || ''}</textarea>
      </div>
    </div>
    <div class="monthly-category">
      <div class="monthly-cat-title">Term goals</div>
      <div id="mo-goals-list" style="margin-bottom:12px;"></div>
      <div style="display:flex;gap:8px;margin-top:8px;">
        <input type="text" id="mo-new-goal" placeholder="Add a goal for this player...">
        <button class="btn-secondary" onclick="addMonthlyGoal('${pid}')">Add</button>
      </div>
    </div>
    <div class="form-actions">
      <button class="btn-primary" onclick="saveMonthlyReport('${pid}')">Save review</button>
    </div>
  `;

  renderMonthlyGoals(pid);
};

function renderMonthlyGoals(pid) {
  const el = document.getElementById('mo-goals-list');
  if (!el) return;
  const goals = Object.entries(allGoals).filter(([id, g]) => g.pid === pid);
  if (!goals.length) {
    el.innerHTML = '<div style="font-size:13px;color:var(--text3);">No goals set yet.</div>';
    return;
  }
  el.innerHTML = goals.map(([id, g]) => `
    <div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--border);">
      <div onclick="toggleGoal('${id}','${pid}')" style="cursor:pointer;">
        <div class="idp-goal-checkbox ${g.achieved ? 'done' : ''}"></div>
      </div>
      <span style="flex:1;font-size:14px;${g.achieved ? 'text-decoration:line-through;color:var(--text3);' : ''}">${g.text}</span>
      <button onclick="deleteGoal('${id}')" class="btn-danger" style="padding:3px 8px;font-size:12px;">✕</button>
    </div>
  `).join('');
}

window.addMonthlyGoal = async function(pid) {
  const inp = document.getElementById('mo-new-goal');
  const text = inp.value.trim();
  if (!text) return;
  await push(ref(db, 'goals'), {
    pid,
    text,
    achieved: false,
    setBy: currentCoach.name,
    setAt: new Date().toISOString()
  });
  inp.value = '';
  toast('Goal added.');
};

window.toggleGoal = async function(goalId, pid) {
  const goal = allGoals[goalId];
  if (!goal) return;
  await update(ref(db, `goals/${goalId}`), { achieved: !goal.achieved });
};

window.deleteGoal = async function(goalId) {
  if (!confirm('Delete this goal?')) return;
  await remove(ref(db, `goals/${goalId}`));
};

window.saveMonthlyReport = async function(pid) {
  const month = document.getElementById('mo-month').value;
  if (!month || !pid) { toast('Select a half term and player.'); return; }

  const categories = ['technical','tactical','behaviours','physical'];
  const data = {};
  categories.forEach(cat => {
    const commentsEl = document.getElementById(`mo_${cat}_comments`);
    data[cat] = {
      ...(starVal(`mo_${cat}_stars`) ? { rating: starVal(`mo_${cat}_stars`) } : {}),
      comments: commentsEl?.value.trim() || ''
    };
  });
  const nnComments = document.getElementById('mo_nonneg_comments');
  data.nonNegotiables = {
    ...(starVal('mo_nonneg_stars') ? { rating: starVal('mo_nonneg_stars') } : {}),
    comments: nnComments?.value.trim() || ''
  };

  const key = `${month}_${pid}`;
  await set(ref(db, `monthly/${key}`), {
    month, pid,
    coach: currentCoach.name,
    coachId: currentCoach.id,
    ...data
  });
  toast('Review saved.');
};

// ── IDP ───────────────────────────────────────────────────────────
window.loadIDPPlayers = function() {
  const group = document.getElementById('idp-group').value;
  const sel   = document.getElementById('idp-player');
  sel.innerHTML = '<option value="">Select player...</option>';
  if (!group) return;
  Object.entries(allPlayers)
    .filter(([id, p]) => p.group === group)
    .sort((a, b) => a[1].lname.localeCompare(b[1].lname))
    .forEach(([id, p]) => {
      sel.innerHTML += `<option value="${id}">${p.fname} ${p.lname}</option>`;
    });
};

window.renderIDP = function() {
  const pid    = document.getElementById('idp-player').value;
  const termNo = document.getElementById('idp-term').value;
  const output = document.getElementById('idp-output');

  if (!pid) { output.innerHTML = '<div class="empty-state">Select a player to generate their IDP.</div>'; return; }

  const p = canSeePlayer(pid) ? allPlayers[pid] : null;
  if (!p) { output.innerHTML = '<div class="empty-state">Player not found.</div>'; return; }

  output.innerHTML = buildIDPHTML(pid, termNo, {});
};

// Builds one player's full IDP. opts.print leaves out buttons, the note editor and the coach chart.
function buildIDPHTML(pid, termNo, opts) {
  opts = opts || {};
  const p = allPlayers[pid];
  const coachView = !opts.print && idpCoachView;

  const termLabel = { '1': 'Term 1 (Aug-Oct)', '2': 'Term 2 (Nov-Jan)', '3': 'Term 3 (Feb-Apr)', 'all': 'All terms (season to date)' }[termNo];
  const termRange = getTermRange(termNo === 'all' ? 'all' : parseInt(termNo));

  // Filter data to this term
  const trainSessions = Object.values(allTraining).filter(t =>
    t.entries?.[pid] && inTermRange(t.date, termRange)
  );
  const matchSessions = Object.values(allMatches).filter(m =>
    m.entries?.[pid] && inTermRange(m.date, termRange)
  );
  const monthlyReports = Object.values(allMonthly).filter(mo => {
    if (mo.pid !== pid) return false;
    // Handle half-term key format (ht_TIMESTAMP)
    if (mo.month && mo.month.startsWith('ht_')) {
      const ht = halfTerms[mo.month];
      if (!ht?.start) return true; // include if no date info
      return inTermRange(ht.start, termRange);
    }
    // Handle standard YYYY-MM format
    if (mo.month) return inTermRange(mo.month + '-01', termRange);
    return true;
  });
  const goals = Object.entries(allGoals).filter(([id, g]) => g.pid === pid);

  // Averages
  const trainPerfAvg    = calcAvg(trainSessions.map(t => t.entries[pid].performance));
  const trainAttAvg     = calcAvg(trainSessions.map(t => t.entries[pid].attitude));
  const trainCommAvg    = calcAvg(trainSessions.map(t => t.entries[pid].communication));
  const matchMindsetAvg  = calcAvg(matchSessions.map(m => m.entries[pid].mindset));
  const matchPhysicalAvg = calcAvg(matchSessions.map(m => m.entries[pid].physical));
  const matchImpactAvg   = calcAvg(matchSessions.map(m => m.entries[pid].impact));

  // ── Trend helper: compares first-third vs last-third of sessions in this term ──
  function calcTrend(sessions, key) {
    const sorted = [...sessions].sort((a, b) => a.date.localeCompare(b.date));
    const vals = sorted.map(s => parseFloat(s.entries[pid][key])).filter(v => !isNaN(v) && v > 0);
    if (vals.length < 4) return null; // need at least 4 data points for a meaningful trend
    const splitSize = Math.max(1, Math.floor(vals.length / 3));
    const early = vals.slice(0, splitSize);
    const recent = vals.slice(-splitSize);
    const earlyAvg  = early.reduce((a,b)=>a+b,0) / early.length;
    const recentAvg = recent.reduce((a,b)=>a+b,0) / recent.length;
    const diff = recentAvg - earlyAvg;
    if (Math.abs(diff) < 0.25) return { dir: 'stable', diff };
    return { dir: diff > 0 ? 'up' : 'down', diff };
  }
  function trendBadge(trend) {
    if (!trend) return '';
    const arrows = { up: '&#8593;', down: '&#8595;', stable: '&#8594;' };
    const colours = { up: '#2A8C3F', down: '#C0272D', stable: 'var(--text3)' };
    const label = trend.dir === 'stable' ? 'Stable' : `${trend.dir === 'up' ? '+' : ''}${trend.diff.toFixed(1)}`;
    return `<span style="font-size:11px;font-weight:700;color:${colours[trend.dir]};margin-left:6px;">${arrows[trend.dir]} ${label}</span>`;
  }

  const trainAttTrend  = calcTrend(trainSessions, 'attitude');
  const trainCommTrend = calcTrend(trainSessions, 'communication');
  const trainPerfTrend = calcTrend(trainSessions, 'performance');
  const matchMindsetTrend  = calcTrend(matchSessions, 'mindset');
  const matchPhysicalTrend = calcTrend(matchSessions, 'physical');
  const matchImpactTrend   = calcTrend(matchSessions, 'impact');

  // ── Group averages for the same term, same age group (excludes this player from comparison context but includes all players' data) ──
  function calcGroupAvg(collection, key, isMatch) {
    const groupSessions = Object.values(collection).filter(s =>
      s.group === p.group && inTermRange(s.date, termRange) && s.entries
    );
    const vals = [];
    groupSessions.forEach(s => {
      Object.entries(s.entries).forEach(([pidKey, entry]) => {
        if (entry.attendance && entry.attendance !== 'present') return;
        const v = parseFloat(entry[key]);
        if (!isNaN(v) && v > 0) vals.push(v);
      });
    });
    return vals.length ? (vals.reduce((a,b)=>a+b,0)/vals.length) : null;
  }
  function groupCompareBadge(playerVal, groupVal) {
    if (!playerVal || !groupVal) return '';
    const diff = parseFloat(playerVal) - groupVal;
    if (Math.abs(diff) < 0.15) return `<span style="font-size:11px;color:var(--text3);margin-left:6px;">In line with group avg (${groupVal.toFixed(1)})</span>`;
    const colour = diff > 0 ? '#2A8C3F' : '#C0272D';
    const label  = diff > 0 ? 'above' : 'below';
    return `<span style="font-size:11px;color:${colour};margin-left:6px;">${label} group avg (${groupVal.toFixed(1)})</span>`;
  }

  const grpAttAvg  = calcGroupAvg(allTraining, 'attitude');
  const grpCommAvg = calcGroupAvg(allTraining, 'communication');
  const grpPerfAvg = calcGroupAvg(allTraining, 'performance');
  const grpMindsetAvg  = calcGroupAvg(allMatches, 'mindset');
  const grpPhysicalAvg = calcGroupAvg(allMatches, 'physical');
  const grpImpactAvg   = calcGroupAvg(allMatches, 'impact');

  const moAvgs = {};
  ['technical','tactical','behaviours','physical','nonNegotiables'].forEach(cat => {
    moAvgs[cat] = calcAvg(monthlyReports.map(r => r[cat]?.rating || 0).filter(v => v > 0));
    // Build comments with half-term label if available
    moAvgs[`${cat}_comments`] = monthlyReports
      .map(r => {
        const comment = r[cat]?.comments;
        if (!comment) return null;
        const htLabel = r.month?.startsWith('ht_') && halfTerms[r.month]?.label
          ? halfTerms[r.month].label + ': '
          : '';
        return htLabel + comment;
      })
      .filter(Boolean)
      .join(' | ');
  });
  const DNA_LABELS = {
    technical:       'On the Ball',
    tactical:        'Game Understanding',
    behaviours:      'Compete and Commit',
    physical:        'Physical Execution',
    nonNegotiables:  'BRTFC Non-Negotiables'
  };

  const overallAvg = calcAvg([
    trainPerfAvg, trainAttAvg, matchMindsetAvg, matchPhysicalAvg, matchImpactAvg,
    moAvgs.technical, moAvgs.tactical, moAvgs.behaviours, moAvgs.physical
  ].map(v => parseFloat(v)).filter(v => !isNaN(v) && v > 0));

  const attendStats = getPlayerAttendanceStats(pid);
  const age  = p.dob ? calcAge(p.dob) : 'N/A';
  const year = new Date().getFullYear();
  const hasData = trainSessions.length > 0 || matchSessions.length > 0 || monthlyReports.length > 0 || goals.length > 0;

  return `
    <div class="idp-doc">
      <div class="idp-header-band">
        <div style="display:flex;align-items:flex-start;gap:14px;margin-bottom:12px;">
          <img src="images/crest.png" alt="BRTFC" style="width:52px;height:52px;object-fit:contain;filter:drop-shadow(0 2px 6px rgba(0,0,0,0.3));flex-shrink:0;">
          <div>
            <div class="idp-club-name">Bognor Regis Town FC</div>
            <div class="idp-doc-title">Individual Development Plan</div>
            <div class="idp-player-name">${p.fname} ${p.lname}</div>
          </div>
        </div>
        <div class="idp-meta-row">
          <div class="idp-meta-item"><strong>${termLabel}</strong>Term</div>
          <div class="idp-meta-item"><strong>${p.group}</strong>Age group</div>
          <div class="idp-meta-item"><strong>${p.pos}</strong>Position</div>
          <div class="idp-meta-item"><strong>${age}</strong>Age</div>
          <div class="idp-meta-item"><strong>${overallAvg ? overallAvg + '/5' : 'N/A'}</strong>Overall rating</div>
        </div>
      </div>

      <div class="idp-body">

        <div class="idp-section">
          <div class="idp-section-title">Season summary</div>
          <div class="idp-metric-grid">
            <div class="idp-metric"><div class="idp-metric-val">${trainSessions.length}</div><div class="idp-metric-lbl">Training sessions</div></div>
            <div class="idp-metric"><div class="idp-metric-val">${matchSessions.length}</div><div class="idp-metric-lbl">Matches</div></div>
            <div class="idp-metric"><div class="idp-metric-val">${attendStats && attendStats.pct !== null ? attendStats.pct + '%' : 'N/A'}</div><div class="idp-metric-lbl">Attendance</div></div>
            <div class="idp-metric"><div class="idp-metric-val">${trainPerfAvg || 'N/A'}</div><div class="idp-metric-lbl">Training avg</div></div>
            <div class="idp-metric"><div class="idp-metric-val">${matchMindsetAvg || 'N/A'}</div><div class="idp-metric-lbl">Match avg</div></div>
          </div>
          ${attendStats && attendStats.enough && attendStats.pct < 85 ? `
          <div style="background:var(--red-light);border-left:4px solid var(--red);border-radius:var(--r-sm);padding:10px 14px;margin-top:10px;font-size:13px;color:var(--red);">
            <strong>Attendance flag:</strong> ${attendStats.pct}% attendance this term is below the 85% threshold.
            ${attendStats.injured     ? `${attendStats.injured} session${attendStats.injured!==1?'s':''} missed through injury.` : ''}
            ${attendStats.absent      ? `${attendStats.absent} session${attendStats.absent!==1?'s':''} absent without reason.` : ''}
            ${attendStats.notSelected ? `${attendStats.notSelected} session${attendStats.notSelected!==1?'s':''} not selected (not counted in attendance rate).` : ''}
          </div>` : ''}
        </div>

        ${strengthsFocusHTML(pid)}

        ${(() => {
          if (!monthlyReports.length) return '';
          // Find the most recent report and pull its most substantial comment
          const sorted = [...monthlyReports].sort((a, b) => {
            const aDate = a.month?.startsWith('ht_') ? (halfTerms[a.month]?.start || '') : (a.month || '');
            const bDate = b.month?.startsWith('ht_') ? (halfTerms[b.month]?.start || '') : (b.month || '');
            return bDate.localeCompare(aDate);
          });
          const latest = sorted[0];
          const htLabel = latest.month?.startsWith('ht_') && halfTerms[latest.month]?.label
            ? halfTerms[latest.month].label : latest.month || 'Most recent review';
          const comments = ['technical','tactical','behaviours','physical','nonNegotiables']
            .map(cat => ({ cat: DNA_LABELS[cat], text: latest[cat]?.comments }))
            .filter(c => c.text);
          if (!comments.length) return '';
          return `<div class="idp-section" style="background:var(--bg2);border-left:4px solid #2A8C3F;border-radius:var(--r-sm);">
            <div class="idp-section-title" style="margin-bottom:2px;">Latest coach observation</div>
            <div style="font-size:11px;font-weight:700;color:#2A8C3F;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:10px;">${htLabel} &bull; ${latest.coach || 'Coach'}</div>
            ${comments.map(c => `
              <div style="margin-bottom:8px;">
                <span style="font-size:12px;font-weight:700;color:var(--text2);">${c.cat}:</span>
                <span style="font-size:13px;color:var(--text);"> ${c.text}</span>
              </div>
            `).join('')}
          </div>`;
        })()}

        ${attendStats && attendStats.total === 0 ? `
        <div class="idp-section">
          <div class="idp-section-title">Attendance</div>
          <div style="font-size:13px;color:var(--text3);">Attendance was not recorded for the sessions saved so far, so no figure is shown yet.</div>
        </div>` : ''}

        ${attendStats && attendStats.total > 0 ? `
        <div class="idp-section">
          <div class="idp-section-title">Attendance</div>
          <div class="idp-metric-grid">
            <div class="idp-metric"><div class="idp-metric-val" style="color:${attendStats.enough && attendStats.pct < 85 ? 'var(--red)' : 'var(--green-dark)'}">${attendStats.pct === null ? 'N/A' : attendStats.pct + '%'}</div><div class="idp-metric-lbl">Attendance rate</div></div>
            <div class="idp-metric"><div class="idp-metric-val">${attendStats.present}</div><div class="idp-metric-lbl">Present</div></div>
            <div class="idp-metric"><div class="idp-metric-val">${attendStats.injured}</div><div class="idp-metric-lbl">Injured</div></div>
            <div class="idp-metric"><div class="idp-metric-val">${attendStats.absent}</div><div class="idp-metric-lbl">Absent</div></div>
            ${attendStats.notSelected ? `<div class="idp-metric"><div class="idp-metric-val" style="color:var(--text2);">${attendStats.notSelected}</div><div class="idp-metric-lbl">Not Selected</div></div>` : ''}
          </div>
          <div class="idp-bar-row">
            <div class="idp-bar-labels"><span>Attendance</span><span>${attendStats.pct === null ? 'N/A' : attendStats.pct + '%'}</span></div>
            <div class="idp-bar-track"><div class="idp-bar-fill" style="width:${attendStats.pct || 0}%;background:${attendStats.enough && attendStats.pct < 85 ? 'linear-gradient(90deg,#e07000,#f09030)' : 'linear-gradient(90deg,#1a5c28,#2A8C3F)'};"></div></div>
          </div>
          ${attendStats.total < attendStats.saved ? `<div style="font-size:12px;color:var(--text3);margin-top:8px;">Based on ${attendStats.total} of ${attendStats.saved} sessions. Earlier sessions have no attendance record.</div>` : ''}
        </div>` : ''}

        ${/* SEASON PROGRESSION CHART - coach view only */ !coachView ? '' : `
        <div class="idp-section">
          <div class="idp-section-title">Season progression</div>
          <div style="font-size:12px;color:var(--text3);margin-bottom:1rem;">Weekly averages across the season. Each point is the average of all sessions in that week. Training metrics are solid lines, match metrics are dashed.</div>
          ${(function() {
            const METRICS = [
              { label: 'Attitude',      colour: '#2A8C3F', type: 'training', key: 'attitude' },
              { label: 'Communication', colour: '#185fa5', type: 'training', key: 'communication' },
              { label: 'Performance',   colour: '#B8922A', type: 'training', key: 'performance' },
              { label: 'Mindset',       colour: '#ef9f27', type: 'match',    key: 'mindset' },
              { label: 'Physical',      colour: '#C0272D', type: 'match',    key: 'physical' },
              { label: 'Impact',        colour: '#7b2d8b', type: 'match',    key: 'impact' }
            ];

            // Get all sessions for this player across the full season, sorted by date
            const allSess = [
              ...Object.values(allTraining)
                .filter(t => t.entries?.[pid] && t.date &&
                  (!t.entries[pid].attendance || t.entries[pid].attendance === 'present'))
                .map(t => ({ date: t.date, type: 'training', entry: t.entries[pid] })),
              ...Object.values(allMatches)
                .filter(m => m.entries?.[pid] && m.date &&
                  (!m.entries[pid].attendance || m.entries[pid].attendance === 'present'))
                .map(m => ({ date: m.date, type: 'match', entry: m.entries[pid] }))
            ].sort((a, b) => a.date.localeCompare(b.date));

            if (!allSess.length) return '<div style="font-size:13px;color:var(--text3);">No data yet. Scores will appear here as the season progresses.</div>';

            // Group sessions into 3-week blocks
            // Get the season start date from term 1
            const term1Range = getTermRange(1);
            const seasonStart = new Date(term1Range.start);

            // Get week number relative to season start
            const getWeekNum = (dateStr) => {
              const d = new Date(dateStr);
              const diff = d - seasonStart;
              return Math.floor(diff / (7 * 24 * 60 * 60 * 1000));
            };

            // Group into 3-week buckets
            const buckets = {};
            allSess.forEach(s => {
              const wk = getWeekNum(s.date);
              const bucket = Math.floor(wk / 3); // 3-week bucket
              if (!buckets[bucket]) buckets[bucket] = { training: [], match: [], weekStart: wk };
              buckets[bucket][s.type].push(s);
            });

            const sortedBuckets = Object.entries(buckets)
              .sort((a, b) => parseInt(a[0]) - parseInt(b[0]))
              .map(([bucketIdx, data]) => ({
                bucketIdx: parseInt(bucketIdx),
                ...data
              }));

            if (!sortedBuckets.length) return '<div style="font-size:13px;color:var(--text3);">No data yet.</div>';

            // Calculate term boundaries for shading
            const term2Range = getTermRange(2);
            const term3Range = getTermRange(3);

            const term1End   = new Date(term1Range.end);
            const term2Start = new Date(term2Range.start);
            const term2End   = new Date(term2Range.end);
            const term3Start = new Date(term3Range.start);

            const getTerm = (dateStr) => {
              const d = new Date(dateStr);
              if (d <= term1End) return 1;
              if (d >= term2Start && d <= term2End) return 2;
              return 3;
            };

            // SVG dimensions
            const W = 580, H = 220, PAD_L = 36, PAD_R = 16, PAD_T = 20, PAD_B = 48;
            const chartW = W - PAD_L - PAD_R;
            const chartH = H - PAD_T - PAD_B;
            const n = sortedBuckets.length;
            const valY = v => PAD_T + chartH - ((parseFloat(v) - 1) / 4) * chartH;
            const bucketX = i => PAD_L + (n === 1 ? chartW / 2 : (i / (n - 1)) * chartW);

            let svg = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;overflow:visible;" xmlns="http://www.w3.org/2000/svg">`;

            // Background term shading
            // Determine x position for each bucket by its first session date
            const firstDate = (b) => {
              const sessions = [...b.training, ...b.match];
              return sessions.length ? sessions[0].date : null;
            };

            // Shade term bands based on bucket positions
            let lastTerm = null;
            let termStartX = PAD_L;
            sortedBuckets.forEach((b, i) => {
              const fd = firstDate(b);
              const term = fd ? getTerm(fd) : null;
              if (term && term !== lastTerm) {
                if (lastTerm !== null) {
                  // End of previous term band
                }
                lastTerm = term;
                termStartX = bucketX(i);
              }
            });

            // Draw term labels at top
            const termColors = { 1: '#e8f5ec', 2: '#faf0dc', 3: '#e8edf5' };
            const termTextColors = { 1: '#0f3d1a', 2: '#8a6000', 3: '#1a2a4a' };
            let curTerm = null, termXStart = PAD_L;
            sortedBuckets.forEach((b, i) => {
              const fd = firstDate(b);
              const term = fd ? getTerm(fd) : curTerm;
              if (term !== curTerm) {
                if (curTerm !== null) {
                  const endX = bucketX(i);
                  svg += `<rect x="${termXStart}" y="${PAD_T}" width="${endX - termXStart}" height="${chartH}" fill="${termColors[curTerm]}" opacity="0.4"/>`;
                  const midX = (termXStart + endX) / 2;
                  svg += `<text x="${midX}" y="${H - 6}" text-anchor="middle" font-size="11" font-weight="600" fill="${termTextColors[curTerm]}">Term ${curTerm}</text>`;
                }
                curTerm = term;
                termXStart = bucketX(i);
              }
            });
            // Last term band
            if (curTerm !== null) {
              const endX = bucketX(n - 1) + (n > 1 ? 0 : chartW / 2);
              svg += `<rect x="${termXStart}" y="${PAD_T}" width="${Math.min(endX + 20, W - PAD_R) - termXStart}" height="${chartH}" fill="${termColors[curTerm]}" opacity="0.4"/>`;
              const midX = (termXStart + Math.min(endX + 20, W - PAD_R)) / 2;
              svg += `<text x="${midX}" y="${H - 6}" text-anchor="middle" font-size="11" font-weight="600" fill="${termTextColors[curTerm]}">Term ${curTerm}</text>`;
            }

            // Grid lines and Y labels
            [1,2,3,4,5].forEach(v => {
              const y = valY(v);
              svg += `<line x1="${PAD_L}" y1="${y}" x2="${W - PAD_R}" y2="${y}" stroke="var(--border)" stroke-width="${v===1||v===5?1.5:1}" stroke-dasharray="${v===1||v===5?'none':'3,3'}"/>`;
              svg += `<text x="${PAD_L - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--text3)">${v}</text>`;
            });

            // 3-week block labels on X axis (Block 1, Block 2...)
            sortedBuckets.forEach((b, i) => {
              const blockNum = b.bucketIdx + 1;
              svg += `<text x="${bucketX(i)}" y="${H - 20}" text-anchor="middle" font-size="9" fill="var(--text3)">Wk${b.weekStart+1}-${b.weekStart+3}</text>`;
            });

            // Plot each metric
            METRICS.forEach(metric => {
              const points = sortedBuckets.map((b, i) => {
                const sessions = b[metric.type];
                const vals = sessions
                  .map(s => parseFloat(s.entry?.[metric.key]))
                  .filter(v => !isNaN(v) && v > 0);
                const avg = vals.length ? vals.reduce((a,v)=>a+v,0)/vals.length : null;
                return avg !== null ? { x: bucketX(i), y: valY(avg), v: avg } : null;
              });

              const valid = points.filter(Boolean);
              if (!valid.length) return;

              const dash = metric.type === 'match' ? 'stroke-dasharray="5,3"' : '';

              // Connecting lines
              for (let i = 0; i < valid.length - 1; i++) {
                svg += `<line x1="${valid[i].x}" y1="${valid[i].y}" x2="${valid[i+1].x}" y2="${valid[i+1].y}" stroke="${metric.colour}" stroke-width="2" stroke-linecap="round" ${dash}/>`;
              }

              // Dots
              valid.forEach((pt, i) => {
                const isLast = i === valid.length - 1;
                svg += `<circle cx="${pt.x}" cy="${pt.y}" r="${isLast ? 5 : 3.5}" fill="${metric.colour}" stroke="white" stroke-width="1.5"/>`;
                // Only show value label on last point to avoid clutter
                if (isLast) {
                  svg += `<text x="${pt.x + 8}" y="${pt.y + 4}" text-anchor="start" font-size="10" font-weight="700" fill="${metric.colour}">${pt.v.toFixed(1)}</text>`;
                }
              });
            });

            svg += `</svg>`;

            // Legend — training solid, match dashed
            const legend = METRICS.map(m =>
              `<span style="display:flex;align-items:center;gap:5px;font-size:12px;color:var(--text2);">
                <svg width="18" height="10" style="flex-shrink:0;"><line x1="0" y1="5" x2="18" y2="5" stroke="${m.colour}" stroke-width="2.5" ${m.type==='match'?'stroke-dasharray="4,2"':''}/><circle cx="9" cy="5" r="3" fill="${m.colour}"/></svg>${m.label}
              </span>`
            ).join('');

            return svg + `<div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:10px;">${legend}</div>`;
          })()}
        </div>`}

        ${/* TRAINING: side-by-side across reviews */trainSessions.length ? `
        <div class="idp-section">
          <div class="idp-section-title">Training performance</div>
          ${[
            { label: 'Attitude',      val: trainAttAvg,  trend: trainAttTrend,  grp: grpAttAvg },
            { label: 'Communication', val: trainCommAvg, trend: trainCommTrend, grp: grpCommAvg },
            { label: 'Performance',   val: trainPerfAvg, trend: trainPerfTrend, grp: grpPerfAvg }
          ].map(item => `
            <div class="idp-bar-row">
              <div class="idp-bar-labels"><span>${item.label}${trendBadge(item.trend)}</span><span>${item.val ? item.val + '/5' : 'N/A'}</span></div>
              ${item.val ? `<div class="idp-bar-track"><div class="idp-bar-fill" style="width:${Math.round((parseFloat(item.val)/5)*100)}%;background:${idpBarColour(item.val)};"></div></div>` : ''}
              ${groupCompareBadge(item.val, item.grp)}
            </div>
          `).join('')}
          ${trainSessions.length > 0 ? (() => {
            const byBlock = trainSessions.reduce((acc, t) => {
              const k = t.block || '';
              if (!acc[k]) acc[k] = 0;
              acc[k]++;
              return acc;
            }, {});
            const blockNames = {'1':'B1: Build & Progress','2':'B2: Create & Exploit','3':'B3: Final Third','4':'B4: Press & Regain','5':'B5: Defend & Transition','6':'B6: Game Control'};
            const cycleCount = trainSessions.filter(t => t.cycle).length;
            const c1 = trainSessions.filter(t => ['recognition','execution','application'].includes(t.cycle)).length;
            const c2 = trainSessions.filter(t => ['execution+','application2','integration'].includes(t.cycle)).length;
            const blockRows = Object.entries(byBlock)
              .filter(([k]) => k)
              .map(([k, n]) => `<span style="font-size:11px;padding:2px 7px;background:#e8f5ec;color:#0f3d1a;border-radius:4px;font-weight:600;margin-right:4px;margin-bottom:3px;display:inline-block;">${blockNames[k]||'Block '+k} &times;${n}</span>`)
              .join('');
            const cycleRow = (c1||c2) ? `<div style="font-size:12px;color:var(--text2);margin-top:4px;">Cycle 1: ${c1} sessions &nbsp;|&nbsp; Cycle 2: ${c2} sessions</div>` : '';
            return blockRows ? `<div style="margin-top:10px;">${blockRows}${cycleRow}</div>` : '';
          })() : ''}
        </div>` : ''}

        ${/* MATCH: side-by-side across reviews */matchSessions.length ? `
        <div class="idp-section">
          <div class="idp-section-title">Match performance</div>
          ${[
            { label: 'Mindset',  val: matchMindsetAvg,  trend: matchMindsetTrend,  grp: grpMindsetAvg },
            { label: 'Physical', val: matchPhysicalAvg, trend: matchPhysicalTrend, grp: grpPhysicalAvg },
            { label: 'Impact',   val: matchImpactAvg,   trend: matchImpactTrend,   grp: grpImpactAvg }
          ].map(item => `
            <div class="idp-bar-row">
              <div class="idp-bar-labels"><span>${item.label}${trendBadge(item.trend)}</span><span>${item.val ? item.val + '/5' : 'N/A'}</span></div>
              ${item.val ? `<div class="idp-bar-track"><div class="idp-bar-fill" style="width:${Math.round((parseFloat(item.val)/5)*100)}%;background:${idpBarColour(item.val)};"></div></div>` : ''}
              ${groupCompareBadge(item.val, item.grp)}
            </div>
          `).join('')}
        </div>` : ''}

        ${/* HALF-TERM REVIEWS: one row per category showing all periods side by side */monthlyReports.length ? `
        <div class="idp-section">
          <div class="idp-section-title">Half-term reviews</div>

          ${/* Period headers */`
          <div class="idp-review-comparison">
            <div class="idp-review-attr-col"></div>
            ${monthlyReports.map(r => {
              const htLabel = r.month?.startsWith('ht_') && halfTerms[r.month]?.label
                ? halfTerms[r.month].label : r.month || 'Review';
              return `<div class="idp-review-period-col">
                <div class="idp-review-period-label">${htLabel}</div>
                <div class="idp-review-coach">Coach: ${r.coach || 'Unknown'}</div>
              </div>`;
            }).join('')}
          </div>`}

          ${/* One row per category */['technical','tactical','behaviours','physical'].map(cat => {
            const hasAnyData = monthlyReports.some(r => r[cat]?.rating || r[cat]?.comments);
            if (!hasAnyData) return '';
            return `<div class="idp-review-cat-section">
              <div class="idp-review-cat-title">${DNA_LABELS[cat]}</div>
              <div class="idp-review-comparison">
                <div class="idp-review-attr-col">
                  <div class="idp-review-attr-name">Rating</div>
                </div>
                ${monthlyReports.map(r => {
                  const rating = r[cat]?.rating;
                  const pct = rating ? Math.round((parseFloat(rating)/5)*100) : 0;
                  return `<div class="idp-review-period-col">
                    ${rating ? `
                    <div style="display:flex;align-items:center;gap:6px;">
                      <div class="idp-bar-track" style="flex:1;height:8px;">
                        <div class="idp-bar-fill" style="width:${pct}%;background:${idpBarColour(rating)};"></div>
                      </div>
                      <span style="font-size:12px;font-weight:700;color:var(--text);flex-shrink:0;">${parseFloat(rating).toFixed(1)}</span>
                    </div>` : '<span style="font-size:12px;color:var(--text3);">N/A</span>'}
                  </div>`;
                }).join('')}
              </div>
              ${monthlyReports.some(r => r[cat]?.comments) ? `
              <div style="margin-top:8px;">
                ${monthlyReports.map(r => {
                  const comment = r[cat]?.comments;
                  if (!comment) return '';
                  const htLabel = r.month?.startsWith('ht_') && halfTerms[r.month]?.label
                    ? halfTerms[r.month].label : r.month || 'Review';
                  return `<div class="idp-comments-block" style="margin-bottom:6px;">
                    <span style="font-size:11px;font-weight:700;color:var(--green);text-transform:uppercase;letter-spacing:0.06em;">${htLabel}</span><br>
                    ${comment}
                  </div>`;
                }).join('')}
              </div>` : ''}
            </div>`;
          }).join('')}

          ${/* Non-Negotiables row */monthlyReports.some(r => r.nonNegotiables?.rating || r.nonNegotiables?.comments) ? `
          <div class="idp-review-cat-section" style="background:var(--green-light);border-radius:var(--r-sm);padding:12px;margin-top:8px;">
            <div class="idp-review-cat-title" style="color:var(--green-dark);">BRTFC Non-Negotiables</div>
            <div style="font-size:12px;color:var(--green-dark);margin-bottom:8px;opacity:0.7;">Relentless effort. Communicate early, specific, and constantly. Play forward — be brave with the ball.</div>
            <div class="idp-review-comparison">
              <div class="idp-review-attr-col"><div class="idp-review-attr-name">Rating</div></div>
              ${monthlyReports.map(r => {
                const rating = r.nonNegotiables?.rating;
                const pct = rating ? Math.round((parseFloat(rating)/5)*100) : 0;
                return `<div class="idp-review-period-col">
                  ${rating ? `
                  <div style="display:flex;align-items:center;gap:6px;">
                    <div class="idp-bar-track" style="flex:1;height:8px;">
                      <div class="idp-bar-fill" style="width:${pct}%;background:${idpBarColour(rating)};"></div>
                    </div>
                    <span style="font-size:12px;font-weight:700;color:var(--text);flex-shrink:0;">${parseFloat(rating).toFixed(1)}</span>
                  </div>` : '<span style="font-size:12px;color:var(--text3);">N/A</span>'}
                </div>`;
              }).join('')}
            </div>
            ${monthlyReports.some(r => r.nonNegotiables?.comments) ? `
            <div style="margin-top:8px;">
              ${monthlyReports.map(r => {
                if (!r.nonNegotiables?.comments) return '';
                const htLabel = r.month?.startsWith('ht_') && halfTerms[r.month]?.label
                  ? halfTerms[r.month].label : r.month || 'Review';
                return `<div class="idp-comments-block" style="margin-bottom:6px;">
                  <span style="font-size:11px;font-weight:700;color:var(--green);text-transform:uppercase;letter-spacing:0.06em;">${htLabel}</span><br>
                  ${r.nonNegotiables.comments}
                </div>`;
              }).join('')}
            </div>` : ''}
          </div>` : ''}

        </div>` : ''}

        <div class="idp-section">
          <div class="idp-section-title">Development goals</div>
          ${goals.length ? `
            <div class="idp-goals-list">
              ${goals.slice(0, 2).map(([id, g]) => `
                <div class="idp-goal-item">
                  <div class="idp-goal-checkbox ${g.achieved ? 'done' : ''}"
                    onclick="toggleGoal('${id}','${p.id}');setTimeout(renderIDP,300);"
                    title="${g.achieved ? 'Mark incomplete' : 'Mark achieved'}"></div>
                  <div class="idp-goal-text">
                    <div style="${g.achieved ? 'text-decoration:line-through;color:var(--text3);' : ''}">${g.text}</div>
                    <div class="idp-goal-set-by">Set by ${g.setBy} &bull; ${g.achieved ? '✓ Achieved' : 'In progress'}</div>
                  </div>
                </div>
              `).join('')}
            </div>
          ` : '<div style="font-size:14px;color:var(--text3);">No goals set for this term.</div>'}
        </div>

      </div>

      ${opts.print ? '' : `      <div class="idp-actions">
        <button class="btn-secondary" onclick="toggleIDPCoachView()">${coachView ? 'Hide' : 'Show'} season chart (coach view)</button>
      </div>`}

      ${(() => {
        const season = currentSeason();
        const fKey = `${pid}_${season.replace('/','_')}`;
        const fd = allFitness[fKey];
        if (!fd) return '';

        const isU18 = p.group === 'U18';
        // Benchmarks from the curriculum preseason testing protocols
        const benchmarks = {
          sprint10: isU18 ? 1.75 : 1.85,   // under this value = met
          sprint30: isU18 ? 4.10 : 4.30,   // under this value = met
          yoyo:     isU18 ? 17   : 15,     // at or above this level = met
          cmj:      isU18 ? 38   : 30      // at or above this value = met
        };

        const tests = [
          { key: 'sprint10', label: '10m sprint', base: fd.test?.sprint10, ret: fd.retest?.sprint10, unit: 's', lower: true },
          { key: 'sprint30', label: '30m sprint', base: fd.test?.sprint30, ret: fd.retest?.sprint30, unit: 's', lower: true },
          { key: 'yoyo',     label: 'Yo-Yo Level 1', base: fd.test?.yoyo, ret: fd.retest?.yoyo, unit: '', lower: false },
          { key: 'cmj',      label: 'CMJ', base: fd.test?.cmj, ret: fd.retest?.cmj, unit: 'cm', lower: false }
        ].filter(t => t.base);
        if (!tests.length) return '';

        return `<div class="idp-section">
          <div class="idp-section-title">Fitness data — ${season}</div>
          <div style="font-size:12px;color:var(--text3);margin-bottom:10px;">Benchmarks shown are ${isU18 ? 'U18' : 'U14/U15/U16'} preseason targets from the curriculum.</div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin-top:6px;">
            ${tests.map(t => {
              const diff = t.ret ? (parseFloat(t.ret) - parseFloat(t.base)) : null;
              const improved = diff !== null ? (t.lower ? diff < 0 : diff > 0) : null;
              const bm = benchmarks[t.key];
              const currentVal = parseFloat(t.ret || t.base);
              const metBenchmark = t.lower ? currentVal < bm : currentVal >= bm;
              const bmLabel = t.lower ? `Target: under ${bm}${t.unit}` : `Target: ${bm}${t.unit}${t.key==='cmj'?'+':'+ '}`;
              return `<div style="padding:10px 12px;background:var(--bg2);border-radius:6px;border-top:3px solid ${metBenchmark ? '#2A8C3F' : '#C0272D'};">
                <div style="font-size:11px;color:var(--text3);margin-bottom:3px;">${t.label}</div>
                <div style="font-size:16px;font-weight:700;color:var(--text);">${t.base}${t.unit}</div>
                ${t.ret ? `<div style="font-size:12px;color:${improved ? '#2A8C3F' : '#C0272D'};margin-top:2px;">Retest: ${t.ret}${t.unit} (${diff > 0 ? '+' : ''}${diff?.toFixed(2)}${t.unit})</div>` : '<div style="font-size:11px;color:var(--text3);margin-top:2px;">No retest yet</div>'}
                <div style="font-size:11px;font-weight:600;margin-top:5px;color:${metBenchmark ? '#2A8C3F' : '#C0272D'};">${metBenchmark ? '&#10003; Target met' : '&#10007; Below target'} &bull; ${bmLabel}</div>
              </div>`;
            }).join('')}
          </div>
        </div>`;
      })()}
      <div class="idp-footer">
        <span>Bognor Regis Town FC Academy &bull; ${termLabel} ${year}</span>
        <span>Confidential</span>
      </div>
    </div>
    ${opts.print ? '' : `    <div class="form-card idp-note-editor" style="margin-top:14px;">
      <div class="form-section-title">Coach note for ${p.fname}</div>
      <div style="font-size:12px;color:var(--text2);margin-bottom:8px;">Shows under Strengths and focus areas on the IDP. It stays until you change it.</div>
      <textarea id="idp-note-input" rows="4" style="width:100%;" placeholder="Add context for the player and parents, for example why a focus area matters and one thing to work on.">${sfEsc(p.idpNote || '')}</textarea>
      <div class="btn-row" style="margin-top:8px;">
        <button class="btn-primary" onclick="saveIDPNote('${pid}')">Save note</button>
      </div>
    </div>`}
  `;
};

function idpBarColour(v) {
  const n = parseFloat(v);
  if (n > 3.5)  return 'linear-gradient(90deg,#8a6a00,#B8922A)';
  if (n >= 2.5) return 'linear-gradient(90deg,#1a5c28,#2A8C3F)';
  return 'linear-gradient(90deg,#e07000,#f09030)';
}

function blockBadge(block, cycle) {
  if (!block) return '';
  const blockNames = {
    '1':'Block 1: Build & Progress','2':'Block 2: Create & Exploit',
    '3':'Block 3: Final Third','4':'Block 4: Press & Regain',
    '5':'Block 5: Defend & Transition','6':'Block 6: Game Control'
  };
  const cycleLabels = {
    'recognition':'Wk1 Recognition','execution':'Wk2 Execution',
    'application':'Wk3 Application','execution+':'C2 Wk1 Exec+',
    'application2':'C2 Wk2 Application','integration':'C2 Wk3 Integration'
  };
  const bName = blockNames[block] || `Block ${block}`;
  const cName = cycle ? (cycleLabels[cycle] || cycle) : '';
  return `<span style="display:inline-block;font-size:11px;padding:2px 7px;border-radius:4px;background:#e8f5ec;color:#0f3d1a;font-weight:600;margin-right:6px;">${bName}</span>${cName ? `<span style="display:inline-block;font-size:11px;padding:2px 7px;border-radius:4px;background:#faf0dc;color:#8a6000;font-weight:500;">${cName}</span>` : ''}`;
}

function idpBar(label, val) {
  if (!val) return '';
  const pct = Math.round((parseFloat(val) / 5) * 100);
  return `<div class="idp-bar-row">
    <div class="idp-bar-labels"><span>${label}</span><span>${val}/5</span></div>
    <div class="idp-bar-track"><div class="idp-bar-fill" style="width:${pct}%;background:${idpBarColour(val)};"></div></div>
  </div>`;
}


// ── ADMIN ─────────────────────────────────────────────────────────
window.switchAdminTab = function(tab, btn) {
  document.querySelectorAll('.admin-panel').forEach(el => {
    el.classList.remove('active');
    el.classList.add('hidden');
  });
  const el = document.getElementById('admin-' + tab);
  if (el) { el.classList.remove('hidden'); el.classList.add('active'); }
  document.querySelectorAll('.admin-tab').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  if (tab === 'players')   renderAdminPlayers();
  if (tab === 'terms')     renderTermFields();
  if (tab === 'halfterms') renderHalfTermFields();
  if (tab === 'bulkidp')    { document.getElementById('bulk-idp-list').innerHTML = ''; setStatus('bulk-status','',''); }
  if (tab === 'data')       { document.getElementById('dm-entries-list').innerHTML = ''; document.getElementById('dm-type').value = ''; document.getElementById('dm-status').textContent = ''; }
  if (tab === 'pins')       { renderPINSheet(); }
};

window.addCoach = async function() {
  const name      = document.getElementById('ac-name').value.trim();
  const email     = document.getElementById('ac-email').value.trim().toLowerCase();
  const role      = document.getElementById('ac-role').value.trim();
  const role_type = document.getElementById('ac-role-type').value;
  const phase     = document.getElementById('ac-phase').value;
  const ageGroup  = document.getElementById('ac-agegroup').value;
  const admin     = document.getElementById('ac-admin').value === 'true';
  if (!name || !email) { setStatus('coach-status', 'Name and email are required.', false); return; }
  if (!email.includes('@')) { setStatus('coach-status', 'Please enter a valid email address.', false); return; }
  const exists = Object.values(allCoaches).find(c => c.email && c.email.toLowerCase() === email);
  if (exists) { setStatus('coach-status', 'A coach with that email already exists.', false); return; }
  await push(ref(db, 'coaches'), { name, email, role, role_type, phase, ageGroup, admin });
  ['ac-name','ac-email','ac-role'].forEach(id => document.getElementById(id) && (document.getElementById(id).value = ''));
  setStatus('coach-status', `Coach ${name} added. Remember to create their Firebase Auth account with ${email}.`, true);
};

function renderCoachesList() {
  const el = document.getElementById('coaches-list');
  if (!el) return;
  const coaches = Object.entries(allCoaches);
  if (!coaches.length) { el.innerHTML = '<div class="empty-state">No coaches added yet.</div>'; return; }
  el.innerHTML = coaches.map(([id, c]) => `
    <div class="data-row coach-row">
      <div class="data-row-info">
        <div class="data-row-name">${c.name}</div>
        <div class="data-row-sub">
          ${coachLevel(c) === 'manager' ? '<span class="role-badge role-manager">Manager</span>' : c.admin ? '<span class="role-badge role-admin">Admin</span>' : '<span class="role-badge role-lead">Phase Lead</span>'}
          ${c.role || ''}
          ${c.role_type === 'manager' && c.ageGroup ? '&bull; ' + c.ageGroup : c.phase ? '&bull; Phase ' + (c.phase === '1' ? '1 (U14/U15)' : c.phase === '2' ? '2 (U16/U18)' : 'All') : ''}
        </div>
        <div class="data-row-sub" style="margin-top:2px;">
          ${c.email
            ? `<span style="font-size:12px;color:var(--green-dark);">&#10003; ${c.email}</span>`
            : `<span style="font-size:12px;color:var(--red);">&#9888; No email set — coach cannot log in</span>`}
        </div>
      </div>
      <div class="coach-actions">
        <button class="btn-secondary" onclick="toggleCoachAccess('${id}')">Access</button>
        <button class="btn-secondary" onclick="editCoachEmail('${id}','${c.email || ''}','${c.name}')">Edit email</button>
        <button class="btn-danger" onclick="removeCoach('${id}','${c.name}')">Remove</button>
      </div>
    </div>
    <div class="form-card hidden" id="access_${id}">
      <div class="form-row">
        <div class="form-group"><label>Job title</label><input type="text" id="acc_role_${id}" value="${sfEsc(c.role || '').replace(/"/g, '&quot;')}"></div>
        <div class="form-group"><label>Access</label>
          <select id="acc_level_${id}" onchange="document.getElementById('acc_grp_row_${id}').classList.toggle('hidden', this.value !== 'manager')">
            ${[['admin', 'Admin: everything'], ['phase_lead', 'Phase lead: every age group'], ['manager', 'Manager: one age group']].map(([v, t]) =>
              `<option value="${v}"${v === coachLevel(c) ? ' selected' : ''}>${t}</option>`).join('')}
          </select>
        </div>
        <div class="form-group${coachLevel(c) === 'manager' ? '' : ' hidden'}" id="acc_grp_row_${id}"><label>Age group</label>
          <select id="acc_grp_${id}">${PHASE_GROUPS.both.map(g => `<option${g === c.ageGroup ? ' selected' : ''}>${g}</option>`).join('')}</select>
        </div>
      </div>
      <div class="btn-row"><button class="btn-primary" onclick="saveCoachAccess('${id}')">Save access</button></div>
    </div>
  `).join('');
}

function coachLevel(c) { return c.admin === true ? 'admin' : c.role_type === 'manager' ? 'manager' : 'phase_lead'; }
window.toggleCoachAccess = id => document.getElementById(`access_${id}`).classList.toggle('hidden');

window.saveCoachAccess = async function(id) {
  if (!isAdmin()) return;
  const c = allCoaches[id];
  const level = document.getElementById(`acc_level_${id}`).value;
  if (id === currentCoach.id && level !== 'admin') { toast('You cannot remove your own admin access.'); return; }
  const changes = {
    role: document.getElementById(`acc_role_${id}`).value.trim(),
    admin: level === 'admin',
    role_type: level === 'manager' ? 'manager' : 'phase_lead'
  };
  if (level === 'manager') changes.ageGroup = document.getElementById(`acc_grp_${id}`).value;
  await update(ref(db, `coaches/${id}`), changes);
  toast(`Access saved for ${c.name}. They need to refresh the app.`);
};

window.removeCoach = async function(id, name) {
  if (!confirm(`Remove ${name}?`)) return;
  await remove(ref(db, `coaches/${id}`));
};

window.editCoachEmail = function(id, currentEmail, name) {
  const newEmail = prompt(`Update email for ${name}:`, currentEmail);
  if (newEmail === null) return; // cancelled
  const email = newEmail.trim().toLowerCase();
  if (!email || !email.includes('@')) { alert('Please enter a valid email address.'); return; }
  update(ref(db, `coaches/${id}`), { email })
    .then(() => toast(`Email updated for ${name}. Make sure their Firebase Auth account uses ${email}.`))
    .catch(err => toast('Error: ' + err.message));
};

window.addPlayerManual = async function() {
  const fname  = document.getElementById('ap-fname').value.trim();
  const lname  = document.getElementById('ap-lname').value.trim();
  const dob    = document.getElementById('ap-dob').value;
  const group  = document.getElementById('ap-group').value;
  const pos    = document.getElementById('ap-pos').value;
  const email  = document.getElementById('ap-email').value.trim();
  const pemail = document.getElementById('ap-pemail').value.trim();
  if (!fname || !lname) { setStatus('player-status', 'First and last name required.', false); return; }
  const playerPin = generatePlayerPIN();
  await push(ref(db, 'players'), { fname, lname, dob, group, pos, email, pemail, playerPin });
  ['ap-fname','ap-lname','ap-dob','ap-email','ap-pemail'].forEach(id => document.getElementById(id).value = '');
  setStatus('player-status', `${fname} ${lname} added. PIN: ${playerPin}`, true);
};

function renderAdminPlayers() {
  const el = document.getElementById('admin-players-list');
  if (!el) return;
  const sorted = Object.entries(allPlayers).sort((a, b) => a[1].lname.localeCompare(b[1].lname));
  if (!sorted.length) { el.innerHTML = '<div class="empty-state">No players yet.</div>'; return; }
  el.innerHTML = sorted.map(([id, p]) => `
    <div class="data-row">
      <div class="data-row-info">
        <div class="data-row-name">${p.fname} ${p.lname}</div>
        <div class="data-row-sub">${p.group} &bull; ${p.pos} &bull; DOB: ${p.dob || 'N/A'}</div>
        <div style="margin-top:4px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span style="font-size:12px;font-weight:600;background:var(--bg2);border:1px solid var(--border2);padding:2px 10px;border-radius:var(--r-full);font-family:monospace;letter-spacing:0.1em;">PIN: ${p.playerPin || 'None'}</span>
          <button onclick="regeneratePIN('${id}','${p.fname}')" style="font-size:11px;color:var(--green);background:none;border:none;cursor:pointer;font-weight:600;padding:0;">Regenerate</button>
          ${p.email||p.pemail ? `<button onclick="sendWelcomeEmail('${id}')" style="font-size:11px;color:var(--blue);background:none;border:none;cursor:pointer;font-weight:600;padding:0;">✉ Send welcome</button>` : ''}
        </div>
      </div>
      <div style="display:flex;gap:6px;">
        <button class="btn-secondary" style="font-size:13px;padding:6px 14px;" onclick="openEditPlayer('${id}')">Edit</button>
        <button class="btn-danger" onclick="removePlayer('${id}','${p.fname} ${p.lname}')">Remove</button>
      </div>
    </div>
  `).join('');
}

window.regeneratePIN = async function(pid, fname) {
  const newPin = generatePlayerPIN();
  await update(ref(db, `players/${pid}`), { playerPin: newPin });
  toast(`New PIN for ${fname}: ${newPin}`);
};

window.sendWelcomeEmail = function(pid) {
  const p = allPlayers[pid];
  if (!p) return;
  const to = [p.email, p.pemail].filter(Boolean).join(',');
  if (!to) { toast('No email address on file.'); return; }
  const portalUrl = window.location.origin + window.location.pathname.replace('index.html','') + 'player.html';
  const subject = encodeURIComponent(`BRTFC Academy Player Portal — Welcome ${p.fname}`);
  const body = encodeURIComponent(
`Hi ${p.fname} and family,

You have been added to the Bognor Regis Town FC Academy player portal. You can now view your Individual Development Plan, track your progress, and set your own goals.

Your login details:
Portal: ${portalUrl}
Date of birth: ${p.dob || 'Your date of birth'}
PIN: ${p.playerPin || 'Contact your coach for your PIN'}

To sign in, go to the portal link above, enter your date of birth and your PIN.

Keep your PIN private. If you lose it, ask your coach to reset it.

BRTFC Academy Coaching Team`
  );
  window.location.href = `mailto:${to}?subject=${subject}&body=${body}`;
};

window.openEditPlayer = function(pid) {
  const p = allPlayers[pid];
  if (!p) return;
  document.getElementById('edit-player-id').value  = pid;
  document.getElementById('edit-fname').value       = p.fname || '';
  document.getElementById('edit-lname').value       = p.lname || '';
  document.getElementById('edit-dob').value         = p.dob   || '';
  document.getElementById('edit-group').value       = p.group || 'U16';
  document.getElementById('edit-pos').value         = p.pos   || 'CM';
  document.getElementById('edit-pos2').value        = p.pos2  || '';
  document.getElementById('edit-email').value       = p.email  || '';
  document.getElementById('edit-pemail').value      = p.pemail || '';
  document.getElementById('edit-player-status').textContent = '';
  document.getElementById('modal-edit-player').classList.remove('hidden');
};

window.savePlayerEdit = async function() {
  const pid    = document.getElementById('edit-player-id').value;
  const fname  = document.getElementById('edit-fname').value.trim();
  const lname  = document.getElementById('edit-lname').value.trim();
  const dob    = document.getElementById('edit-dob').value;
  const group  = document.getElementById('edit-group').value;
  const pos    = document.getElementById('edit-pos').value;
  const pos2   = document.getElementById('edit-pos2').value;
  const email  = document.getElementById('edit-email').value.trim();
  const pemail = document.getElementById('edit-pemail').value.trim();

  if (!fname || !lname) {
    document.getElementById('edit-player-status').textContent = 'First and last name are required.';
    document.getElementById('edit-player-status').className = 'status-msg status-err';
    return;
  }

  await update(ref(db, `players/${pid}`), { fname, lname, dob, group, pos, pos2, email, pemail });
  document.getElementById('edit-player-status').textContent = 'Saved.';
  document.getElementById('edit-player-status').className = 'status-msg status-ok';
  setTimeout(() => closeModal('modal-edit-player'), 800);
};

window.removePlayer = async function(id, name) {
  if (!confirm(`Remove ${name} and all their data?`)) return;
  await remove(ref(db, `players/${id}`));
};

window.saveImportConfig = function() {
  const sid = document.getElementById('import-sheet-id').value.trim();
  const key = document.getElementById('import-api-key').value.trim();
  localStorage.setItem('brtfc_sheet_id', sid);
  localStorage.setItem('brtfc_api_key', key);
  setStatus('import-status', 'Config saved.', true);
};

window.importFromSheets = async function() {
  const sheetId = document.getElementById('import-sheet-id').value.trim() || localStorage.getItem('brtfc_sheet_id');
  const apiKey  = document.getElementById('import-api-key').value.trim()  || localStorage.getItem('brtfc_api_key');
  if (!sheetId || !apiKey) { setStatus('import-status', 'Enter Sheet ID and API key.', false); return; }

  setStatus('import-status', 'Importing...', true);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/Sheet1!A2:G500?key=${apiKey}`;

  try {
    const res  = await fetch(url);
    const data = await res.json();
    if (data.error) { setStatus('import-status', `Error: ${data.error.message}`, false); return; }

    const rows = data.values || [];
    let added = 0, skipped = 0;

    for (const row of rows) {
      const fname  = (row[0] || '').trim();
      const lname  = (row[1] || '').trim();
      const dob    = (row[2] || '').trim();
      const group  = (row[3] || '').trim();
      const pos    = (row[4] || '').trim();
      const email  = (row[5] || '').trim();
      const pemail = (row[6] || '').trim();
      if (!fname || !lname) { skipped++; continue; }
      const exists = Object.values(allPlayers).find(p =>
        p.fname.toLowerCase() === fname.toLowerCase() && p.lname.toLowerCase() === lname.toLowerCase()
      );
      if (exists) { skipped++; continue; }
      const validGroups = ['U14','U15','U16','U18'];
      const pos2 = (row[7] || '').trim();
      await push(ref(db, 'players'), {
        fname, lname, dob,
        group:    validGroups.includes(group) ? group : 'U16',
        pos:      POSITIONS.includes(pos) ? pos : 'CM',
        pos2:     POSITIONS.includes(pos2) ? pos2 : '',
        email, pemail,
        playerPin: generatePlayerPIN()
      });
      added++;
    }
    setStatus('import-status', `${added} player${added !== 1 ? 's' : ''} imported, ${skipped} skipped.`, true);
  } catch(err) {
    setStatus('import-status', `Error: ${err.message}`, false);
  }
};

window.importFromCSV = async function() {
  const fileInput = document.getElementById('import-csv-file');
  if (!fileInput || !fileInput.files.length) {
    setStatus('import-csv-status', 'Please select a CSV file first.', false);
    return;
  }
  const file = fileInput.files[0];
  const text = await file.text();
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) { setStatus('import-csv-status', 'File is empty.', false); return; }

  // Parse header
  const headers = lines[0].split(',').map(h => h.trim().toLowerCase().replace(/['"]/g,''));
  const getCol  = (name) => headers.indexOf(name);

  const iFirst  = getCol('firstname');
  const iLast   = getCol('lastname');
  const iDob    = getCol('dob');
  const iGroup  = getCol('agegroup');
  const iPos    = getCol('position');
  const iPos2   = getCol('position2');
  const iEmail  = getCol('playeremail');
  const iPEmail = getCol('parentemail');

  if (iFirst === -1 || iLast === -1) {
    setStatus('import-csv-status', 'Could not find FirstName/LastName columns. Check the CSV header row.', false);
    return;
  }

  // Parse rows — handle quoted fields with commas
  function parseCSVLine(line) {
    const result = [];
    let cur = '', inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { inQ = !inQ; }
      else if (ch === ',' && !inQ) { result.push(cur.trim()); cur = ''; }
      else { cur += ch; }
    }
    result.push(cur.trim());
    return result;
  }

  const validGroups = ['U14','U15','U16','U18'];
  let added = 0, skipped = 0, errors = [];

  setStatus('import-csv-status', 'Importing...', true);

  for (let i = 1; i < lines.length; i++) {
    const row = parseCSVLine(lines[i]);
    const fname  = iFirst  >= 0 ? (row[iFirst]  || '').replace(/['"]/g,'').trim() : '';
    const lname  = iLast   >= 0 ? (row[iLast]   || '').replace(/['"]/g,'').trim() : '';
    const dob    = iDob    >= 0 ? (row[iDob]    || '').replace(/['"]/g,'').trim() : '';
    const group  = iGroup  >= 0 ? (row[iGroup]  || '').replace(/['"]/g,'').trim() : '';
    const pos    = iPos    >= 0 ? (row[iPos]    || '').replace(/['"]/g,'').trim() : '';
    const pos2   = iPos2   >= 0 ? (row[iPos2]   || '').replace(/['"]/g,'').trim() : '';
    const email  = iEmail  >= 0 ? (row[iEmail]  || '').replace(/['"]/g,'').trim() : '';
    const pemail = iPEmail >= 0 ? (row[iPEmail] || '').replace(/['"]/g,'').trim() : '';

    if (!fname || !lname) { skipped++; continue; }

    const exists = Object.values(allPlayers).find(p =>
      p.fname.toLowerCase() === fname.toLowerCase() &&
      p.lname.toLowerCase() === lname.toLowerCase()
    );
    if (exists) { skipped++; continue; }

    try {
      await push(ref(db, 'players'), {
        fname, lname, dob,
        group:    validGroups.includes(group) ? group : 'U14',
        pos:      POSITIONS.includes(pos) ? pos : 'CM',
        pos2:     POSITIONS.includes(pos2) ? pos2 : '',
        email, pemail,
        playerPin: generatePlayerPIN()
      });
      added++;
    } catch(err) {
      errors.push(`${fname} ${lname}: ${err.message}`);
    }
  }

  let msg = `${added} player${added !== 1 ? 's' : ''} imported`;
  if (skipped) msg += `, ${skipped} skipped (already exist or blank)`;
  if (errors.length) msg += `. Errors: ${errors.join(', ')}`;
  setStatus('import-csv-status', msg, errors.length === 0);
};

function renderHalfTermFields() {
  const el = document.getElementById('halfterm-fields');
  if (!el) return;
  const entries = Object.entries(halfTerms).sort((a,b) => a[1].start.localeCompare(b[1].start));
  if (!entries.length) {
    el.innerHTML = '<div style="font-size:13px;color:var(--text3);margin-bottom:10px;">No half-term windows defined yet. Click Add window.</div>';
    return;
  }
  el.innerHTML = entries.map(([key, ht]) => `
    <div class="term-row" style="align-items:flex-end;">
      <div class="form-group" style="min-width:160px;">
        <label style="font-size:11px;">Label</label>
        <input type="text" id="ht_${key}_label" value="${ht.label || ''}" placeholder="e.g. Half Term 1">
      </div>
      <div class="form-group">
        <label style="font-size:11px;">Start</label>
        <input type="date" id="ht_${key}_start" value="${ht.start || ''}">
      </div>
      <div class="form-group">
        <label style="font-size:11px;">End</label>
        <input type="date" id="ht_${key}_end" value="${ht.end || ''}">
      </div>
      <button class="btn-danger" onclick="deleteHalfTerm('${key}')" style="margin-bottom:2px;">✕</button>
    </div>
  `).join('');
}

window.addHalfTermRow = async function() {
  const key = 'ht_' + Date.now();
  await set(ref(db, `halfTerms/${key}`), { label: '', start: '', end: '' });
};

window.saveHalfTerms = async function() {
  const entries = Object.keys(halfTerms);
  for (const key of entries) {
    const label = document.getElementById(`ht_${key}_label`)?.value.trim() || '';
    const start = document.getElementById(`ht_${key}_start`)?.value || '';
    const end   = document.getElementById(`ht_${key}_end`)?.value   || '';
    await set(ref(db, `halfTerms/${key}`), { label, start, end });
  }
  setStatus('halfterms-status', 'Half-term windows saved.', true);
};

window.deleteHalfTerm = async function(key) {
  if (!confirm('Delete this half-term window?')) return;
  await remove(ref(db, `halfTerms/${key}`));
};

function renderTermFields() {
  const el = document.getElementById('term-fields');
  if (!el) return;
  el.innerHTML = [1,2,3].map(n => {
    const t = termDates[n] || {};
    const labels = { 1: 'Term 1 (Aug-Oct)', 2: 'Term 2 (Nov-Jan)', 3: 'Term 3 (Feb-Apr)' };
    return `<div class="term-row">
      <label>${labels[n]}</label>
      <div class="form-group"><label style="font-size:11px;">Start</label><input type="date" id="term_${n}_start" value="${t.start || ''}"></div>
      <div class="form-group"><label style="font-size:11px;">End</label><input type="date" id="term_${n}_end" value="${t.end || ''}"></div>
    </div>`;
  }).join('');
}

window.saveTermDates = async function() {
  const data = {};
  [1,2,3].forEach(n => {
    data[n] = {
      start: document.getElementById(`term_${n}_start`)?.value || '',
      end:   document.getElementById(`term_${n}_end`)?.value   || ''
    };
  });
  await set(ref(db, 'termDates'), data);
  setStatus('terms-status', 'Term dates saved.', true);
};

// ── ATTENDANCE ───────────────────────────────────────────────────
const attendanceState = {}; // pid -> 'present'|'injured'|'absent'|'notselected'

window.setAttendance = function(pid, status, prefix) {
  const current = attendanceState[pid] || 'present';
  // Toggle off if already set
  const newStatus = current === status ? 'present' : status;
  attendanceState[pid] = newStatus;

  const rowId    = prefix === 'tr' ? `row_${pid}`        : `mr_row_${pid}`;
  const injBtnId = prefix === 'tr' ? `att_injured_${pid}` : `mr_att_injured_${pid}`;
  const absBtnId = prefix === 'tr' ? `att_absent_${pid}`  : `mr_att_absent_${pid}`;
  const nsBtnId  = prefix === 'tr' ? `att_ns_${pid}`      : `mr_att_ns_${pid}`;
  const ratingsId = prefix === 'tr' ? `ratings_${pid}`    : `mr_ratings_${pid}`;

  const row     = document.getElementById(rowId);
  const injBtn  = document.getElementById(injBtnId);
  const absBtn  = document.getElementById(absBtnId);
  const nsBtn   = document.getElementById(nsBtnId);
  const ratings = document.getElementById(ratingsId);

  // Reset all button states
  if (injBtn) injBtn.classList.remove('att-active-injured');
  if (absBtn) absBtn.classList.remove('att-active-absent');
  if (nsBtn)  nsBtn.classList.remove('att-active-ns');
  if (row)    row.classList.remove('att-row-injured','att-row-absent','att-row-ns');
  if (ratings) ratings.style.opacity = '1';
  if (ratings) ratings.style.pointerEvents = 'auto';

  if (newStatus === 'injured') {
    if (injBtn) injBtn.classList.add('att-active-injured');
    if (row)    row.classList.add('att-row-injured');
    if (ratings) { ratings.style.opacity = '0.3'; ratings.style.pointerEvents = 'none'; }
  } else if (newStatus === 'absent') {
    if (absBtn) absBtn.classList.add('att-active-absent');
    if (row)    row.classList.add('att-row-absent');
    if (ratings) { ratings.style.opacity = '0.3'; ratings.style.pointerEvents = 'none'; }
  } else if (newStatus === 'notselected') {
    if (nsBtn)  nsBtn.classList.add('att-active-ns');
    if (row)    row.classList.add('att-row-ns');
    if (ratings) { ratings.style.opacity = '0.3'; ratings.style.pointerEvents = 'none'; }
  }
};

function resetAttendance() {
  Object.keys(attendanceState).forEach(k => delete attendanceState[k]);
}

function attendanceStatus() { return attendanceState; }
function getAttendanceForPlayer(pid) {
  return attendanceState[pid] || 'present';
}

// ── WEEKLY RATINGS ───────────────────────────────────────────────
// Attendance is taken per training session. Ratings are entered once a week per player
// and written onto each session that player attended that week, so every existing report
// that reads session ratings keeps working. Each rating carries a "weekly" key (the Monday
// of that week) so the IDP counts it as one data point, not two.
const WK_METRICS = [
  { key: 'attitude',      id: 'att',  label: 'Attitude',      hint: 'Effort levels and intensity across the week' },
  { key: 'communication', id: 'comm', label: 'Communication', hint: 'Early, specific feedback and talk with teammates' },
  { key: 'performance',   id: 'perf', label: 'Performance',   hint: 'Overall performance and contribution in sessions' }
];
const ATT_LABELS = {
  present:     ['Present',      '#2A8C3F'],
  injured:     ['Injured',      '#B8922A'],
  absent:      ['Absent',       '#C0272D'],
  notselected: ['Not selected', '#888888']
};
let wkSessions = [];

function initWeeklyView() {
  const sel = document.getElementById('wk-group');
  const groups = coachPhaseGroups();
  const keep = sel.value;
  sel.innerHTML = '<option value="">Select group...</option>' + groups.map(g => `<option>${g}</option>`).join('');
  if (keep && groups.includes(keep)) sel.value = keep;
  const d = document.getElementById('wk-date');
  if (!d.value) d.value = weekStartOf(isoDate(new Date()));
  window.loadWeekly();
}

window.shiftWeek = function(n) {
  const d = document.getElementById('wk-date');
  d.value = addDaysISO(weekStartOf(d.value || isoDate(new Date())), 7 * n);
  window.loadWeekly();
};

window.loadWeekly = function() {
  const group  = document.getElementById('wk-group').value;
  const dateEl = document.getElementById('wk-date');
  const info   = document.getElementById('wk-info');
  const box    = document.getElementById('wk-players');
  const actions = document.getElementById('wk-actions');
  wkSessions = [];
  if (!dateEl.value) dateEl.value = weekStartOf(isoDate(new Date()));
  const weekStart = weekStartOf(dateEl.value);
  dateEl.value = weekStart;
  const weekEnd = addDaysISO(weekStart, 6);
  info.innerHTML = `<div style="font-size:13px;color:var(--text2);margin-top:6px;">Week of ${fmtDay(weekStart)} to ${fmtDay(weekEnd)}</div>`;
  actions.style.display = 'none';

  if (!group) { box.innerHTML = '<div class="empty-state">Select an age group.</div>'; return; }

  wkSessions = Object.entries(allTraining)
    .filter(([k, t]) => t.group === group && t.date && t.date >= weekStart && t.date <= weekEnd)
    .map(([k, t]) => ({ key: k, ...t }))
    .sort((a, b) => a.date.localeCompare(b.date));

  if (!wkSessions.length) {
    box.innerHTML = '<div class="empty-state">No training attendance saved for this week. Save it in the Training tab first.</div>';
    return;
  }

  const players = Object.entries(allPlayers).filter(([id, p]) => p.group === group)
    .sort((a, b) => a[1].lname.localeCompare(b[1].lname));
  if (!players.length) { box.innerHTML = '<div class="empty-state">No players in this group.</div>'; return; }

  const bs = wkSessions.find(s => s.block && BLOCK_INFO[s.block]);
  const banner = bs
    ? `<div class="block-info-panel" style="display:block;margin-bottom:12px;">
         <div style="font-weight:700;margin-bottom:4px;">${BLOCK_INFO[bs.block].title}</div>
         <div>Focus: ${BLOCK_INFO[bs.block].focus}</div>
         <div>Key behaviours: ${BLOCK_INFO[bs.block].behaviours}</div>
       </div>`
    : '';

  const prefill = (pid, key) => {
    const vals = [];
    let weeklyVal = null;
    wkSessions.forEach(s => {
      const e = s.entries?.[pid];
      if (!e) return;
      const v = parseInt(e[key]);
      if (!isNaN(v) && v > 0) {
        vals.push(v);
        if (e.weekly === weekStart && weeklyVal === null) weeklyVal = v;
      }
    });
    if (weeklyVal !== null) return weeklyVal;
    if (vals.length) return Math.min(5, Math.max(1, Math.round(vals.reduce((a, b) => a + b, 0) / vals.length)));
    return 0;
  };

  box.innerHTML = banner + players.map(([pid, p]) => {
    const pills = wkSessions.map(s => {
      const e = s.entries?.[pid];
      const st = e ? (e.attendance || 'present') : null;
      const [label, colour] = st ? ATT_LABELS[st] || [st, '#888'] : ['No record', '#888'];
      return `<span style="padding:2px 9px;border-radius:99px;border:1px solid ${colour};color:${colour};white-space:nowrap;">${fmtDay(s.date)}: ${label}</span>`;
    }).join('');
    const ratable = wkSessions.some(s => {
      const e = s.entries?.[pid];
      return e && (!e.attendance || e.attendance === 'present');
    });
    const ratings = ratable
      ? `<div class="rating-group">${WK_METRICS.map(m => {
          const v = prefill(pid, m.key);
          return `<div class="rating-item">
            <div class="rating-label">${m.label}</div>
            <div class="rating-hint">${m.hint}</div>
            <div class="stars" id="wk_${m.id}_${pid}" data-val="${v}">${buildStars(`wk_${m.id}_${pid}`, v)}</div>
          </div>`;
        }).join('')}</div>`
      : '<div style="font-size:12px;color:var(--text3);">Not present at a session this week, so no rating. If this is wrong, fix it in the Edit tab.</div>';
    return `<div class="report-player-row">
      <div class="report-player-header">
        <div class="player-avatar" style="width:34px;height:34px;font-size:12px;">${initials(p)}</div>
        <div class="report-player-name">${p.fname} ${p.lname}</div>
        <span class="badge badge-pos">${p.pos}</span>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 8px;font-size:12px;">${pills}</div>
      ${ratings}
    </div>`;
  }).join('');
  actions.style.display = 'flex';
};

window.saveWeeklyRatings = async function() {
  const group = document.getElementById('wk-group').value;
  const weekStart = weekStartOf(document.getElementById('wk-date').value);
  if (!group || !wkSessions.length) { toast('Nothing to save.'); return; }

  const updates = {};
  let rated = 0, left = 0;
  Object.entries(allPlayers).filter(([id, p]) => p.group === group).forEach(([pid]) => {
    const vals = {};
    for (const m of WK_METRICS) {
      const el = document.getElementById(`wk_${m.id}_${pid}`);
      if (!el) return;            // player was not present all week
      vals[m.key] = starVal(el.id) || null;   // null clears a score, so "not rated" is never stored
    }
    const any = Object.values(vals).some(Boolean);
    const had = wkSessions.some(s => WK_METRICS.some(m => s.entries?.[pid]?.[m.key]));
    if (!any && !had) { left++; return; }
    let wrote = false;
    wkSessions.forEach(s => {
      const e = s.entries?.[pid];
      if (!e || (e.attendance && e.attendance !== 'present')) return;
      const base = `training/${s.key}/entries/${pid}`;
      WK_METRICS.forEach(m => { updates[`${base}/${m.key}`] = vals[m.key]; });
      updates[`${base}/weekly`] = any ? weekStart : null;
      wrote = true;
    });
    if (wrote && any) rated++;
    if (!Object.values(vals).every(Boolean)) left++;
  });

  if (!Object.keys(updates).length) { toast('Nothing rated yet.'); return; }
  await update(ref(db), updates);
  toast(`Weekly ratings saved for ${rated} player${rated !== 1 ? 's' : ''}.${left ? ` ${left} still to finish.` : ''}`);
};

// ── EDIT SESSIONS ────────────────────────────────────────────────
// Fix attendance on a saved training session or match without re-entering it.
const ES_STATUSES = [
  { v: 'present',     label: 'Present' },
  { v: 'injured',     label: 'Injured' },
  { v: 'absent',      label: 'Absent' },
  { v: 'notselected', label: 'Not selected' }
];
let esState = { coll: '', key: '', statuses: {}, original: {} };

function initEditSessionsView() {
  const sel = document.getElementById('es-group');
  const groups = coachPhaseGroups();
  const keep = sel.value;
  sel.innerHTML = '<option value="">Select group...</option>' + groups.map(g => `<option>${g}</option>`).join('');
  if (keep && groups.includes(keep)) sel.value = keep;
  window.loadEditSessionList();
}

window.loadEditSessionList = function() {
  const type  = document.getElementById('es-type').value;
  const group = document.getElementById('es-group').value;
  const sel   = document.getElementById('es-session');
  const coll  = type === 'match' ? allMatches : allTraining;
  const keep  = sel.value;
  const items = group
    ? Object.entries(coll).filter(([k, s]) => s.group === group && s.date)
        .sort((a, b) => b[1].date.localeCompare(a[1].date))
    : [];
  sel.innerHTML = '<option value="">Select session...</option>' + items.map(([k, s]) =>
    `<option value="${k}">${fmtDay(s.date)} ${s.date.slice(0, 4)}${type === 'match' && s.opposition ? ' v ' + s.opposition : ''}</option>`
  ).join('');
  if (keep && coll[keep]) sel.value = keep;
  window.loadEditSession();
};

window.loadEditSession = function() {
  const type  = document.getElementById('es-type').value;
  const group = document.getElementById('es-group').value;
  const key   = document.getElementById('es-session').value;
  const box   = document.getElementById('es-players');
  const actions = document.getElementById('es-actions');
  const coll  = type === 'match' ? allMatches : allTraining;
  actions.style.display = 'none';
  esState = { coll: type === 'match' ? 'matches' : 'training', key, statuses: {}, original: {} };

  if (!group) { box.innerHTML = '<div class="empty-state">Select an age group.</div>'; return; }
  if (!key || !coll[key]) { box.innerHTML = '<div class="empty-state">Select a saved session.</div>'; return; }

  const s = coll[key];
  const players = Object.entries(allPlayers).filter(([id, p]) => p.group === group)
    .sort((a, b) => a[1].lname.localeCompare(b[1].lname));

  box.innerHTML = '<div style="font-size:12px;color:var(--text2);margin-bottom:8px;">Changing a player to injured, absent or not selected removes their scores for this session.</div>' +
    players.map(([pid, p]) => {
      const e = s.entries?.[pid];
      const st = e ? (e.attendance || 'present') : 'none';
      esState.statuses[pid] = st;
      esState.original[pid] = st;
      const hasScores = e && ['attitude', 'communication', 'performance', 'mindset', 'physical', 'impact'].some(k => e[k]);
      return `<div class="report-player-row" id="es_row_${pid}">
        <div class="report-player-header">
          <div class="player-avatar" style="width:34px;height:34px;font-size:12px;">${initials(p)}</div>
          <div class="report-player-name">${p.fname} ${p.lname}</div>
          <span class="badge badge-pos">${p.pos}</span>
          ${st === 'none' ? '<span style="font-size:11px;color:var(--text3);">No record</span>' : (hasScores ? '<span style="font-size:11px;color:var(--text3);">Has scores</span>' : '')}
        </div>
        <div class="es-btns">
          ${ES_STATUSES.map(o => `<button class="es-btn es-${o.v}${st === o.v ? ' es-on' : ''}" id="es_${pid}_${o.v}" onclick="setEditStatus('${pid}','${o.v}')">${o.label}</button>`).join('')}
        </div>
      </div>`;
    }).join('');
  actions.style.display = 'flex';
};

window.setEditStatus = function(pid, status) {
  esState.statuses[pid] = status;
  ES_STATUSES.forEach(o => {
    document.getElementById(`es_${pid}_${o.v}`)?.classList.toggle('es-on', o.v === status);
  });
};

window.saveEditedSession = async function() {
  if (!esState.key) { toast('Select a session first.'); return; }
  const changes = Object.keys(esState.statuses)
    .filter(pid => esState.statuses[pid] !== esState.original[pid] && esState.statuses[pid] !== 'none');
  if (!changes.length) { toast('No changes to save.'); return; }
  await Promise.all(changes.map(pid => {
    const st = esState.statuses[pid];
    const entry = esState.coll === 'matches' && st !== 'present'
      ? { attendance: st, position: 'N/A' }
      : { attendance: st };
    return set(ref(db, `${esState.coll}/${esState.key}/entries/${pid}`), entry);
  }));
  toast(`Updated ${changes.length} player${changes.length !== 1 ? 's' : ''}.`);
  setTimeout(() => window.loadEditSession(), 700);
};

// ── STRENGTHS AND FOCUS (shared logic) ───────────────────────────
// Picks a player's top and bottom metrics automatically from season to date scores.
// A metric needs at least four rated entries. Weekly ratings count once per week.
const SF_METRICS = [
  { key: 'attitude',      label: 'Attitude',      src: 't' },
  { key: 'communication', label: 'Communication', src: 't' },
  { key: 'performance',   label: 'Performance',   src: 't' },
  { key: 'mindset',       label: 'Mindset',       src: 'm' },
  { key: 'physical',      label: 'Physical',      src: 'm' },
  { key: 'impact',        label: 'Impact',        src: 'm' }
];
function sfEsc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function sfPresent(e) { return e && (!e.attendance || e.attendance === 'present'); }
function sfMean(a) { return a.reduce((x, y) => x + y, 0) / a.length; }
function sfPoints(sessions, pid, key) {
  const seen = {}, pts = [];
  sessions.slice().sort((a, b) => a.date.localeCompare(b.date)).forEach(s => {
    const e = s.entries && s.entries[pid];
    if (!sfPresent(e)) return;
    const v = parseFloat(e[key]);
    if (isNaN(v) || v <= 0) return;
    if (e.weekly) { if (seen[e.weekly]) return; seen[e.weekly] = true; }
    pts.push(v);
  });
  return pts;
}
function sfTrend(pts) {
  if (pts.length < 4) return null;
  const n = Math.max(1, Math.floor(pts.length / 3));
  const diff = sfMean(pts.slice(-n)) - sfMean(pts.slice(0, n));
  return Math.abs(diff) < 0.25 ? { dir: 'stable', diff } : { dir: diff > 0 ? 'up' : 'down', diff };
}
function buildStrengthsFocus(pid) {
  const p = allPlayers[pid];
  if (!p) return null;
  const tr = Object.values(allTraining).filter(t => t.date && t.entries);
  const mt = Object.values(allMatches).filter(m => m.date && m.entries);
  const rows = [];
  SF_METRICS.forEach(m => {
    const src = m.src === 't' ? tr : mt;
    const pts = sfPoints(src, pid, m.key);
    if (pts.length < 4) return;
    const gv = [];
    src.filter(s => s.group === p.group).forEach(s => {
      Object.values(s.entries).forEach(e => {
        if (!sfPresent(e)) return;
        const v = parseFloat(e[m.key]);
        if (!isNaN(v) && v > 0) gv.push(v);
      });
    });
    const avg = sfMean(pts);
    const grp = gv.length ? sfMean(gv) : null;
    rows.push({ key: m.key, label: m.label, avg, grp, gap: grp === null ? null : avg - grp, trend: sfTrend(pts) });
  });
  const k = rows.length >= 4 ? 2 : (rows.length >= 2 ? 1 : 0);
  const sorted = rows.slice().sort((a, b) => b.avg - a.avg);
  return {
    rows, k,
    strengths: k ? sorted.slice(0, k) : [],
    focus:     k ? sorted.slice(-k).reverse() : []
  };
}
function sfDetail(r) {
  let t = '';
  if (r.gap !== null) {
    t = Math.abs(r.gap) < 0.15
      ? 'In line with the group average'
      : `${Math.abs(r.gap).toFixed(1)} ${r.gap > 0 ? 'above' : 'below'} the group average`;
  }
  if (r.trend) {
    const col = { up: '#2A8C3F', down: '#C0272D', stable: '#888888' }[r.trend.dir];
    const arrow = { up: '&#8593;', down: '&#8595;', stable: '&#8594;' }[r.trend.dir];
    const lbl = r.trend.dir === 'stable' ? 'Stable' : (r.trend.dir === 'up' ? '+' : '') + r.trend.diff.toFixed(1);
    t += `${t ? ' &middot; ' : ''}<span style="font-weight:700;color:${col};">${arrow} ${lbl}</span>`;
  }
  return t;
}
function sfColumn(title, colour, items) {
  return `<div style="flex:1;min-width:220px;border-top:3px solid ${colour};background:var(--bg2,#f5f5f2);border-radius:8px;padding:12px 14px;">
    <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:${colour};margin-bottom:8px;">${title}</div>
    ${items.map(r => `<div style="margin-bottom:10px;">
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;">
        <span style="font-weight:700;font-size:14px;">${r.label}</span>
        <span style="font-weight:700;font-size:14px;color:${colour};">${r.avg.toFixed(1)}/5</span>
      </div>
      <div style="font-size:12px;color:var(--text2,#555);">${sfDetail(r)}</div>
    </div>`).join('')}
  </div>`;
}
function strengthsFocusHTML(pid) {
  const res = buildStrengthsFocus(pid);
  const p = allPlayers[pid] || {};
  let html = '<div class="idp-section"><div class="idp-section-title">Strengths and focus areas</div>';
  if (!res || res.k === 0) {
    html += '<div style="font-size:13px;color:var(--text3,#888);">Not enough data yet. This view appears once there are at least four rated entries in two or more areas.</div>';
  } else {
    html += `<div style="font-size:12px;color:var(--text3,#888);margin-bottom:10px;">Season to date, from your training and match scores, compared with the group average.</div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;">
        ${sfColumn('Strengths', '#2A8C3F', res.strengths)}
        ${sfColumn('Focus areas', '#e07000', res.focus)}
      </div>`;
  }
  if (p.idpNote) {
    const when = p.idpNoteUpdated
      ? new Date(p.idpNoteUpdated).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
      : '';
    html += `<div style="margin-top:12px;padding:12px 14px;border-left:4px solid #B8922A;background:var(--bg2,#f5f5f2);border-radius:6px;">
      <div style="font-size:11px;font-weight:700;color:#B8922A;text-transform:uppercase;letter-spacing:.06em;margin-bottom:4px;">Coach note${when ? ' &bull; updated ' + when : ''}${p.idpNoteBy ? ' &bull; ' + sfEsc(p.idpNoteBy) : ''}</div>
      <div style="font-size:13px;line-height:1.5;white-space:pre-wrap;">${sfEsc(p.idpNote)}</div>
    </div>`;
  }
  return html + '</div>';
}

// ── IDP COACH NOTE + COACH VIEW ──────────────────────────────────
let idpCoachView = false;
window.toggleIDPCoachView = function() {
  idpCoachView = !idpCoachView;
  renderIDP();
};

window.saveIDPNote = async function(pid) {
  const text = (document.getElementById('idp-note-input')?.value || '').trim();
  if (text) {
    await update(ref(db, `players/${pid}`), {
      idpNote: text,
      idpNoteUpdated: new Date().toISOString(),
      idpNoteBy: currentCoach?.name || ''
    });
  } else {
    await update(ref(db, `players/${pid}`), { idpNote: null, idpNoteUpdated: null, idpNoteBy: null });
  }
  toast('Coach note saved.');
  setTimeout(renderIDP, 400);
};

// ── TEAM REVIEW ──────────────────────────────────────────────────

// ── ATTENDANCE AUDIT ─────────────────────────────────────────────
// A session counts as "recorded" if at least one player entry carries an attendance status.
// Sessions saved before attendance was stored properly have none, so every player counts as present.
window.auditAttendance = function() {
  const out = document.getElementById('tr-audit-output');
  if (!out) return;
  const fmt = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const block = (label, coll, g) => {
    const sess = Object.values(coll).filter(s => s.group === g && s.date && s.entries)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (!sess.length) return '';
    const recorded = sess.filter(s => Object.values(s.entries).some(e => e.attendance));
    const unrecorded = sess.filter(s => !Object.values(s.entries).some(e => e.attendance));
    const noAbs = recorded.filter(s => Object.values(s.entries).every(e => e.attendance === 'present'));
    return '<div style="font-size:13px;margin-top:6px;"><strong>' + label + ':</strong> ' + sess.length + ' saved, ' + recorded.length + ' with attendance recorded'
      + (noAbs.length ? ' (' + noAbs.length + ' with nobody missing)' : '') + '.'
      + (unrecorded.length ? '<div style="color:var(--red,#c0392b);margin-top:2px;">' + unrecorded.length + ' with no attendance recorded, so every player counts as present: '
        + unrecorded.map(s => fmt(s.date)).join(' &middot; ') + '</div>' : '')
      + '</div>';
  };
  out.innerHTML = coachPhaseGroups().map(g =>
    '<div class="form-card" style="margin-bottom:10px;"><strong>' + g + '</strong>'
    + block('Training', allTraining, g) + block('Matches', allMatches, g) + '</div>'
  ).join('') || '<div class="empty-state">No age groups to check.</div>';
};

// ── MISSING SESSIONS CHECK ───────────────────────────────────────
// Scheduled training days per group (JS getDay: Tue=2, Thu=4, Fri=5)
const TRAINING_DAYS = { U14:[2,5], U15:[2,5], U16:[2,4], U18:[2,4] };

window.checkMissingSessions = function() {
  const out = document.getElementById('tr-missing-output');
  if (!out) return;
  const fromInput = (document.getElementById('tr-missing-from') || {}).value || '';
  const fmt = (d) => d.toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short' });
  const iso = (d) => d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  const today = new Date(); today.setHours(0,0,0,0);
  const groups = coachPhaseGroups().filter(g => TRAINING_DAYS[g]);
  if (!groups.length) { out.innerHTML = '<div class="empty-state">No age groups to check.</div>'; return; }

  let html = '';
  groups.forEach(g => {
    const trainDates = new Set(Object.values(allTraining).filter(t => t.group === g && t.date).map(t => t.date));
    const matchDates = new Set(Object.values(allMatches).filter(m => m.group === g && m.date).map(m => m.date));
    const all = [...trainDates, ...matchDates].sort();
    if (!all.length && !fromInput) {
      html += '<div class="form-card" style="margin-bottom:10px;"><strong>' + g + '</strong><div style="font-size:13px;color:var(--text2);margin-top:4px;">No sessions saved yet, so there is no start date to check from. Set a "Check from" date.</div></div>';
      return;
    }
    const startStr = fromInput || all[0];
    const start = new Date(startStr + 'T00:00:00');
    let expected = 0, covered = 0;
    const missing = [];
    for (let d = new Date(start); d < today; d.setDate(d.getDate() + 1)) {
      if (!TRAINING_DAYS[g].includes(d.getDay())) continue;
      expected++;
      const k = iso(d);
      if (trainDates.has(k) || matchDates.has(k)) covered++; else missing.push(fmt(d));
    }
    const colour = missing.length ? 'var(--red, #c0392b)' : 'var(--green, #27ae60)';
    html += '<div class="form-card" style="margin-bottom:10px;">'
      + '<div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:6px;">'
      + '<strong>' + g + '</strong>'
      + '<span style="font-size:13px;color:' + colour + ';">' + (missing.length ? missing.length + ' missing' : 'Nothing missing') + '</span></div>'
      + '<div style="font-size:12px;color:var(--text2);margin:4px 0 6px;">Checked from ' + fmt(start) + '. ' + covered + ' of ' + expected + ' scheduled days have a training or match entry.</div>'
      + (missing.length ? '<div style="font-size:13px;line-height:1.6;">' + missing.join(' &middot; ') + '</div>' : '')
      + '</div>';
  });
  out.innerHTML = html;
};

window.renderTeamReview = function() {
  const group  = document.getElementById('tr-review-group').value;
  const output = document.getElementById('tr-review-output');
  if (!group) { output.innerHTML = '<div class="empty-state">Select an age group.</div>'; return; }

  // ── Gather data ───────────────────────────────────────────────
  const players = Object.entries(allPlayers).filter(([id, p]) => p.group === group);
  if (!players.length) { output.innerHTML = '<div class="empty-state">No players found in this group.</div>'; return; }
  const pids = players.map(([id]) => id);

  const trainSessions = Object.values(allTraining)
    .filter(t => t.group === group && t.entries)
    .sort((a, b) => a.date.localeCompare(b.date));

  const matchSessions = Object.values(allMatches)
    .filter(m => m.group === group && m.entries)
    .sort((a, b) => a.date.localeCompare(b.date));

  // ── Helper ────────────────────────────────────────────────────
  const avg = (vals) => {
    const v = vals.map(x => parseFloat(x)).filter(x => !isNaN(x) && x > 0);
    return v.length ? (v.reduce((a,b)=>a+b,0)/v.length) : null;
  };
  const pct = (n, d) => d ? Math.round((n/d)*100) : 0;
  const col = (v) => {
    if (!v) return 'var(--text3)';
    if (v >= 3.5) return '#B8922A';
    if (v >= 2.5) return '#2A8C3F';
    return '#C0272D';
  };
  const bar = (v, max=5) => {
    if (!v) return '';
    const w = Math.round((v/max)*100);
    const bg = v >= 3.5 ? 'linear-gradient(90deg,#8a6a00,#B8922A)' :
               v >= 2.5 ? 'linear-gradient(90deg,#1a5c28,#2A8C3F)' :
                          'linear-gradient(90deg,#e07000,#f09030)';
    return `<div style="height:6px;background:var(--bg3);border-radius:3px;margin-top:4px;">
      <div style="width:${w}%;height:100%;border-radius:3px;background:${bg};"></div></div>`;
  };
  const metricCard = (label, val) => `
    <div style="flex:1;min-width:120px;padding:12px 14px;background:var(--bg2);border-radius:8px;">
      <div style="font-size:11px;color:var(--text3);margin-bottom:4px;text-transform:uppercase;letter-spacing:.05em;">${label}</div>
      <div style="font-size:22px;font-weight:700;color:${col(val)};">${val ? val.toFixed(2) : 'N/A'}</div>
      ${val ? bar(val) : ''}
    </div>`;
  const dnaCard = (label, val) => `
    <div style="flex:1;min-width:110px;padding:12px 14px;background:var(--bg2);border-radius:8px;border-top:3px solid ${col(val)};">
      <div style="font-size:11px;color:var(--text3);margin-bottom:4px;">${label}</div>
      <div style="font-size:20px;font-weight:700;color:${col(val)};">${val ? val.toFixed(2) : 'N/A'}<span style="font-size:12px;color:var(--text3);">/5</span></div>
      ${val ? bar(val) : ''}
    </div>`;

  // ── Attendance ────────────────────────────────────────────────
  const totalSessions = trainSessions.length + matchSessions.length;
  const attTrain = trainSessions.filter(sessionHasAttendance);
  const attMatch = matchSessions.filter(sessionHasAttendance);
  let presentCount = 0, injuredCount = 0, absentCount = 0, nsCount = 0;
  pids.forEach(pid => {
    attTrain.forEach(t => {
      if (!t.entries[pid]) return;
      const att = t.entries[pid].attendance || 'present';
      if (att === 'present') presentCount++;
      else if (att === 'injured') injuredCount++;
      else if (att === 'absent') absentCount++;
      else if (att === 'notselected') nsCount++;
    });
    attMatch.forEach(m => {
      if (!m.entries[pid]) return;
      const att = m.entries[pid].attendance || 'present';
      if (att === 'present') presentCount++;
      else if (att === 'injured') injuredCount++;
      else if (att === 'absent') absentCount++;
      else if (att === 'notselected') nsCount++;
    });
  });
  const countableSlots = presentCount + injuredCount + absentCount;
  const attPct = pct(presentCount, countableSlots);

  // ── Player attendance table ───────────────────────────────────
  const playerAttRows = players.map(([pid, p]) => {
    let pp=0, ii=0, aa=0, nn=0;
    [...attTrain, ...attMatch].forEach(s => {
      if (!s.entries?.[pid]) return;
      const att = s.entries[pid].attendance || 'present';
      if (att==='present') pp++;
      else if (att==='injured') ii++;
      else if (att==='absent') aa++;
      else if (att==='notselected') nn++;
    });
    const countable = pp + ii + aa;
    const playerPct = pct(pp, countable);
    const flagColor = (countable >= ATT_MIN_FLAG && playerPct < 85) ? '#C0272D' : '#2A8C3F';
    return { pid, p, pp, ii, aa, nn, playerPct, flagColor, countable };
  }).sort((a,b) => a.playerPct - b.playerPct);

  // ── Group rating averages ─────────────────────────────────────
  const attitude = avg(trainSessions.flatMap(t =>
    pids.filter(pid => t.entries?.[pid] && (!t.entries[pid].attendance || t.entries[pid].attendance==='present'))
        .map(pid => t.entries[pid].attitude)));
  const communication = avg(trainSessions.flatMap(t =>
    pids.filter(pid => t.entries?.[pid] && (!t.entries[pid].attendance || t.entries[pid].attendance==='present'))
        .map(pid => t.entries[pid].communication)));
  const performance = avg(trainSessions.flatMap(t =>
    pids.filter(pid => t.entries?.[pid] && (!t.entries[pid].attendance || t.entries[pid].attendance==='present'))
        .map(pid => t.entries[pid].performance)));
  const mindset = avg(matchSessions.flatMap(m =>
    pids.filter(pid => m.entries?.[pid] && (!m.entries[pid].attendance || m.entries[pid].attendance==='present'))
        .map(pid => m.entries[pid].mindset)));
  const physical = avg(matchSessions.flatMap(m =>
    pids.filter(pid => m.entries?.[pid] && (!m.entries[pid].attendance || m.entries[pid].attendance==='present'))
        .map(pid => m.entries[pid].physical)));
  const impact = avg(matchSessions.flatMap(m =>
    pids.filter(pid => m.entries?.[pid] && (!m.entries[pid].attendance || m.entries[pid].attendance==='present'))
        .map(pid => m.entries[pid].impact)));

  // ── DNA compliance ────────────────────────────────────────────
  const dnaForward    = avg(matchSessions.map(m => m.dna?.forward));
  const dnaBallspeed  = avg(matchSessions.map(m => m.dna?.ballspeed));
  const dnaFinalthird = avg(matchSessions.map(m => m.dna?.finalthird));
  const dnaPress      = avg(matchSessions.map(m => m.dna?.press));
  const dnaRecovery   = avg(matchSessions.map(m => m.dna?.recovery));

  // Per-match DNA table
  const dnaMatchRows = matchSessions.map(m => {
    const dnaAvg = avg([m.dna?.forward, m.dna?.ballspeed, m.dna?.finalthird, m.dna?.press, m.dna?.recovery]);
    return { date: m.date, opp: m.opposition || 'Unknown', venue: m.venue || '', dna: m.dna, dnaAvg };
  });

  // ── Block coverage ────────────────────────────────────────────
  const blockNames = {
    '1':'Build and Progress','2':'Create and Exploit Space',
    '3':'Final Third Effectiveness','4':'Press and Regain',
    '5':'Defend and Transition','6':'Game Control and Compete'
  };
  const blockCoverage = {};
  [...trainSessions, ...matchSessions].forEach(s => {
    if (s.block) {
      if (!blockCoverage[s.block]) blockCoverage[s.block] = { sessions: 0, cycles: new Set() };
      blockCoverage[s.block].sessions++;
      if (s.cycle) blockCoverage[s.block].cycles.add(s.cycle);
    }
  });

  // ── Player rating table ───────────────────────────────────────
  const playerRatingRows = players.map(([pid, p]) => {
    const trSess = trainSessions.filter(t =>
      t.entries?.[pid] && (!t.entries[pid].attendance || t.entries[pid].attendance==='present'));
    const mtSess = matchSessions.filter(m =>
      m.entries?.[pid] && (!m.entries[pid].attendance || m.entries[pid].attendance==='present'));
    const att  = avg(trSess.map(t => t.entries[pid].attitude));
    const comm = avg(trSess.map(t => t.entries[pid].communication));
    const perf = avg(trSess.map(t => t.entries[pid].performance));
    const mind = avg(mtSess.map(m => m.entries[pid].mindset));
    const phys = avg(mtSess.map(m => m.entries[pid].physical));
    const imp  = avg(mtSess.map(m => m.entries[pid].impact));
    const overall = avg([att,comm,perf,mind,phys,imp].filter(Boolean));
    return { pid, p, att, comm, perf, mind, phys, imp, overall };
  }).sort((a,b) => (b.overall||0)-(a.overall||0));

  const today = new Date().toLocaleDateString('en-GB', { day:'numeric', month:'long', year:'numeric' });

  // ── RENDER ────────────────────────────────────────────────────
  output.innerHTML = `
  <div id="team-review-print" style="font-family:Arial,sans-serif;max-width:900px;">

    <!-- Header -->
    <div style="background:#0f3d1a;color:white;padding:24px 28px;border-radius:10px;margin-bottom:20px;">
      <div style="font-size:11px;color:#B8922A;font-weight:700;letter-spacing:.1em;text-transform:uppercase;margin-bottom:6px;">Bognor Regis Town FC Academy</div>
      <div style="font-size:28px;font-weight:700;margin-bottom:4px;">${group} — Team Review</div>
      <div style="font-size:14px;color:#aaaaaa;">Season to date &bull; Generated ${today} &bull; ${players.length} players &bull; ${trainSessions.length} training sessions &bull; ${matchSessions.length} matches</div>
    </div>

    <!-- Attendance summary -->
    <div style="margin-bottom:20px;">
      <div style="font-size:13px;font-weight:700;color:#0f3d1a;text-transform:uppercase;letter-spacing:.06em;margin-bottom:10px;">Attendance Summary</div>
      <div style="font-size:12px;color:var(--text3);margin-bottom:8px;">Counts ${attTrain.length} of ${trainSessions.length} training sessions and ${attMatch.length} of ${matchSessions.length} matches that have attendance recorded. Sessions saved without it are left out.</div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
        <div style="flex:1;min-width:110px;padding:14px;background:var(--bg2);border-radius:8px;border-top:3px solid ${(countableSlots < ATT_MIN_FLAG || attPct>=85)?'#2A8C3F':'#C0272D'};">
          <div style="font-size:11px;color:var(--text3);margin-bottom:4px;">Group attendance</div>
          <div style="font-size:24px;font-weight:700;color:${attPct>=85?'#2A8C3F':'#C0272D'};">${attPct}%</div>
        </div>
        <div style="flex:1;min-width:110px;padding:14px;background:var(--bg2);border-radius:8px;">
          <div style="font-size:11px;color:var(--text3);margin-bottom:4px;">Sessions delivered</div>
          <div style="font-size:24px;font-weight:700;color:var(--text);">${totalSessions}</div>
        </div>
        <div style="flex:1;min-width:110px;padding:14px;background:var(--bg2);border-radius:8px;">
          <div style="font-size:11px;color:var(--text3);margin-bottom:4px;">Injured absences</div>
          <div style="font-size:24px;font-weight:700;color:var(--text);">${injuredCount}</div>
        </div>
        <div style="flex:1;min-width:110px;padding:14px;background:var(--bg2);border-radius:8px;">
          <div style="font-size:11px;color:var(--text3);margin-bottom:4px;">Unexplained absences</div>
          <div style="font-size:24px;font-weight:700;color:${absentCount>0?'#C0272D':'var(--text)'};">${absentCount}</div>
        </div>
      </div>

      <!-- Player attendance table -->
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead>
          <tr style="background:#0f3d1a;color:white;">
            <th style="padding:8px 10px;text-align:left;font-weight:600;">Player</th>
            <th style="padding:8px 10px;text-align:center;">Present</th>
            <th style="padding:8px 10px;text-align:center;">Injured</th>
            <th style="padding:8px 10px;text-align:center;">Absent</th>
            <th style="padding:8px 10px;text-align:center;">Not Selected</th>
            <th style="padding:8px 10px;text-align:center;">Rate</th>
          </tr>
        </thead>
        <tbody>
          ${playerAttRows.map((r,i) => `
          <tr style="background:${i%2===0?'var(--bg2)':'var(--bg)'};border-bottom:1px solid var(--border);">
            <td style="padding:7px 10px;font-weight:500;">${r.p.fname} ${r.p.lname}</td>
            <td style="padding:7px 10px;text-align:center;">${r.pp}</td>
            <td style="padding:7px 10px;text-align:center;">${r.ii || '-'}</td>
            <td style="padding:7px 10px;text-align:center;color:${r.aa>0?'#C0272D':'inherit'};">${r.aa || '-'}</td>
            <td style="padding:7px 10px;text-align:center;color:var(--text3);">${r.nn || '-'}</td>
            <td style="padding:7px 10px;text-align:center;font-weight:700;color:${r.flagColor};">${r.countable ? r.playerPct + '%' : '-'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>

    <!-- Group rating averages -->
    <div style="margin-bottom:20px;">
      <div style="font-size:13px;font-weight:700;color:#0f3d1a;text-transform:uppercase;letter-spacing:.06em;margin-bottom:10px;">Group Rating Averages — Season to Date</div>
      <div style="margin-bottom:8px;font-size:12px;color:var(--text3);">Training metrics</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
        ${metricCard('Attitude', attitude)}
        ${metricCard('Communication', communication)}
        ${metricCard('Performance', performance)}
      </div>
      <div style="margin-bottom:8px;font-size:12px;color:var(--text3);">Match metrics</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
        ${metricCard('Mindset', mindset)}
        ${metricCard('Physical', physical)}
        ${metricCard('Impact', impact)}
      </div>
    </div>

    <!-- Player ratings table -->
    <div style="margin-bottom:20px;">
      <div style="font-size:13px;font-weight:700;color:#0f3d1a;text-transform:uppercase;letter-spacing:.06em;margin-bottom:10px;">Individual Player Ratings</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr style="background:#0f3d1a;color:white;">
            <th style="padding:8px 10px;text-align:left;">Player</th>
            <th style="padding:8px 10px;text-align:center;">Attitude</th>
            <th style="padding:8px 10px;text-align:center;">Comms</th>
            <th style="padding:8px 10px;text-align:center;">Perf</th>
            <th style="padding:8px 10px;text-align:center;">Mindset</th>
            <th style="padding:8px 10px;text-align:center;">Physical</th>
            <th style="padding:8px 10px;text-align:center;">Impact</th>
            <th style="padding:8px 10px;text-align:center;">Overall</th>
          </tr>
        </thead>
        <tbody>
          ${playerRatingRows.map((r,i) => `
          <tr style="background:${i%2===0?'var(--bg2)':'var(--bg)'};border-bottom:1px solid var(--border);">
            <td style="padding:7px 10px;font-weight:500;">${r.p.fname} ${r.p.lname}</td>
            ${[r.att,r.comm,r.perf,r.mind,r.phys,r.imp].map(v =>
              `<td style="padding:7px 10px;text-align:center;color:${col(v)};font-weight:600;">${v?v.toFixed(2):'-'}</td>`
            ).join('')}
            <td style="padding:7px 10px;text-align:center;font-weight:700;color:${col(r.overall)};">${r.overall?r.overall.toFixed(2):'-'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>

    <!-- DNA Compliance -->
    <div style="margin-bottom:20px;">
      <div style="font-size:13px;font-weight:700;color:#0f3d1a;text-transform:uppercase;letter-spacing:.06em;margin-bottom:10px;">DNA Compliance — Match Reports (${matchSessions.length} matches)</div>
      ${matchSessions.length ? `
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:16px;">
        ${dnaCard('Forward First', dnaForward)}
        ${dnaCard('Ball Speed', dnaBallspeed)}
        ${dnaCard('Final Third', dnaFinalthird)}
        ${dnaCard('Press &amp; Regain', dnaPress)}
        ${dnaCard('Recovery', dnaRecovery)}
      </div>
      <div style="font-size:13px;font-weight:600;color:#0f3d1a;margin-bottom:8px;">Per-match DNA record</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr style="background:#0f3d1a;color:white;">
            <th style="padding:7px 10px;text-align:left;">Date</th>
            <th style="padding:7px 10px;text-align:left;">Opposition</th>
            <th style="padding:7px 10px;text-align:center;">Forward</th>
            <th style="padding:7px 10px;text-align:center;">Ball Speed</th>
            <th style="padding:7px 10px;text-align:center;">Final Third</th>
            <th style="padding:7px 10px;text-align:center;">Press</th>
            <th style="padding:7px 10px;text-align:center;">Recovery</th>
            <th style="padding:7px 10px;text-align:center;">Avg</th>
          </tr>
        </thead>
        <tbody>
          ${dnaMatchRows.map((r,i) => `
          <tr style="background:${i%2===0?'var(--bg2)':'var(--bg)'};border-bottom:1px solid var(--border);">
            <td style="padding:6px 10px;">${r.date}</td>
            <td style="padding:6px 10px;font-weight:500;">${r.opp} ${r.venue?'('+r.venue+')':''}</td>
            ${['forward','ballspeed','finalthird','press','recovery'].map(k =>
              `<td style="padding:6px 10px;text-align:center;color:${col(r.dna?.[k])};font-weight:600;">${r.dna?.[k]||'-'}</td>`
            ).join('')}
            <td style="padding:6px 10px;text-align:center;font-weight:700;color:${col(r.dnaAvg)};">${r.dnaAvg?r.dnaAvg.toFixed(2):'-'}</td>
          </tr>`).join('')}
        </tbody>
      </table>` : '<div style="color:var(--text3);font-size:13px;">No match reports recorded yet.</div>'}
    </div>

    <!-- Block coverage -->
    <div style="margin-bottom:20px;">
      <div style="font-size:13px;font-weight:700;color:#0f3d1a;text-transform:uppercase;letter-spacing:.06em;margin-bottom:10px;">Block Coverage — Season to Date</div>
      ${Object.keys(blockCoverage).length ? `
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead>
          <tr style="background:#0f3d1a;color:white;">
            <th style="padding:8px 10px;text-align:left;">Block</th>
            <th style="padding:8px 10px;text-align:center;">Sessions</th>
            <th style="padding:8px 10px;text-align:left;">Cycles delivered</th>
          </tr>
        </thead>
        <tbody>
          ${[1,2,3,4,5,6].map((bn,i) => {
            const bc = blockCoverage[String(bn)];
            if (!bc) return `<tr style="background:${i%2===0?'var(--bg2)':'var(--bg)'};border-bottom:1px solid var(--border);">
              <td style="padding:7px 10px;color:var(--text3);">Block ${bn}: ${blockNames[bn]||''}</td>
              <td style="padding:7px 10px;text-align:center;color:var(--text3);">-</td>
              <td style="padding:7px 10px;color:var(--text3);">Not yet delivered</td></tr>`;
            const cycleLabels = { 'recognition':'C1 Wk1','execution':'C1 Wk2','application':'C1 Wk3','execution+':'C2 Wk1','application2':'C2 Wk2','integration':'C2 Wk3' };
            const cyclesStr = bc.cycles.size ? [...bc.cycles].map(cy => cycleLabels[cy]||cy).join(', ') : 'Cycle not recorded';
            return `<tr style="background:${i%2===0?'var(--bg2)':'var(--bg)'};border-bottom:1px solid var(--border);">
              <td style="padding:7px 10px;font-weight:500;">Block ${bn}: ${blockNames[bn]||''}</td>
              <td style="padding:7px 10px;text-align:center;font-weight:700;color:#0f3d1a;">${bc.sessions}</td>
              <td style="padding:7px 10px;color:var(--text2);">${cyclesStr}</td></tr>`;
          }).join('')}
        </tbody>
      </table>` : '<div style="color:var(--text3);font-size:13px;">No block data recorded yet. Make sure coaches select the block when entering training sessions.</div>'}
    </div>

  </div>`;
};

window.printTeamReview = function() {
  const content = document.getElementById('team-review-print');
  if (!content) return;
  const group = document.getElementById('tr-review-group').value;
  const win = window.open('', '_blank');
  win.document.write(`<!DOCTYPE html><html><head>
    <title>${group} Team Review</title>
    <style>
      body { font-family: Arial, sans-serif; margin: 20px; color: #111; background: white; }
      table { width: 100%; border-collapse: collapse; }
      th, td { padding: 7px 10px; border: 1px solid #e0e0e0; }
      th { background: #0f3d1a; color: white; }
      @media print { body { margin: 0; } }
    </style>
  </head><body>${content.innerHTML}</body></html>`);
  win.document.close();
  win.focus();
  setTimeout(() => { win.print(); }, 500);
};

// ── DATA CLEANUP ─────────────────────────────────────────────────
window.deleteDataBefore = async function() {
  const cutoff = document.getElementById('cleanup-date').value;
  if (!cutoff) { setStatus('cleanup-status', 'Please select a date.', false); return; }

  const confirmed = confirm(
    `This will permanently delete ALL training sessions, match reports, monthly reviews, and goals recorded before ${cutoff}.\n\nPlayers, coaches, and fitness data will NOT be affected.\n\nThis cannot be undone. Are you sure?`
  );
  if (!confirmed) return;

  // Double confirm
  const confirmed2 = confirm('Are you absolutely sure? This data cannot be recovered.');
  if (!confirmed2) return;

  setStatus('cleanup-status', 'Deleting...', true);

  const collections = [
    { path: 'training', dateField: 'date' },
    { path: 'matches',  dateField: 'date' },
    { path: 'monthly',  dateField: 'month' },
    { path: 'goals',    dateField: 'createdAt' },
  ];

  let totalDeleted = 0;
  let errors = [];

  for (const col of collections) {
    try {
      const snap = await get(ref(db, col.path));
      if (!snap.val()) continue;
      const entries = snap.val();
      for (const [key, val] of Object.entries(entries)) {
        // Get the date field — goals use createdAt (ISO string), others use date (YYYY-MM-DD)
        let dateStr = val[col.dateField] || '';
        // Normalise — take first 10 chars (YYYY-MM-DD) from any format
        dateStr = dateStr.slice(0, 10);
        if (dateStr && dateStr < cutoff) {
          await remove(ref(db, `${col.path}/${key}`));
          totalDeleted++;
        }
      }
    } catch(err) {
      errors.push(`${col.path}: ${err.message}`);
    }
  }

  const msg = errors.length
    ? `Deleted ${totalDeleted} records. Errors: ${errors.join(', ')}`
    : `Done. ${totalDeleted} record${totalDeleted !== 1 ? 's' : ''} deleted before ${cutoff}.`;
  setStatus('cleanup-status', msg, errors.length === 0);
};

// ── BLOCK/CYCLE CORRECTION ──────────────────────────────────────────
// One-time fix for sessions saved while the old date-formula auto-detection
// was drifting. Resets ALL training and match sessions to Block 1, ordering
// the Cycle 1 stage (recognition/execution/application) by date within each
// group so the sequence still reads correctly.
// ── FITNESS DATA ─────────────────────────────────────────────────
window.saveFitnessData = async function(pid) {
  const sprint10  = document.getElementById('fit-sprint10')?.value || '';
  const sprint30  = document.getElementById('fit-sprint30')?.value || '';
  const yoyo      = document.getElementById('fit-yoyo')?.value || '';
  const cmj       = document.getElementById('fit-cmj')?.value || '';
  const sprint10r = document.getElementById('fit-sprint10-retest')?.value || '';
  const sprint30r = document.getElementById('fit-sprint30-retest')?.value || '';
  const yoyor     = document.getElementById('fit-yoyo-retest')?.value || '';
  const cmjr      = document.getElementById('fit-cmj-retest')?.value || '';
  const season    = document.getElementById('fit-season-sel')?.value || document.getElementById('fit-season')?.value || currentSeason();
  if (!pid) { toast('No player selected.'); return; }
  const key = `${pid}_${season.replace('/','_')}`;
  await set(ref(db, `fitness/${key}`), {
    pid, season,
    test:   { sprint10, sprint30, yoyo, cmj },
    retest: { sprint10: sprint10r, sprint30: sprint30r, yoyo: yoyor, cmj: cmjr },
    updatedAt: new Date().toISOString()
  });
  toast('Fitness data saved.');
};

function initFitnessView() {
  const grpSel = document.getElementById('fit-group');
  const groups = coachPhaseGroups ? coachPhaseGroups() : ['U14','U15','U16','U18'];
  if (grpSel) {
    grpSel.innerHTML = '<option value="">Select group...</option>' +
      groups.map(g => `<option>${g}</option>`).join('');
  }
  loadFitnessPlayers();
}

window.loadFitnessPlayers = function() {
  const group = document.getElementById('fit-group')?.value;
  const sel   = document.getElementById('fit-player');
  if (!sel) return;
  sel.innerHTML = '<option value="">Select player...</option>';
  document.getElementById('fit-form-container').innerHTML = '';
  if (!group) return;
  Object.entries(allPlayers)
    .filter(([id, p]) => p.group === group)
    .sort((a, b) => a[1].lname.localeCompare(b[1].lname))
    .forEach(([id, p]) => {
      sel.innerHTML += `<option value="${id}">${p.fname} ${p.lname}</option>`;
    });
};

window.loadFitnessForm = function() {
  const pid    = document.getElementById('fit-player')?.value;
  const season = document.getElementById('fit-season-sel')?.value || (currentSeason());
  const container = document.getElementById('fit-form-container');
  if (!container) return;
  if (!pid) { container.innerHTML = ''; return; }
  container.innerHTML = renderFitnessSection(pid, season);
};

function renderFitnessSection(pid, season) {
  season = season || (currentSeason());
  const key = `${pid}_${season.replace('/','_')}`;
  const f = allFitness[key] || {};
  const p = allPlayers[pid];
  if (!p) return '<div class="empty-state">Player not found.</div>';
  const isU18 = p.group === 'U18';
  const benchmarks = isU18
    ? { sprint10: '< 1.75s', sprint30: '< 4.10s', yoyo: 'Level 17+ (1120m+)', cmj: '38cm+' }
    : { sprint10: '< 1.85s', sprint30: '< 4.30s', yoyo: 'Level 15+ (800m+)', cmj: '30cm+' };

  const testFields = [
    { id: 'sprint10', label: '10m sprint (best of 3)', unit: 's', bench: benchmarks.sprint10 },
    { id: 'sprint30', label: '30m sprint (best of 3)', unit: 's', bench: benchmarks.sprint30 },
    { id: 'yoyo',     label: 'Yo-Yo Level 1 (level reached)', unit: '', bench: benchmarks.yoyo },
    { id: 'cmj',      label: 'Counter-movement jump', unit: 'cm', bench: benchmarks.cmj }
  ];

  const fieldRow = (prefix, existing) => testFields.map(tf => `
    <div class="form-group">
      <label>${tf.label} ${tf.unit ? '(' + tf.unit + ')' : ''}</label>
      <input type="text" id="fit-${prefix}${tf.id}" value="${existing?.[tf.id] || ''}" placeholder="${tf.bench}">
      <div style="font-size:11px;color:var(--text3);margin-top:2px;">Target: ${tf.bench}</div>
    </div>`).join('');

  return `
    <div class="form-card" style="border-left:4px solid #2A8C3F;">
      <div class="form-section-title">Fitness Testing — ${season}</div>
      <p style="font-size:13px;color:var(--text2);margin-bottom:1rem;">
        Record Week 1 baseline and Week 6 retest. Benchmarks shown are ${isU18 ? 'U18' : 'U14/U15/U16'} targets.
      </p>
      <div style="font-size:13px;font-weight:600;color:var(--text);margin-bottom:10px;">Week 1 — Baseline</div>
      <input type="hidden" id="fit-season" value="${season}">
      <div class="form-row">${fieldRow('', f.test || {})}</div>
      <div style="font-size:13px;font-weight:600;color:var(--text);margin:16px 0 10px;">Week 6 — Retest</div>
      <div class="form-row">${fieldRow('retest-', f.retest || {})}</div>
      ${f.test && f.retest ? `
      <div style="margin-top:14px;padding:12px 14px;background:#e8f5ec;border-radius:6px;">
        <div style="font-size:13px;font-weight:600;color:#0f3d1a;margin-bottom:8px;">Improvement vs baseline</div>
        ${testFields.map(tf => {
          const base = parseFloat(f.test?.[tf.id]);
          const ret  = parseFloat(f.retest?.[tf.id]);
          if (!base || !ret) return '';
          const diff = ret - base;
          const improved = tf.id === 'sprint10' || tf.id === 'sprint30' ? diff < 0 : diff > 0;
          const display = (diff > 0 ? '+' : '') + diff.toFixed(2) + (tf.unit ? tf.unit : '');
          return `<div style="font-size:12px;color:var(--text2);margin-bottom:3px;">${tf.label}: <strong style="color:${improved ? '#2A8C3F' : '#C0272D'};">${display}</strong></div>`;
        }).join('')}
      </div>` : ''}
      <div class="form-actions" style="margin-top:14px;">
        <button class="btn-primary" onclick="saveFitnessData('${pid}')">Save fitness data</button>
      </div>
    </div>`;
}

// ── DNA TOGGLE ───────────────────────────────────────────────────
window.setDNA = function(groupId, val, btn) {
  const group = document.getElementById(groupId);
  if (!group) return;
  group.querySelectorAll('.dna-toggle').forEach(b => {
    b.classList.remove('active-yes','active-partly','active-no');
  });
  btn.classList.add(`active-${val}`);
  btn.dataset.val = val;
};

// ── STARS ─────────────────────────────────────────────────────────
// 0 means not rated. Unrated scores are never saved, so they cannot pull an average towards 3.
function starCountHTML(id, val) {
  return val ? `${val}/5 <button type="button" class="star-clear" onclick="setStar('${id}',0)">Clear</button>` : 'Not rated';
}
function buildStars(id, val) {
  val = parseInt(val) || 0;
  return [1,2,3,4,5].map(i =>
    `<span class="star${i <= val ? ' on' : ''}" onclick="setStar('${id}',${i})">★</span>`
  ).join('') + `<span class="star-count">${starCountHTML(id, val)}</span>`;
}

window.setStar = function(id, val) {
  const row = document.getElementById(id);
  if (!row) return;
  row.dataset.val = val;
  row.querySelectorAll('.star').forEach((s, i) => s.classList.toggle('on', i < val));
  const cnt = row.querySelector('.star-count');
  if (cnt) cnt.innerHTML = starCountHTML(id, val);
};
function starVal(id) { return parseInt(document.getElementById(id)?.dataset.val) || 0; }
// Copies the scores that were given and leaves out the ones that were not
function ratedOnly(map) {
  return Object.fromEntries(Object.entries(map).map(([k, id]) => [k, starVal(id)]).filter(([, v]) => v > 0));
}

// ── HELPERS ───────────────────────────────────────────────────────
function initials(p) {
  return ((p.fname?.[0] || '') + (p.lname?.[0] || '')).toUpperCase();
}

function calcAge(dob) {
  const b = new Date(dob);
  const now = new Date();
  let age = now.getFullYear() - b.getFullYear();
  if (now.getMonth() < b.getMonth() || (now.getMonth() === b.getMonth() && now.getDate() < b.getDate())) age--;
  return age;
}

function calcAvg(vals) {
  const clean = (vals||[]).map(v => parseFloat(v)).filter(v => !isNaN(v) && v > 0);
  if (!clean.length) return null;
  return (clean.reduce((a, b) => a + b, 0) / clean.length).toFixed(1);
}

// A session has an attendance record if at least one player entry carries a status.
// Older sessions saved none, so they would count every player as present. They are left out.
function sessionHasAttendance(s) {
  return !!s && !!s.entries && Object.values(s.entries).some(e => e && e.attendance);
}
const ATT_MIN_FLAG = 6; // recorded sessions needed before a low attendance flag shows

function getPlayerAttendanceStats(pid) {
  const saved = [
    ...Object.values(allTraining),
    ...Object.values(allMatches)
  ].filter(s => s.entries?.[pid]);
  if (!saved.length) return null;

  const rec = saved.filter(sessionHasAttendance);
  const total       = rec.length;
  const notSelected = rec.filter(s => s.entries[pid].attendance === 'notselected').length;
  // Not Selected sessions are excluded from the attendance calculation entirely
  const countable   = total - notSelected;
  const present     = rec.filter(s => !s.entries[pid].attendance || s.entries[pid].attendance === 'present').length;
  const injured     = rec.filter(s => s.entries[pid].attendance === 'injured').length;
  const absent      = rec.filter(s => s.entries[pid].attendance === 'absent').length;
  const pct         = countable > 0 ? Math.round((present / countable) * 100) : null;

  return { total, saved: saved.length, countable, present, injured, absent, notSelected, pct, enough: countable >= ATT_MIN_FLAG };
}

function getPlayerOverallAvg(pid) {
  const trainVals = Object.values(allTraining)
    .filter(t => t.entries?.[pid])
    .flatMap(t => [t.entries[pid].performance, t.entries[pid].attitude]);
  const matchVals = Object.values(allMatches)
    .filter(m => m.entries?.[pid])
    .flatMap(m => [m.entries[pid].performance, m.entries[pid].tactical, m.entries[pid].behaviours]);
  return calcAvg([...trainVals, ...matchVals]);
}

function getTermRange(termNo) {
  if (termNo === 'all') return { start: '0000-01-01', end: '9999-12-31' };
  const t = termDates[termNo];
  if (t?.start && t?.end) return { start: t.start, end: t.end };
  const y = seasonStartYear() + 1;
  const defaults = {
    1: { start: `${y-1}-08-01`, end: `${y-1}-10-31` },
    2: { start: `${y-1}-11-01`, end: `${y}-01-31` },
    3: { start: `${y}-02-01`, end: `${y}-04-30` }
  };
  return defaults[termNo] || defaults[1];
}

function inTermRange(dateStr, range) {
  if (!dateStr) return false;
  return dateStr >= range.start && dateStr <= range.end;
}

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 2500);
}

function setStatus(id, msg, ok) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.className   = 'status-msg ' + (ok ? 'status-ok' : 'status-err');
}

// ── BULK IDP ──────────────────────────────────────────────────────
window.generateBulkIDPs = function() {
  const group  = document.getElementById('bulk-group').value;
  const termNo = document.getElementById('bulk-term').value;
  if (!group) { setStatus('bulk-status', 'Select an age group.', false); return; }

  const groupPlayers = Object.entries(allPlayers)
    .filter(([id, p]) => p.group === group)
    .sort((a, b) => a[1].lname.localeCompare(b[1].lname));

  if (!groupPlayers.length) { setStatus('bulk-status', 'No players in this group.', false); return; }

  const termLabels = { '1': 'Term 1 (Aug-Oct)', '2': 'Term 2 (Nov-Jan)', '3': 'Term 3 (Feb-Apr)', 'all': 'All terms (season to date)' };
  const termLabel  = termLabels[termNo];
  const termRange  = getTermRange(termNo === 'all' ? 'all' : parseInt(termNo));
  const year       = new Date().getFullYear();

  const list = document.getElementById('bulk-idp-list');

  list.innerHTML = groupPlayers.map(([pid, p]) => {
    const trainSessions  = Object.values(allTraining).filter(t => t.entries?.[pid] && inTermRange(t.date, termRange));
    const matchSessions  = Object.values(allMatches).filter(m => m.entries?.[pid] && inTermRange(m.date, termRange));
    const trainPerfAvg   = calcAvg(trainSessions.map(t => t.entries[pid].performance));
    const trainAttAvg    = calcAvg(trainSessions.map(t => t.entries[pid].attitude));
    const matchPerfAvg   = calcAvg(matchSessions.map(m => m.entries[pid].performance));
    const playerGoals    = Object.entries(allGoals).filter(([id, g]) => g.pid === pid);
    const overallVals    = [trainPerfAvg, trainAttAvg, matchPerfAvg]
      .map(v => parseFloat(v)).filter(v => !isNaN(v) && v > 0);
    const overall        = overallVals.length
      ? (overallVals.reduce((a, b) => a + b, 0) / overallVals.length).toFixed(1) : null;
    const age            = p.dob ? calcAge(p.dob) : 'N/A';

    return `<div class="bulk-idp-card" id="bulk_${pid}">
      <div class="bulk-idp-header">
        <div class="player-avatar" style="width:38px;height:38px;font-size:13px;">${initials(p)}</div>
        <div style="flex:1;">
          <div style="font-size:15px;font-weight:600;">${p.fname} ${p.lname}</div>
          <div style="font-size:12px;color:var(--text2);">${p.group} &bull; ${p.pos} &bull; Age ${age}</div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:20px;font-weight:800;color:var(--green-dark);">${overall || 'N/A'}<span style="font-size:13px;color:var(--text3);">/5</span></div>
          <div style="font-size:11px;color:var(--text3);">${trainSessions.length} sessions &bull; ${matchSessions.length} matches</div>
        </div>
      </div>
      <div class="bulk-idp-stats">
        ${trainPerfAvg ? `<div class="bulk-stat"><div class="bulk-stat-lbl">Training performance</div><div class="bulk-bar-track"><div class="bulk-bar-fill" style="width:${Math.round((parseFloat(trainPerfAvg)/5)*100)}%"></div></div><div class="bulk-stat-val">${trainPerfAvg}/5</div></div>` : ''}
        ${trainAttAvg  ? `<div class="bulk-stat"><div class="bulk-stat-lbl">Training attitude</div><div class="bulk-bar-track"><div class="bulk-bar-fill" style="width:${Math.round((parseFloat(trainAttAvg)/5)*100)}%"></div></div><div class="bulk-stat-val">${trainAttAvg}/5</div></div>` : ''}
        ${matchPerfAvg ? `<div class="bulk-stat"><div class="bulk-stat-lbl">Match performance</div><div class="bulk-bar-track"><div class="bulk-bar-fill" style="width:${Math.round((parseFloat(matchPerfAvg)/5)*100)}%"></div></div><div class="bulk-stat-val">${matchPerfAvg}/5</div></div>` : ''}
      </div>
      ${playerGoals.length ? `<div class="bulk-goals"><strong>Goals:</strong> ${playerGoals.slice(0,2).map(([id,g]) => `<span class="bulk-goal-chip ${g.achieved ? 'achieved' : ''}">${g.text}</span>`).join('')}</div>` : ''}
      <div class="bulk-idp-actions">
        <button class="btn-secondary" style="font-size:13px;padding:7px 14px;" onclick="printSingleBulkIDP('${pid}')">Print IDP</button>
        <button class="btn-primary"   style="font-size:13px;padding:7px 14px;" onclick="openIDPForPlayer('${pid}')">View full IDP</button>
      </div>
    </div>`;
  }).join('');

  setStatus('bulk-status', `${groupPlayers.length} IDPs generated for ${group} &bull; ${termLabel}.`, true);
};

window.printBulkIDPs = function() {
  const group = document.getElementById('bulk-group').value;
  if (!document.getElementById('bulk-idp-list').innerHTML.trim()) {
    setStatus('bulk-status', 'Generate IDPs first.', false);
    return;
  }
  setStatus('bulk-status', 'Opening print dialog...', true);
  setTimeout(() => window.print(), 300);
};

// ── PRINTED IDP ──────────────────────────────────────────────────
// Opens a preview of the two sided IDP, then prints it.
// The only thing it saves is the coach's picks, as two extra fields on the player: idpStrengths and idpFocus.
// The preview stays open until the coach closes it, because phones report printing as finished too early.
let planPids = [];
let planFocus = {};
let planStrengths = {};

function planData(pid, opts) {
  const p = allPlayers[pid];
  const sf = buildStrengthsFocus(pid) || { rows: [], strengths: [], focus: [] };
  const half = (row, range) => {
    const src = Object.values(SF_METRICS.find(m => m.key === row.key).src === 't' ? allTraining : allMatches)
      .filter(s => s.date && s.entries && inTermRange(s.date, range));
    const pts = sfPoints(src, pid, row.key);
    return pts.length ? sfMean(pts) : null;
  };
  const t1 = getTermRange(1);
  const nov = { start: getTermRange(2).start, end: '9999-12-31' };
  const reports = Object.values(allMonthly).filter(r => r.pid === pid)
    .sort((a, b) => (halfTerms[b.month]?.start || b.month || '').localeCompare(halfTerms[a.month]?.start || a.month || ''));
  const names = { technical: 'On the ball', tactical: 'Game understanding', behaviours: 'Compete and commit', physical: 'Physical', nonNegotiables: 'Our standards' };
  return {
    name: `${p.fname} ${p.lname}`, group: p.group, pos: p.pos,
    strengths: sf.strengths.map(r => r.key),
    picked: planStrengths[pid] || (planStrengths[pid] = [0, 1].map(i => p.idpStrengths?.[i] || '')),
    focus: planFocus[pid] || (planFocus[pid] = [0, 1].map(i => p.idpFocus?.[i] || '')),
    autoFocus: sf.focus.map(r => r.key),
    rows: sf.rows.map(r => ({ ...r, first: half(r, t1), second: half(r, nov) })),
    comments: Object.keys(names).map(k => ({ label: names[k], text: (reports[0]?.[k]?.comments || '').trim() })).filter(c => c.text),
    note: (p.idpNote || '').trim(),
    when: new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }),
    next: opts.next, showScores: opts.showScores
  };
}

window.renderPlans = function() {
  const pages = document.getElementById('plan-pages');
  const opts = {
    next: document.getElementById('plan-next').value.trim(),
    showScores: document.getElementById('plan-scores').checked
  };
  pages.style.zoom = 1;
  pages.innerHTML = planPids.map(pid => {
    const d = planData(pid, opts);
    const select = (label, fn, i, first, list, value) => `<label>${label} ${i + 1}
      <select onchange="${fn}('${pid}',${i},this.value)"><option value="">${first}</option>
      ${list.map(([v, t]) => `<option value="${v}"${value === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`;
    const pick = `<div class="plan-pick">
      <label class="plan-pos">Position <select onchange="setPlayerPosition('${pid}','pos',this.value)">${positionOptions(d.pos)}</select></label>
      ${[0, 1].map(i => select('Strength', 'setPlanStrength', i, 'From scores', strengthOptions(d.pos).map(o => [o[0], o[0]]), d.picked[i])).join('')}
      ${d.pos === 'GK' ? '' : [0, 1].map(i => select('Focus', 'setPlanFocus', i, 'From scores', [['blank', 'Write by hand'], ...focusOptions(d.pos).map(o => [o[0], o[0]])], d.focus[i])).join('')}</div>`;
    return `<div class="plan-player">${pick}${planHTML(d)}</div>`;
  }).join('');
  const fits = fitSheets(pages);
  document.getElementById('plan-warn').textContent = fits ? ''
    : 'A page with a red edge is too long to print. Shorten that player\'s coach note or review comments.';
  pages.style.zoom = Math.min(1, window.innerWidth / 800);
};

async function savePlanPick(pid, field, picks) {
  const pages = document.getElementById('plan-pages');
  const top = pages.scrollTop;
  renderPlans();
  pages.scrollTop = top;
  try {
    await update(ref(db, `players/${pid}`), { [field]: picks });
    toast('Choice saved.');
  } catch (e) {
    toast('Not saved. It will still print, but check your connection.');
  }
}
window.setPlanStrength = function(pid, i, value) {
  planStrengths[pid][i] = value;
  savePlanPick(pid, 'idpStrengths', planStrengths[pid]);
};
window.setPlanFocus = function(pid, i, value) {
  planFocus[pid][i] = value;
  savePlanPick(pid, 'idpFocus', planFocus[pid]);
};

window.openPlans = function(pids) {
  planPids = pids.filter(canSeePlayer);
  if (!planPids.length) { toast('Select a player or age group first.'); return; }
  planFocus = {};
  planStrengths = {};
  document.getElementById('plan-count').textContent = planPids.length === 1 ? '1 player' : `${planPids.length} players`;
  document.body.classList.add('plan-open');
  renderPlans();
};

window.openGroupPlans = function(selectId) {
  const group = document.getElementById(selectId).value;
  if (!group) { toast('Select an age group first.'); return; }
  openPlans(Object.entries(allPlayers).filter(([, p]) => p.group === group)
    .sort((a, b) => a[1].lname.localeCompare(b[1].lname)).map(([pid]) => pid));
};

window.closePlans = function() {
  document.body.classList.remove('plan-open');
  document.getElementById('plan-pages').innerHTML = '';
};

window.printSingleBulkIDP = function(pid) {
  openPlans([pid]);
};

// ── DASHBOARD ─────────────────────────────────────────────────────
window.renderDashboard = function() {
  const termNo   = parseInt(document.getElementById('dash-term')?.value || 1);
  const grpFilter = document.getElementById('dash-filter-group')?.value || 'all';
  const termRange = getTermRange(termNo);
  const GROUPS    = ['U14','U15','U16','U18'];

  // Filter data to this term
  const termTraining = Object.values(allTraining).filter(t => inTermRange(t.date, termRange));
  const termMatches  = Object.values(allMatches).filter(m => inTermRange(m.date, termRange));

  // ── SUMMARY METRICS ───────────────────────────────────────────
  const totalPlayers  = Object.keys(allPlayers).length;
  const totalSessions = termTraining.length;
  const totalMatches  = termMatches.length;
  const totalEntries  = termTraining.reduce((sum, t) => sum + Object.keys(t.entries || {}).length, 0)
                      + termMatches.reduce((sum,  m) => sum + Object.keys(m.entries  || {}).length, 0);

  document.getElementById('dash-metrics').innerHTML = `
    <div class="dash-metric"><div class="dash-metric-val">${totalPlayers}</div><div class="dash-metric-lbl">Players</div></div>
    <div class="dash-metric"><div class="dash-metric-val">${totalSessions}</div><div class="dash-metric-lbl">Training sessions</div></div>
    <div class="dash-metric"><div class="dash-metric-val">${totalMatches}</div><div class="dash-metric-lbl">Matches</div></div>
    <div class="dash-metric"><div class="dash-metric-val">${totalEntries}</div><div class="dash-metric-lbl">Data entries</div></div>
    <div class="dash-metric"><div class="dash-metric-val">${Object.keys(allCoaches).length}</div><div class="dash-metric-lbl">Coaches</div></div>
  `;

  // ── DNA COMPLIANCE ────────────────────────────────────────────
  const dnaKeys = [
    { key: 'forward',    label: 'Forward first' },
    { key: 'ballspeed',  label: 'High ball speed' },
    { key: 'finalthird', label: 'Final third' },
    { key: 'press',      label: 'Pressing' },
    { key: 'recovery',   label: 'Recovery' }
  ];

  const dnaEl = document.getElementById('dash-dna');
  if (termMatches.length === 0) {
    dnaEl.innerHTML = '<div style="font-size:13px;color:var(--text3);">No match data for this term yet.</div>';
  } else {
    dnaEl.innerHTML = dnaKeys.map(dk => {
      const vals = termMatches.map(m => parseFloat(m.dna?.[dk.key])).filter(v => !isNaN(v) && v > 0);
      const avg  = vals.length ? (vals.reduce((a,b)=>a+b,0)/vals.length) : 0;
      const pct  = Math.round((avg/5)*100);
      const colour = avg > 3.5 ? 'linear-gradient(90deg,#8a6a00,#B8922A)' : avg >= 2.5 ? 'linear-gradient(90deg,#1a5c28,#2A8C3F)' : 'linear-gradient(90deg,#e07000,#f09030)';
      return `<div class="dna-bar-row">
        <div class="dna-bar-label">${dk.label}</div>
        <div class="dna-bar-wrap">
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px;">
            <div class="group-bar-track" style="flex:1;height:10px;">
              <div class="group-bar-fill" style="width:${pct}%;background:${colour};height:100%;border-radius:999px;"></div>
            </div>
            <span style="font-size:13px;font-weight:600;color:var(--text);width:36px;text-align:right;">${avg ? avg.toFixed(1) : 'N/A'}/5</span>
          </div>
          <div style="font-size:11px;color:var(--text3);">${vals.length} match${vals.length!==1?'es':''} rated</div>
        </div>
      </div>`;
    }).join('');
  }

  // ── RATINGS BY GROUP ──────────────────────────────────────────
  const ratingsEl = document.getElementById('dash-ratings');
  const ratingCategories = [
    { key: 'training', label: 'Training', metrics: [
      { label: 'Attitude',       fn: e => e.attitude },
      { label: 'Communication',  fn: e => e.communication },
      { label: 'Performance',    fn: e => e.performance }
    ]},
    { key: 'match', label: 'Match', metrics: [
      { label: 'Mindset',  fn: e => e.mindset },
      { label: 'Physical', fn: e => e.physical },
      { label: 'Impact',   fn: e => e.impact }
    ]}
  ];

  ratingsEl.innerHTML = ratingCategories.map(cat => {
    const sessions = cat.key === 'training' ? termTraining : termMatches;
    return `<div class="group-rating-row">
      <div class="group-rating-label"><span>${cat.label} ratings by age group</span></div>
      <div class="group-bar-set">
        ${GROUPS.map(grp => {
          const grpSessions = sessions.filter(s => s.group === grp);
          const grpPlayers  = Object.entries(allPlayers).filter(([id,p]) => p.group === grp);
          if (!grpSessions.length) return '';
          const vals = grpSessions.flatMap(s =>
            grpPlayers.flatMap(([pid]) =>
              cat.metrics.map(m => parseFloat(s.entries?.[pid] ? m.fn(s.entries[pid]) : 0)).filter(v => !isNaN(v) && v > 0)
            )
          );
          const avg = vals.length ? (vals.reduce((a,b)=>a+b,0)/vals.length) : 0;
          const pct = Math.round((avg/5)*100);
          const colour = avg > 3.5 ? 'linear-gradient(90deg,#8a6a00,#B8922A)' : avg >= 2.5 ? 'linear-gradient(90deg,#1a5c28,#2A8C3F)' : 'linear-gradient(90deg,#e07000,#f09030)';
          return `<div class="group-bar-item">
            <div class="group-bar-name">${grp}</div>
            <div class="group-bar-track"><div class="group-bar-fill" style="width:${pct}%;background:${colour};"></div></div>
            <div class="group-bar-val">${avg ? avg.toFixed(1) : 'N/A'}/5</div>
          </div>`;
        }).join('')}
      </div>
    </div>`;
  }).join('');

  // ── BLOCK COVERAGE ────────────────────────────────────────────
  const blockCounts = { '1':0,'2':0,'3':0,'4':0,'5':0,'6':0 };
  const blockLabels = { '1':'Build and Progress','2':'Create and Exploit','3':'Final Third','4':'Press and Regain','5':'Defend and Transition','6':'Game Control' };
  termTraining.forEach(t => { if (t.block && blockCounts[t.block] !== undefined) blockCounts[t.block]++; });
  document.getElementById('dash-blocks').innerHTML = `
    <div class="block-coverage-grid">
      ${Object.entries(blockCounts).map(([b,count]) => `
        <div class="block-coverage-item">
          <div class="block-coverage-num">${count}</div>
          <div class="block-coverage-lbl">Block ${b}<br>${blockLabels[b]}</div>
          <div class="block-coverage-sessions">${count} session${count!==1?'s':''}</div>
        </div>
      `).join('')}
    </div>
  `;

  // ── PLAYER FLAGS ──────────────────────────────────────────────
  const flagEl = document.getElementById('dash-flags');
  const flags  = [];
  Object.entries(allPlayers).forEach(([pid, p]) => {
    const pTraining = termTraining.filter(t => t.entries?.[pid]);
    const pMatches  = termMatches.filter(m => m.entries?.[pid]);
    if (!pTraining.length && !pMatches.length) return;

    const tAvg = val => calcAvg(pTraining.map(t => t.entries[pid][val]).filter(v => v));
    const mAvg = val => calcAvg(pMatches.map(m  => m.entries[pid][val]).filter(v => v));

    const allAvgs = [tAvg('attitude'), tAvg('communication'), tAvg('performance'),
                     mAvg('mindset'),  mAvg('physical'),       mAvg('impact')]
      .map(v => parseFloat(v)).filter(v => !isNaN(v));

    const lowCount   = allAvgs.filter(v => v < 2.5).length;
    const attStats   = getPlayerAttendanceStats(pid);
    const attFlag    = attStats && attStats.enough && attStats.pct < 85;
    if (lowCount >= 2 || attFlag) {
      const overall = allAvgs.length ? (allAvgs.reduce((a,b)=>a+b,0)/allAvgs.length).toFixed(1) : 'N/A';
      flags.push({ pid, p, overall, lowCount, attStats, attFlag });
    }
  });

  if (!flags.length) {
    flagEl.innerHTML = '<div style="font-size:13px;color:var(--text3);">No players flagged this term. All averaging 2.5 or above across categories.</div>';
  } else {
    flagEl.innerHTML = flags.sort((a,b) => parseFloat(a.overall)-parseFloat(b.overall)).map(f => `
      <div class="flag-card">
        <div class="player-avatar" style="width:34px;height:34px;font-size:12px;background:var(--red-light);color:var(--red);">${initials(f.p)}</div>
        <div>
          <div class="flag-name">${f.p.fname} ${f.p.lname}</div>
          <div class="flag-detail">${f.p.group} &bull; ${f.p.pos} &bull; Overall avg: ${f.overall}/5</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-end;">
          ${f.lowCount >= 2 ? `<span class="flag-badge">${f.lowCount} areas below 2.5</span>` : ''}
          ${f.attFlag ? `<span class="flag-badge" style="background:var(--amber-light);color:var(--gold);">${f.attStats.pct}% attendance</span>` : ''}
        </div>
        <button class="btn-secondary" style="font-size:12px;padding:5px 12px;" onclick="openIDPForPlayer('${f.pid}')">View IDP</button>
      </div>
    `).join('');
  }

  // ── FULL PLAYER TABLE ─────────────────────────────────────────
  const tableEl = document.getElementById('dash-table');
  const filtered = Object.entries(allPlayers)
    .filter(([id,p]) => grpFilter === 'all' || p.group === grpFilter)
    .sort((a,b) => a[1].group.localeCompare(b[1].group) || a[1].lname.localeCompare(b[1].lname));

  const pillClass = v => {
    if (!v || v === 'N/A') return 'pill-grey';
    const n = parseFloat(v);
    if (n > 3.5)  return 'pill-gold';
    if (n >= 2.5) return 'pill-green';
    return 'pill-orange';
  };

  tableEl.innerHTML = `
    <div style="overflow-x:auto;">
    <table class="player-table">
      <thead><tr>
        <th>Player</th><th>Group</th><th>Pos</th>
        <th>Attitude</th><th>Comm.</th><th>Perf.</th>
        <th>Mindset</th><th>Physical</th><th>Impact</th>
        <th>Sessions</th><th>Matches</th>
      </tr></thead>
      <tbody>
        ${filtered.map(([pid,p]) => {
          const pt = termTraining.filter(t => t.entries?.[pid]);
          const pm = termMatches.filter(m => m.entries?.[pid]);
          const ta = calcAvg(pt.map(t => t.entries[pid].attitude));
          const tc = calcAvg(pt.map(t => t.entries[pid].communication));
          const tp = calcAvg(pt.map(t => t.entries[pid].performance));
          const mm = calcAvg(pm.map(m => m.entries[pid].mindset));
          const mf = calcAvg(pm.map(m => m.entries[pid].physical));
          const mi = calcAvg(pm.map(m => m.entries[pid].impact));
          const pill = (v) => v ? `<span class="rating-pill ${pillClass(v)}">${v}</span>` : '<span style="color:var(--text3);">-</span>';
          return `<tr>
            <td style="font-weight:600;">${p.fname} ${p.lname}</td>
            <td><span class="badge badge-group">${p.group}</span></td>
            <td>${p.pos}</td>
            <td>${pill(ta)}</td><td>${pill(tc)}</td><td>${pill(tp)}</td>
            <td>${pill(mm)}</td><td>${pill(mf)}</td><td>${pill(mi)}</td>
            <td>${pt.length}</td><td>${pm.length}</td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>
    </div>
  `;
};

// ── ROLE FIELD TOGGLE ─────────────────────────────────────────────
window.toggleCoachRoleFields = function() {
  const roleType  = document.getElementById('ac-role-type')?.value;
  const phaseRow  = document.getElementById('ac-phase-row');
  const agRow     = document.getElementById('ac-agegroup-row');
  if (!phaseRow || !agRow) return;
  if (roleType === 'manager') {
    phaseRow.classList.add('hidden');
    agRow.classList.remove('hidden');
  } else {
    phaseRow.classList.remove('hidden');
    agRow.classList.add('hidden');
  }
};

// ── DATA MANAGEMENT ───────────────────────────────────────────────
window.loadDataEntries = function() {
  const type  = document.getElementById('dm-type')?.value;
  const group = document.getElementById('dm-group')?.value;
  const list  = document.getElementById('dm-entries-list');
  const status = document.getElementById('dm-status');

  if (!type) { list.innerHTML = ''; return; }

  const sourceMap = { training: allTraining, matches: allMatches, monthly: allMonthly };
  const source = sourceMap[type] || {};
  const entries = Object.entries(source)
    .filter(([key, e]) => !group || e.group === group || e.pid)
    .sort((a, b) => {
      const da = a[1].date || a[1].month || '';
      const db = b[1].date || b[1].month || '';
      return db.localeCompare(da);
    });

  if (!entries.length) {
    list.innerHTML = '<div class="empty-state">No entries found.</div>';
    status.textContent = '';
    return;
  }

  status.textContent = `${entries.length} entr${entries.length !== 1 ? 'ies' : 'y'} found.`;
  status.className = 'status-msg status-ok';

  list.innerHTML = entries.map(([key, e]) => {
    let title = '';
    let meta  = '';

    if (type === 'training') {
      title = `Training — ${e.group || 'Unknown'} — ${e.date || 'No date'}`;
      const count = Object.keys(e.entries || {}).length;
      meta  = `Block ${e.block || 'N/A'} &bull; ${count} player${count !== 1 ? 's' : ''} rated &bull; Coach: ${e.coach || 'Unknown'}`;
    } else if (type === 'matches') {
      title = `Match — ${e.group || 'Unknown'} vs ${e.opposition || 'Unknown'} — ${e.date || 'No date'}`;
      const count = Object.keys(e.entries || {}).length;
      meta  = `${e.venue || ''} &bull; ${count} player${count !== 1 ? 's' : ''} rated &bull; Coach: ${e.coach || 'Unknown'}`;
    } else if (type === 'monthly') {
      const p = allPlayers[e.pid];
      const pName = p ? `${p.fname} ${p.lname}` : 'Unknown player';
      title = `Review — ${pName} — ${e.month || 'No date'}`;
      meta  = `Coach: ${e.coach || 'Unknown'}`;
    }

    return `<div class="data-entry-row">
      <div class="data-entry-info">
        <div class="data-entry-title">${title}</div>
        <div class="data-entry-meta">${meta}</div>
      </div>
      <button class="btn-delete-entry" onclick="deleteDataEntry('${type}','${key}','${title.replace(/'/g,'').replace(/"/g,'')}')">
        Delete
      </button>
    </div>`;
  }).join('');
};

window.deleteDataEntry = async function(type, key, label) {
  if (!confirm(`Delete this entry?\n\n${label}\n\nThis cannot be undone.`)) return;
  try {
    await remove(ref(db, `${type}/${key}`));
    toast('Entry deleted.');
    loadDataEntries();
  } catch(err) {
    toast('Error deleting entry. Try again.');
    console.error(err);
  }
};

// ── SQUAD INSIGHTS ────────────────────────────────────────────────
window.renderInsights = function() {
  const termNo  = parseInt(document.getElementById('ins-term')?.value || 1);
  const grpFilter = document.getElementById('ins-group')?.value || 'all';
  const termRange = getTermRange(termNo);

  const GROUPS = ['U14','U15','U16','U18'];
  const filteredGroups = (grpFilter === 'all' ? GROUPS : [grpFilter]).filter(g => visibleGroups().includes(g));

  const termTraining = Object.values(allTraining).filter(t => inTermRange(t.date, termRange) && visibleGroups().includes(t.group));
  const termMatches  = Object.values(allMatches).filter(m => inTermRange(m.date, termRange) && visibleGroups().includes(m.group));

  const filteredPlayers = Object.entries(allPlayers)
    .filter(([id,p]) => filteredGroups.includes(p.group))
    .sort((a,b) => a[1].group.localeCompare(b[1].group) || a[1].lname.localeCompare(b[1].lname));

  renderHeatmap(filteredPlayers, termTraining, termMatches);
  renderDNATrend(termMatches, filteredGroups);
  renderBlockImpact(termTraining, filteredPlayers);
  renderCohortComparison(termTraining, termMatches);
};

// ── 1. ATTRIBUTE HEATMAP ──────────────────────────────────────────
function renderHeatmap(players, termTraining, termMatches) {
  const el = document.getElementById('ins-heatmap');
  if (!players.length) { el.innerHTML = '<div class="empty-state">No players found.</div>'; return; }

  const TRAIN_ATTRS = [
    { key: 'attitude',      label: 'Attitude' },
    { key: 'communication', label: 'Comm.' },
    { key: 'performance',   label: 'Perf.' }
  ];
  const MATCH_ATTRS = [
    { key: 'mindset',  label: 'Mindset' },
    { key: 'physical', label: 'Physical' },
    { key: 'impact',   label: 'Impact' }
  ];

  const heatColour = v => {
    if (!v || isNaN(v)) return 'var(--bg3)';
    const n = parseFloat(v);
    if (n > 3.5)  return 'linear-gradient(135deg,#8a6a00,#B8922A)';
    if (n >= 2.5) return 'linear-gradient(135deg,#1a5c28,#2A8C3F)';
    return 'linear-gradient(135deg,#e07000,#c05000)';
  };

  const heatText = v => {
    if (!v || isNaN(v)) return '';
    return parseFloat(v).toFixed(1);
  };

  const headers = ['Player', 'Grp', ...TRAIN_ATTRS.map(a => a.label), ...MATCH_ATTRS.map(a => a.label)];

  let html = `<div style="overflow-x:auto;">
    <table class="heatmap-table">
      <thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>`;

  players.forEach(([pid, p]) => {
    const pt = termTraining.filter(t => t.entries?.[pid] && (!t.entries[pid].attendance || t.entries[pid].attendance === 'present'));
    const pm = termMatches.filter(m => m.entries?.[pid] && (!m.entries[pid].attendance || m.entries[pid].attendance === 'present'));

    const tVals = TRAIN_ATTRS.map(a => calcAvg(pt.map(t => t.entries[pid][a.key])));
    const mVals = MATCH_ATTRS.map(a => calcAvg(pm.map(m => m.entries[pid][a.key])));
    const allVals = [...tVals, ...mVals].map(v => parseFloat(v)).filter(v => !isNaN(v) && v > 0);
    const rowAvg = allVals.length ? (allVals.reduce((a,b)=>a+b,0)/allVals.length).toFixed(1) : null;

    html += `<tr>
      <td class="heatmap-name">${p.fname[0]}. ${p.lname}</td>
      <td><span class="badge badge-group" style="font-size:10px;">${p.group}</span></td>
      ${[...tVals, ...mVals].map(v => `
        <td>
          <div class="heat-cell" style="background:${heatColour(v)};">
            ${heatText(v)}
          </div>
        </td>
      `).join('')}
    </tr>`;
  });

  html += `</tbody></table></div>`;

  // Add legend
  html += `<div class="heatmap-legend">
    <span><span class="heat-legend-dot" style="background:linear-gradient(135deg,#e07000,#c05000);"></span>Below 2.5</span>
    <span><span class="heat-legend-dot" style="background:linear-gradient(135deg,#1a5c28,#2A8C3F);"></span>2.5 to 3.5</span>
    <span><span class="heat-legend-dot" style="background:linear-gradient(135deg,#8a6a00,#B8922A);"></span>Above 3.5</span>
    <span><span class="heat-legend-dot" style="background:var(--bg3);"></span>No data</span>
  </div>`;

  el.innerHTML = html;
}

// ── 2. DNA TREND LINE ─────────────────────────────────────────────
function renderDNATrend(termMatches, filteredGroups) {
  const el = document.getElementById('ins-dna-trend');

  const matches = termMatches
    .filter(m => filteredGroups.includes(m.group))
    .sort((a,b) => a.date.localeCompare(b.date));

  if (!matches.length) {
    el.innerHTML = '<div class="empty-state">No match data for this term yet.</div>';
    return;
  }

  const DNA_KEYS = [
    { key: 'forward',    label: 'Forward first',   colour: '#2A8C3F' },
    { key: 'ballspeed',  label: 'High ball speed',  colour: '#B8922A' },
    { key: 'finalthird', label: 'Final third',      colour: '#185fa5' },
    { key: 'press',      label: 'Pressing',         colour: '#C0272D' },
    { key: 'recovery',   label: 'Recovery',         colour: '#7b2d8b' }
  ];

  // Build trend chart using SVG
  const W = 600, H = 200, PAD = 40;
  const xStep = matches.length > 1 ? (W - PAD * 2) / (matches.length - 1) : W - PAD * 2;

  const valY = (v) => PAD + (H - PAD * 2) * (1 - (v - 1) / 4);

  let svg = `<svg viewBox="0 0 ${W} ${H + 20}" style="width:100%;max-width:${W}px;" xmlns="http://www.w3.org/2000/svg">`;

  // Grid lines
  for (let i = 1; i <= 5; i++) {
    const y = valY(i);
    svg += `<line x1="${PAD}" y1="${y}" x2="${W - PAD}" y2="${y}" stroke="var(--border)" stroke-width="1"/>`;
    svg += `<text x="${PAD - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--text3)">${i}</text>`;
  }

  // X axis labels
  matches.forEach((m, i) => {
    const x = PAD + i * xStep;
    const label = m.date ? m.date.slice(5) : '';
    svg += `<text x="${x}" y="${H + 14}" text-anchor="middle" font-size="9" fill="var(--text3)">${label}</text>`;
  });

  // Lines per DNA key
  DNA_KEYS.forEach(dk => {
    const points = matches.map((m, i) => {
      const v = parseFloat(m.dna?.[dk.key]);
      if (isNaN(v)) return null;
      return { x: PAD + i * xStep, y: valY(v), v };
    });

    // Draw line
    const validPoints = points.filter(Boolean);
    if (validPoints.length > 1) {
      const d = validPoints.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
      svg += `<path d="${d}" fill="none" stroke="${dk.colour}" stroke-width="2" stroke-linejoin="round"/>`;
    }

    // Draw dots
    validPoints.forEach(pt => {
      svg += `<circle cx="${pt.x}" cy="${pt.y}" r="4" fill="${dk.colour}"/>`;
      svg += `<title>${dk.label}: ${pt.v}</title>`;
    });
  });

  svg += `</svg>`;

  // Legend
  const legend = DNA_KEYS.map(dk =>
    `<span style="display:flex;align-items:center;gap:5px;font-size:12px;color:var(--text2);">
      <span style="width:16px;height:3px;border-radius:99px;background:${dk.colour};display:inline-block;flex-shrink:0;"></span>
      ${dk.label}
    </span>`
  ).join('');

  el.innerHTML = `${svg}<div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:10px;">${legend}</div>`;
}

// ── 3. BLOCK IMPACT ───────────────────────────────────────────────
function renderBlockImpact(termTraining, filteredPlayers) {
  const el = document.getElementById('ins-block-impact');

  const BLOCK_LABELS = {
    '1':'Build and Progress','2':'Create and Exploit','3':'Final Third',
    '4':'Press and Regain','5':'Defend and Transition','6':'Game Control'
  };

  const blockData = {};
  Object.keys(BLOCK_LABELS).forEach(b => { blockData[b] = []; });

  const pids = new Set(filteredPlayers.map(([id]) => id));

  termTraining.forEach(t => {
    if (!t.block || !BLOCK_LABELS[t.block]) return;
    Object.entries(t.entries || {}).forEach(([pid, e]) => {
      if (!pids.has(pid)) return;
      if (e.attendance && e.attendance !== 'present') return;
      const vals = [e.attitude, e.communication, e.performance]
        .map(v => parseFloat(v)).filter(v => !isNaN(v) && v > 0);
      if (vals.length) blockData[t.block].push(vals.reduce((a,b)=>a+b,0)/vals.length);
    });
  });

  const hasAny = Object.values(blockData).some(v => v.length > 0);
  if (!hasAny) {
    el.innerHTML = '<div class="empty-state">No training data with blocks assigned yet.</div>';
    return;
  }

  el.innerHTML = `<div class="block-impact-grid">
    ${Object.entries(BLOCK_LABELS).map(([b, label]) => {
      const vals = blockData[b];
      const avg = vals.length ? (vals.reduce((a,b2)=>a+b2,0)/vals.length) : null;
      const pct = avg ? Math.round((avg/5)*100) : 0;
      const colour = avg > 3.5 ? 'linear-gradient(90deg,#8a6a00,#B8922A)' : avg >= 2.5 ? 'linear-gradient(90deg,#1a5c28,#2A8C3F)' : avg ? 'linear-gradient(90deg,#e07000,#c05000)' : 'var(--bg3)';
      return `<div class="block-impact-item">
        <div class="block-impact-num">Block ${b}</div>
        <div class="block-impact-label">${label}</div>
        <div class="block-impact-bar-track">
          <div class="block-impact-bar-fill" style="width:${pct}%;background:${colour};"></div>
        </div>
        <div class="block-impact-avg">${avg ? avg.toFixed(1) + '/5' : 'No data'}</div>
        <div class="block-impact-sessions">${vals.length} rating${vals.length!==1?'s':''}</div>
      </div>`;
    }).join('')}
  </div>`;
}

// ── 4. COHORT COMPARISON ──────────────────────────────────────────
function renderCohortComparison(termTraining, termMatches) {
  const el = document.getElementById('ins-cohort');

  const phases = [
    { label: 'Phase 1', groups: ['U14','U15'], colour: '#185fa5' },
    { label: 'Phase 2', groups: ['U16','U18'], colour: '#2A8C3F' }
  ];

  const METRICS = [
    { label: 'Attitude',         type: 'train', key: 'attitude' },
    { label: 'Communication',    type: 'train', key: 'communication' },
    { label: 'Performance',      type: 'train', key: 'performance' },
    { label: 'Mindset',          type: 'match', key: 'mindset' },
    { label: 'Physical',         type: 'match', key: 'physical' },
    { label: 'Impact',           type: 'match', key: 'impact' }
  ];

  const getPhaseAvg = (phase, metric) => {
    const phasePids = new Set(
      Object.entries(allPlayers)
        .filter(([id,p]) => phase.groups.includes(p.group))
        .map(([id]) => id)
    );
    const sessions = metric.type === 'train' ? termTraining : termMatches;
    const vals = sessions.flatMap(s =>
      Object.entries(s.entries || {})
        .filter(([pid, e]) => phasePids.has(pid) && (!e.attendance || e.attendance === 'present'))
        .map(([pid, e]) => parseFloat(e[metric.key]))
        .filter(v => !isNaN(v) && v > 0)
    );
    return vals.length ? (vals.reduce((a,b)=>a+b,0)/vals.length) : null;
  };

  el.innerHTML = `<div style="overflow-x:auto;">
    <table class="cohort-table">
      <thead>
        <tr>
          <th>Metric</th>
          ${phases.map(ph => `<th style="color:${ph.colour};">${ph.label}</th>`).join('')}
          <th>Gap</th>
        </tr>
      </thead>
      <tbody>
        ${METRICS.map(m => {
          const avgs = phases.map(ph => getPhaseAvg(ph, m));
          const gap = avgs[0] && avgs[1] ? Math.abs(avgs[0] - avgs[1]).toFixed(1) : null;
          const gapCol = gap > 0.5 ? 'var(--red)' : gap > 0.2 ? 'var(--amber)' : 'var(--green)';
          return `<tr>
            <td style="font-weight:600;font-size:13px;">${m.label}</td>
            ${avgs.map((v,i) => `<td>
              <div style="display:flex;align-items:center;gap:8px;">
                <div style="flex:1;height:6px;background:var(--bg3);border-radius:99px;overflow:hidden;">
                  <div style="height:100%;width:${v ? Math.round((v/5)*100) : 0}%;background:${phases[i].colour};border-radius:99px;"></div>
                </div>
                <span style="font-size:12px;font-weight:600;width:28px;">${v ? v.toFixed(1) : '-'}</span>
              </div>
            </td>`).join('')}
            <td style="font-size:12px;font-weight:600;color:${gapCol};">${gap ? gap : '-'}</td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>
  </div>
  <div style="font-size:12px;color:var(--text3);margin-top:8px;">Gap colour: green = small difference, amber = notable, red = significant gap between phases.</div>`;
}

// ── POTENTIAL ASSESSMENT ──────────────────────────────────────────
const POT_LEVELS = {
  1: { label: 'County 1 / 2',    colour: '#9b9a96', bg: '#f0efea' },
  2: { label: 'County Premier',  colour: '#185fa5', bg: '#e6f1fb' },
  3: { label: 'Step 4',          colour: '#2A8C3F', bg: '#e8f5ec' },
  4: { label: 'Step 3 or above', colour: '#B8922A', bg: '#faf0dc' }
};

function initPotentialView() {
  // Populate season selector - current year back to 2024
  const sel = document.getElementById('pot-season');
  if (sel && !sel.options.length) {
    const y = seasonStartYear();
    for (let i = y; i >= 2024; i--) {
      sel.innerHTML += `<option value="${i}/${i+1}">${i}/${i+1}</option>`;
    }
  }
  loadPotentialPlayers();
  renderPotentialHistory();
  document.getElementById('pot-history-card').style.display = 'block';
}

window.loadPotentialPlayers = function() {
  const group  = document.getElementById('pot-group')?.value;
  const season = document.getElementById('pot-season')?.value;
  const list   = document.getElementById('pot-players-list');
  if (!group) { list.innerHTML = ''; return; }

  const players = Object.entries(allPlayers)
    .filter(([id,p]) => p.group === group)
    .sort((a,b) => a[1].lname.localeCompare(b[1].lname));

  if (!players.length) {
    list.innerHTML = '<div class="empty-state">No players in this group.</div>';
    return;
  }

  list.innerHTML = players.map(([pid, p]) => {
    const existing = allPotential[`${pid}_${season?.replace('/','_')}`];
    const currentLevel = existing?.level || 0;
    const age = p.dob ? calcAge(p.dob) : 'N/A';

    return `<div class="pot-player-card" id="pot_card_${pid}">
      <div class="pot-player-header">
        <div class="player-avatar" style="width:40px;height:40px;font-size:13px;">${initials(p)}</div>
        <div style="flex:1;">
          <div style="font-size:15px;font-weight:600;">${p.fname} ${p.lname}</div>
          <div style="font-size:12px;color:var(--text2);">${p.group} &bull; ${p.pos} &bull; Age ${age}</div>
        </div>
        ${currentLevel ? `<div class="pot-current-badge" style="background:${POT_LEVELS[currentLevel].bg};color:${POT_LEVELS[currentLevel].colour};">${POT_LEVELS[currentLevel].label}</div>` : '<div style="font-size:12px;color:var(--text3);">Not assessed</div>'}
      </div>
      <div class="pot-level-selector">
        ${[1,2,3,4].map(level => `
          <button class="pot-level-btn ${currentLevel === level ? 'active' : ''}"
            style="${currentLevel === level ? `background:${POT_LEVELS[level].bg};border-color:${POT_LEVELS[level].colour};color:${POT_LEVELS[level].colour};` : ''}"
            onclick="setPotentialLevel('${pid}', ${level}, '${season}')">
            <span class="pot-level-num">${level}</span>
            <span class="pot-level-label">${POT_LEVELS[level].label}</span>
          </button>
        `).join('')}
      </div>
      ${existing ? `<div style="margin-top:10px;">
        <textarea class="pot-notes" id="pot_notes_${pid}" placeholder="Optional notes (coach only, never shown to player)..." rows="2">${existing.notes || ''}</textarea>
        <button class="btn-secondary" style="font-size:12px;padding:6px 14px;margin-top:6px;" onclick="savePotentialNotes('${pid}','${season}')">Save notes</button>
      </div>` : `<div style="margin-top:8px;">
        <button class="btn-secondary" style="font-size:12px;padding:6px 14px;" onclick="showPotentialNotes('${pid}')">+ Add notes</button>
      </div>`}
    </div>`;
  }).join('');
};

window.setPotentialLevel = async function(pid, level, season) {
  if (!season) { toast('Select a season first.'); return; }
  const key = `${pid}_${season.replace('/','_')}`;
  await update(ref(db, `potential/${key}`), {   // update, so notes already saved stay as they are
    pid, season, level,
    assessedBy: currentCoach.name,
    assessedAt: new Date().toISOString(),
    group: allPlayers[pid]?.group || ''
  });
  toast(`${allPlayers[pid]?.fname} assessed as ${POT_LEVELS[level].label}`);
  loadPotentialPlayers();
  renderPotentialHistory();
};

window.showPotentialNotes = function(pid) {
  const card = document.getElementById(`pot_card_${pid}`);
  if (!card) return;
  const btn = card.querySelector('.btn-secondary');
  if (btn) btn.parentElement.innerHTML = `
    <textarea class="pot-notes" id="pot_notes_${pid}" placeholder="Optional notes (coach only, never shown to player)..." rows="2"></textarea>
    <button class="btn-secondary" style="font-size:12px;padding:6px 14px;margin-top:6px;" onclick="savePotentialNotes('${pid}', document.getElementById('pot-season').value)">Save notes</button>
  `;
};

window.savePotentialNotes = async function(pid, season) {
  if (!season) return;
  const key   = `${pid}_${season.replace('/','_')}`;
  const notes = document.getElementById(`pot_notes_${pid}`)?.value.trim() || '';
  const existing = allPotential[key];
  if (!existing) { toast('Set a potential level first.'); return; }
  await update(ref(db, `potential/${key}`), { notes });
  toast('Notes saved.');
};

window.renderPotentialHistory = function() {
  const grpFilter = document.getElementById('pot-history-group')?.value || 'all';
  const el = document.getElementById('pot-history-table');
  if (!el) return;

  const entries = Object.values(allPotential)
    .filter(e => grpFilter === 'all' || e.group === grpFilter)
    .sort((a,b) => {
      const pa = allPlayers[a.pid]?.lname || '';
      const pb = allPlayers[b.pid]?.lname || '';
      return pa.localeCompare(pb) || b.season?.localeCompare(a.season||'');
    });

  if (!entries.length) {
    el.innerHTML = '<div style="font-size:13px;color:var(--text3);">No assessments recorded yet.</div>';
    return;
  }

  // Group by player
  const byPlayer = {};
  entries.forEach(e => {
    if (!byPlayer[e.pid]) byPlayer[e.pid] = [];
    byPlayer[e.pid].push(e);
  });

  el.innerHTML = `<div style="overflow-x:auto;">
    <table class="player-table">
      <thead><tr>
        <th>Player</th>
        <th>Group</th>
        <th>Season</th>
        <th>Assessment</th>
        <th>Assessed by</th>
        <th>Notes</th>
      </tr></thead>
      <tbody>
        ${Object.entries(byPlayer).flatMap(([pid, seasons]) => {
          const p = allPlayers[pid];
          return seasons.map((e, i) => `<tr>
            ${i === 0 ? `<td rowspan="${seasons.length}" style="font-weight:600;vertical-align:top;padding-top:10px;">${p ? p.fname+' '+p.lname : 'Unknown'}</td>
            <td rowspan="${seasons.length}" style="vertical-align:top;padding-top:10px;"><span class="badge badge-group">${p?.group||''}</span></td>` : ''}
            <td style="font-weight:500;">${e.season||'N/A'}</td>
            <td>
              ${e.level ? `<span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600;background:${POT_LEVELS[e.level].bg};color:${POT_LEVELS[e.level].colour};">${POT_LEVELS[e.level].label}</span>` : '<span style="color:var(--text3);font-size:12px;">Not set</span>'}
            </td>
            <td style="font-size:12px;color:var(--text2);">${e.assessedBy||'Unknown'}</td>
            <td style="font-size:12px;color:var(--text2);max-width:180px;">${e.notes||''}</td>
          </tr>`);
        }).join('')}
      </tbody>
    </table>
  </div>`;
};

// ── PIN MANAGEMENT ────────────────────────────────────────────────
window.renderPINSheet = function() {
  const grp = document.getElementById('pin-filter-group')?.value || 'all';
  const el  = document.getElementById('pin-sheet-list');
  if (!el) return;

  const sorted = Object.entries(allPlayers)
    .filter(([id,p]) => grp === 'all' || p.group === grp)
    .sort((a,b) => a[1].group.localeCompare(b[1].group) || a[1].lname.localeCompare(b[1].lname));

  if (!sorted.length) { el.innerHTML = '<div class="empty-state">No players found.</div>'; return; }

  el.innerHTML = `<div id="printable-pin-sheet">
    <div class="pin-sheet-header">
      <img src="images/crest.png" alt="BRTFC" style="width:40px;height:40px;object-fit:contain;">
      <div>
        <div style="font-size:15px;font-weight:700;">BRTFC Academy — Player Portal PINs</div>
        <div style="font-size:12px;color:var(--text2);">Confidential. Share with players and parents only.</div>
      </div>
    </div>
    <table class="pin-table">
      <thead><tr><th>Player</th><th>Group</th><th>DOB</th><th>PIN</th><th>Portal</th></tr></thead>
      <tbody>
        ${sorted.map(([id,p]) => `<tr>
          <td style="font-weight:600;">${p.fname} ${p.lname}</td>
          <td><span class="badge badge-group">${p.group}</span></td>
          <td style="font-family:monospace;">${p.dob||'N/A'}</td>
          <td><span style="font-family:monospace;font-weight:800;font-size:15px;letter-spacing:0.15em;color:var(--green-dark);">${p.playerPin||'—'}</span></td>
          <td style="font-size:11px;color:var(--text3);">player.html</td>
        </tr>`).join('')}
      </tbody>
    </table>
    <div style="font-size:11px;color:var(--text3);margin-top:12px;text-align:center;">Login: Enter date of birth + PIN at the player portal. Keep your PIN private.</div>
  </div>`;
};

window.printPINSheet = function() {
  renderPINSheet();
  setTimeout(() => window.print(), 400);
};

window.sendAllWelcomeEmails = function() {
  const grp = document.getElementById('pin-filter-group')?.value || 'all';
  const players = Object.entries(allPlayers)
    .filter(([id,p]) => (grp==='all'||p.group===grp) && (p.email||p.pemail))
    .sort((a,b) => a[1].lname.localeCompare(b[1].lname));

  if (!players.length) { setStatus('pin-status','No players with email addresses found.',false); return; }

  let i = 0;
  const sendNext = () => {
    if (i >= players.length) {
      setStatus('pin-status', `${players.length} welcome email${players.length!==1?'s':''} opened.`, true);
      return;
    }
    setStatus('pin-status', `Opening email ${i+1} of ${players.length}...`, true);
    sendWelcomeEmail(players[i][0]);
    i++;
    setTimeout(sendNext, 1500);
  };
  sendNext();
};

window.regenerateAllPINs = async function() {
  const grp = document.getElementById('pin-filter-group')?.value || 'all';
  if (!confirm(`Regenerate PINs for ${grp === 'all' ? 'all players' : grp}? Players will need to be told their new PINs.`)) return;
  const players = Object.entries(allPlayers)
    .filter(([id,p]) => grp==='all'||p.group===grp);
  for (const [id] of players) {
    await update(ref(db, `players/${id}`), { playerPin: generatePlayerPIN() });
  }
  toast(`${players.length} PINs regenerated.`);
  renderPINSheet();
  renderAdminPlayers();
};

// Wire PIN tab switch
const _origSwitchAdmin = window.switchAdminTab;
