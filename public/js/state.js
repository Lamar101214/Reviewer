function readStorage(key, fallback) {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

const initialQuizOrder = readStorage('syntax3b_quiz_order', 'normal') === 'random' ? 'random' : 'normal';
const initialAutoNext = readStorage('syntax3b_auto_next', 'false') === 'true';

export const state = {
  currentUser: null,
  hasServerGeminiKey: false,
  myReviewers: [],
  distributedReviewers: [],
  publicReviewers: [],
  sharedReviewers: [],
  libraryTab: 'distributed', // 'section' | 'distributed' | 'mine' | 'public'
  creatorMode: 'pdf', // 'pdf' | 'ai' | 'manual'
  uploadedImages: [],
  uploadedPdfs: [],
  extractedContextId: null,
  verificationFilter: 'all',
  draftQuestions: [],
  editingReviewerId: null,
  activeQuiz: null,
  userAnswers: {},
  quizViewMode: 'single', // 'single' | 'all'
  studyMode: false,
  autoNext: initialAutoNext,
  currentQIndex: 0,
  quizOrder: initialQuizOrder, // 'normal' | 'random'
  shuffleQuestions: initialQuizOrder === 'random',
  shuffleOptions: initialQuizOrder === 'random',
  quizItems: [],
  flaggedQuestions: new Set(),
  drillMode: null, // null | 'missed' | 'flagged'
  retryMissedOnly: false,
  reviewFlaggedOnly: false,
  quizStartedAt: null,
  quizElapsedSec: 0,
  settings: { allowUserSectionCreation: true, maxSectionsPerUser: 5 },
  sections: [],
  pendingSections: [],
  canCreateSection: true,
  activeSectionId: readStorage('syntax3b_active_section', 'all'),
  sectionReviewers: [],
  subjects: [],
  activeSubject: 'all',
  activeCategory: 'all',
  dashboardData: null,
  leaderboardPeriod: 'week',
  leaderboardSort: 'xp',
  quizPracticeMode: 'study',
  examSubmitted: false,
  quizSprintSize: 0
};
