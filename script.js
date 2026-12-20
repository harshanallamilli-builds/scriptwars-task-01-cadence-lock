'use strict';

/* ==========================================================================
   CadenceLock (Lite): keystroke rhythm authenticator. Vanilla JS, no libs.
   ========================================================================== */

const PROFILE_KEY = 'cadencelock.profile.v1';
const HISTORY_KEY = 'cadencelock.history.v1';
const REQUIRED_ROUNDS = 3;
const MIN_PASSPHRASE_LENGTH = 6;
const MAX_PASSPHRASE_LENGTH = 64;
const MIN_EXPECTED_MS = 30;   // floor for the scoring denominator (see gapScore)
const HISTORY_LIMIT = 5;

const $ = (sel) => document.querySelector(sel);

/* ---------- storage (always guarded: localStorage can throw) ------------- */

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (err) {
    return fallback;
  }
}

function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    return false;
  }
}

function isValidProfile(p) {
  return Boolean(
    p &&
    typeof p.passphrase === 'string' &&
    Array.isArray(p.intervals) &&
    p.intervals.length === p.passphrase.length - 1 &&
    p.intervals.every((n) => Number.isFinite(n) && n >= 0)
  );
}

/* ---------- pure math helpers -------------------------------------------- */

const sum = (arr) => arr.reduce((acc, n) => acc + n, 0);
const mean = (arr) => (arr.length ? sum(arr) / arr.length : 0);
const round1 = (n) => Math.round(n * 10) / 10;

/** Flight times between consecutive keystrokes. */
function getIntervals(timestamps) {
  const deltas = [];
  for (let i = 1; i < timestamps.length; i++) {
    deltas.push(timestamps[i] - timestamps[i - 1]);
  }
  return deltas;
}

/** Average several enrollment rounds, gap by gap. */
function averageRounds(rounds) {
  const length = rounds[0].length;
  return Array.from({ length }, (_, i) => round1(mean(rounds.map((r) => r[i]))));
}

/** Normalized mode: rescale the attempt so its total time equals the profile's. */
function normalizeTo(expected, actual) {
  const total = sum(actual);
  if (total === 0) return actual.slice();
  const k = sum(expected) / total;
  return actual.map((v) => v * k);
}

/**
 * Similarity of ONE gap, from 0 to 1:
 *   score = max(0, 1 - |actual - expected| / max(expected, 30ms))
 * Example: expected 200ms, actual 300ms -> 1 - 100/200 = 0.5
 */
function gapScore(expected, actual) {
  const base = Math.max(expected, MIN_EXPECTED_MS);
  return Math.max(0, 1 - Math.abs(actual - expected) / base);
}

/**
 * Score a (possibly partial) attempt against the profile.
 * Overall similarity % = average gap score x 100.
 * The tolerance slider does NOT change this number, only the pass mark.
 */
function scoreAttempt(expected, actual, normalized) {
  const exp = expected.slice(0, actual.length);
  const adjusted = normalized ? normalizeTo(exp, actual) : actual.slice();
  const gaps = exp.map((e, i) => gapScore(e, adjusted[i]));
  return { adjusted, gaps, similarity: mean(gaps) * 100 };
}

/** Pass mark for a tolerance setting: tolerance 30% -> need 70% similarity. */
const requiredSimilarity = (tolerancePct) => 100 - tolerancePct;

/* ---------- keystroke tracker --------------------------------------------
   Keeps `stamps` (one performance.now() value per character) aligned with
   input.value at all times.
   - keydown   : remembers the time of a real, non-repeated character key.
   - input     : the single place where stamps grow/shrink to match the text.
   That split is what keeps Backspace, Shift, IME and selection edits in sync.
   ------------------------------------------------------------------------- */

function createTracker(input, onChange) {
  let stamps = [];
  let pendingTs = null;
  let prevValue = '';
  const noop = () => {};
  const notify = onChange || noop;

  function reset(silent) {
    stamps = [];
    pendingTs = null;
    prevValue = '';
    input.value = '';
    if (!silent) notify();
  }

  input.addEventListener('keydown', (event) => {
    // Backspace (even held down): let the browser delete; the input handler
    // pops one stamp per deleted character, so timing stays in sync.
    if (event.key === 'Backspace') {
      pendingTs = null;
      return;
    }
    // Any other held-down key fires repeated keydowns; they are not new
    // keystrokes, so ignore them.
    if (event.repeat) {
      event.preventDefault();
      return;
    }
    // Only keys that produce one character count. "Shift", "Control", arrows
    // and Enter have names longer than 1 char, so holding Shift for a capital
    // records the "A" keydown once, never the Shift press itself.
    const producesChar = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
    if (producesChar) pendingTs = performance.now();
  });

  input.addEventListener('input', () => {
    const value = input.value;

    // Edit in the middle / replaced selection: timing history is no longer
    // trustworthy, so start the attempt over from what is in the box.
    const isAppendOrTrim = value.startsWith(prevValue) || prevValue.startsWith(value);
    if (!isAppendOrTrim) stamps = [];

    // Shrink (Backspace, Ctrl+Backspace, cut, clear): drop trailing stamps.
    while (stamps.length > value.length) stamps.pop();

    // Grow (typing): the new character gets the keydown time. Extra characters
    // (IME or autofill, no keydown of their own) fall back to "now".
    while (stamps.length < value.length) {
      stamps.push(pendingTs !== null ? pendingTs : performance.now());
      pendingTs = null;
    }

    prevValue = value;
    notify();
  });

  // Input hygiene: no paste, drop, cut or copy.
  ['paste', 'drop', 'cut', 'copy'].forEach((type) => {
    input.addEventListener(type, (event) => event.preventDefault());
  });
  input.addEventListener('beforeinput', (event) => {
    const blocked = ['insertFromPaste', 'insertFromPasteAsQuotation', 'insertFromDrop', 'insertFromYank'];
    if (blocked.includes(event.inputType)) event.preventDefault();
  });

  return {
    reset,
    get value() { return input.value; },
    get stamps() { return stamps.slice(); },
    get intervals() { return getIntervals(stamps); },
    get isSynced() { return stamps.length === input.value.length; },
  };
}

/* ---------- DOM refs ----------------------------------------------------- */

const els = {
  tabEnroll: $('#tab-enroll'),
  tabUnlock: $('#tab-unlock'),
  badge: $('#profile-badge'),
  enrollSection: $('#enroll-section'),
  unlockSection: $('#unlock-section'),
  enrollForm: $('#enroll-form'),
  enrollInput: $('#enroll-input'),
  enrollStatus: $('#enroll-status'),
  enrollRestart: $('#enroll-restart'),
  rounds: document.querySelectorAll('.rounds li'),
  unlockForm: $('#unlock-form'),
  unlockInput: $('#unlock-input'),
  unlockEmpty: $('#unlock-empty'),
  unlockClear: $('#unlock-clear'),
  tolerance: $('#tolerance'),
  tolValue: $('#tol-value'),
  tolNeeded: $('#tol-needed'),
  normalized: $('#normalized'),
  result: $('#result'),
  bars: $('#bars'),
  history: $('#history'),
  historyClear: $('#history-clear'),
  profileDelete: $('#profile-delete'),
};

/* ---------- app state ---------------------------------------------------- */

let mode = 'enroll';
let profile = (() => {
  const saved = loadJSON(PROFILE_KEY, null);
  return isValidProfile(saved) ? saved : null;
})();
let history = (() => {
  const saved = loadJSON(HISTORY_KEY, []);
  return Array.isArray(saved) ? saved.slice(0, HISTORY_LIMIT) : [];
})();
let enrollment = { passphrase: null, rounds: [] };
let lastAttempt = null; // { text, raw } of the most recent submitted unlock attempt

const enrollTracker = createTracker(els.enrollInput, () => renderBars());
const unlockTracker = createTracker(els.unlockInput, () => renderBars());

/* ---------- cadence bar -------------------------------------------------- */

function displayChar(ch) {
  return ch === ' ' ? '\u2423' : ch;
}

function renderBars() {
  let expected = [];
  let actual = [];
  let label = '';
  let normalized = false;

  if (mode === 'enroll') {
    expected = enrollment.rounds.length ? averageRounds(enrollment.rounds) : [];
    actual = enrollTracker.intervals;
    label = enrollTracker.value || enrollment.passphrase || '';
  } else if (profile) {
    normalized = els.normalized.checked;
    expected = profile.intervals;
    label = profile.passphrase;
    if (unlockTracker.stamps.length > 1) {
      actual = unlockTracker.intervals;
    } else if (lastAttempt) {
      actual = lastAttempt.raw;
    }
  }

  const shown = actual.length ? scoreAttempt(expected, actual, normalized) : null;
  const shownActual = shown ? shown.adjusted : [];
  const count = Math.max(expected.length, actual.length);
  const maxValue = Math.max(1, ...expected, ...shownActual);

  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const e = expected[i];
    const a = shownActual[i];
    const col = document.createElement('div');
    col.className = 'gap';

    const pair = document.createElement('div');
    pair.className = 'pair';

    const expBar = document.createElement('span');
    expBar.className = 'bar exp';
    expBar.style.setProperty('--e', e === undefined ? 0 : ((e / maxValue) * 100).toFixed(1));

    const actBar = document.createElement('span');
    actBar.className = 'bar act';
    actBar.style.setProperty('--a', a === undefined ? 0 : ((a / maxValue) * 100).toFixed(1));
    actBar.style.setProperty('--match', e !== undefined && a !== undefined ? gapScore(e, a).toFixed(3) : 0);
    if (a === undefined) actBar.style.visibility = 'hidden';

    pair.append(expBar, actBar);

    const name = document.createElement('span');
    name.className = 'gap-label';
    name.textContent = displayChar(label[i] || '') + displayChar(label[i + 1] || '');

    const ms = document.createElement('span');
    ms.className = 'gap-ms';
    ms.textContent = a !== undefined ? Math.round(a) + 'ms' : e !== undefined ? Math.round(e) + 'ms' : '';

    col.append(pair, name, ms);
    frag.append(col);
  }
  els.bars.replaceChildren(frag);

  els.bars.setAttribute(
    'aria-label',
    count
      ? `Cadence comparison with ${count} gaps. Expected: ${expected.map(Math.round).join(', ')} milliseconds. Yours: ${
          shownActual.length ? shownActual.map(Math.round).join(', ') : 'none yet'
        }.`
      : 'No timing data yet'
  );
}

/* ---------- enrollment --------------------------------------------------- */

function setEnrollStatus(text, tone) {
  els.enrollStatus.textContent = text;
  if (tone) els.enrollStatus.dataset.tone = tone;
  else delete els.enrollStatus.dataset.tone;
}

function renderRounds() {
  els.rounds.forEach((li, i) => {
    li.dataset.done = String(i < enrollment.rounds.length);
  });
}

function resetEnrollment(message) {
  enrollment = { passphrase: null, rounds: [] };
  enrollTracker.reset(true);
  renderRounds();
  setEnrollStatus(message || 'Type your passphrase to begin.');
  renderBars();
}

els.enrollForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = enrollTracker.value;

  if (text.length < MIN_PASSPHRASE_LENGTH) {
    setEnrollStatus(`Use at least ${MIN_PASSPHRASE_LENGTH} characters so there is a rhythm to measure.`, 'bad');
    return;
  }
  if (text.length > MAX_PASSPHRASE_LENGTH) {
    setEnrollStatus(`Keep it under ${MAX_PASSPHRASE_LENGTH} characters.`, 'bad');
    return;
  }
  if (enrollment.passphrase !== null && text !== enrollment.passphrase) {
    enrollTracker.reset();
    setEnrollStatus('That did not match the first round. Type the same passphrase again.', 'bad');
    return;
  }
  if (!enrollTracker.isSynced || enrollTracker.stamps.length !== text.length) {
    enrollTracker.reset();
    setEnrollStatus('Timing was interrupted (for example by editing mid-word). Try that round again.', 'bad');
    return;
  }

  if (enrollment.passphrase === null) enrollment.passphrase = text;
  enrollment.rounds.push(enrollTracker.intervals);
  enrollTracker.reset(true);
  renderRounds();

  if (enrollment.rounds.length < REQUIRED_ROUNDS) {
    const left = REQUIRED_ROUNDS - enrollment.rounds.length;
    setEnrollStatus(`Round ${enrollment.rounds.length} saved. ${left} more to go.`, 'good');
    renderBars();
    return;
  }

  // All rounds done: build and persist the profile.
  const candidate = {
    passphrase: enrollment.passphrase,
    intervals: averageRounds(enrollment.rounds),
    rounds: REQUIRED_ROUNDS,
    createdAt: new Date().toISOString(),
  };
  if (!saveJSON(PROFILE_KEY, candidate)) {
    setEnrollStatus('Could not save to localStorage (private mode or storage full).', 'bad');
    return;
  }
  profile = candidate;
  lastAttempt = null;
  resetEnrollment('Profile saved. Switching to Unlock.');
  updateProfileBadge();
  setMode('unlock');
});

els.enrollRestart.addEventListener('click', () => {
  resetEnrollment();
  els.enrollInput.focus();
});

/* ---------- unlock ------------------------------------------------------- */

function currentTolerance() {
  return Number(els.tolerance.value);
}

function updateToleranceLabels() {
  const tol = currentTolerance();
  els.tolValue.textContent = tol + '%';
  els.tolNeeded.textContent = requiredSimilarity(tol) + '%';
}

function setResult(state, title, detail) {
  els.result.dataset.state = state;
  els.result.replaceChildren();
  const t = document.createElement('span');
  t.className = 'result-title';
  t.textContent = title;
  const d = document.createElement('span');
  d.className = 'result-detail';
  d.textContent = detail;
  els.result.append(t, d);
}

/** Pure verdict for the last attempt under the current slider / mode. */
function judge(attempt) {
  const tol = currentTolerance();
  const needed = requiredSimilarity(tol);
  if (attempt.text !== profile.passphrase) {
    return { granted: false, textOk: false, similarity: 0, needed };
  }
  const { similarity } = scoreAttempt(profile.intervals, attempt.raw, els.normalized.checked);
  return { granted: similarity >= needed, textOk: true, similarity, needed };
}

function renderVerdict() {
  if (!profile || !lastAttempt) {
    setResult('idle', 'Waiting for an attempt', 'Type your passphrase and press Enter.');
    return;
  }
  const v = judge(lastAttempt);
  const modeName = els.normalized.checked ? 'normalized' : 'strict';
  if (!v.textOk) {
    setResult('denied', 'Access denied', 'The passphrase text does not match. Rhythm match: 0%.');
  } else if (v.granted) {
    setResult('granted', 'Unlocked', `Rhythm match ${v.similarity.toFixed(1)}% (needed ${v.needed}%, ${modeName} mode).`);
  } else {
    setResult('denied', 'Access denied', `Rhythm match ${v.similarity.toFixed(1)}% (needed ${v.needed}%, ${modeName} mode).`);
  }
}

els.unlockForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!profile) return;

  const text = unlockTracker.value;
  if (!text) {
    setResult('idle', 'Nothing typed', 'Type your passphrase, then press Enter.');
    return;
  }
  if (!unlockTracker.isSynced) {
    unlockTracker.reset(true);
    setResult('denied', 'Timing interrupted', 'Editing in the middle of the word breaks the rhythm. Type it again from the start.');
    return;
  }

  lastAttempt = { text, raw: unlockTracker.intervals };
  const v = judge(lastAttempt);

  history.unshift({
    at: Date.now(),
    similarity: round1(v.similarity),
    granted: v.granted,
    textOk: v.textOk,
    mode: els.normalized.checked ? 'normalized' : 'strict',
    tolerance: currentTolerance(),
  });
  history = history.slice(0, HISTORY_LIMIT);
  saveJSON(HISTORY_KEY, history);

  unlockTracker.reset(true);
  renderVerdict();
  renderHistory();
  renderBars();
});

els.unlockClear.addEventListener('click', () => {
  unlockTracker.reset(true);
  lastAttempt = null;
  renderVerdict();
  renderBars();
  els.unlockInput.focus();
});

els.tolerance.addEventListener('input', () => {
  updateToleranceLabels();
  renderVerdict(); // same similarity, new pass mark
});

els.normalized.addEventListener('change', () => {
  renderVerdict();
  renderBars();
});

/* ---------- history & profile management -------------------------------- */

function renderHistory() {
  els.history.replaceChildren();
  if (!history.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No attempts yet.';
    els.history.append(li);
    return;
  }
  history.forEach((h) => {
    const li = document.createElement('li');

    const tag = document.createElement('span');
    tag.className = 'tag ' + (h.granted ? 'ok' : 'no');
    tag.textContent = h.granted ? 'Unlocked' : 'Denied';

    const score = document.createElement('span');
    score.className = 'score';
    score.textContent = h.textOk ? h.similarity.toFixed(1) + '% match' : 'Wrong passphrase';

    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = `${h.mode}, tolerance ${h.tolerance}%, ${new Date(h.at).toLocaleTimeString()}`;

    li.append(tag, score, meta);
    els.history.append(li);
  });
}

els.historyClear.addEventListener('click', () => {
  history = [];
  saveJSON(HISTORY_KEY, history);
  renderHistory();
});

els.profileDelete.addEventListener('click', () => {
  if (!profile) return;
  if (!window.confirm('Delete your saved rhythm profile?')) return;
  try { localStorage.removeItem(PROFILE_KEY); } catch (err) { /* ignore */ }
  profile = null;
  lastAttempt = null;
  unlockTracker.reset(true);
  updateProfileBadge();
  setMode('enroll');
});

function updateProfileBadge() {
  els.badge.dataset.on = String(Boolean(profile));
  els.badge.textContent = profile
    ? `Profile saved (${profile.passphrase.length} characters)`
    : 'No profile saved';
}

/* ---------- mode switching ---------------------------------------------- */

function setMode(next) {
  mode = next;
  const unlocking = next === 'unlock';
  els.tabEnroll.setAttribute('aria-pressed', String(!unlocking));
  els.tabUnlock.setAttribute('aria-pressed', String(unlocking));
  els.enrollSection.hidden = unlocking;
  els.unlockSection.hidden = !unlocking;

  if (unlocking) {
    els.unlockEmpty.hidden = Boolean(profile);
    els.unlockForm.hidden = !profile;
    els.result.hidden = !profile;
    renderVerdict();
    if (profile) els.unlockInput.focus();
  } else {
    els.enrollInput.focus();
  }
  renderBars();
}

els.tabEnroll.addEventListener('click', () => setMode('enroll'));
els.tabUnlock.addEventListener('click', () => setMode('unlock'));

/* ---------- boot --------------------------------------------------------- */

updateToleranceLabels();
updateProfileBadge();
renderRounds();
renderHistory();
setMode(profile ? 'unlock' : 'enroll');