import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';
import { refreshLibrary } from './library.js';

const LETTERS = ['A', 'B', 'C', 'D'];
const STORAGE_KEY_ORDER = 'syntax3b_quiz_order';
const STORAGE_KEY_AUTO_NEXT = 'syntax3b_auto_next';
const STORAGE_KEY_PROG_PREFIX = 'syntax3b_prog_';
const AUTO_NEXT_DELAY_MS = 650;

let keyboardListenerAttached = false;
let sessionListenerAttached = false;
let autoNextTimeoutId = null;
let quizTimerIntervalId = null;
let answerStreak = 0;
let quizSearchQuery = '';
let mobilePillsExpanded = false;

function readStorage(key, fallback) {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

function removeStorage(key) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

function getProgressKey(userId, reviewerId) {
  if (!userId || !reviewerId) return null;
  return `${STORAGE_KEY_PROG_PREFIX}${userId}_${reviewerId}`;
}

function getCurrentElapsedSeconds() {
  if (state.quizStartedAt) {
    return Math.max(0, Math.floor((Date.now() - state.quizStartedAt) / 1000));
  }
  return Math.max(0, Math.floor(Number(state.quizElapsedSec) || 0));
}

function clearQuizProgress(reviewerId = state.activeQuiz?.id) {
  const key = getProgressKey(state.currentUser?.id, reviewerId);
  if (!key) return;
  removeStorage(key);
}

function saveQuizProgress() {
  const userId = state.currentUser?.id;
  const reviewer = state.activeQuiz;
  if (!userId || !reviewer?.id) return;

  const items = getActiveItems();
  const answeredCount = Object.keys(state.userAnswers || {}).length;
  if (items.length === 0 || answeredCount <= 0 || answeredCount >= items.length) {
    clearQuizProgress(reviewer.id);
    return;
  }

  const key = getProgressKey(userId, reviewer.id);
  if (!key) return;

  const payload = {
    questionCount: (reviewer.questions || []).length,
    quizOrder: state.quizOrder === 'random' ? 'random' : 'normal',
    retryMissedOnly: Boolean(state.retryMissedOnly),
    drillMode: state.drillMode || null,
    drillOrigIndices: isDrillRun() ? items.map(it => it.origIndex) : null,
    itemSpecs: items.map(it => ({
      origIndex: it.origIndex,
      optionOrder: getOptionOrder(it).slice()
    })),
    userAnswers: { ...state.userAnswers },
    currentQIndex: state.currentQIndex,
    elapsedSeconds: getCurrentElapsedSeconds(),
    flaggedOrigIndices: Array.from(getFlaggedSet())
  };

  try {
    writeStorage(key, JSON.stringify(payload));
  } catch {
    // Ignore serialization or storage errors
  }
}

function isValidOptionOrder(optionOrder) {
  if (!Array.isArray(optionOrder) || optionOrder.length !== 4) return false;
  const set = new Set(optionOrder);
  return set.size === 4 && LETTERS.every(l => set.has(l));
}

function loadQuizProgress(userId, reviewerId, questions) {
  const key = getProgressKey(userId, reviewerId);
  if (!key || !Array.isArray(questions) || questions.length === 0) return null;

  const raw = readStorage(key, null);
  if (!raw) return null;

  try {
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') {
      removeStorage(key);
      return null;
    }
    if (saved.questionCount !== questions.length) {
      removeStorage(key);
      return null;
    }
    if (!Array.isArray(saved.itemSpecs) || saved.itemSpecs.length === 0 || saved.itemSpecs.length > questions.length) {
      removeStorage(key);
      return null;
    }

    const seenOrig = new Set();
    for (const spec of saved.itemSpecs) {
      if (
        !spec ||
        !Number.isInteger(spec.origIndex) ||
        spec.origIndex < 0 ||
        spec.origIndex >= questions.length ||
        seenOrig.has(spec.origIndex) ||
        !isValidOptionOrder(spec.optionOrder)
      ) {
        removeStorage(key);
        return null;
      }
      seenOrig.add(spec.origIndex);
    }

    if (!saved.userAnswers || typeof saved.userAnswers !== 'object') {
      removeStorage(key);
      return null;
    }

    const cleanAnswers = {};
    for (const [idxKey, val] of Object.entries(saved.userAnswers)) {
      const idx = Number(idxKey);
      if (Number.isInteger(idx) && idx >= 0 && idx < saved.itemSpecs.length && LETTERS.includes(val)) {
        cleanAnswers[idx] = val;
      }
    }

    const answeredCount = Object.keys(cleanAnswers).length;
    if (answeredCount <= 0 || answeredCount >= saved.itemSpecs.length) {
      removeStorage(key);
      return null;
    }

    const safeIndex = Number.isInteger(saved.currentQIndex)
      ? Math.max(0, Math.min(saved.itemSpecs.length - 1, saved.currentQIndex))
      : 0;

    const cleanFlags = Array.isArray(saved.flaggedOrigIndices)
      ? saved.flaggedOrigIndices.filter(i => Number.isInteger(i) && i >= 0 && i < questions.length)
      : [];

    const safeElapsed = Math.max(0, Math.floor(Number(saved.elapsedSeconds) || 0));
    const drillMode = saved.drillMode === 'flagged'
      ? 'flagged'
      : (saved.drillMode === 'missed' || saved.retryMissedOnly ? 'missed' : null);

    return {
      quizOrder: saved.quizOrder === 'random' ? 'random' : 'normal',
      drillMode,
      itemSpecs: saved.itemSpecs,
      userAnswers: cleanAnswers,
      answeredCount,
      currentQIndex: safeIndex,
      elapsedSeconds: safeElapsed,
      flaggedOrigIndices: cleanFlags
    };
  } catch {
    removeStorage(key);
    return null;
  }
}

function clearQuizSearch() {
  quizSearchQuery = '';
  const searchInput = document.getElementById('quiz-search');
  if (searchInput) searchInput.value = '';
}

function syncSearchWrap() {
  const wrap = document.getElementById('quiz-search-wrap');
  if (!wrap) return;
  wrap.classList.toggle('hidden', state.quizViewMode !== 'all');
}

function fisherYates(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function shuffleLettersDifferent(prevOrder) {
  let next = fisherYates(LETTERS);
  if (Array.isArray(prevOrder) && prevOrder.length === 4) {
    let attempts = 0;
    while (attempts < 8 && next.every((l, i) => l === prevOrder[i])) {
      next = fisherYates(LETTERS);
      attempts++;
    }
    if (next.every((l, i) => l === prevOrder[i])) {
      [next[0], next[1]] = [next[1], next[0]];
    }
  }
  return next;
}

function isRandomOrder() {
  return state.quizOrder === 'random';
}

function setQuizOrderPreference(order) {
  const normalized = order === 'random' ? 'random' : 'normal';
  state.quizOrder = normalized;
  state.shuffleQuestions = normalized === 'random';
  state.shuffleOptions = normalized === 'random';
  writeStorage(STORAGE_KEY_ORDER, normalized);
}

function setAutoNextPreference(enabled) {
  state.autoNext = Boolean(enabled);
  writeStorage(STORAGE_KEY_AUTO_NEXT, state.autoNext ? 'true' : 'false');
}

function isDrillRun() {
  return Boolean(state.drillMode || state.retryMissedOnly || state.reviewFlaggedOnly);
}

function setDrillMode(mode) {
  state.drillMode = mode || null;
  state.retryMissedOnly = mode === 'missed';
  state.reviewFlaggedOnly = mode === 'flagged';
}

function getFlaggedSet() {
  if (!(state.flaggedQuestions instanceof Set)) {
    state.flaggedQuestions = new Set();
  }
  return state.flaggedQuestions;
}

function clearAutoNextTimer() {
  if (autoNextTimeoutId !== null) {
    clearTimeout(autoNextTimeoutId);
    autoNextTimeoutId = null;
  }
}

function formatDuration(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = n => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function renderTimerDisplay() {
  const timerEl = document.getElementById('quiz-timer');
  if (!timerEl) return;
  timerEl.textContent = `⏱ ${formatDuration(state.quizElapsedSec)}`;
}

function stopQuizTimer() {
  if (quizTimerIntervalId !== null) {
    clearInterval(quizTimerIntervalId);
    quizTimerIntervalId = null;
  }
  if (state.quizStartedAt) {
    state.quizElapsedSec = Math.max(0, Math.floor((Date.now() - state.quizStartedAt) / 1000));
    state.quizStartedAt = null;
  }
  renderTimerDisplay();
}

function resetAndStartQuizTimer(initialSeconds = 0) {
  if (quizTimerIntervalId !== null) {
    clearInterval(quizTimerIntervalId);
    quizTimerIntervalId = null;
  }
  const safeInit = Math.max(0, Math.floor(Number(initialSeconds) || 0));
  state.quizElapsedSec = safeInit;
  const items = getActiveItems();
  if (items.length === 0) {
    state.quizStartedAt = null;
    renderTimerDisplay();
    return;
  }
  state.quizStartedAt = Date.now() - (safeInit * 1000);
  renderTimerDisplay();
  quizTimerIntervalId = setInterval(() => {
    const viewQuiz = document.getElementById('view-quiz');
    if (!state.activeQuiz || !viewQuiz || viewQuiz.classList.contains('hidden')) {
      stopQuizTimer();
      return;
    }
    if (state.quizStartedAt) {
      state.quizElapsedSec = Math.max(0, Math.floor((Date.now() - state.quizStartedAt) / 1000));
      renderTimerDisplay();
    }
  }, 1000);
}

function buildQuizItems(questions, {
  shuffleQuestions = Boolean(state.shuffleQuestions),
  shuffleOptions = Boolean(state.shuffleOptions),
  prevItems = null
} = {}) {
  const sourceEntries = (questions || []).map((entry, idx) => {
    if (entry && typeof entry === 'object' && 'q' in entry && 'origIndex' in entry) {
      return { q: entry.q, origIndex: entry.origIndex };
    }
    return { q: entry, origIndex: idx };
  });

  const prevOptionMap = new Map();
  if (Array.isArray(prevItems)) {
    prevItems.forEach(item => {
      if (item && typeof item.origIndex === 'number' && Array.isArray(item.optionOrder)) {
        prevOptionMap.set(item.origIndex, item.optionOrder);
      }
    });
  }

  const items = sourceEntries.map(({ q, origIndex }) => ({
    q,
    origIndex,
    optionOrder: shuffleOptions
      ? (sourceEntries.length === 1
        ? shuffleLettersDifferent(prevOptionMap.get(origIndex))
        : fisherYates(LETTERS))
      : [...LETTERS]
  }));

  if (!shuffleQuestions || items.length <= 1) {
    return items;
  }

  const prevFirstOrig = Array.isArray(prevItems) && prevItems.length > 0
    ? prevItems[0].origIndex
    : null;
  const prevOrderIds = Array.isArray(prevItems) && prevItems.length === items.length
    ? prevItems.map(item => item.origIndex)
    : null;

  let shuffled = fisherYates(items);
  let attempts = 0;
  const sameAsPrev = (arr) => {
    if (prevFirstOrig !== null && arr[0].origIndex === prevFirstOrig) return true;
    if (prevOrderIds && arr.every((it, idx) => it.origIndex === prevOrderIds[idx])) return true;
    return false;
  };

  while (attempts < 12 && sameAsPrev(shuffled)) {
    shuffled = fisherYates(items);
    attempts++;
  }

  if (prevFirstOrig !== null && shuffled[0].origIndex === prevFirstOrig) {
    const swapIdx = 1 + Math.floor(Math.random() * (shuffled.length - 1));
    [shuffled[0], shuffled[swapIdx]] = [shuffled[swapIdx], shuffled[0]];
  }

  if (prevOrderIds && shuffled.every((it, idx) => it.origIndex === prevOrderIds[idx])) {
    const swapIdx = shuffled.length - 1;
    [shuffled[0], shuffled[swapIdx]] = [shuffled[swapIdx], shuffled[0]];
  }

  return shuffled;
}

function getActiveItems() {
  if (!Array.isArray(state.quizItems)) {
    state.quizItems = buildQuizItems(state.activeQuiz?.questions || []);
  }
  return state.quizItems;
}

function getOptionOrder(item) {
  return Array.isArray(item?.optionOrder) && item.optionOrder.length === 4
    ? item.optionOrder
    : LETTERS;
}

function getDisplayQuestionNumber(item, activeIdx) {
  if (isRandomOrder()) {
    return activeIdx + 1;
  }
  return item.q.number ?? (item.origIndex + 1);
}

function syncOrderButtons() {
  const normalBtn = document.getElementById('btn-order-normal');
  const randomBtn = document.getElementById('btn-order-random');
  const randomActive = isRandomOrder();
  if (normalBtn) {
    normalBtn.className = randomActive ? 'btn-secondary btn-sm' : 'btn-primary btn-sm';
    normalBtn.setAttribute('aria-pressed', String(!randomActive));
  }
  if (randomBtn) {
    randomBtn.className = randomActive ? 'btn-gold btn-sm' : 'btn-secondary btn-sm';
    randomBtn.setAttribute('aria-pressed', String(randomActive));
  }
}

function syncStudyButton() {
  const studyBtn = document.getElementById('btn-study-mode');
  if (!studyBtn) return;
  studyBtn.textContent = `Study Mode: ${state.studyMode ? 'ON' : 'OFF'}`;
  studyBtn.className = state.studyMode ? 'btn-gold btn-sm' : 'btn-secondary btn-sm';
  studyBtn.setAttribute('aria-pressed', String(Boolean(state.studyMode)));
}

function syncAutoNextButton() {
  const autoBtn = document.getElementById('btn-auto-next');
  if (!autoBtn) return;
  autoBtn.textContent = `Auto-Next: ${state.autoNext ? 'ON' : 'OFF'}`;
  autoBtn.className = state.autoNext ? 'btn-primary btn-sm' : 'btn-secondary btn-sm';
  autoBtn.setAttribute('aria-pressed', String(Boolean(state.autoNext)));
}

function syncFlaggedButton() {
  const flagBtn = document.getElementById('btn-review-flagged');
  if (!flagBtn) return;
  const count = getFlaggedSet().size;
  flagBtn.textContent = `Review Flagged (${count})`;
  flagBtn.classList.toggle('hidden', count === 0);
}

function syncViewButtons() {
  const singleBtn = document.getElementById('btn-view-single');
  const allBtn = document.getElementById('btn-view-all');
  const isSingle = state.quizViewMode === 'single';
  if (singleBtn) {
    singleBtn.className = isSingle ? 'btn-primary btn-sm' : 'btn-secondary btn-sm';
    singleBtn.setAttribute('aria-pressed', String(isSingle));
  }
  if (allBtn) {
    allBtn.className = isSingle ? 'btn-secondary btn-sm' : 'btn-primary btn-sm';
    allBtn.setAttribute('aria-pressed', String(!isSingle));
  }
}

function syncPillsCollapse(total = getActiveItems().length) {
  const pillsEl = document.getElementById('quiz-pills');
  const toggleBtn = document.getElementById('btn-toggle-pills');
  const answeredCount = Object.keys(state.userAnswers || {}).length;
  const shouldCollapse = !mobilePillsExpanded && total > 10;

  if (pillsEl) {
    pillsEl.classList.toggle('collapsed-mobile', shouldCollapse);
  }
  if (toggleBtn) {
    toggleBtn.classList.toggle('hidden', total <= 10);
    toggleBtn.textContent = mobilePillsExpanded
      ? `Hide Question Map (${total}) ▴`
      : `Question Map (${answeredCount}/${total}) ▾`;
    toggleBtn.setAttribute('aria-expanded', String(mobilePillsExpanded));
  }
}

function updateQuizMeta() {
  const metaEl = document.getElementById('quiz-meta');
  if (!metaEl || !state.activeQuiz) return;
  const subject = state.activeQuiz.subject || 'General';
  const totalOriginal = (state.activeQuiz.questions || []).length;
  const activeCount = getActiveItems().length;
  const parts = [subject];

  if (state.drillMode === 'missed') {
    parts.push(`Retry Missed Drill (${activeCount} of ${totalOriginal})`);
  } else if (state.drillMode === 'flagged') {
    parts.push(`Review Flagged Drill (${activeCount} of ${totalOriginal})`);
  } else {
    parts.push(`${totalOriginal} Verbatim Questions`);
  }

  parts.push(isRandomOrder() ? 'Random Order' : 'Normal Order');

  metaEl.textContent = parts.join(' • ');
}

function makeDownloadFilename(title, ext) {
  const safeBase = String(title || 'reviewer')
    .replace(/[^a-z0-9]+/gi, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  return `${safeBase || 'reviewer'}.${ext}`;
}

function hideSummary() {
  const summaryEl = document.getElementById('quiz-summary');
  if (!summaryEl) return;
  summaryEl.classList.add('hidden');
  summaryEl.innerHTML = '';
}

function startFlaggedDrill() {
  if (!state.activeQuiz) return;
  const flaggedSet = getFlaggedSet();
  const flaggedEntries = (state.activeQuiz.questions || [])
    .map((q, origIndex) => ({ q, origIndex }))
    .filter(({ origIndex }) => flaggedSet.has(origIndex));

  if (flaggedEntries.length === 0) {
    showToast('No flagged questions to review.', 'info');
    return;
  }

  clearAutoNextTimer();
  answerStreak = 0;
  setDrillMode('flagged');
  state.quizItems = buildQuizItems(flaggedEntries, {
    shuffleQuestions: state.shuffleQuestions,
    shuffleOptions: state.shuffleOptions
  });
  state.userAnswers = {};
  state.currentQIndex = 0;
  clearQuizProgress();
  hideSummary();
  resetAndStartQuizTimer();
  renderQuiz();
  showToast(
    `Starting Review Flagged drill (${state.quizItems.length} question${state.quizItems.length === 1 ? '' : 's'}).`,
    'info'
  );
}

function toggleFlagForOrigIndex(origIndex) {
  const flagged = getFlaggedSet();
  if (flagged.has(origIndex)) {
    flagged.delete(origIndex);
  } else {
    flagged.add(origIndex);
  }
  syncFlaggedButton();
  saveQuizProgress();
  renderQuiz();
}

function findNextUnansweredIndex(items, fromIdx) {
  for (let i = fromIdx + 1; i < items.length; i++) {
    if (!state.userAnswers[i]) return i;
  }
  for (let i = 0; i < fromIdx; i++) {
    if (!state.userAnswers[i]) return i;
  }
  return -1;
}

function renderSummary(items, correctCount) {
  const summaryEl = document.getElementById('quiz-summary');
  if (!summaryEl) return;

  const total = items.length;
  const answeredCount = Object.keys(state.userAnswers).length;
  if (total === 0 || answeredCount < total) {
    hideSummary();
    return;
  }

  const pct = Math.round((correctCount / total) * 100);
  let badgeClass = 'badge-locked';
  let badgeLabel = 'Needs Review';
  if (pct === 100) {
    badgeClass = 'badge-admin';
    badgeLabel = 'Sovereign Mastery';
  } else if (pct >= 80) {
    badgeClass = 'badge-user';
    badgeLabel = 'Passed • Distinction';
  } else if (pct >= 60) {
    badgeClass = 'badge-user';
    badgeLabel = 'Passed';
  }

  const missedEntries = items
    .map((item, itemIdx) => ({
      item,
      itemIdx,
      picked: state.userAnswers[itemIdx]
    }))
    .filter(entry => entry.picked !== entry.item.q.answer);

  const flaggedCount = getFlaggedSet().size;

  const missedHtml = missedEntries.length > 0
    ? `
      <div style="margin-top:14px;">
        <div style="font-size:0.84rem; font-weight:700; color:var(--text-steel); margin-bottom:8px;">
          Missed Questions Review (${missedEntries.length})
        </div>
        <div style="max-height:280px; overflow-y:auto; display:flex; flex-direction:column; gap:10px; padding-right:4px;">
          ${missedEntries.map(({ item, itemIdx, picked }) => {
            const optionOrder = getOptionOrder(item);
            const pickedDispIdx = optionOrder.indexOf(picked);
            const correctDispIdx = optionOrder.indexOf(item.q.answer);
            const pickedDispLetter = pickedDispIdx >= 0 ? LETTERS[pickedDispIdx] : picked;
            const correctDispLetter = correctDispIdx >= 0 ? LETTERS[correctDispIdx] : item.q.answer;
            const qNum = getDisplayQuestionNumber(item, itemIdx);
            const pickedText = item.q.options?.[picked] ?? '';
            const correctText = item.q.options?.[item.q.answer] ?? '';
            return `
              <div style="background:var(--bg-obsidian); border:1px solid var(--border-titanium); border-radius:9px; padding:12px;">
                <div style="font-size:0.9rem; font-weight:600; color:var(--text-silver); margin-bottom:6px; white-space:pre-wrap;">${escapeHtml(qNum)}. ${escapeHtml(item.q.question)}</div>
                <div style="font-size:0.83rem; color:#fca5a5; margin-bottom:3px; white-space:pre-wrap;">Your answer: <strong>${escapeHtml(pickedDispLetter)}.</strong> ${escapeHtml(pickedText)}</div>
                <div style="font-size:0.83rem; color:#a7f3d0; white-space:pre-wrap;">Correct answer: <strong>${escapeHtml(correctDispLetter)}.</strong> ${escapeHtml(correctText)}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `
    : `
      <div style="margin-top:12px; font-size:0.88rem; color:var(--doom-glow); font-weight:600;">
        Perfect score — zero missed questions!
      </div>
    `;

  let drillBadge = '';
  let drillSubtext = '';
  if (state.drillMode === 'missed') {
    drillBadge = `<span class="badge badge-admin" style="margin-left:6px;">Retry Missed Drill</span>`;
    drillSubtext = `<div style="font-size:0.8rem; color:var(--text-steel); margin-top:4px;">Targeted Retry Missed session complete (practice drill — full quiz record unchanged).</div>`;
  } else if (state.drillMode === 'flagged') {
    drillBadge = `<span class="badge badge-admin" style="margin-left:6px;">Review Flagged Drill</span>`;
    drillSubtext = `<div style="font-size:0.8rem; color:var(--text-steel); margin-top:4px;">Targeted Review Flagged session complete (practice drill — full quiz record unchanged).</div>`;
  }

  const timeFormatted = formatDuration(state.quizElapsedSec);

  summaryEl.classList.remove('hidden');
  summaryEl.innerHTML = `
    <div class="card" style="margin-bottom:18px; border-top:3px solid ${pct >= 60 ? 'var(--doom-glow)' : 'var(--crimson-alert)'};">
      <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px;">
        <div>
          <div style="display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-bottom:6px;">
            <span class="badge ${badgeClass}">${badgeLabel}</span>
            ${drillBadge}
          </div>
          <h3 style="font-size:1.25rem; color:var(--text-silver);">
            Final Score: ${correctCount} / ${total} (${pct}%)
          </h3>
          <div style="font-size:0.83rem; color:var(--sovereign-gold); font-weight:600; margin-top:3px;">
            ⏱ Completed in ${escapeHtml(timeFormatted)}
          </div>
          ${drillSubtext}
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:8px;">
          ${missedEntries.length > 0
            ? `<button type="button" id="btn-retry-missed" class="btn-gold btn-sm">Retry Missed Only (${missedEntries.length})</button>`
            : ''}
          ${flaggedCount > 0
            ? `<button type="button" id="btn-review-flagged-summary" class="btn-gold btn-sm">Review Flagged (${flaggedCount})</button>`
            : ''}
          <button type="button" id="btn-summary-restart" class="btn-primary btn-sm">Restart Full Quiz</button>
        </div>
      </div>
      ${missedHtml}
    </div>
  `;

  const retryBtn = document.getElementById('btn-retry-missed');
  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      clearAutoNextTimer();
      answerStreak = 0;
      setDrillMode('missed');
      state.quizItems = buildQuizItems(
        missedEntries.map(({ item }) => ({ q: item.q, origIndex: item.origIndex })),
        {
          shuffleQuestions: state.shuffleQuestions,
          shuffleOptions: state.shuffleOptions
        }
      );
      state.userAnswers = {};
      state.currentQIndex = 0;
      clearQuizProgress();
      hideSummary();
      resetAndStartQuizTimer();
      renderQuiz();
      showToast(`Starting Retry Missed drill (${state.quizItems.length} question${state.quizItems.length === 1 ? '' : 's'}).`, 'info');
    });
  }

  const reviewFlaggedSummaryBtn = document.getElementById('btn-review-flagged-summary');
  if (reviewFlaggedSummaryBtn) {
    reviewFlaggedSummaryBtn.addEventListener('click', () => {
      startFlaggedDrill();
    });
  }

  const restartBtn = document.getElementById('btn-summary-restart');
  if (restartBtn) {
    restartBtn.addEventListener('click', () => {
      restartFullQuiz();
    });
  }
}

function restartFullQuiz({ silentToast = false } = {}) {
  if (!state.activeQuiz) return;
  clearAutoNextTimer();
  answerStreak = 0;
  clearQuizProgress();
  const prevItems = getActiveItems();
  setDrillMode(null);
  state.userAnswers = {};
  state.currentQIndex = 0;
  state.quizItems = buildQuizItems(state.activeQuiz.questions || [], {
    shuffleQuestions: state.shuffleQuestions,
    shuffleOptions: state.shuffleOptions,
    prevItems: isRandomOrder() ? prevItems : null
  });
  hideSummary();
  resetAndStartQuizTimer();
  renderQuiz();
  if (!silentToast && isRandomOrder()) {
    showToast('Quiz reset with a new random order!', 'info');
  }
}

export async function openQuizById(id) {
  try {
    const data = await api(`/api/reviewers/${id}`);
    clearAutoNextTimer();
    stopQuizTimer();
    answerStreak = 0;
    mobilePillsExpanded = false;
    clearQuizSearch();

    const savedOrder = readStorage(STORAGE_KEY_ORDER, 'normal') === 'random' ? 'random' : 'normal';
    const savedAutoNext = readStorage(STORAGE_KEY_AUTO_NEXT, 'false') === 'true';

    state.activeQuiz = data.reviewer;
    state.studyMode = false;
    state.quizViewMode = 'single';
    setAutoNextPreference(savedAutoNext);

    const questions = state.activeQuiz.questions || [];
    const restored = loadQuizProgress(state.currentUser?.id, state.activeQuiz.id, questions);
    let initialElapsedSec = 0;

    if (restored) {
      state.quizOrder = restored.quizOrder;
      state.shuffleQuestions = restored.quizOrder === 'random';
      state.shuffleOptions = restored.quizOrder === 'random';
      setDrillMode(restored.drillMode);
      state.quizItems = restored.itemSpecs.map(spec => ({
        q: questions[spec.origIndex],
        origIndex: spec.origIndex,
        optionOrder: spec.optionOrder.slice()
      }));
      state.userAnswers = restored.userAnswers;
      state.currentQIndex = restored.currentQIndex;
      state.flaggedQuestions = new Set(restored.flaggedOrigIndices);
      initialElapsedSec = restored.elapsedSeconds;
    } else {
      state.userAnswers = {};
      state.currentQIndex = 0;
      state.flaggedQuestions = new Set();
      setQuizOrderPreference(savedOrder);
      setDrillMode(null);
      state.quizItems = buildQuizItems(questions);
    }

    document.getElementById('workspace-tabs').classList.add('hidden');
    ['library', 'creator', 'admin'].forEach(v => document.getElementById('view-' + v).classList.add('hidden'));
    document.getElementById('view-quiz').classList.remove('hidden');

    document.getElementById('quiz-title').textContent = state.activeQuiz.title;
    syncStudyButton();
    syncViewButtons();
    syncOrderButtons();
    syncAutoNextButton();
    syncFlaggedButton();
    syncSearchWrap();
    hideSummary();
    resetAndStartQuizTimer(initialElapsedSec);

    renderQuiz();
    window.scrollTo({ top: 0, behavior: 'instant' });

    if (restored) {
      showToast(`Resumed progress (${restored.answeredCount}/${state.quizItems.length})!`, 'info');
    }
  } catch (err) {
    showToast(err?.message || 'Failed to open reviewer.', 'error');
  }
}

export function renderQuiz() {
  if (!state.activeQuiz) return;
  const items = getActiveItems();
  const total = items.length;
  const answeredCount = Object.keys(state.userAnswers).length;
  const correctCount = items.filter((item, idx) => state.userAnswers[idx] === item.q.answer).length;
  const flaggedSet = getFlaggedSet();

  updateQuizMeta();
  syncFlaggedButton();

  const scoreText = answeredCount >= 1
    ? `Score: ${correctCount} / ${total} (${Math.round((correctCount / answeredCount) * 100)}% accuracy)`
    : `Score: ${correctCount} / ${total}`;
  const scoreEl = document.getElementById('quiz-score-text');
  scoreEl.textContent = scoreText;
  if (answerStreak >= 2) {
    const streakEl = document.createElement('span');
    streakEl.className = 'quiz-streak-pill';
    streakEl.textContent = `• 🔥 ${answerStreak} streak`;
    scoreEl.appendChild(document.createTextNode(' '));
    scoreEl.appendChild(streakEl);
  }
  document.getElementById('quiz-answered-text').textContent =
    `Answered: ${answeredCount} / ${total} (${total > 0 ? Math.round((answeredCount / total) * 100) : 0}%)`;
  document.getElementById('quiz-progress').style.width = `${total > 0 ? (answeredCount / total) * 100 : 0}%`;
  renderTimerDisplay();
  syncSearchWrap();

  // Numbered Navigator Pills
  const pillsEl = document.getElementById('quiz-pills');
  pillsEl.innerHTML = '';
  items.forEach((item, idx) => {
    const p = document.createElement('button');
    p.type = 'button';
    p.className = 'pill';
    if (state.quizViewMode === 'single' && idx === state.currentQIndex) p.classList.add('active');
    const picked = state.userAnswers[idx];
    if (picked) {
      p.classList.add(picked === item.q.answer ? 'correct' : 'wrong');
    }
    if (flaggedSet.has(item.origIndex)) {
      p.classList.add('flagged');
    }
    const origNum = item.q.number ?? (item.origIndex + 1);
    if (isRandomOrder()) {
      p.textContent = idx + 1;
      p.title = `Original #${origNum}${flaggedSet.has(item.origIndex) ? ' (Flagged)' : ''}`;
    } else {
      p.textContent = origNum;
      if (flaggedSet.has(item.origIndex)) {
        p.title = `Question #${origNum} (Flagged)`;
      }
    }
    p.addEventListener('click', () => {
      clearAutoNextTimer();
      state.quizViewMode = 'single';
      state.currentQIndex = idx;
      clearQuizSearch();
      syncViewButtons();
      saveQuizProgress();
      renderQuiz();
    });
    pillsEl.appendChild(p);
  });
  syncPillsCollapse(total);

  // Completion Summary
  renderSummary(items, correctCount);

  // Questions Container
  const bodyEl = document.getElementById('quiz-body');
  bodyEl.innerHTML = '';

  if (total === 0) {
    document.getElementById('quiz-nav-footer').classList.add('hidden');
    const emptyCard = document.createElement('div');
    emptyCard.className = 'card';
    emptyCard.style.textAlign = 'center';
    emptyCard.style.padding = '32px';
    emptyCard.innerHTML = '<p style="color:var(--text-steel);">This reviewer has no questions.</p>';
    bodyEl.appendChild(emptyCard);
    return;
  }

  if (state.currentQIndex >= total) state.currentQIndex = total - 1;
  if (state.currentQIndex < 0) state.currentQIndex = 0;

  const isSingle = state.quizViewMode === 'single';
  document.getElementById('quiz-nav-footer').classList.toggle('hidden', !isSingle);
  document.getElementById('btn-prev-q').disabled = state.currentQIndex === 0;
  document.getElementById('btn-next-q').disabled = state.currentQIndex >= total - 1;
  const nextUnansweredBtn = document.getElementById('btn-next-unanswered');
  if (nextUnansweredBtn) {
    nextUnansweredBtn.disabled = answeredCount >= total;
  }

  let listToShow = isSingle
    ? [{ item: items[state.currentQIndex], itemIdx: state.currentQIndex }]
    : items.map((item, itemIdx) => ({ item, itemIdx }));

  if (!isSingle && quizSearchQuery.trim()) {
    const needle = quizSearchQuery.trim().toLowerCase();
    listToShow = listToShow.filter(({ item }) => {
      const qText = String(item.q.question || '').toLowerCase();
      if (qText.includes(needle)) return true;
      return LETTERS.some(l => String(item.q.options?.[l] || '').toLowerCase().includes(needle));
    });

    if (listToShow.length === 0) {
      const noMatchCard = document.createElement('div');
      noMatchCard.className = 'card';
      noMatchCard.style.textAlign = 'center';
      noMatchCard.style.padding = '32px';
      noMatchCard.innerHTML = '<p style="color:var(--text-steel);">No matching questions.</p>';
      bodyEl.appendChild(noMatchCard);
      return;
    }
  }

  listToShow.forEach(({ item, itemIdx }) => {
    const { q, origIndex } = item;
    const picked = state.userAnswers[itemIdx];
    const optionOrder = getOptionOrder(item);
    const isFlagged = flaggedSet.has(origIndex);
    const displayNum = getDisplayQuestionNumber(item, itemIdx);

    const card = document.createElement('div');
    card.className = 'q-card';

    const headerRow = document.createElement('div');
    headerRow.className = 'q-card-header';

    const titleDiv = document.createElement('div');
    titleDiv.className = 'q-text';
    titleDiv.textContent = `${displayNum}. ${q.question}`;

    const flagBtn = document.createElement('button');
    flagBtn.type = 'button';
    flagBtn.className = `btn-flag${isFlagged ? ' flagged' : ''}`;
    flagBtn.setAttribute('aria-pressed', String(isFlagged));
    flagBtn.title = 'Flag question for review (F)';
    flagBtn.textContent = isFlagged ? '★ Flagged' : '☆ Flag';
    flagBtn.addEventListener('click', () => toggleFlagForOrigIndex(origIndex));

    headerRow.appendChild(titleDiv);
    headerRow.appendChild(flagBtn);
    card.appendChild(headerRow);

    optionOrder.forEach((origLetter, displayIdx) => {
      const displayLetter = LETTERS[displayIdx];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'opt-btn';

      if (picked) {
        btn.disabled = true;
        if (origLetter === q.answer) btn.classList.add('opt-correct');
        else if (origLetter === picked) btn.classList.add('opt-wrong');
      } else if (state.studyMode && origLetter === q.answer) {
        btn.classList.add('opt-correct');
      }

      btn.innerHTML = `<span class="opt-letter">${displayLetter}.</span><span>${escapeHtml(q.options?.[origLetter])}</span>`;
      btn.addEventListener('click', () => handleAnswer(itemIdx, origLetter));
      card.appendChild(btn);
    });

    if (picked) {
      const feedbackDiv = document.createElement('div');
      if (picked === q.answer) {
        feedbackDiv.className = 'q-feedback correct';
        feedbackDiv.textContent = '✓ Correct!';
      } else {
        const correctDispIdx = optionOrder.indexOf(q.answer);
        const correctDispLetter = correctDispIdx >= 0 ? LETTERS[correctDispIdx] : q.answer;
        const correctText = q.options?.[q.answer] ?? '';
        feedbackDiv.className = 'q-feedback wrong';
        feedbackDiv.innerHTML = `✗ Incorrect — Correct answer: <strong>${escapeHtml(correctDispLetter)}.</strong> ${escapeHtml(correctText)}`;
      }
      card.appendChild(feedbackDiv);
    }

    bodyEl.appendChild(card);
  });
}

function handleAnswer(itemIdx, origLetter) {
  if (state.userAnswers[itemIdx]) return;
  clearAutoNextTimer();
  state.userAnswers[itemIdx] = origLetter;

  const items = getActiveItems();
  const answeredItem = items[itemIdx];
  if (answeredItem && origLetter === answeredItem.q.answer) {
    answerStreak++;
  } else {
    answerStreak = 0;
  }

  const totalOriginal = (state.activeQuiz?.questions || []).length;
  const allAnswered = items.length > 0 && Object.keys(state.userAnswers).length === items.length;

  if (allAnswered) {
    stopQuizTimer();
    clearQuizProgress();
  } else {
    saveQuizProgress();
  }

  renderQuiz();

  if (allAnswered) {
    const score = items.filter((item, idx) => state.userAnswers[idx] === item.q.answer).length;
    const summaryEl = document.getElementById('quiz-summary');
    if (summaryEl && !summaryEl.classList.contains('hidden')) {
      summaryEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    if (!isDrillRun() && items.length === totalOriginal) {
      api(`/api/reviewers/${state.activeQuiz.id}/score`, {
        method: 'POST',
        body: JSON.stringify({ score, total: totalOriginal })
      })
        .then(() => {
          showToast(`Quiz complete! Score ${score} / ${totalOriginal} saved.`, 'success');
        })
        .catch((err) => {
          showToast(err?.message || 'Completed quiz, but failed to save score.', 'warning');
        });
    } else if (state.drillMode === 'flagged') {
      showToast(`Review Flagged drill complete: ${score} / ${items.length}!`, 'info');
    } else {
      showToast(`Retry Missed drill complete: ${score} / ${items.length}!`, 'info');
    }
    return;
  }

  // Auto-Next in Single View when enabled and unanswered questions remain
  if (state.autoNext && state.quizViewMode === 'single') {
    const nextIdx = findNextUnansweredIndex(items, itemIdx);
    if (nextIdx !== -1) {
      const targetQuizId = state.activeQuiz?.id;
      autoNextTimeoutId = setTimeout(() => {
        autoNextTimeoutId = null;
        const viewQuiz = document.getElementById('view-quiz');
        if (
          !state.autoNext ||
          state.quizViewMode !== 'single' ||
          !state.activeQuiz ||
          state.activeQuiz.id !== targetQuizId ||
          !viewQuiz ||
          viewQuiz.classList.contains('hidden')
        ) {
          return;
        }
        const currentItems = getActiveItems();
        if (nextIdx >= 0 && nextIdx < currentItems.length && !state.userAnswers[nextIdx]) {
          state.currentQIndex = nextIdx;
          saveQuizProgress();
          renderQuiz();
        }
      }, AUTO_NEXT_DELAY_MS);
    }
  }
}

export function initQuiz(onBackToLibrary) {
  syncViewButtons();
  syncOrderButtons();
  syncAutoNextButton();
  syncStudyButton();
  syncFlaggedButton();

  const togglePillsBtn = document.getElementById('btn-toggle-pills');
  if (togglePillsBtn) {
    togglePillsBtn.addEventListener('click', () => {
      mobilePillsExpanded = !mobilePillsExpanded;
      syncPillsCollapse(getActiveItems().length);
    });
  }

  document.getElementById('btn-exit-quiz').addEventListener('click', async () => {
    clearAutoNextTimer();
    stopQuizTimer();
    saveQuizProgress();
    try {
      await refreshLibrary();
    } catch (err) {
      console.error('Failed to refresh library on quiz exit:', err);
    }
    onBackToLibrary('library');
  });

  document.getElementById('btn-view-single').addEventListener('click', () => {
    clearAutoNextTimer();
    state.quizViewMode = 'single';
    clearQuizSearch();
    syncViewButtons();
    renderQuiz();
  });

  document.getElementById('btn-view-all').addEventListener('click', () => {
    clearAutoNextTimer();
    state.quizViewMode = 'all';
    syncViewButtons();
    renderQuiz();
  });

  const quizSearchInput = document.getElementById('quiz-search');
  if (quizSearchInput) {
    quizSearchInput.addEventListener('input', () => {
      quizSearchQuery = quizSearchInput.value || '';
      renderQuiz();
    });
  }

  document.getElementById('btn-order-normal').addEventListener('click', () => {
    if (!state.activeQuiz) return;
    clearAutoNextTimer();
    if (state.quizOrder === 'normal' && !isDrillRun()) {
      showToast('Already in Normal Order.', 'info');
      return;
    }
    answerStreak = 0;
    clearQuizProgress();
    setQuizOrderPreference('normal');
    setDrillMode(null);
    state.userAnswers = {};
    state.currentQIndex = 0;
    state.quizItems = buildQuizItems(state.activeQuiz.questions || [], {
      shuffleQuestions: false,
      shuffleOptions: false
    });
    syncOrderButtons();
    hideSummary();
    resetAndStartQuizTimer();
    renderQuiz();
    showToast('Normal Order: original verbatim order restored.', 'info');
  });

  document.getElementById('btn-order-random').addEventListener('click', () => {
    if (!state.activeQuiz) return;
    clearAutoNextTimer();
    answerStreak = 0;
    clearQuizProgress();
    const wasRandom = isRandomOrder() && !isDrillRun();
    const prevItems = getActiveItems();
    setQuizOrderPreference('random');
    setDrillMode(null);
    state.userAnswers = {};
    state.currentQIndex = 0;
    state.quizItems = buildQuizItems(state.activeQuiz.questions || [], {
      shuffleQuestions: true,
      shuffleOptions: true,
      prevItems
    });
    syncOrderButtons();
    hideSummary();
    resetAndStartQuizTimer();
    renderQuiz();
    showToast(
      wasRandom
        ? 'Reshuffled questions and choices!'
        : 'Random Order: questions and choices shuffled!',
      'info'
    );
  });

  document.getElementById('btn-study-mode').addEventListener('click', () => {
    state.studyMode = !state.studyMode;
    syncStudyButton();
    renderQuiz();
  });

  document.getElementById('btn-auto-next').addEventListener('click', () => {
    clearAutoNextTimer();
    setAutoNextPreference(!state.autoNext);
    syncAutoNextButton();
    showToast(
      state.autoNext
        ? 'Auto-Next ON: advances to the next unanswered question.'
        : 'Auto-Next OFF.',
      'info'
    );
  });

  document.getElementById('btn-review-flagged').addEventListener('click', () => {
    startFlaggedDrill();
  });

  document.getElementById('btn-restart-quiz').addEventListener('click', () => {
    restartFullQuiz();
  });

  document.getElementById('btn-prev-q').addEventListener('click', () => {
    clearAutoNextTimer();
    if (state.currentQIndex > 0) {
      state.currentQIndex--;
      saveQuizProgress();
      renderQuiz();
    }
  });

  const nextUnansweredBtn = document.getElementById('btn-next-unanswered');
  if (nextUnansweredBtn) {
    nextUnansweredBtn.addEventListener('click', () => {
      clearAutoNextTimer();
      const items = getActiveItems();
      const nextIdx = findNextUnansweredIndex(items, state.currentQIndex);
      if (nextIdx !== -1) {
        state.currentQIndex = nextIdx;
        saveQuizProgress();
        renderQuiz();
      } else if (items.length > 0 && !state.userAnswers[state.currentQIndex]) {
        showToast('You are already on the only remaining unanswered question.', 'info');
      }
    });
  }

  document.getElementById('btn-next-q').addEventListener('click', () => {
    clearAutoNextTimer();
    const items = getActiveItems();
    if (state.activeQuiz && state.currentQIndex < items.length - 1) {
      state.currentQIndex++;
      saveQuizProgress();
      renderQuiz();
    }
  });

  // Verbatim JSON Export (compatible with Creator Bulk JSON Paste)
  const exportJsonBtn = document.getElementById('btn-export-json');
  if (exportJsonBtn) {
    exportJsonBtn.addEventListener('click', () => {
      if (!state.activeQuiz) return;
      const questions = (state.activeQuiz.questions || []).map((q, idx) => ({
        number: q.number ?? (idx + 1),
        question: q.question ?? '',
        options: {
          A: q.options?.A ?? '',
          B: q.options?.B ?? '',
          C: q.options?.C ?? '',
          D: q.options?.D ?? ''
        },
        answer: q.answer ?? 'A'
      }));
      const jsonStr = JSON.stringify(questions, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = makeDownloadFilename(state.activeQuiz.title, 'json');
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`Exported ${questions.length} verbatim questions as JSON.`, 'success');
    });
  }

  // Standalone Offline HTML Export (XSS-safe escaping + Normal/Random Order + Study Mode + Reset)
  document.getElementById('btn-export-offline').addEventListener('click', () => {
    if (!state.activeQuiz) return;
    const qJson = JSON.stringify(state.activeQuiz.questions || [])
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    const html = [
      '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">',
      `<title>${escapeHtml(state.activeQuiz.title)} — Syntax Error sa 3B</title>`,
      '<style>',
      'body{font-family:system-ui,-apple-system,sans-serif;background:#0B0E0D;color:#E8ECEA;max-width:860px;margin:0 auto;padding:22px;line-height:1.5}',
      '.top{background:#141917;border:1px solid #2D3733;border-radius:12px;padding:18px;margin-bottom:18px}',
      'h1{color:#2ECC71;margin:0 0 6px;font-size:1.45rem}',
      '.meta{color:#94A39D;font-size:0.9rem;margin:0 0 12px}',
      '.bar{display:flex;flex-wrap:wrap;gap:8px}',
      '.ctrl{background:#1C2320;color:#E8ECEA;border:1px solid #2D3733;padding:7px 12px;border-radius:8px;cursor:pointer;font-size:13px;font-weight:600}',
      '.ctrl:hover{border-color:#2ECC71}',
      '.ctrl.primary{background:#1B6B4A;border-color:rgba(46,204,113,.35);color:#fff}',
      '.ctrl.gold{background:rgba(201,162,39,.18);border-color:#C9A227;color:#C9A227}',
      '.ctrl.danger{background:rgba(217,56,58,.15);border-color:rgba(217,56,58,.45);color:#fca5a5}',
      '.card{background:#141917;border:1px solid #2D3733;border-radius:12px;padding:18px;margin-bottom:14px}',
      '.q{font-weight:700;margin-bottom:10px;white-space:pre-wrap}',
      'button.opt{display:block;width:100%;text-align:left;background:#1C2320;color:#E8ECEA;border:1px solid #2D3733;padding:11px 14px;border-radius:8px;margin-top:8px;cursor:pointer;font-size:15px;white-space:pre-wrap}',
      'button.opt:hover:not(:disabled){border-color:#1B6B4A}',
      'button.opt:disabled{cursor:default}',
      'button.opt.ok{background:rgba(46,204,113,.16);border-color:#2ECC71;color:#a7f3d0}',
      'button.opt.no{background:rgba(217,56,58,.18);border-color:#D9383A;color:#fecaca}',
      '.fb{margin-top:10px;padding:8px 12px;border-radius:8px;font-size:13px;font-weight:600;white-space:pre-wrap}',
      '.fb.ok{background:rgba(46,204,113,.14);border:1px solid rgba(46,204,113,.38);color:#a7f3d0}',
      '.fb.no{background:rgba(217,56,58,.15);border:1px solid rgba(217,56,58,.42);color:#fecaca}',
      '</style></head><body>',
      '<div class="top">',
      `<h1>${escapeHtml(state.activeQuiz.title)}</h1>`,
      `<p class="meta">${escapeHtml(state.activeQuiz.subject || 'General')} • <span id="sc">Score: 0 / ${(state.activeQuiz.questions || []).length}</span></p>`,
      '<div class="bar">',
      '<button type="button" id="btn-normal" class="ctrl primary">Normal Order</button>',
      '<button type="button" id="btn-random" class="ctrl">Random Order</button>',
      '<button type="button" id="btn-study" class="ctrl">Study Mode: OFF</button>',
      '<button type="button" id="btn-reset" class="ctrl danger">Reset</button>',
      '</div></div>',
      '<div id="app"></div><script>',
      `const QS=${qJson};const L=['A','B','C','D'];let study=false,order='normal',items=[],ans={};`,
      'function fy(a){const r=a.slice();for(let i=r.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));const t=r[i];r[i]=r[j];r[j]=t;}return r;}',
      'function build(prev){const rnd=order==="random";const m=QS.map((q,i)=>({q,i,o:rnd?fy(L):L.slice()}));if(!rnd||m.length<=1)return m;const pf=prev&&prev.length?prev[0].i:null;let r=fy(m),k=0;while(k<12&&pf!==null&&r[0].i===pf){r=fy(m);k++;}if(pf!==null&&r[0].i===pf){const s=1+Math.floor(Math.random()*(r.length-1));const t=r[0];r[0]=r[s];r[s]=t;}return r;}',
      'function syncBtns(){document.getElementById("btn-normal").className="ctrl"+(order==="normal"?" primary":"");document.getElementById("btn-random").className="ctrl"+(order==="random"?" gold":"");document.getElementById("btn-study").className="ctrl"+(study?" gold":"");document.getElementById("btn-study").textContent="Study Mode: "+(study?"ON":"OFF");}',
      'function stats(){const t=items.length,a=Object.keys(ans).length,c=items.filter((x,i)=>ans[i]===x.q.answer).length;const acc=a>0?" ("+Math.round((c/a)*100)+"% accuracy)":"";document.getElementById("sc").textContent="Score: "+c+" / "+t+acc+" • Answered: "+a+" / "+t+" • "+(order==="random"?"Random Order":"Normal Order");}',
      'function render(){const app=document.getElementById("app");app.innerHTML="";syncBtns();stats();',
      'if(!items.length){const e=document.createElement("div");e.className="card";e.textContent="This reviewer has no questions.";app.appendChild(e);return;}',
      'items.forEach((it,idx)=>{const c=document.createElement("div");c.className="card";',
      'const h=document.createElement("div");h.className="q";const num=order==="random"?(idx+1):(it.q.number!=null?it.q.number:(it.i+1));h.textContent=num+". "+(it.q.question||"");c.appendChild(h);',
      'const picked=ans[idx];it.o.forEach((ol,di)=>{const b=document.createElement("button");b.type="button";b.className="opt";',
      'b.textContent=L[di]+". "+((it.q.options&&it.q.options[ol])||"");',
      'if(picked){b.disabled=true;if(ol===it.q.answer)b.classList.add("ok");else if(ol===picked)b.classList.add("no");}',
      'else if(study&&ol===it.q.answer){b.classList.add("ok");}',
      'b.onclick=()=>{if(ans[idx])return;ans[idx]=ol;render();};c.appendChild(b);});',
      'if(picked){const fb=document.createElement("div");if(picked===it.q.answer){fb.className="fb ok";fb.textContent="✓ Correct!";}else{const ci=it.o.indexOf(it.q.answer);const cl=ci>=0?L[ci]:it.q.answer;const ct=(it.q.options&&it.q.options[it.q.answer])||"";fb.className="fb no";fb.textContent="✗ Incorrect — Correct answer: "+cl+". "+ct;}c.appendChild(fb);}',
      'app.appendChild(c);});}',
      'document.getElementById("btn-normal").onclick=function(){if(order==="normal")return;order="normal";ans={};items=build(null);render();};',
      'document.getElementById("btn-random").onclick=function(){const prev=items;order="random";ans={};items=build(prev);render();};',
      'document.getElementById("btn-study").onclick=function(){study=!study;render();};',
      'document.getElementById("btn-reset").onclick=function(){const prev=order==="random"?items:null;ans={};items=build(prev);render();};',
      'items=build(null);render();',
      '<' + '/script></body></html>'
    ].join('');

    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = makeDownloadFilename(state.activeQuiz.title, 'html');
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Offline HTML reviewer exported.', 'success');
  });

  if (!sessionListenerAttached) {
    sessionListenerAttached = true;
    window.addEventListener('app:session-expired', () => {
      clearAutoNextTimer();
      stopQuizTimer();
    });
  }

  // Single keyboard shortcut listener for Single View navigation, quick answer, next, and flag
  if (!keyboardListenerAttached) {
    keyboardListenerAttached = true;
    const keyToOptionIdx = {
      a: 0, b: 1, c: 2, d: 3,
      '1': 0, '2': 1, '3': 2, '4': 3
    };

    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const viewQuiz = document.getElementById('view-quiz');
      if (!viewQuiz || viewQuiz.classList.contains('hidden')) return;

      const active = document.activeElement;
      if (active && (['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) || active.isContentEditable)) {
        return;
      }

      if (!state.activeQuiz || state.quizViewMode !== 'single') return;
      const items = getActiveItems();
      if (items.length === 0) return;

      if (e.key === 'ArrowLeft') {
        if (state.currentQIndex > 0) {
          e.preventDefault();
          clearAutoNextTimer();
          state.currentQIndex--;
          saveQuizProgress();
          renderQuiz();
        }
        return;
      }

      if (e.key === 'ArrowRight') {
        if (state.currentQIndex < items.length - 1) {
          e.preventDefault();
          clearAutoNextTimer();
          state.currentQIndex++;
          saveQuizProgress();
          renderQuiz();
        }
        return;
      }

      if (e.key === 'Enter' || e.key === ' ') {
        const isInteractiveButton = active &&
          active.tagName === 'BUTTON' &&
          !active.disabled &&
          !active.classList.contains('opt-btn');
        if (!isInteractiveButton && state.userAnswers[state.currentQIndex]) {
          e.preventDefault();
          clearAutoNextTimer();
          if (state.currentQIndex < items.length - 1) {
            state.currentQIndex++;
            saveQuizProgress();
            renderQuiz();
          } else {
            const nextUnanswered = findNextUnansweredIndex(items, state.currentQIndex);
            if (nextUnanswered !== -1) {
              state.currentQIndex = nextUnanswered;
              saveQuizProgress();
              renderQuiz();
            }
          }
        }
        return;
      }

      const lower = e.key.toLowerCase();

      if (lower === 'f') {
        const item = items[state.currentQIndex];
        if (item) {
          e.preventDefault();
          toggleFlagForOrigIndex(item.origIndex);
        }
        return;
      }

      if (Object.prototype.hasOwnProperty.call(keyToOptionIdx, lower)) {
        const itemIdx = state.currentQIndex;
        if (state.userAnswers[itemIdx]) return;
        const item = items[itemIdx];
        const optionOrder = getOptionOrder(item);
        const origLetter = optionOrder[keyToOptionIdx[lower]];
        if (origLetter) {
          e.preventDefault();
          handleAnswer(itemIdx, origLetter);
        }
      }
    });
  }
}
