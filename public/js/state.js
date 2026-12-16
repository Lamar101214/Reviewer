export const state = {
  currentUser: null,
  hasServerGeminiKey: false,
  myReviewers: [],
  distributedReviewers: [],
  libraryTab: 'distributed', // 'distributed' | 'mine'
  creatorMode: 'ai', // 'ai' | 'manual'
  uploadedImages: [],
  draftQuestions: [],
  editingReviewerId: null,
  activeQuiz: null,
  userAnswers: {},
  quizViewMode: 'single', // 'single' | 'all'
  studyMode: false,
  currentQIndex: 0,
  shuffleQuestions: false,
  shuffleOptions: false,
  quizItems: [],
  retryMissedOnly: false
};
