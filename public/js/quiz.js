import { api, escapeHtml, showToast } from './api.js';
import { state } from './state.js';
import { refreshLibrary, renderCreatorMetaHtml } from './library.js';

const LETTERS = ['A', 'B', 'C', 'D'];
const TF_CHOICES = ['TRUE', 'FALSE'];
const STORAGE_KEY_ORDER = 'syntax3b_quiz_order';
const STORAGE_KEY_AUTO_NEXT = 'syntax3b_auto_next';
const STORAGE_KEY_PROG_PREFIX = 'syntax3b_prog_';
const AUTO_NEXT_DELAY_MS = 650;
const WORKSPACE_VIEWS = ['dashboard', 'library', 'leaderboard', 'sections', 'creator', 'admin'];
const EXAM_TIMER_OPTIONS = [0, 15, 30, 60];

let keyboardListenerAttached = false;
let sessionListenerAttached = false;
let autoNextTimeoutId = null;
let quizTimerIntervalId = null;
let answerStreak = 0;
let quizSearchQuery = '';
let mobilePillsExpanded = false;
let attemptSubmittedForSession = false;
let lastSprintSelectValue = '0';
let pendingReportContext = null;
let draftInputs = {};
let examTimeLimitMinutes = 0;
let examAutoSubmitting = false;
let flashcardFlipped = false;
let flashcardRatings = {};
let flashcardSubsetOrigIndices = null;
let flashcardIndex = 0;
let flashcardCompleted = false;

function resetFlashcardState() {
  flashcardFlipped = false;
  flashcardRatings = {};
  flashcardSubsetOrigIndices = null;
  flashcardIndex = 0;
  flashcardCompleted = false;
}

function getFlashcardDeck(items = getActiveItems()) {
  if (Array.isArray(flashcardSubsetOrigIndices) && flashcardSubsetOrigIndices.length > 0) {
    const allowed = new Set(flashcardSubsetOrigIndices);
    const subset = items.filter(it => it && allowed.has(it.origIndex));
    if (subset.length > 0) return subset;
  }
  return items;
}

function getFlashcardCounts(deck) {
  let mastered = 0;
  let learning = 0;
  for (const item of deck) {
    const rating = flashcardRatings[item.origIndex];
    if (rating === 'mastered') mastered++;
    else if (rating === 'learning') learning++;
  }
  return { mastered, learning, rated: mastered + learning, total: deck.length };
}

function getQuestionType(q) {
  const raw = typeof q?.type === 'string' ? q.type.trim().toLowerCase() : 'mcq';
  if (raw === 'true_false' || raw === 'identification' || raw === 'matching') {
    return raw;
  }
  return 'mcq';
}

function getQuestionTypeLabel(qType) {
  if (qType === 'true_false') return 'True / False';
  if (qType === 'identification') return 'Identification';
  if (qType === 'matching') return 'Matching Type';
  return 'Multiple Choice';
}

function normalizeIdAnswer(str) {
  return String(str ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isAnswerPresent(q, picked) {
  if (picked === undefined || picked === null) return false;
  const qType = getQuestionType(q);
  if (qType === 'mcq') {
    return LETTERS.includes(picked);
  }
  if (qType === 'true_false') {
    const up = String(picked).trim().toUpperCase();
    return up === 'TRUE' || up === 'FALSE';
  }
  if (qType === 'identification') {
    return typeof picked === 'string' && picked.trim().length > 0;
  }
  if (qType === 'matching') {
    return Boolean(
      picked &&
      typeof picked === 'object' &&
      !Array.isArray(picked) &&
      Object.keys(picked).length > 0
    );
  }
  return false;
}

function isQuestionCorrect(q, picked) {
  if (!q || !isAnswerPresent(q, picked)) return false;
  const qType = getQuestionType(q);

  if (qType === 'mcq') {
    return picked === q.answer;
  }
  if (qType === 'true_false') {
    return String(picked).trim().toUpperCase() === String(q.answer ?? '').trim().toUpperCase();
  }
  if (qType === 'identification') {
    const normPicked = normalizeIdAnswer(picked);
    if (!normPicked) return false;
    const candidates = [q.answer, ...(Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers : [])];
    return candidates.some(ans => {
      const normAcc = normalizeIdAnswer(ans);
      return Boolean(normAcc) && normAcc === normPicked;
    });
  }
  if (qType === 'matching') {
    const pairs = Array.isArray(q.pairs) ? q.pairs : [];
    if (pairs.length === 0 || !picked || typeof picked !== 'object' || Array.isArray(picked)) {
      return false;
    }
    return pairs.every((pair, idx) => {
      const chosen = picked[idx] ?? picked[String(idx)];
      return typeof chosen === 'string' && chosen.trim() === String(pair?.right ?? '').trim();
    });
  }
  return false;
}

function countAnsweredItems(items) {
  let count = 0;
  for (let i = 0; i < items.length; i++) {
    if (isAnswerPresent(items[i]?.q, state.userAnswers?.[i])) {
      count++;
    }
  }
  return count;
}

function sanitizeSavedAnswer(q, val) {
  const qType = getQuestionType(q);
  if (qType === 'mcq') {
    return LETTERS.includes(val) ? val : null;
  }
  if (qType === 'true_false') {
    if (typeof val !== 'string') return null;
    const up = val.trim().toUpperCase();
    return up === 'TRUE' || up === 'FALSE' ? up : null;
  }
  if (qType === 'identification') {
    if (typeof val !== 'string') return null;
    const trimmed = val.trim();
    return trimmed ? trimmed : null;
  }
  if (qType === 'matching') {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return null;
    const pairs = Array.isArray(q?.pairs) ? q.pairs : [];
    const clean = {};
    for (let i = 0; i < pairs.length; i++) {
      const chosen = val[i] ?? val[String(i)];
      if (typeof chosen === 'string' && chosen.trim()) {
        clean[i] = chosen.trim();
      }
    }
    return Object.keys(clean).length > 0 ? clean : null;
  }
  return null;
}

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

function isExamMode() {
  return state.quizPracticeMode === 'exam';
}

function isExamPending() {
  return isExamMode() && !state.examSubmitted;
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
  const answeredCount = countAnsweredItems(items);
  const examPending = isExamPending();
  if (
    items.length === 0 ||
    answeredCount <= 0 ||
    state.examSubmitted ||
    (!examPending && answeredCount >= items.length)
  ) {
    clearQuizProgress(reviewer.id);
    return;
  }

  const key = getProgressKey(userId, reviewer.id);
  if (!key) return;

  const payload = {
    questionCount: (reviewer.questions || []).length,
    quizOrder: state.quizOrder === 'random' ? 'random' : 'normal',
    quizPracticeMode: isExamMode() ? 'exam' : 'study',
    examTimeLimitMinutes: isExamMode() ? examTimeLimitMinutes : 0,
    quizSprintSize: Number(state.quizSprintSize) || 0,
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

function isValidOptionOrder(optionOrder, q) {
  const qType = getQuestionType(q);
  if (qType === 'mcq') {
    if (!Array.isArray(optionOrder) || optionOrder.length !== 4) return false;
    const set = new Set(optionOrder);
    return set.size === 4 && LETTERS.every(l => set.has(l));
  }
  if (qType === 'matching') {
    const n = Array.isArray(q?.pairs) ? q.pairs.length : 0;
    if (!Array.isArray(optionOrder) || optionOrder.length !== n) return false;
    const set = new Set(optionOrder);
    return set.size === n && optionOrder.every(idx => Number.isInteger(idx) && idx >= 0 && idx < n);
  }
  return Array.isArray(optionOrder);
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
        !isValidOptionOrder(spec.optionOrder, questions[spec.origIndex])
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
      if (Number.isInteger(idx) && idx >= 0 && idx < saved.itemSpecs.length) {
        const q = questions[saved.itemSpecs[idx].origIndex];
        const sanitized = sanitizeSavedAnswer(q, val);
        if (sanitized !== null) {
          cleanAnswers[idx] = sanitized;
        }
      }
    }

    const answeredCount = Object.keys(cleanAnswers).length;
    const savedPracticeMode = saved.quizPracticeMode === 'exam' ? 'exam' : 'study';
    if (answeredCount <= 0 || (savedPracticeMode !== 'exam' && answeredCount >= saved.itemSpecs.length)) {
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
    const rawLimit = Number(saved.examTimeLimitMinutes);
    const safeExamLimit =
      savedPracticeMode === 'exam' && EXAM_TIMER_OPTIONS.includes(rawLimit) ? rawLimit : 0;
    const allowedDrills = new Set(['flagged', 'missed', 'sprint', 'weakest']);
    const drillMode = allowedDrills.has(saved.drillMode)
      ? saved.drillMode
      : (saved.retryMissedOnly ? 'missed' : null);
    const quizSprintSize = drillMode === 'sprint' ? (Number(saved.quizSprintSize) || saved.itemSpecs.length) : 0;

    return {
      quizOrder: saved.quizOrder === 'random' ? 'random' : 'normal',
      quizPracticeMode: savedPracticeMode,
      examTimeLimitMinutes: safeExamLimit,
      quizSprintSize,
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
  const limitSec = isExamPending() && examTimeLimitMinutes > 0 ? examTimeLimitMinutes * 60 : 0;
  if (limitSec > 0) {
    const remainingSec = Math.max(0, limitSec - (Number(state.quizElapsedSec) || 0));
    timerEl.textContent = `⏱ ${formatDuration(remainingSec)} left`;
    timerEl.classList.toggle('quiz-timer-warn', remainingSec < 120);
  } else {
    timerEl.textContent = `⏱ ${formatDuration(state.quizElapsedSec)}`;
    timerEl.classList.remove('quiz-timer-warn');
  }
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
  examAutoSubmitting = false;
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
      if (isExamPending() && examTimeLimitMinutes > 0 && !examAutoSubmitting) {
        const limitSec = examTimeLimitMinutes * 60;
        if (state.quizElapsedSec >= limitSec) {
          examAutoSubmitting = true;
          state.quizElapsedSec = limitSec;
          submitExamSession({ autoSubmitted: true });
        }
      }
    }
  }, 1000);
}

function buildMatchingRightOrder(pairCount, prevOrder) {
  const base = Array.from({ length: pairCount }, (_, i) => i);
  if (pairCount <= 1) return base;

  let next = fisherYates(base);
  const isIdentity = (arr) => arr.every((v, i) => v === i);
  const isSameAsPrev = (arr) =>
    Array.isArray(prevOrder) && prevOrder.length === pairCount && arr.every((v, i) => v === prevOrder[i]);

  let attempts = 0;
  while (attempts < 12 && (isIdentity(next) || isSameAsPrev(next))) {
    next = fisherYates(base);
    attempts++;
  }
  if (isIdentity(next)) {
    [next[0], next[1]] = [next[1], next[0]];
  }
  return next;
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

  const items = sourceEntries.map(({ q, origIndex }) => {
    const qType = getQuestionType(q);
    let optionOrder;
    if (qType === 'matching') {
      const pairCount = Array.isArray(q?.pairs) ? q.pairs.length : 0;
      optionOrder = buildMatchingRightOrder(pairCount, prevOptionMap.get(origIndex));
    } else if (qType === 'true_false') {
      optionOrder = [...TF_CHOICES];
    } else if (qType === 'identification') {
      optionOrder = [];
    } else {
      optionOrder = shuffleOptions
        ? (sourceEntries.length === 1
          ? shuffleLettersDifferent(prevOptionMap.get(origIndex))
          : fisherYates(LETTERS))
        : [...LETTERS];
    }
    return { q, origIndex, optionOrder };
  });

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
  const qType = getQuestionType(item?.q);
  if (qType === 'matching') {
    const n = Array.isArray(item?.q?.pairs) ? item.q.pairs.length : 0;
    if (isValidOptionOrder(item?.optionOrder, item?.q)) {
      return item.optionOrder;
    }
    return Array.from({ length: n }, (_, i) => i);
  }
  if (qType === 'true_false') {
    return TF_CHOICES;
  }
  if (qType === 'identification') {
    return [];
  }
  return Array.isArray(item?.optionOrder) && item.optionOrder.length === 4
    ? item.optionOrder
    : LETTERS;
}

function getDisplayQuestionNumber(item, activeIdx) {
  if (isRandomOrder() || state.drillMode === 'sprint') {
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
  const active = Boolean(state.studyMode) && !isExamPending();
  studyBtn.textContent = `Study Mode: ${active ? 'ON' : 'OFF'}`;
  studyBtn.className = active ? 'btn-gold btn-sm' : 'btn-secondary btn-sm';
  studyBtn.setAttribute('aria-pressed', String(active));
}

function syncExamTimerSelect() {
  const timerSelect = document.getElementById('exam-timer-select');
  if (!timerSelect) return;
  const show = isExamMode();
  timerSelect.classList.toggle('hidden', !show);
  timerSelect.value = String(examTimeLimitMinutes);
  timerSelect.disabled = Boolean(state.examSubmitted);
}

function syncExamModeButton() {
  const examBtn = document.getElementById('btn-mode-exam');
  if (examBtn) {
    const active = isExamMode();
    examBtn.textContent = `Exam Sim: ${active ? 'ON' : 'OFF'}`;
    examBtn.className = active ? 'btn-gold btn-sm' : 'btn-secondary btn-sm';
    examBtn.setAttribute('aria-pressed', String(active));
  }
  syncExamTimerSelect();
}

function syncSprintSelect() {
  const sprintSelect = document.getElementById('quiz-sprint-select');
  if (!sprintSelect) return;
  let val = '0';
  if (state.drillMode === 'weakest') {
    val = 'weakest';
  } else if (state.drillMode === 'sprint' && (state.quizSprintSize === 10 || state.quizSprintSize === 20)) {
    val = String(state.quizSprintSize);
  }
  sprintSelect.value = val;
  lastSprintSelectValue = val;
}

function syncExamSubmitBar(items = getActiveItems()) {
  const submitBar = document.getElementById('quiz-exam-submit-bar');
  const submitBtn = document.getElementById('btn-submit-exam');
  if (!submitBar || !submitBtn) return;

  const total = items.length;
  const answeredCount = countAnsweredItems(items);
  const showBar = state.quizViewMode !== 'flashcards' && isExamPending() && total > 0 && answeredCount >= 1;

  submitBar.classList.toggle('hidden', !showBar);
  submitBtn.classList.toggle('hidden', !showBar);
  if (showBar) {
    submitBtn.textContent = `Submit Exam (${answeredCount}/${total})`;
  }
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
  const flashcardsBtn = document.getElementById('btn-view-flashcards');
  const mode = state.quizViewMode || 'single';
  if (singleBtn) {
    const active = mode === 'single';
    singleBtn.className = active ? 'btn-primary btn-sm' : 'btn-secondary btn-sm';
    singleBtn.setAttribute('aria-pressed', String(active));
  }
  if (allBtn) {
    const active = mode === 'all';
    allBtn.className = active ? 'btn-primary btn-sm' : 'btn-secondary btn-sm';
    allBtn.setAttribute('aria-pressed', String(active));
  }
  if (flashcardsBtn) {
    const active = mode === 'flashcards';
    flashcardsBtn.className = active ? 'btn-primary btn-sm' : 'btn-secondary btn-sm';
    flashcardsBtn.setAttribute('aria-pressed', String(active));
  }
}

function syncShortcutsHint() {
  const hintEl = document.getElementById('quiz-shortcuts-hint');
  if (!hintEl) return;
  if (state.quizViewMode === 'flashcards') {
    hintEl.innerHTML = 'Shortcuts: <kbd>Space</kbd> / <kbd>Enter</kbd> flip • <kbd>←</kbd> / <kbd>→</kbd> prev/next • <kbd>1</kbd> Still Learning • <kbd>2</kbd> Got It • <kbd>F</kbd> flag';
  } else {
    hintEl.innerHTML = 'Shortcuts: <kbd>A–D</kbd> or <kbd>1–4</kbd> answer • <kbd>←</kbd> / <kbd>→</kbd> navigate • <kbd>Enter</kbd> / <kbd>Space</kbd> next • <kbd>F</kbd> flag';
  }
}

function syncPillsCollapse(total = getActiveItems().length, progressCount = null) {
  const pillsEl = document.getElementById('quiz-pills');
  const toggleBtn = document.getElementById('btn-toggle-pills');
  const doneCount = progressCount !== null ? progressCount : countAnsweredItems(getActiveItems());
  const shouldCollapse = !mobilePillsExpanded && total > 10;

  if (pillsEl) {
    pillsEl.classList.toggle('collapsed-mobile', shouldCollapse);
  }
  if (toggleBtn) {
    toggleBtn.classList.toggle('hidden', total <= 10);
    toggleBtn.textContent = mobilePillsExpanded
      ? `Hide Question Map (${total}) ▴`
      : `Question Map (${doneCount}/${total}) ▾`;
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
  } else if (state.drillMode === 'sprint') {
    parts.push(`Quick Sprint (${activeCount} of ${totalOriginal})`);
  } else if (state.drillMode === 'weakest') {
    parts.push(`Weakest Questions Drill (${activeCount} of ${totalOriginal})`);
  } else {
    parts.push(`${totalOriginal} Verbatim Questions`);
  }

  parts.push(isRandomOrder() ? 'Random Order' : 'Normal Order');
  if (state.quizViewMode === 'flashcards') {
    parts.push('Flashcards');
  } else if (isExamMode()) {
    if (state.examSubmitted) {
      parts.push('Exam Graded');
    } else if (examTimeLimitMinutes > 0) {
      parts.push(`Exam Simulation (${examTimeLimitMinutes}m Limit)`);
    } else {
      parts.push('Exam Simulation');
    }
  }

  const creatorHtml = (state.activeQuiz.ownerUsername || state.activeQuiz.ownerRole)
    ? renderCreatorMetaHtml(state.activeQuiz)
    : '';
  metaEl.innerHTML = `${escapeHtml(parts.join(' • '))}${creatorHtml ? ` • ${creatorHtml}` : ''}`;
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

function openReportIssueModal(item) {
  if (!state.activeQuiz?.id || !item) return;
  const modal = document.getElementById('report-issue-modal');
  const contextEl = document.getElementById('report-issue-context');
  const reasonInput = document.getElementById('report-issue-reason');
  const errorBox = document.getElementById('report-issue-error');
  if (!modal) return;

  const qNum = item.q?.number ?? (item.origIndex + 1);
  const rawQuestion = String(item.q?.question || '').trim();
  const snippet = rawQuestion.length > 180 ? `${rawQuestion.slice(0, 177)}...` : rawQuestion;

  pendingReportContext = {
    reviewerId: state.activeQuiz.id,
    questionIndex: item.origIndex,
    questionNumber: qNum
  };

  if (contextEl) {
    contextEl.textContent = `Question #${qNum}: ${snippet}`;
  }
  if (reasonInput) reasonInput.value = '';
  if (errorBox) errorBox.classList.add('hidden');
  modal.classList.remove('hidden');
  if (reasonInput) reasonInput.focus();
}

function submitStudyAttempt(items) {
  if (attemptSubmittedForSession || !state.activeQuiz?.id) return;

  const totalOriginal = (state.activeQuiz.questions || []).length;
  const totalQuestions = items.length;
  const answeredCount = countAnsweredItems(items);
  if (totalQuestions === 0 || answeredCount < 1) return;

  const correctCount = items.filter((item, idx) => isQuestionCorrect(item.q, state.userAnswers[idx])).length;
  const missedSet = new Set();
  items.forEach((item, idx) => {
    const picked = state.userAnswers[idx];
    const hasAns = isAnswerPresent(item.q, picked);
    if ((hasAns && !isQuestionCorrect(item.q, picked)) || (state.examSubmitted && !hasAns)) {
      if (Number.isInteger(item.origIndex) && item.origIndex >= 0 && item.origIndex < totalOriginal) {
        missedSet.add(item.origIndex);
      }
    }
  });
  const missedOrigIndices = Array.from(missedSet);
  const durationSeconds = Math.max(0, Math.min(14400, Math.floor(Number(state.quizElapsedSec) || 0)));

  const isFullStandardRun = !isDrillRun() && items.length === totalOriginal;
  let mode;
  if (isFullStandardRun) {
    mode = isExamMode() ? 'exam' : 'study';
  } else if (['sprint', 'missed', 'flagged', 'weakest'].includes(state.drillMode)) {
    mode = state.drillMode;
  } else {
    mode = 'sprint';
  }

  attemptSubmittedForSession = true;
  const reviewerId = state.activeQuiz.id;

  api(`/api/reviewers/${encodeURIComponent(reviewerId)}/attempts`, {
    method: 'POST',
    body: JSON.stringify({
      mode,
      answeredCount,
      correctCount,
      totalQuestions,
      durationSeconds,
      missedOrigIndices
    })
  })
    .then((data) => {
      if (data?.bestScore && state.activeQuiz && state.activeQuiz.id === reviewerId) {
        state.activeQuiz.bestScore = data.bestScore;
      }

      let label = `Quiz complete! ${correctCount}/${totalQuestions}`;
      if (mode === 'exam') label = `Exam submitted! ${correctCount}/${totalQuestions}`;
      else if (mode === 'sprint') label = `Quick Sprint complete! ${correctCount}/${totalQuestions}`;
      else if (mode === 'weakest') label = `Weakest drill complete! ${correctCount}/${totalQuestions}`;
      else if (mode === 'flagged') label = `Review Flagged complete! ${correctCount}/${totalQuestions}`;
      else if (mode === 'missed') label = `Retry Missed complete! ${correctCount}/${totalQuestions}`;

      const parts = [label];
      const xpEarned = Number(data?.xpEarned) || 0;
      if (xpEarned > 0) {
        parts.push(`+${xpEarned} XP`);
      } else if (data?.attempt?.dailyCapReached) {
        parts.push('Daily XP cap reached');
      }

      const streakDays = Number(data?.stats?.currentStreakDays) || 0;
      if (streakDays > 0) {
        parts.push(`🔥 ${streakDays}-day streak!`);
      }

      showToast(parts.join(' • '), isFullStandardRun || xpEarned > 0 ? 'success' : 'info');
    })
    .catch((err) => {
      showToast(err?.message || 'Completed session, but failed to save attempt.', 'warning');
    });
}

function submitExamSession({ autoSubmitted = false } = {}) {
  if (!state.activeQuiz || !isExamPending()) return;
  const items = getActiveItems();
  const total = items.length;
  const answeredCount = countAnsweredItems(items);

  if (!autoSubmitted) {
    if (answeredCount === 0) {
      showToast('Select at least one answer before submitting the exam.', 'info');
      return;
    }

    if (answeredCount < total) {
      const remaining = total - answeredCount;
      const confirmed = confirm(
        `You still have ${remaining} unanswered question${remaining === 1 ? '' : 's'}. Submit exam and grade now?`
      );
      if (!confirmed) return;
    }
  }

  state.examSubmitted = true;
  examAutoSubmitting = false;
  clearAutoNextTimer();
  stopQuizTimer();
  clearQuizProgress();

  if (autoSubmitted && state.quizViewMode === 'flashcards') {
    state.quizViewMode = 'single';
    syncViewButtons();
  }

  renderQuiz();

  if (autoSubmitted) {
    showToast("Time's up! Exam submitted automatically.", 'warning');
  }

  const summaryEl = document.getElementById('quiz-summary');
  if (summaryEl && !summaryEl.classList.contains('hidden')) {
    summaryEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  submitStudyAttempt(items);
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
  attemptSubmittedForSession = false;
  state.examSubmitted = false;
  state.quizSprintSize = 0;
  setDrillMode('flagged');
  state.quizItems = buildQuizItems(flaggedEntries, {
    shuffleQuestions: state.shuffleQuestions,
    shuffleOptions: state.shuffleOptions
  });
  state.userAnswers = {};
  draftInputs = {};
  state.currentQIndex = 0;
  resetFlashcardState();
  clearQuizProgress();
  syncSprintSelect();
  hideSummary();
  resetAndStartQuizTimer();
  renderQuiz();
  showToast(
    `Starting Review Flagged drill (${state.quizItems.length} question${state.quizItems.length === 1 ? '' : 's'}).`,
    'info'
  );
}

async function startPracticeLengthSelection(rawVal) {
  if (!state.activeQuiz) return;
  const sprintSelect = document.getElementById('quiz-sprint-select');
  const allQuestions = state.activeQuiz.questions || [];

  if (rawVal === '0') {
    state.quizSprintSize = 0;
    lastSprintSelectValue = '0';
    restartFullQuiz();
    return;
  }

  if (rawVal === '10' || rawVal === '20') {
    const requestedSize = Number(rawVal);
    if (allQuestions.length === 0) return;

    const allEntries = allQuestions.map((q, origIndex) => ({ q, origIndex }));
    const count = Math.min(requestedSize, allEntries.length);
    const chosen = fisherYates(allEntries).slice(0, count);

    clearAutoNextTimer();
    answerStreak = 0;
    attemptSubmittedForSession = false;
    state.examSubmitted = false;
    state.quizSprintSize = requestedSize;
    lastSprintSelectValue = rawVal;
    setDrillMode('sprint');
    state.quizItems = buildQuizItems(chosen, {
      shuffleQuestions: false,
      shuffleOptions: true
    });
    state.userAnswers = {};
    draftInputs = {};
    state.currentQIndex = 0;
    resetFlashcardState();
    clearQuizProgress();
    hideSummary();
    resetAndStartQuizTimer();
    renderQuiz();
    showToast(
      `Quick Sprint started (${chosen.length} random question${chosen.length === 1 ? '' : 's'}).`,
      'info'
    );
    return;
  }

  if (rawVal === 'weakest') {
    try {
      const data = await api(`/api/reviewers/${encodeURIComponent(state.activeQuiz.id)}/weakest`);
      const indices = Array.isArray(data.weakOrigIndices)
        ? data.weakOrigIndices.filter(i => Number.isInteger(i) && i >= 0 && i < allQuestions.length)
        : [];

      if (indices.length === 0) {
        if (sprintSelect) sprintSelect.value = lastSprintSelectValue;
        showToast('No missed question history yet for this reviewer — complete a session first!', 'info');
        return;
      }

      const entries = indices.map(origIndex => ({ q: allQuestions[origIndex], origIndex }));
      clearAutoNextTimer();
      answerStreak = 0;
      attemptSubmittedForSession = false;
      state.examSubmitted = false;
      state.quizSprintSize = 0;
      lastSprintSelectValue = 'weakest';
      setDrillMode('weakest');
      state.quizItems = buildQuizItems(entries, {
        shuffleQuestions: state.shuffleQuestions,
        shuffleOptions: state.shuffleOptions
      });
      state.userAnswers = {};
      draftInputs = {};
      state.currentQIndex = 0;
      resetFlashcardState();
      clearQuizProgress();
      hideSummary();
      resetAndStartQuizTimer();
      renderQuiz();
      showToast(
        `Weakest Questions drill started (${entries.length} most-missed question${entries.length === 1 ? '' : 's'}).`,
        'info'
      );
    } catch (err) {
      if (sprintSelect) sprintSelect.value = lastSprintSelectValue;
      showToast(err?.message || 'Failed to load weakest questions.', 'error');
    }
  }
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
    if (!isAnswerPresent(items[i]?.q, state.userAnswers[i])) return i;
  }
  for (let i = 0; i < fromIdx; i++) {
    if (!isAnswerPresent(items[i]?.q, state.userAnswers[i])) return i;
  }
  return -1;
}

function formatMissedSummaryPair(item, picked) {
  const q = item.q || {};
  const qType = getQuestionType(q);
  const hasAns = isAnswerPresent(q, picked);

  if (qType === 'true_false') {
    const expected = String(q.answer ?? '').trim().toUpperCase();
    const yourAnswerHtml = hasAns
      ? `Your answer: <strong>${escapeHtml(String(picked).trim().toUpperCase())}</strong>`
      : 'Your answer: <strong>Unanswered</strong>';
    const explHtml = q.explanation
      ? `<div style="margin-top:4px; font-size:0.79rem; color:var(--text-steel);">${escapeHtml(q.explanation)}</div>`
      : '';
    return {
      yourAnswerHtml,
      correctAnswerHtml: `Correct answer: <strong>${escapeHtml(expected)}</strong>${explHtml}`
    };
  }

  if (qType === 'identification') {
    const yourAnswerHtml = hasAns
      ? `Your answer: <strong>${escapeHtml(String(picked))}</strong>`
      : 'Your answer: <strong>Unanswered</strong>';
    const accepted = Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers.filter(Boolean) : [];
    const altHtml = accepted.length > 0
      ? ` <span style="color:var(--text-steel); font-size:0.79rem;">(Also accepted: ${escapeHtml(accepted.join(', '))})</span>`
      : '';
    const explHtml = q.explanation
      ? `<div style="margin-top:4px; font-size:0.79rem; color:var(--text-steel);">${escapeHtml(q.explanation)}</div>`
      : '';
    return {
      yourAnswerHtml,
      correctAnswerHtml: `Correct answer: <strong>${escapeHtml(q.answer || '')}</strong>${altHtml}${explHtml}`
    };
  }

  if (qType === 'matching') {
    const pairs = Array.isArray(q.pairs) ? q.pairs : [];
    const yourAnswerHtml = hasAns
      ? `Your matches:<br>${pairs.map((pair, idx) => {
          const chosen = picked?.[idx] ?? picked?.[String(idx)] ?? '';
          const ok = String(chosen).trim() === String(pair?.right ?? '').trim();
          return `${ok ? '✓' : '✗'} ${escapeHtml(pair.left)} → <strong>${escapeHtml(chosen || '—')}</strong>`;
        }).join('<br>')}`
      : 'Your matches: <strong>Unanswered</strong>';
    const correctAnswerHtml = `Correct matches:<br>${pairs.map(pair =>
      `• ${escapeHtml(pair.left)} → <strong>${escapeHtml(pair.right)}</strong>`
    ).join('<br>')}`;
    return { yourAnswerHtml, correctAnswerHtml };
  }

  // Default: MCQ
  const optionOrder = getOptionOrder(item);
  const pickedDispIdx = hasAns ? optionOrder.indexOf(picked) : -1;
  const correctDispIdx = optionOrder.indexOf(q.answer);
  const pickedDispLetter = pickedDispIdx >= 0 ? LETTERS[pickedDispIdx] : (picked || '');
  const correctDispLetter = correctDispIdx >= 0 ? LETTERS[correctDispIdx] : q.answer;
  const pickedText = hasAns ? (q.options?.[picked] ?? '') : '';
  const correctText = q.options?.[q.answer] ?? '';
  const yourAnswerHtml = hasAns
    ? `Your answer: <strong>${escapeHtml(pickedDispLetter)}.</strong> ${escapeHtml(pickedText)}`
    : 'Your answer: <strong>Unanswered</strong>';
  const explHtml = q.explanation
    ? `<div style="margin-top:4px; font-size:0.79rem; color:var(--text-steel);">${escapeHtml(q.explanation)}</div>`
    : '';
  return {
    yourAnswerHtml,
    correctAnswerHtml: `Correct answer: <strong>${escapeHtml(correctDispLetter)}.</strong> ${escapeHtml(correctText)}${explHtml}`
  };
}

function renderSummary(items, correctCount) {
  const summaryEl = document.getElementById('quiz-summary');
  if (!summaryEl) return;

  if (state.quizViewMode === 'flashcards') {
    hideSummary();
    return;
  }

  const total = items.length;
  const answeredCount = countAnsweredItems(items);
  const isComplete = total > 0 && (
    (isExamMode() && state.examSubmitted) ||
    (!isExamMode() && answeredCount >= total)
  );
  if (!isComplete) {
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
    .filter(entry => !isQuestionCorrect(entry.item.q, entry.picked));

  const flaggedCount = getFlaggedSet().size;

  const missedHtml = missedEntries.length > 0
    ? `
      <div style="margin-top:14px;">
        <div style="font-size:0.84rem; font-weight:700; color:var(--text-steel); margin-bottom:8px;">
          Missed Questions Review (${missedEntries.length})
        </div>
        <div style="max-height:280px; overflow-y:auto; display:flex; flex-direction:column; gap:10px; padding-right:4px;">
          ${missedEntries.map(({ item, itemIdx, picked }) => {
            const qNum = getDisplayQuestionNumber(item, itemIdx);
            const { yourAnswerHtml, correctAnswerHtml } = formatMissedSummaryPair(item, picked);
            return `
              <div style="background:var(--bg-obsidian); border:1px solid var(--border-titanium); border-radius:9px; padding:12px;">
                <div style="font-size:0.9rem; font-weight:600; color:var(--text-silver); margin-bottom:6px; white-space:pre-wrap;">${escapeHtml(qNum)}. ${escapeHtml(item.q.question)}</div>
                <div style="font-size:0.83rem; color:#fca5a5; margin-bottom:3px; white-space:pre-wrap;">${yourAnswerHtml}</div>
                <div style="font-size:0.83rem; color:#a7f3d0; white-space:pre-wrap;">${correctAnswerHtml}</div>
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
  } else if (state.drillMode === 'sprint') {
    drillBadge = `<span class="badge badge-admin" style="margin-left:6px;">Quick Sprint</span>`;
    drillSubtext = `<div style="font-size:0.8rem; color:var(--text-steel); margin-top:4px;">Quick Sprint complete (practice sprint — full quiz record unchanged).</div>`;
  } else if (state.drillMode === 'weakest') {
    drillBadge = `<span class="badge badge-admin" style="margin-left:6px;">Weakest Drill</span>`;
    drillSubtext = `<div style="font-size:0.8rem; color:var(--text-steel); margin-top:4px;">Weakest Questions drill complete (practice drill — full quiz record unchanged).</div>`;
  } else if (isExamMode()) {
    drillBadge = `<span class="badge badge-admin" style="margin-left:6px;">Exam Simulation</span>`;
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
      attemptSubmittedForSession = false;
      state.examSubmitted = false;
      state.quizSprintSize = 0;
      setDrillMode('missed');
      state.quizItems = buildQuizItems(
        missedEntries.map(({ item }) => ({ q: item.q, origIndex: item.origIndex })),
        {
          shuffleQuestions: state.shuffleQuestions,
          shuffleOptions: state.shuffleOptions
        }
      );
      state.userAnswers = {};
      draftInputs = {};
      state.currentQIndex = 0;
      resetFlashcardState();
      clearQuizProgress();
      syncSprintSelect();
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
  attemptSubmittedForSession = false;
  state.examSubmitted = false;
  state.quizSprintSize = 0;
  resetFlashcardState();
  clearQuizProgress();
  const prevItems = getActiveItems();
  setDrillMode(null);
  state.userAnswers = {};
  draftInputs = {};
  state.currentQIndex = 0;
  state.quizItems = buildQuizItems(state.activeQuiz.questions || [], {
    shuffleQuestions: state.shuffleQuestions,
    shuffleOptions: state.shuffleOptions,
    prevItems: isRandomOrder() ? prevItems : null
  });
  syncSprintSelect();
  hideSummary();
  resetAndStartQuizTimer();
  renderQuiz();
  if (!silentToast && isRandomOrder()) {
    showToast('Quiz reset with a new random order!', 'info');
  }
}

function toggleFlashcardFlip() {
  if (state.quizViewMode !== 'flashcards' || flashcardCompleted) return;
  flashcardFlipped = !flashcardFlipped;
  const cardEl = document.querySelector('#quiz-body .flashcard');
  const ratingBar = document.querySelector('#quiz-body .flashcard-rating-bar');
  const flipBtn = document.querySelector('#quiz-body [data-fc-action="flip"]');
  if (cardEl) {
    cardEl.classList.toggle('is-flipped', flashcardFlipped);
    cardEl.setAttribute('aria-pressed', String(flashcardFlipped));
  }
  if (ratingBar) {
    ratingBar.classList.toggle('hidden', !flashcardFlipped);
  }
  if (flipBtn) {
    flipBtn.textContent = flashcardFlipped ? 'Show Front' : 'Reveal Answer';
  }
}

function rateCurrentFlashcard(rating) {
  if (state.quizViewMode !== 'flashcards' || flashcardCompleted) return;
  const deck = getFlashcardDeck();
  if (deck.length === 0) return;

  const safeIdx = Math.max(0, Math.min(deck.length - 1, flashcardIndex));
  const currentItem = deck[safeIdx];
  if (!currentItem) return;

  flashcardRatings[currentItem.origIndex] = rating === 'mastered' ? 'mastered' : 'learning';
  flashcardFlipped = false;

  const allRated = deck.every(it => Boolean(flashcardRatings[it.origIndex]));
  if (allRated) {
    flashcardCompleted = true;
    renderQuiz();
    return;
  }

  if (safeIdx < deck.length - 1) {
    flashcardIndex = safeIdx + 1;
  } else {
    const nextUnrated = deck.findIndex(it => !flashcardRatings[it.origIndex]);
    flashcardIndex = nextUnrated !== -1 ? nextUnrated : safeIdx;
  }
  if (!flashcardSubsetOrigIndices) {
    state.currentQIndex = flashcardIndex;
  }
  renderQuiz();
}

function navigateFlashcard(delta) {
  if (state.quizViewMode !== 'flashcards') return;
  const deck = getFlashcardDeck();
  if (deck.length === 0) return;

  if (flashcardCompleted && delta < 0) {
    flashcardCompleted = false;
    flashcardFlipped = false;
    flashcardIndex = deck.length - 1;
    if (!flashcardSubsetOrigIndices) {
      state.currentQIndex = flashcardIndex;
    }
    renderQuiz();
    return;
  }

  if (flashcardCompleted) return;
  const nextIdx = flashcardIndex + delta;
  if (nextIdx >= 0 && nextIdx < deck.length) {
    flashcardIndex = nextIdx;
    flashcardFlipped = false;
    if (!flashcardSubsetOrigIndices) {
      state.currentQIndex = flashcardIndex;
    }
    renderQuiz();
  }
}

function buildFlashcardFrontPreviewHtml(item) {
  const q = item.q || {};
  const qType = getQuestionType(q);
  if (qType === 'mcq') {
    const optionOrder = getOptionOrder(item);
    return `
      <div class="flashcard-choices-preview">
        ${optionOrder.map((origLetter, dIdx) => `
          <div class="flashcard-choice-row">
            <span class="opt-letter">${LETTERS[dIdx]}.</span>
            <span>${escapeHtml(q.options?.[origLetter] ?? '')}</span>
          </div>
        `).join('')}
      </div>
    `;
  }
  if (qType === 'matching') {
    const pairs = Array.isArray(q.pairs) ? q.pairs : [];
    if (pairs.length === 0) return '';
    return `
      <div class="flashcard-matching-preview">
        ${pairs.map((pair, idx) => `
          <div class="flashcard-match-item">
            <span class="opt-letter">${idx + 1}</span>
            <span>${escapeHtml(pair?.left ?? '')}</span>
          </div>
        `).join('')}
      </div>
    `;
  }
  if (qType === 'true_false') {
    return `
      <div class="flashcard-tf-preview">
        <span class="badge badge-private">TRUE</span>
        <span class="badge badge-private">FALSE</span>
      </div>
    `;
  }
  return '<div class="flashcard-id-hint">Think of the exact answer before revealing the back.</div>';
}

function buildFlashcardBackAnswerHtml(item) {
  const q = item.q || {};
  const qType = getQuestionType(q);

  if (qType === 'true_false') {
    const expected = String(q.answer ?? '').trim().toUpperCase();
    return `
      <div class="flashcard-answer-box">
        <div class="flashcard-answer-label">Correct Answer</div>
        <div class="flashcard-answer-main flashcard-answer-tf">${escapeHtml(expected)}</div>
      </div>
    `;
  }

  if (qType === 'identification') {
    const accepted = Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers.filter(Boolean) : [];
    const altHtml = accepted.length > 0
      ? `<div class="flashcard-answer-alt">Also accepted: ${escapeHtml(accepted.join(', '))}</div>`
      : '';
    return `
      <div class="flashcard-answer-box">
        <div class="flashcard-answer-label">Correct Answer</div>
        <div class="flashcard-answer-main">${escapeHtml(q.answer ?? '')}</div>
        ${altHtml}
      </div>
    `;
  }

  if (qType === 'matching') {
    const pairs = Array.isArray(q.pairs) ? q.pairs : [];
    return `
      <div class="flashcard-answer-box">
        <div class="flashcard-answer-label">Correct Matches</div>
        <div class="flashcard-matching-answers">
          ${pairs.map((pair, idx) => `
            <div class="flashcard-match-pair">
              <span class="flashcard-match-left">${idx + 1}. ${escapeHtml(pair?.left ?? '')}</span>
              <span class="flashcard-match-arrow">→</span>
              <span class="flashcard-match-right">${escapeHtml(pair?.right ?? '')}</span>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  const optionOrder = getOptionOrder(item);
  const correctDispIdx = optionOrder.indexOf(q.answer);
  const correctDispLetter = correctDispIdx >= 0 ? LETTERS[correctDispIdx] : (q.answer || '');
  const correctText = q.options?.[q.answer] ?? '';
  return `
    <div class="flashcard-answer-box">
      <div class="flashcard-answer-label">Correct Answer</div>
      <div class="flashcard-answer-main">
        <span class="opt-letter">${escapeHtml(correctDispLetter)}.</span>
        <span>${escapeHtml(correctText)}</span>
      </div>
    </div>
  `;
}

function renderFlashcardsView(bodyEl, items, flaggedSet) {
  const deck = getFlashcardDeck(items);
  if (deck.length === 0) return;

  if (flashcardIndex >= deck.length) flashcardIndex = deck.length - 1;
  if (flashcardIndex < 0) flashcardIndex = 0;

  const counts = getFlashcardCounts(deck);
  const isDrillSubset = Boolean(flashcardSubsetOrigIndices && flashcardSubsetOrigIndices.length > 0);

  const statusBar = document.createElement('div');
  statusBar.className = 'flashcard-status-bar';
  statusBar.innerHTML = `
    <div class="flashcard-status-left">
      <span class="flashcard-counter">${flashcardCompleted ? `Completed ${deck.length} Cards` : `Card ${flashcardIndex + 1} / ${deck.length}`}</span>
      ${isDrillSubset ? '<span class="badge badge-admin">Still Learning Drill</span>' : ''}
    </div>
    <div class="flashcard-progress-text">
      Mastered: <strong>${counts.mastered} / ${counts.total}</strong> • Still Learning: <strong>${counts.learning}</strong>
    </div>
  `;
  bodyEl.appendChild(statusBar);

  if (flashcardCompleted) {
    const learningOrigIndices = deck
      .filter(it => flashcardRatings[it.origIndex] === 'learning')
      .map(it => it.origIndex);
    const allMastered = learningOrigIndices.length === 0;

    const summaryCard = document.createElement('div');
    summaryCard.className = 'card flashcard-summary';
    summaryCard.innerHTML = `
      <div class="flashcard-summary-badges">
        <span class="badge ${allMastered ? 'badge-user' : 'badge-admin'}">${allMastered ? 'All Mastered ✓' : 'Round Complete'}</span>
        ${isDrillSubset ? '<span class="badge badge-private">Still Learning Drill</span>' : ''}
      </div>
      <h3 class="flashcard-summary-title">${allMastered ? 'You mastered every card!' : 'Flashcards Round Complete'}</h3>
      <p class="flashcard-summary-stats">
        Mastered: <strong>${counts.mastered} / ${counts.total}</strong> • Still Learning: <strong>${counts.learning}</strong>
      </p>
      <div class="flashcard-summary-actions">
        ${learningOrigIndices.length > 0
          ? `<button type="button" class="btn-gold" data-fc-action="drill-learning">Drill Still Learning (${learningOrigIndices.length})</button>`
          : ''}
        <button type="button" class="btn-primary" data-fc-action="restart">Restart Flashcards</button>
      </div>
    `;

    const drillBtn = summaryCard.querySelector('[data-fc-action="drill-learning"]');
    if (drillBtn) {
      drillBtn.addEventListener('click', () => {
        flashcardSubsetOrigIndices = learningOrigIndices.slice();
        flashcardRatings = {};
        flashcardIndex = 0;
        flashcardFlipped = false;
        flashcardCompleted = false;
        renderQuiz();
      });
    }

    const restartFcBtn = summaryCard.querySelector('[data-fc-action="restart"]');
    if (restartFcBtn) {
      restartFcBtn.addEventListener('click', () => {
        resetFlashcardState();
        state.currentQIndex = 0;
        renderQuiz();
      });
    }

    bodyEl.appendChild(summaryCard);
    return;
  }

  const item = deck[flashcardIndex];
  const q = item.q || {};
  const qType = getQuestionType(q);
  const displayNum = getDisplayQuestionNumber(item, flashcardIndex);
  const isFlagged = flaggedSet.has(item.origIndex);
  const currentRating = flashcardRatings[item.origIndex] || null;
  const ratingBadgeHtml = currentRating === 'mastered'
    ? '<span class="badge badge-user">Got It ✓</span>'
    : (currentRating === 'learning' ? '<span class="badge badge-admin">Still Learning ↻</span>' : '');
  const explHtml = q.explanation
    ? `<div class="flashcard-explanation"><strong>Explanation:</strong> ${escapeHtml(q.explanation)}</div>`
    : '';
  const sourceHtml = q.sourceRef
    ? `<div class="flashcard-source-ref">Source: ${escapeHtml(q.sourceRef)}</div>`
    : '';

  const scene = document.createElement('div');
  scene.className = 'flashcard-scene';

  const cardEl = document.createElement('div');
  cardEl.className = `flashcard${flashcardFlipped ? ' is-flipped' : ''}`;
  cardEl.tabIndex = 0;
  cardEl.setAttribute('role', 'button');
  cardEl.setAttribute('aria-pressed', String(flashcardFlipped));
  cardEl.setAttribute('aria-label', `Flashcard question ${displayNum}. Tap or press Space to flip.`);

  cardEl.innerHTML = `
    <div class="flashcard-face flashcard-front">
      <div class="flashcard-face-header">
        <div class="flashcard-face-badges">
          <span class="badge badge-private">Question #${escapeHtml(displayNum)}</span>
          <span class="badge badge-visibility">${escapeHtml(getQuestionTypeLabel(qType))}</span>
          ${ratingBadgeHtml}
        </div>
        <button type="button" class="btn-flag${isFlagged ? ' flagged' : ''}" data-fc-flag="true" aria-pressed="${isFlagged}" title="Flag question (F)">${isFlagged ? '★ Flagged' : '☆ Flag'}</button>
      </div>
      <div class="flashcard-body-content">
        <div class="flashcard-question">${escapeHtml(q.question || '')}</div>
        ${buildFlashcardFrontPreviewHtml(item)}
      </div>
      <div class="flashcard-flip-hint">Tap card or press Space to reveal answer</div>
    </div>
    <div class="flashcard-face flashcard-back">
      <div class="flashcard-face-header">
        <div class="flashcard-face-badges">
          <span class="badge badge-user">Answer</span>
          <span class="badge badge-private">Question #${escapeHtml(displayNum)}</span>
          <span class="badge badge-visibility">${escapeHtml(getQuestionTypeLabel(qType))}</span>
        </div>
        <button type="button" class="btn-flag${isFlagged ? ' flagged' : ''}" data-fc-flag="true" aria-pressed="${isFlagged}" title="Flag question (F)">${isFlagged ? '★ Flagged' : '☆ Flag'}</button>
      </div>
      <div class="flashcard-body-content">
        ${buildFlashcardBackAnswerHtml(item)}
        ${explHtml}
        ${sourceHtml}
      </div>
      <div class="flashcard-flip-hint">Tap card or press Space to flip back</div>
    </div>
  `;

  cardEl.addEventListener('click', (e) => {
    const flagTrigger = e.target.closest('[data-fc-flag]');
    if (flagTrigger) {
      e.stopPropagation();
      toggleFlagForOrigIndex(item.origIndex);
      return;
    }
    toggleFlashcardFlip();
  });

  scene.appendChild(cardEl);
  bodyEl.appendChild(scene);

  const ratingBar = document.createElement('div');
  ratingBar.className = `flashcard-rating-bar${flashcardFlipped ? '' : ' hidden'}`;
  ratingBar.innerHTML = `
    <button type="button" class="btn-gold flashcard-rate-btn" data-fc-rate="learning">Still Learning ↻</button>
    <button type="button" class="btn-primary flashcard-rate-btn" data-fc-rate="mastered">Got It ✓</button>
  `;
  ratingBar.querySelector('[data-fc-rate="learning"]').addEventListener('click', () => {
    rateCurrentFlashcard('learning');
  });
  ratingBar.querySelector('[data-fc-rate="mastered"]').addEventListener('click', () => {
    rateCurrentFlashcard('mastered');
  });
  bodyEl.appendChild(ratingBar);

  const navBar = document.createElement('div');
  navBar.className = 'flashcard-nav-bar';
  navBar.innerHTML = `
    <button type="button" class="btn-secondary btn-sm" data-fc-action="prev"${flashcardIndex === 0 ? ' disabled' : ''}>← Previous</button>
    <button type="button" class="btn-secondary btn-sm" data-fc-action="flip">${flashcardFlipped ? 'Show Front' : 'Reveal Answer'}</button>
    <button type="button" class="btn-secondary btn-sm" data-fc-action="next"${flashcardIndex >= deck.length - 1 ? ' disabled' : ''}>Next →</button>
  `;
  navBar.querySelector('[data-fc-action="prev"]').addEventListener('click', () => navigateFlashcard(-1));
  navBar.querySelector('[data-fc-action="flip"]').addEventListener('click', () => toggleFlashcardFlip());
  navBar.querySelector('[data-fc-action="next"]').addEventListener('click', () => navigateFlashcard(1));
  bodyEl.appendChild(navBar);
}

export async function openQuizById(id) {
  try {
    const data = await api(`/api/reviewers/${encodeURIComponent(id)}`);
    clearAutoNextTimer();
    stopQuizTimer();
    answerStreak = 0;
    attemptSubmittedForSession = false;
    mobilePillsExpanded = false;
    draftInputs = {};
    examTimeLimitMinutes = 0;
    examAutoSubmitting = false;
    resetFlashcardState();
    clearQuizSearch();

    const savedOrder = readStorage(STORAGE_KEY_ORDER, 'normal') === 'random' ? 'random' : 'normal';
    const savedAutoNext = readStorage(STORAGE_KEY_AUTO_NEXT, 'false') === 'true';

    state.activeQuiz = data.reviewer;
    state.studyMode = false;
    state.quizViewMode = 'single';
    state.examSubmitted = false;
    setAutoNextPreference(savedAutoNext);

    const questions = state.activeQuiz.questions || [];
    const restored = loadQuizProgress(state.currentUser?.id, state.activeQuiz.id, questions);
    let initialElapsedSec = 0;

    if (restored) {
      state.quizOrder = restored.quizOrder;
      state.shuffleQuestions = restored.quizOrder === 'random';
      state.shuffleOptions = restored.quizOrder === 'random';
      state.quizPracticeMode = restored.quizPracticeMode || 'study';
      examTimeLimitMinutes = restored.examTimeLimitMinutes || 0;
      state.quizSprintSize = restored.quizSprintSize || 0;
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
      if (state.quizPracticeMode === 'exam' && examTimeLimitMinutes > 0) {
        const maxInit = Math.max(0, (examTimeLimitMinutes * 60) - 1);
        initialElapsedSec = Math.min(initialElapsedSec, maxInit);
      }
    } else {
      state.userAnswers = {};
      state.currentQIndex = 0;
      state.flaggedQuestions = new Set();
      state.quizPracticeMode = 'study';
      examTimeLimitMinutes = 0;
      state.quizSprintSize = 0;
      setQuizOrderPreference(savedOrder);
      setDrillMode(null);
      state.quizItems = buildQuizItems(questions);
    }

    const tabsEl = document.getElementById('workspace-tabs');
    if (tabsEl) tabsEl.classList.add('hidden');
    const secBar = document.getElementById('section-context-bar');
    if (secBar) secBar.classList.add('hidden');
    WORKSPACE_VIEWS.forEach(v => {
      const el = document.getElementById('view-' + v);
      if (el) el.classList.add('hidden');
    });
    const viewQuiz = document.getElementById('view-quiz');
    if (viewQuiz) viewQuiz.classList.remove('hidden');

    const titleEl = document.getElementById('quiz-title');
    if (titleEl) titleEl.textContent = state.activeQuiz.title;
    syncStudyButton();
    syncExamModeButton();
    syncSprintSelect();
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
  const answeredCount = countAnsweredItems(items);
  const correctCount = items.filter((item, idx) => isQuestionCorrect(item.q, state.userAnswers[idx])).length;
  const flaggedSet = getFlaggedSet();
  const examPending = isExamPending();
  const isFlashcards = state.quizViewMode === 'flashcards';
  const fcDeck = isFlashcards ? getFlashcardDeck(items) : [];
  const fcCounts = isFlashcards ? getFlashcardCounts(fcDeck) : null;

  updateQuizMeta();
  syncFlaggedButton();
  syncExamModeButton();
  syncStudyButton();
  syncShortcutsHint();

  const scoreEl = document.getElementById('quiz-score-text');
  if (scoreEl) {
    if (isFlashcards && fcCounts) {
      scoreEl.textContent = `Mastered: ${fcCounts.mastered} / ${fcCounts.total} • Still Learning: ${fcCounts.learning}`;
    } else if (examPending) {
      scoreEl.textContent = 'Exam Simulation — Score hidden until submission';
    } else {
      const scoreText = answeredCount >= 1
        ? `Score: ${correctCount} / ${total} (${Math.round((correctCount / answeredCount) * 100)}% accuracy)`
        : `Score: ${correctCount} / ${total}`;
      scoreEl.textContent = scoreText;
      if (answerStreak >= 2) {
        const streakEl = document.createElement('span');
        streakEl.className = 'quiz-streak-pill';
        streakEl.textContent = `• 🔥 ${answerStreak} streak`;
        scoreEl.appendChild(document.createTextNode(' '));
        scoreEl.appendChild(streakEl);
      }
    }
  }

  const answeredEl = document.getElementById('quiz-answered-text');
  if (answeredEl) {
    if (isFlashcards && fcCounts) {
      answeredEl.textContent =
        `Rated: ${fcCounts.rated} / ${fcCounts.total} (${fcCounts.total > 0 ? Math.round((fcCounts.rated / fcCounts.total) * 100) : 0}%)`;
    } else {
      answeredEl.textContent =
        `Answered: ${answeredCount} / ${total} (${total > 0 ? Math.round((answeredCount / total) * 100) : 0}%)`;
    }
  }
  const progressEl = document.getElementById('quiz-progress');
  if (progressEl) {
    if (isFlashcards && fcCounts) {
      progressEl.style.width = `${fcCounts.total > 0 ? (fcCounts.rated / fcCounts.total) * 100 : 0}%`;
    } else {
      progressEl.style.width = `${total > 0 ? (answeredCount / total) * 100 : 0}%`;
    }
  }
  renderTimerDisplay();
  syncSearchWrap();

  // Numbered Navigator Pills
  const pillsEl = document.getElementById('quiz-pills');
  const pillSource = isFlashcards ? fcDeck : items;
  if (pillsEl) {
    pillsEl.innerHTML = '';
    pillSource.forEach((item, idx) => {
      const p = document.createElement('button');
      p.type = 'button';
      p.className = 'pill';
      if (isFlashcards) {
        if (!flashcardCompleted && idx === flashcardIndex) p.classList.add('active');
        const rating = flashcardRatings[item.origIndex];
        if (rating === 'mastered') p.classList.add('correct');
        else if (rating === 'learning') p.classList.add('answered');
      } else {
        if (state.quizViewMode === 'single' && idx === state.currentQIndex) p.classList.add('active');
        const picked = state.userAnswers[idx];
        const hasAns = isAnswerPresent(item.q, picked);
        if (hasAns) {
          if (examPending) {
            p.classList.add('answered');
          } else {
            p.classList.add(isQuestionCorrect(item.q, picked) ? 'correct' : 'wrong');
          }
        } else if (isExamMode() && state.examSubmitted) {
          p.classList.add('wrong');
        }
      }
      if (flaggedSet.has(item.origIndex)) {
        p.classList.add('flagged');
      }
      const origNum = item.q.number ?? (item.origIndex + 1);
      if (isRandomOrder() || state.drillMode === 'sprint') {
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
        if (isFlashcards) {
          flashcardIndex = idx;
          flashcardFlipped = false;
          flashcardCompleted = false;
          if (!flashcardSubsetOrigIndices) {
            state.currentQIndex = idx;
          }
          renderQuiz();
          return;
        }
        state.quizViewMode = 'single';
        state.currentQIndex = idx;
        clearQuizSearch();
        syncViewButtons();
        saveQuizProgress();
        renderQuiz();
      });
      pillsEl.appendChild(p);
    });
  }
  syncPillsCollapse(pillSource.length, isFlashcards && fcCounts ? fcCounts.rated : answeredCount);
  syncExamSubmitBar(items);

  // Completion Summary
  renderSummary(items, correctCount);

  // Questions Container
  const bodyEl = document.getElementById('quiz-body');
  if (!bodyEl) return;
  bodyEl.innerHTML = '';

  const navFooter = document.getElementById('quiz-nav-footer');
  if (total === 0) {
    if (navFooter) navFooter.classList.add('hidden');
    const emptyCard = document.createElement('div');
    emptyCard.className = 'card';
    emptyCard.style.textAlign = 'center';
    emptyCard.style.padding = '32px';
    emptyCard.innerHTML = '<p style="color:var(--text-steel);">This reviewer has no questions.</p>';
    bodyEl.appendChild(emptyCard);
    return;
  }

  if (isFlashcards) {
    if (navFooter) navFooter.classList.add('hidden');
    renderFlashcardsView(bodyEl, items, flaggedSet);
    return;
  }

  if (state.currentQIndex >= total) state.currentQIndex = total - 1;
  if (state.currentQIndex < 0) state.currentQIndex = 0;

  const isSingle = state.quizViewMode === 'single';
  if (navFooter) navFooter.classList.toggle('hidden', !isSingle);
  const prevBtn = document.getElementById('btn-prev-q');
  const nextBtn = document.getElementById('btn-next-q');
  if (prevBtn) prevBtn.disabled = state.currentQIndex === 0;
  if (nextBtn) nextBtn.disabled = state.currentQIndex >= total - 1;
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
      const q = item.q || {};
      const qText = String(q.question || '').toLowerCase();
      if (qText.includes(needle)) return true;
      const qType = getQuestionType(q);
      if (qType === 'mcq') {
        return LETTERS.some(l => String(q.options?.[l] || '').toLowerCase().includes(needle));
      }
      if (qType === 'identification') {
        if (String(q.answer || '').toLowerCase().includes(needle)) return true;
        if (Array.isArray(q.acceptedAnswers)) {
          return q.acceptedAnswers.some(a => String(a || '').toLowerCase().includes(needle));
        }
        return false;
      }
      if (qType === 'matching') {
        if (Array.isArray(q.pairs)) {
          return q.pairs.some(
            p =>
              String(p?.left || '').toLowerCase().includes(needle) ||
              String(p?.right || '').toLowerCase().includes(needle)
          );
        }
        return false;
      }
      return (
        String(q.answer || '').toLowerCase().includes(needle) ||
        String(q.explanation || '').toLowerCase().includes(needle)
      );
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
    const qType = getQuestionType(q);
    const picked = state.userAnswers[itemIdx];
    const hasAns = isAnswerPresent(q, picked);
    const optionOrder = getOptionOrder(item);
    const isFlagged = flaggedSet.has(origIndex);
    const displayNum = getDisplayQuestionNumber(item, itemIdx);
    const examGraded = isExamMode() && state.examSubmitted;
    const explanationHtml = q.explanation
      ? `<div style="margin-top:6px; font-weight:400; opacity:0.92;">${escapeHtml(q.explanation)}</div>`
      : '';

    const card = document.createElement('div');
    card.className = 'q-card';

    const headerRow = document.createElement('div');
    headerRow.className = 'q-card-header';

    const titleDiv = document.createElement('div');
    titleDiv.className = 'q-text';
    if (qType !== 'mcq') {
      const typePill = document.createElement('span');
      typePill.className = 'badge badge-visibility';
      typePill.style.marginRight = '8px';
      typePill.style.verticalAlign = 'middle';
      typePill.textContent = getQuestionTypeLabel(qType);
      titleDiv.appendChild(typePill);
    }
    titleDiv.appendChild(document.createTextNode(`${displayNum}. ${q.question}`));

    const headerActions = document.createElement('div');
    headerActions.className = 'q-card-header-actions';

    const flagBtn = document.createElement('button');
    flagBtn.type = 'button';
    flagBtn.className = `btn-flag${isFlagged ? ' flagged' : ''}`;
    flagBtn.setAttribute('aria-pressed', String(isFlagged));
    flagBtn.title = 'Flag question for review (F)';
    flagBtn.textContent = isFlagged ? '★ Flagged' : '☆ Flag';
    flagBtn.addEventListener('click', () => toggleFlagForOrigIndex(origIndex));

    const reportBtn = document.createElement('button');
    reportBtn.type = 'button';
    reportBtn.className = 'btn-flag btn-report-q';
    reportBtn.title = 'Report typo or wrong answer key';
    reportBtn.textContent = '⚠ Report';
    reportBtn.addEventListener('click', () => openReportIssueModal(item));

    headerActions.appendChild(flagBtn);
    headerActions.appendChild(reportBtn);
    headerRow.appendChild(titleDiv);
    headerRow.appendChild(headerActions);
    card.appendChild(headerRow);

    if (qType === 'true_false') {
      const expected = String(q.answer ?? '').trim().toUpperCase();
      const pickedUpper = hasAns ? String(picked).trim().toUpperCase() : '';
      const tfGrid = document.createElement('div');
      tfGrid.className = 'tf-grid';

      TF_CHOICES.forEach((choiceVal) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'opt-btn tf-btn';

        if (examPending) {
          if (pickedUpper === choiceVal) btn.classList.add('opt-selected');
        } else if (hasAns) {
          btn.disabled = true;
          if (choiceVal === expected) btn.classList.add('opt-correct');
          else if (choiceVal === pickedUpper) btn.classList.add('opt-wrong');
        } else if (examGraded) {
          btn.disabled = true;
          if (choiceVal === expected) btn.classList.add('opt-correct');
        } else if (state.studyMode && choiceVal === expected) {
          btn.classList.add('opt-correct');
        }

        const shortcutLetter = choiceVal === 'TRUE' ? 'T' : 'F';
        btn.innerHTML = `<span class="opt-letter">${shortcutLetter}</span><span>${choiceVal}</span>`;
        btn.addEventListener('click', () => handleAnswer(itemIdx, choiceVal));
        tfGrid.appendChild(btn);
      });
      card.appendChild(tfGrid);

      if (!examPending && (hasAns || examGraded)) {
        const feedbackDiv = document.createElement('div');
        if (hasAns && isQuestionCorrect(q, picked)) {
          feedbackDiv.className = 'q-feedback correct';
          feedbackDiv.innerHTML = `✓ Correct!${explanationHtml}`;
        } else {
          feedbackDiv.className = 'q-feedback wrong';
          const prefix = hasAns ? '✗ Incorrect' : '✗ Unanswered';
          feedbackDiv.innerHTML = `${prefix} — Correct answer: <strong>${escapeHtml(expected)}</strong>${explanationHtml}`;
        }
        card.appendChild(feedbackDiv);
      }
    } else if (qType === 'identification') {
      const isLocked = !examPending && (hasAns || examGraded);
      const isRight = hasAns && isQuestionCorrect(q, picked);

      const idRow = document.createElement('div');
      idRow.className = 'id-answer-row';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'id-answer-input';
      input.placeholder = 'Type your answer...';
      input.autocomplete = 'off';
      input.setAttribute('aria-label', `Answer for question ${displayNum}`);
      if (hasAns) {
        input.value = String(picked);
      } else if (typeof draftInputs[itemIdx] === 'string') {
        input.value = draftInputs[itemIdx];
      }

      if (examPending && hasAns) {
        input.classList.add('opt-selected');
      } else if (isLocked) {
        input.disabled = true;
        input.classList.add(isRight ? 'opt-correct' : 'opt-wrong');
      }

      input.addEventListener('input', () => {
        draftInputs[itemIdx] = input.value;
      });

      const submitBtn = document.createElement('button');
      submitBtn.type = 'button';
      submitBtn.className = 'btn-primary btn-sm';
      if (examPending) {
        submitBtn.textContent = hasAns ? 'Update Answer' : 'Save Answer';
      } else {
        submitBtn.textContent = 'Check Answer';
      }
      if (isLocked) {
        submitBtn.disabled = true;
      }

      const submitIdAnswer = () => {
        if (isLocked) return;
        const val = input.value.trim();
        if (!val) {
          showToast('Please enter an answer first.', 'info');
          input.focus();
          return;
        }
        delete draftInputs[itemIdx];
        handleAnswer(itemIdx, val);
      };

      submitBtn.addEventListener('click', submitIdAnswer);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          submitIdAnswer();
        }
      });

      idRow.appendChild(input);
      if (!isLocked) {
        idRow.appendChild(submitBtn);
      }
      card.appendChild(idRow);

      if (examPending && hasAns) {
        const savedNote = document.createElement('div');
        savedNote.className = 'matching-result-note';
        savedNote.style.marginTop = '8px';
        savedNote.style.color = 'var(--sovereign-gold-soft)';
        savedNote.textContent = '✓ Answer saved (you can edit and update before submitting).';
        card.appendChild(savedNote);
      }

      const acceptedList = Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers.filter(Boolean) : [];
      const altSuffix = acceptedList.length > 0
        ? ` <span style="opacity:0.85; font-weight:400;">(Also accepted: ${escapeHtml(acceptedList.join(', '))})</span>`
        : '';

      if (state.studyMode && !examPending && !hasAns && !examGraded) {
        const studyDiv = document.createElement('div');
        studyDiv.className = 'q-feedback correct';
        studyDiv.innerHTML = `Study Key: <strong>${escapeHtml(q.answer || '')}</strong>${altSuffix}`;
        card.appendChild(studyDiv);
      }

      if (isLocked) {
        const feedbackDiv = document.createElement('div');
        if (isRight) {
          feedbackDiv.className = 'q-feedback correct';
          const exactNote = String(picked).trim().toLowerCase() !== String(q.answer || '').trim().toLowerCase()
            ? ` (Expected: <strong>${escapeHtml(q.answer || '')}</strong>)`
            : '';
          feedbackDiv.innerHTML = `✓ Correct!${exactNote}${explanationHtml}`;
        } else {
          feedbackDiv.className = 'q-feedback wrong';
          const prefix = hasAns ? '✗ Incorrect' : '✗ Unanswered';
          feedbackDiv.innerHTML = `${prefix} — Expected answer: <strong>${escapeHtml(q.answer || '')}</strong>${altSuffix}${explanationHtml}`;
        }
        card.appendChild(feedbackDiv);
      }
    } else if (qType === 'matching') {
      const pairs = Array.isArray(q.pairs) ? q.pairs : [];
      const isLocked = !examPending && (hasAns || examGraded);
      const rightPool = optionOrder.map(rIdx => pairs[rIdx]?.right ?? '');
      const workingSelections = hasAns
        ? picked
        : (draftInputs[itemIdx] && typeof draftInputs[itemIdx] === 'object' ? draftInputs[itemIdx] : {});

      const grid = document.createElement('div');
      grid.className = 'matching-grid';
      const selects = [];
      let matchedPairCount = 0;

      pairs.forEach((pair, pIdx) => {
        const chosenVal = String(workingSelections[pIdx] ?? workingSelections[String(pIdx)] ?? '').trim();
        const expectedRight = String(pair?.right ?? '').trim();
        const isPairCorrect = chosenVal !== '' && chosenVal === expectedRight;
        if (isLocked && isPairCorrect) matchedPairCount++;

        const row = document.createElement('div');
        row.className = 'matching-row';
        if (isLocked) {
          row.classList.add(isPairCorrect ? 'match-correct' : 'match-wrong');
        } else if (examPending && hasAns && chosenVal) {
          row.classList.add('match-selected');
        }

        const leftDiv = document.createElement('div');
        leftDiv.className = 'matching-left';
        leftDiv.innerHTML = `<span class="opt-letter" style="margin-right:8px;">${pIdx + 1}</span><span>${escapeHtml(pair.left)}</span>`;

        const rightDiv = document.createElement('div');
        rightDiv.className = 'matching-right';

        const sel = document.createElement('select');
        sel.setAttribute('aria-label', `Select match for ${pair.left}`);
        const placeholderOpt = document.createElement('option');
        placeholderOpt.value = '';
        placeholderOpt.textContent = '— Select match —';
        sel.appendChild(placeholderOpt);

        rightPool.forEach(optText => {
          const opt = document.createElement('option');
          opt.value = optText;
          opt.textContent = optText;
          if (chosenVal === optText) opt.selected = true;
          sel.appendChild(opt);
        });

        if (isLocked) {
          sel.disabled = true;
        } else {
          sel.addEventListener('change', () => {
            if (!draftInputs[itemIdx] || typeof draftInputs[itemIdx] !== 'object') {
              draftInputs[itemIdx] = hasAns ? { ...picked } : {};
            }
            draftInputs[itemIdx][pIdx] = sel.value;
          });
        }
        selects.push(sel);
        rightDiv.appendChild(sel);

        if (isLocked) {
          const note = document.createElement('div');
          note.className = 'matching-result-note';
          note.textContent = isPairCorrect ? '✓ Matched' : `✗ Correct: ${expectedRight}`;
          rightDiv.appendChild(note);
        } else if (state.studyMode && !examPending) {
          const hint = document.createElement('div');
          hint.className = 'matching-result-note';
          hint.style.color = 'var(--doom-glow)';
          hint.textContent = `Key: ${expectedRight}`;
          rightDiv.appendChild(hint);
        }

        row.appendChild(leftDiv);
        row.appendChild(rightDiv);
        grid.appendChild(row);
      });

      card.appendChild(grid);

      if (!isLocked) {
        const actionsDiv = document.createElement('div');
        actionsDiv.className = 'matching-actions';
        const matchBtn = document.createElement('button');
        matchBtn.type = 'button';
        matchBtn.className = 'btn-primary btn-sm';
        matchBtn.textContent = examPending
          ? (hasAns ? 'Update Matches' : 'Save Matches')
          : 'Check Matches';
        matchBtn.addEventListener('click', () => {
          const matchMap = {};
          for (let i = 0; i < selects.length; i++) {
            const val = selects[i].value.trim();
            if (!val) {
              showToast('Please select a match for every item first.', 'info');
              selects[i].focus();
              return;
            }
            matchMap[i] = val;
          }
          delete draftInputs[itemIdx];
          handleAnswer(itemIdx, matchMap);
        });
        actionsDiv.appendChild(matchBtn);
        card.appendChild(actionsDiv);
      }

      if (isLocked) {
        const feedbackDiv = document.createElement('div');
        if (hasAns && isQuestionCorrect(q, picked)) {
          feedbackDiv.className = 'q-feedback correct';
          feedbackDiv.innerHTML = `✓ Correct! All ${pairs.length}/${pairs.length} pairs matched.${explanationHtml}`;
        } else {
          feedbackDiv.className = 'q-feedback wrong';
          const prefix = hasAns
            ? `✗ Incorrect (${matchedPairCount}/${pairs.length} pairs matched)`
            : '✗ Unanswered';
          feedbackDiv.innerHTML = `${prefix} — Review the correct pairs highlighted above.${explanationHtml}`;
        }
        card.appendChild(feedbackDiv);
      }
    } else {
      // Default: Multiple Choice (MCQ)
      optionOrder.forEach((origLetter, displayIdx) => {
        const displayLetter = LETTERS[displayIdx];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'opt-btn';

        if (examPending) {
          if (picked === origLetter) btn.classList.add('opt-selected');
        } else if (hasAns) {
          btn.disabled = true;
          if (origLetter === q.answer) btn.classList.add('opt-correct');
          else if (origLetter === picked) btn.classList.add('opt-wrong');
        } else if (examGraded) {
          btn.disabled = true;
          if (origLetter === q.answer) btn.classList.add('opt-correct');
        } else if (state.studyMode && origLetter === q.answer) {
          btn.classList.add('opt-correct');
        }

        btn.innerHTML = `<span class="opt-letter">${displayLetter}.</span><span>${escapeHtml(q.options?.[origLetter])}</span>`;
        btn.addEventListener('click', () => handleAnswer(itemIdx, origLetter));
        card.appendChild(btn);
      });

      if (!examPending && (hasAns || examGraded)) {
        const feedbackDiv = document.createElement('div');
        if (hasAns && isQuestionCorrect(q, picked)) {
          feedbackDiv.className = 'q-feedback correct';
          feedbackDiv.innerHTML = `✓ Correct!${explanationHtml}`;
        } else {
          const correctDispIdx = optionOrder.indexOf(q.answer);
          const correctDispLetter = correctDispIdx >= 0 ? LETTERS[correctDispIdx] : q.answer;
          const correctText = q.options?.[q.answer] ?? '';
          feedbackDiv.className = 'q-feedback wrong';
          const prefix = hasAns ? '✗ Incorrect' : '✗ Unanswered';
          feedbackDiv.innerHTML = `${prefix} — Correct answer: <strong>${escapeHtml(correctDispLetter)}.</strong> ${escapeHtml(correctText)}${explanationHtml}`;
        }
        card.appendChild(feedbackDiv);
      }
    }

    bodyEl.appendChild(card);
  });
}

function scheduleAutoNext(items, itemIdx) {
  if (!state.autoNext || state.quizViewMode !== 'single') return;
  const nextIdx = findNextUnansweredIndex(items, itemIdx);
  if (nextIdx === -1) return;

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

function handleAnswer(itemIdx, answerVal) {
  if (isExamMode() && state.examSubmitted) return;

  const items = getActiveItems();
  const answeredItem = items[itemIdx];
  if (!answeredItem) return;

  const normalizedVal =
    answerVal && typeof answerVal === 'object' && !Array.isArray(answerVal)
      ? { ...answerVal }
      : answerVal;

  // Exam Simulation Mode (pre-submission): allow selecting & changing choice without leaking feedback
  if (isExamPending()) {
    const wasUnanswered = !isAnswerPresent(answeredItem.q, state.userAnswers[itemIdx]);
    clearAutoNextTimer();
    delete draftInputs[itemIdx];
    state.userAnswers[itemIdx] = normalizedVal;
    saveQuizProgress();
    renderQuiz();
    if (wasUnanswered) {
      scheduleAutoNext(items, itemIdx);
    }
    return;
  }

  // Instant Study Feedback Mode
  if (isAnswerPresent(answeredItem.q, state.userAnswers[itemIdx])) return;
  clearAutoNextTimer();
  delete draftInputs[itemIdx];
  state.userAnswers[itemIdx] = normalizedVal;

  if (isQuestionCorrect(answeredItem.q, normalizedVal)) {
    answerStreak++;
  } else {
    answerStreak = 0;
  }

  const allAnswered = items.length > 0 && countAnsweredItems(items) === items.length;

  if (allAnswered) {
    stopQuizTimer();
    clearQuizProgress();
  } else {
    saveQuizProgress();
  }

  renderQuiz();

  if (allAnswered) {
    const summaryEl = document.getElementById('quiz-summary');
    if (summaryEl && !summaryEl.classList.contains('hidden')) {
      summaryEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    submitStudyAttempt(items);
    return;
  }

  scheduleAutoNext(items, itemIdx);
}

export function initQuiz(onBackToLibrary) {
  syncViewButtons();
  syncOrderButtons();
  syncAutoNextButton();
  syncStudyButton();
  syncExamModeButton();
  syncSprintSelect();
  syncFlaggedButton();

  const togglePillsBtn = document.getElementById('btn-toggle-pills');
  if (togglePillsBtn) {
    togglePillsBtn.addEventListener('click', () => {
      mobilePillsExpanded = !mobilePillsExpanded;
      if (state.quizViewMode === 'flashcards') {
        const fcDeck = getFlashcardDeck();
        syncPillsCollapse(fcDeck.length, getFlashcardCounts(fcDeck).rated);
      } else {
        syncPillsCollapse(getActiveItems().length);
      }
    });
  }

  const exitBtn = document.getElementById('btn-exit-quiz');
  if (exitBtn) {
    exitBtn.addEventListener('click', async () => {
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
  }

  const viewSingleBtn = document.getElementById('btn-view-single');
  if (viewSingleBtn) {
    viewSingleBtn.addEventListener('click', () => {
      clearAutoNextTimer();
      state.quizViewMode = 'single';
      clearQuizSearch();
      syncViewButtons();
      renderQuiz();
    });
  }

  const viewAllBtn = document.getElementById('btn-view-all');
  if (viewAllBtn) {
    viewAllBtn.addEventListener('click', () => {
      clearAutoNextTimer();
      state.quizViewMode = 'all';
      syncViewButtons();
      renderQuiz();
    });
  }

  const viewFlashcardsBtn = document.getElementById('btn-view-flashcards');
  if (viewFlashcardsBtn) {
    viewFlashcardsBtn.addEventListener('click', () => {
      clearAutoNextTimer();
      state.quizViewMode = 'flashcards';
      flashcardFlipped = false;
      if (!flashcardSubsetOrigIndices) {
        flashcardIndex = state.currentQIndex || 0;
      }
      clearQuizSearch();
      syncViewButtons();
      renderQuiz();
    });
  }

  const quizSearchInput = document.getElementById('quiz-search');
  if (quizSearchInput) {
    quizSearchInput.addEventListener('input', () => {
      quizSearchQuery = quizSearchInput.value || '';
      renderQuiz();
    });
  }

  const orderNormalBtn = document.getElementById('btn-order-normal');
  if (orderNormalBtn) {
    orderNormalBtn.addEventListener('click', () => {
      if (!state.activeQuiz) return;
      clearAutoNextTimer();
      if (state.quizOrder === 'normal' && !isDrillRun()) {
        showToast('Already in Normal Order.', 'info');
        return;
      }
      answerStreak = 0;
      attemptSubmittedForSession = false;
      state.examSubmitted = false;
      state.quizSprintSize = 0;
      clearQuizProgress();
      setQuizOrderPreference('normal');
      setDrillMode(null);
      state.userAnswers = {};
      draftInputs = {};
      state.currentQIndex = 0;
      resetFlashcardState();
      state.quizItems = buildQuizItems(state.activeQuiz.questions || [], {
        shuffleQuestions: false,
        shuffleOptions: false
      });
      syncOrderButtons();
      syncSprintSelect();
      hideSummary();
      resetAndStartQuizTimer();
      renderQuiz();
      showToast('Normal Order: original verbatim order restored.', 'info');
    });
  }

  const orderRandomBtn = document.getElementById('btn-order-random');
  if (orderRandomBtn) {
    orderRandomBtn.addEventListener('click', () => {
      if (!state.activeQuiz) return;
      clearAutoNextTimer();
      answerStreak = 0;
      attemptSubmittedForSession = false;
      state.examSubmitted = false;
      state.quizSprintSize = 0;
      clearQuizProgress();
      const wasRandom = isRandomOrder() && !isDrillRun();
      const prevItems = getActiveItems();
      setQuizOrderPreference('random');
      setDrillMode(null);
      state.userAnswers = {};
      draftInputs = {};
      state.currentQIndex = 0;
      resetFlashcardState();
      state.quizItems = buildQuizItems(state.activeQuiz.questions || [], {
        shuffleQuestions: true,
        shuffleOptions: true,
        prevItems
      });
      syncOrderButtons();
      syncSprintSelect();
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
  }

  const studyModeBtn = document.getElementById('btn-study-mode');
  if (studyModeBtn) {
    studyModeBtn.addEventListener('click', () => {
      if (isExamPending()) {
        showToast('Turn off Exam Sim to use Study Mode answer reveal.', 'info');
        return;
      }
      state.studyMode = !state.studyMode;
      syncStudyButton();
      renderQuiz();
    });
  }

  const examModeBtn = document.getElementById('btn-mode-exam');
  if (examModeBtn) {
    examModeBtn.addEventListener('click', () => {
      if (!state.activeQuiz) return;
      const hasProgress = Object.keys(state.userAnswers || {}).length > 0 && !state.examSubmitted;
      if (hasProgress && !confirm('Switching practice mode will reset your current answers. Continue?')) {
        return;
      }
      clearAutoNextTimer();
      answerStreak = 0;
      attemptSubmittedForSession = false;
      state.quizPracticeMode = isExamMode() ? 'study' : 'exam';
      state.examSubmitted = false;
      examTimeLimitMinutes = 0;
      examAutoSubmitting = false;
      if (isExamMode()) {
        state.studyMode = false;
      }
      state.userAnswers = {};
      draftInputs = {};
      state.currentQIndex = 0;
      clearQuizProgress();
      hideSummary();
      syncExamModeButton();
      syncStudyButton();
      resetAndStartQuizTimer();
      renderQuiz();
      showToast(
        isExamMode()
          ? 'Exam Simulation ON: answers stay hidden until you click Submit Exam.'
          : 'Exam Simulation OFF: instant answer feedback restored.',
        'info'
      );
    });
  }

  const examTimerSelect = document.getElementById('exam-timer-select');
  if (examTimerSelect) {
    examTimerSelect.addEventListener('change', () => {
      if (!state.activeQuiz || !isExamMode() || state.examSubmitted) return;
      const parsed = Number(examTimerSelect.value);
      examTimeLimitMinutes = EXAM_TIMER_OPTIONS.includes(parsed) ? parsed : 0;
      examAutoSubmitting = false;
      resetAndStartQuizTimer(0);
      updateQuizMeta();
      saveQuizProgress();
      showToast(
        examTimeLimitMinutes > 0
          ? `Exam countdown started: ${examTimeLimitMinutes} minutes remaining.`
          : 'Exam timer set to unlimited.',
        'info'
      );
    });
  }

  const sprintSelect = document.getElementById('quiz-sprint-select');
  if (sprintSelect) {
    sprintSelect.addEventListener('change', () => {
      startPracticeLengthSelection(sprintSelect.value);
    });
  }

  const submitExamBtn = document.getElementById('btn-submit-exam');
  if (submitExamBtn) {
    submitExamBtn.addEventListener('click', () => {
      submitExamSession();
    });
  }

  const autoNextBtn = document.getElementById('btn-auto-next');
  if (autoNextBtn) {
    autoNextBtn.addEventListener('click', () => {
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
  }

  const reviewFlaggedBtn = document.getElementById('btn-review-flagged');
  if (reviewFlaggedBtn) {
    reviewFlaggedBtn.addEventListener('click', () => {
      startFlaggedDrill();
    });
  }

  const restartQuizBtn = document.getElementById('btn-restart-quiz');
  if (restartQuizBtn) {
    restartQuizBtn.addEventListener('click', () => {
      restartFullQuiz();
    });
  }

  const prevQBtn = document.getElementById('btn-prev-q');
  if (prevQBtn) {
    prevQBtn.addEventListener('click', () => {
      clearAutoNextTimer();
      if (state.currentQIndex > 0) {
        state.currentQIndex--;
        saveQuizProgress();
        renderQuiz();
      }
    });
  }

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

  const nextQBtn = document.getElementById('btn-next-q');
  if (nextQBtn) {
    nextQBtn.addEventListener('click', () => {
      clearAutoNextTimer();
      const items = getActiveItems();
      if (state.activeQuiz && state.currentQIndex < items.length - 1) {
        state.currentQIndex++;
        saveQuizProgress();
        renderQuiz();
      }
    });
  }

  // Report Question Issue Modal Handlers
  const btnCancelReport = document.getElementById('btn-cancel-report-issue');
  if (btnCancelReport) {
    btnCancelReport.addEventListener('click', () => {
      const modal = document.getElementById('report-issue-modal');
      if (modal) modal.classList.add('hidden');
      pendingReportContext = null;
    });
  }

  const reportForm = document.getElementById('report-issue-form');
  if (reportForm) {
    reportForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!pendingReportContext) return;

      const errBox = document.getElementById('report-issue-error');
      const reasonInput = document.getElementById('report-issue-reason');
      const submitBtn = document.getElementById('btn-submit-report-issue');
      const modal = document.getElementById('report-issue-modal');
      if (errBox) errBox.classList.add('hidden');

      const reason = (reasonInput?.value || '').trim();
      if (reason.length < 3 || reason.length > 400) {
        if (errBox) {
          errBox.textContent = 'Please describe the issue in 3 to 400 characters.';
          errBox.classList.remove('hidden');
        }
        return;
      }

      if (submitBtn && submitBtn.disabled) return;
      const prevText = submitBtn ? submitBtn.textContent : 'Submit Report';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Submitting...';
      }

      try {
        await api('/api/reports', {
          method: 'POST',
          body: JSON.stringify({
            reviewerId: pendingReportContext.reviewerId,
            questionIndex: pendingReportContext.questionIndex,
            reason
          })
        });
        if (modal) modal.classList.add('hidden');
        if (reasonInput) reasonInput.value = '';
        pendingReportContext = null;
        showToast('Issue reported to reviewer owner / section officer!', 'success');
      } catch (err) {
        if (errBox) {
          errBox.textContent = err.message || 'Failed to submit report.';
          errBox.classList.remove('hidden');
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = prevText;
        }
      }
    });
  }

  // Verbatim JSON Export (compatible with Creator Bulk JSON Paste across all 4 question types)
  const exportJsonBtn = document.getElementById('btn-export-json');
  if (exportJsonBtn) {
    exportJsonBtn.addEventListener('click', () => {
      if (!state.activeQuiz) return;
      const questions = (state.activeQuiz.questions || []).map((q, idx) => {
        const qType = getQuestionType(q);
        const num = q.number ?? (idx + 1);
        const baseText = q.question ?? '';
        const expl = q.explanation ? { explanation: q.explanation } : {};

        if (qType === 'true_false') {
          return {
            number: num,
            type: 'true_false',
            question: baseText,
            answer: String(q.answer ?? 'TRUE').trim().toUpperCase(),
            ...expl
          };
        }
        if (qType === 'identification') {
          const out = {
            number: num,
            type: 'identification',
            question: baseText,
            answer: q.answer ?? '',
            ...expl
          };
          if (Array.isArray(q.acceptedAnswers) && q.acceptedAnswers.length > 0) {
            out.acceptedAnswers = q.acceptedAnswers.slice();
          }
          return out;
        }
        if (qType === 'matching') {
          return {
            number: num,
            type: 'matching',
            question: baseText,
            pairs: Array.isArray(q.pairs)
              ? q.pairs.map(p => ({ left: p?.left ?? '', right: p?.right ?? '' }))
              : [],
            ...expl
          };
        }
        return {
          number: num,
          question: baseText,
          options: {
            A: q.options?.A ?? '',
            B: q.options?.B ?? '',
            C: q.options?.C ?? '',
            D: q.options?.D ?? ''
          },
          answer: q.answer ?? 'A',
          ...expl
        };
      });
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

  // Standalone Offline HTML Export (XSS-safe escaping + All 4 Question Types + Normal/Random Order + Study Mode + Reset)
  const exportOfflineBtn = document.getElementById('btn-export-offline');
  if (exportOfflineBtn) {
    exportOfflineBtn.addEventListener('click', () => {
      if (!state.activeQuiz) return;
      const qJson = JSON.stringify(state.activeQuiz.questions || [])
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
      const html = [
        '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">',
        `<title>${escapeHtml(state.activeQuiz.title)} — Syntax Error</title>`,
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
        '.qtag{display:inline-block;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:#1C2320;border:1px solid #3B4944;color:#94A39D;margin-right:8px;vertical-align:middle}',
        'button.opt{display:block;width:100%;text-align:left;background:#1C2320;color:#E8ECEA;border:1px solid #2D3733;padding:11px 14px;border-radius:8px;margin-top:8px;cursor:pointer;font-size:15px;white-space:pre-wrap}',
        'button.opt:hover:not(:disabled){border-color:#1B6B4A}',
        'button.opt:disabled{cursor:default}',
        'button.opt.ok{background:rgba(46,204,113,.16);border-color:#2ECC71;color:#a7f3d0}',
        'button.opt.no{background:rgba(217,56,58,.18);border-color:#D9383A;color:#fecaca}',
        '.tf-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:6px}',
        '.tf-grid button.opt{margin-top:0;text-align:center;font-weight:700;padding:14px}',
        '.id-row{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}',
        '.id-in{flex:1 1 220px;background:#0B0E0D;color:#E8ECEA;border:1px solid #2D3733;border-radius:8px;padding:10px 12px;font-size:15px}',
        '.id-in.ok{border-color:#2ECC71;background:rgba(46,204,113,.1);color:#a7f3d0}',
        '.id-in.no{border-color:#D9383A;background:rgba(217,56,58,.12);color:#fecaca}',
        '.m-grid{display:flex;flex-direction:column;gap:8px;margin-top:8px}',
        '.m-row{display:grid;grid-template-columns:1.1fr 1fr;gap:10px;align-items:center;background:#1C2320;border:1px solid #2D3733;border-radius:8px;padding:10px 12px}',
        '.m-row.ok{border-color:#2ECC71;background:rgba(46,204,113,.14)}',
        '.m-row.no{border-color:#D9383A;background:rgba(217,56,58,.15)}',
        '.m-sel{width:100%;background:#0B0E0D;color:#E8ECEA;border:1px solid #2D3733;border-radius:7px;padding:8px 10px;font-size:14px}',
        '.m-note{font-size:12px;font-weight:600;margin-top:4px}',
        '.m-act{display:flex;justify-content:flex-end;margin-top:10px}',
        '.fb{margin-top:10px;padding:8px 12px;border-radius:8px;font-size:13px;font-weight:600;white-space:pre-wrap}',
        '.fb.ok{background:rgba(46,204,113,.14);border:1px solid rgba(46,204,113,.38);color:#a7f3d0}',
        '.fb.no{background:rgba(217,56,58,.15);border:1px solid rgba(217,56,58,.42);color:#fecaca}',
        '@media(max-width:600px){.m-row{grid-template-columns:1fr}.id-row button{width:100%}}',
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
        'function qt(q){const t=typeof(q&&q.type)==="string"?q.type.trim().toLowerCase():"mcq";return (t==="true_false"||t==="identification"||t==="matching")?t:"mcq";}',
        'function nid(s){return String(s==null?"":s).trim().toLowerCase().replace(/[^a-z0-9]+/g," ").trim();}',
        'function hasA(q,p){if(p==null)return false;const t=qt(q);if(t==="matching")return typeof p==="object"&&!Array.isArray(p)&&Object.keys(p).length>0;return String(p).trim().length>0;}',
        'function isOk(q,p){if(!hasA(q,p))return false;const t=qt(q);if(t==="true_false")return String(p).trim().toUpperCase()===String(q.answer||"").trim().toUpperCase();if(t==="identification"){const np=nid(p);if(!np)return false;const acc=[q.answer].concat(Array.isArray(q.acceptedAnswers)?q.acceptedAnswers:[]);return acc.some(x=>nid(x)===np);}if(t==="matching"){const ps=Array.isArray(q.pairs)?q.pairs:[];return ps.length>0&&ps.every((pr,i)=>String((p[i]!=null?p[i]:p[String(i)])||"").trim()===String(pr.right||"").trim());}return p===q.answer;}',
        'function shufIdx(n){const b=[];for(let i=0;i<n;i++)b.push(i);if(n<=1)return b;let r=fy(b),k=0;while(k<10&&r.every((v,i)=>v===i)){r=fy(b);k++;}if(r.every((v,i)=>v===i)){const t=r[0];r[0]=r[1];r[1]=t;}return r;}',
        'function build(prev){const rnd=order==="random";const m=QS.map((q,i)=>{const t=qt(q);const o=t==="matching"?shufIdx(Array.isArray(q.pairs)?q.pairs.length:0):(t==="mcq"?(rnd?fy(L):L.slice()):[]);return {q,i,o};});if(!rnd||m.length<=1)return m;const pf=prev&&prev.length?prev[0].i:null;let r=fy(m),k=0;while(k<12&&pf!==null&&r[0].i===pf){r=fy(m);k++;}if(pf!==null&&r[0].i===pf){const s=1+Math.floor(Math.random()*(r.length-1));const t=r[0];r[0]=r[s];r[s]=t;}return r;}',
        'function syncBtns(){document.getElementById("btn-normal").className="ctrl"+(order==="normal"?" primary":"");document.getElementById("btn-random").className="ctrl"+(order==="random"?" gold":"");document.getElementById("btn-study").className="ctrl"+(study?" gold":"");document.getElementById("btn-study").textContent="Study Mode: "+(study?"ON":"OFF");}',
        'function stats(){const t=items.length,a=items.filter((x,i)=>hasA(x.q,ans[i])).length,c=items.filter((x,i)=>isOk(x.q,ans[i])).length;const acc=a>0?" ("+Math.round((c/a)*100)+"% accuracy)":"";document.getElementById("sc").textContent="Score: "+c+" / "+t+acc+" • Answered: "+a+" / "+t+" • "+(order==="random"?"Random Order":"Normal Order");}',
        'function addExpl(el,q){if(q&&q.explanation){const d=document.createElement("div");d.style.marginTop="5px";d.style.fontWeight="400";d.textContent=q.explanation;el.appendChild(d);}}',
        'function render(){const app=document.getElementById("app");app.innerHTML="";syncBtns();stats();',
        'if(!items.length){const e=document.createElement("div");e.className="card";e.textContent="This reviewer has no questions.";app.appendChild(e);return;}',
        'items.forEach((it,idx)=>{const q=it.q;const t=qt(q);const c=document.createElement("div");c.className="card";',
        'const h=document.createElement("div");h.className="q";const num=order==="random"?(idx+1):(q.number!=null?q.number:(it.i+1));if(t==="mcq"){h.textContent=num+". "+(q.question||"");}else{const tg=document.createElement("span");tg.className="qtag";tg.textContent=t==="true_false"?"True / False":(t==="identification"?"Identification":"Matching");h.appendChild(tg);const qtSpan=document.createElement("span");qtSpan.textContent=num+". "+(q.question||"");h.appendChild(qtSpan);}c.appendChild(h);',
        'const picked=ans[idx];const answered=hasA(q,picked);',
        'if(t==="true_false"){const exp=String(q.answer||"").trim().toUpperCase();const g=document.createElement("div");g.className="tf-grid";["TRUE","FALSE"].forEach(v=>{const b=document.createElement("button");b.type="button";b.className="opt";b.textContent=v;if(answered){b.disabled=true;if(v===exp)b.classList.add("ok");else if(v===String(picked).toUpperCase())b.classList.add("no");}else if(study&&v===exp){b.classList.add("ok");}b.onclick=()=>{if(hasA(q,ans[idx]))return;ans[idx]=v;render();};g.appendChild(b);});c.appendChild(g);if(answered){const fb=document.createElement("div");const ok=isOk(q,picked);fb.className="fb "+(ok?"ok":"no");fb.textContent=ok?"✓ Correct!":"✗ Incorrect — Correct answer: "+exp;addExpl(fb,q);c.appendChild(fb);}}',
        'else if(t==="identification"){const row=document.createElement("div");row.className="id-row";const inp=document.createElement("input");inp.type="text";inp.className="id-in";inp.placeholder="Type your answer...";if(answered){inp.value=String(picked);inp.disabled=true;inp.classList.add(isOk(q,picked)?"ok":"no");}const sub=function(){if(hasA(q,ans[idx]))return;const v=inp.value.trim();if(!v)return;ans[idx]=v;render();};inp.onkeydown=function(e){if(e.key==="Enter"){e.preventDefault();sub();}};row.appendChild(inp);if(!answered){const btn=document.createElement("button");btn.type="button";btn.className="ctrl primary";btn.textContent="Check Answer";btn.onclick=sub;row.appendChild(btn);}c.appendChild(row);if(study&&!answered){const sk=document.createElement("div");sk.className="fb ok";sk.textContent="Study Key: "+(q.answer||"");c.appendChild(sk);}if(answered){const fb=document.createElement("div");const ok=isOk(q,picked);fb.className="fb "+(ok?"ok":"no");fb.textContent=ok?"✓ Correct!":"✗ Incorrect — Expected answer: "+(q.answer||"");addExpl(fb,q);c.appendChild(fb);}}',
        'else if(t==="matching"){const ps=Array.isArray(q.pairs)?q.pairs:[];const pool=it.o.map(ri=>(ps[ri]&&ps[ri].right)||"");const mg=document.createElement("div");mg.className="m-grid";const sels=[];let mc=0;ps.forEach((pr,pi)=>{const r=document.createElement("div");r.className="m-row";const ch=answered?String((picked[pi]!=null?picked[pi]:picked[String(pi)])||"").trim():"";const okp=answered&&ch===String(pr.right||"").trim();if(answered){if(okp)mc++;r.classList.add(okp?"ok":"no");}const ld=document.createElement("div");ld.textContent=(pi+1)+". "+(pr.left||"");const rd=document.createElement("div");const s=document.createElement("select");s.className="m-sel";const po=document.createElement("option");po.value="";po.textContent="— Select match —";s.appendChild(po);pool.forEach(rt=>{const o=document.createElement("option");o.value=rt;o.textContent=rt;if(ch===rt)o.selected=true;s.appendChild(o);});if(answered)s.disabled=true;sels.push(s);rd.appendChild(s);if(answered){const nt=document.createElement("div");nt.className="m-note";nt.textContent=okp?"✓ Matched":"✗ Correct: "+(pr.right||"");rd.appendChild(nt);}else if(study){const nt=document.createElement("div");nt.className="m-note";nt.style.color="#2ECC71";nt.textContent="Key: "+(pr.right||"");rd.appendChild(nt);}r.appendChild(ld);r.appendChild(rd);mg.appendChild(r);});c.appendChild(mg);if(!answered){const ad=document.createElement("div");ad.className="m-act";const mb=document.createElement("button");mb.type="button";mb.className="ctrl primary";mb.textContent="Check Matches";mb.onclick=function(){const mp={};for(let i=0;i<sels.length;i++){const v=sels[i].value.trim();if(!v){sels[i].focus();return;}mp[i]=v;}ans[idx]=mp;render();};ad.appendChild(mb);c.appendChild(ad);}if(answered){const fb=document.createElement("div");const ok=isOk(q,picked);fb.className="fb "+(ok?"ok":"no");fb.textContent=ok?"✓ Correct! All "+ps.length+"/"+ps.length+" pairs matched.":"✗ Incorrect ("+mc+"/"+ps.length+" pairs matched)";addExpl(fb,q);c.appendChild(fb);}}',
        'else{it.o.forEach((ol,di)=>{const b=document.createElement("button");b.type="button";b.className="opt";b.textContent=L[di]+". "+((q.options&&q.options[ol])||"");if(answered){b.disabled=true;if(ol===q.answer)b.classList.add("ok");else if(ol===picked)b.classList.add("no");}else if(study&&ol===q.answer){b.classList.add("ok");}b.onclick=()=>{if(ans[idx])return;ans[idx]=ol;render();};c.appendChild(b);});if(answered){const fb=document.createElement("div");if(picked===q.answer){fb.className="fb ok";fb.textContent="✓ Correct!";}else{const ci=it.o.indexOf(q.answer);const cl=ci>=0?L[ci]:q.answer;const ct=(q.options&&q.options[q.answer])||"";fb.className="fb no";fb.textContent="✗ Incorrect — Correct answer: "+cl+". "+ct;}addExpl(fb,q);c.appendChild(fb);}}',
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
  }

  if (!sessionListenerAttached) {
    sessionListenerAttached = true;
    window.addEventListener('app:session-expired', () => {
      clearAutoNextTimer();
      stopQuizTimer();
      examTimeLimitMinutes = 0;
      examAutoSubmitting = false;
      resetFlashcardState();
      pendingReportContext = null;
      draftInputs = {};
    });
  }

  // Single keyboard shortcut listener for Single View & Flashcards navigation, quick answer/flip, and flag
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
      if (document.querySelector('.modal-backdrop:not(.hidden)')) return;

      const active = document.activeElement;
      if (active && (['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) || active.isContentEditable)) {
        return;
      }

      if (!state.activeQuiz) return;

      if (state.quizViewMode === 'flashcards') {
        const fcDeck = getFlashcardDeck();
        if (fcDeck.length === 0) return;

        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          navigateFlashcard(-1);
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          navigateFlashcard(1);
          return;
        }
        if (e.key === ' ' || e.key === 'Enter') {
          const isOtherButton = active && active.tagName === 'BUTTON' && !active.disabled;
          if (!isOtherButton && !flashcardCompleted) {
            e.preventDefault();
            toggleFlashcardFlip();
          }
          return;
        }
        const lowerFc = e.key.toLowerCase();
        if (!flashcardCompleted && flashcardFlipped) {
          if (lowerFc === '1') {
            e.preventDefault();
            rateCurrentFlashcard('learning');
            return;
          }
          if (lowerFc === '2') {
            e.preventDefault();
            rateCurrentFlashcard('mastered');
            return;
          }
        }
        if (!flashcardCompleted && lowerFc === 'f') {
          const fcItem = fcDeck[Math.max(0, Math.min(fcDeck.length - 1, flashcardIndex))];
          if (fcItem) {
            e.preventDefault();
            toggleFlagForOrigIndex(fcItem.origIndex);
          }
        }
        return;
      }

      if (state.quizViewMode !== 'single') return;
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
        const currentItem = items[state.currentQIndex];
        const isInteractiveButton = active &&
          active.tagName === 'BUTTON' &&
          !active.disabled &&
          !active.classList.contains('opt-btn');
        if (!isInteractiveButton && currentItem && isAnswerPresent(currentItem.q, state.userAnswers[state.currentQIndex])) {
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
      const itemIdx = state.currentQIndex;
      const item = items[itemIdx];
      const qType = item ? getQuestionType(item.q) : 'mcq';
      const canAnswerNow =
        item &&
        !(isExamMode() && state.examSubmitted) &&
        (isExamPending() || !isAnswerPresent(item.q, state.userAnswers[itemIdx]));

      // True / False keyboard shortcuts: T/1 -> TRUE, F/2 -> FALSE (when answerable)
      if (qType === 'true_false' && canAnswerNow) {
        if (lower === 't' || lower === '1') {
          e.preventDefault();
          handleAnswer(itemIdx, 'TRUE');
          return;
        }
        if (lower === 'f' || lower === '2') {
          e.preventDefault();
          handleAnswer(itemIdx, 'FALSE');
          return;
        }
      }

      if (lower === 'f') {
        if (item) {
          e.preventDefault();
          toggleFlagForOrigIndex(item.origIndex);
        }
        return;
      }

      if (qType === 'mcq' && canAnswerNow && Object.prototype.hasOwnProperty.call(keyToOptionIdx, lower)) {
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
