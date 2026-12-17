import { api, showToast } from './api.js';
import { state } from './state.js';
import { initAuth } from './auth.js';
import { initDashboard, refreshDashboard, restoreOnboardingStrip } from './dashboard.js';
import { initSections, refreshSections, openSectionManager } from './sections.js';
import { initLeaderboard, refreshLeaderboard } from './leaderboard.js';
import { initLibrary, refreshLibrary } from './library.js';
import { initCreator, syncCreatorSectionOptions } from './creator.js';
import { initQuiz } from './quiz.js';
import { initAdmin, loadAdminUsers } from './admin.js';
import { initGuide, syncGuideRoleVisibility } from './guide.js';
import { initMusicPlayer } from './player.js';

const WORKSPACE_VIEWS = ['dashboard', 'library', 'leaderboard', 'sections', 'creator', 'admin'];
const STORAGE_KEY_ACTIVE_SECTION = 'syntax3b_active_section';

let currentWorkspaceView = 'dashboard';

function writeStorage(key, value) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

function closeAllModals() {
  document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach(modal => {
    modal.classList.add('hidden');
  });
}

function syncSectionContextBar() {
  const select = document.getElementById('active-section-select');
  if (select) {
    const sections = Array.isArray(state.sections) ? state.sections : [];
    const expectedLen = sections.length + 1;
    const allLabel = `All Joined Sections — Only Yours (${sections.length})`;
    const needsRebuild =
      select.options.length !== expectedLen ||
      select.options[0]?.textContent !== allLabel ||
      sections.some((sec, idx) => select.options[idx + 1]?.value !== sec.id);

    if (needsRebuild) {
      select.innerHTML = '';
      const allOpt = document.createElement('option');
      allOpt.value = 'all';
      allOpt.textContent = allLabel;
      select.appendChild(allOpt);

      sections.forEach(sec => {
        const opt = document.createElement('option');
        opt.value = sec.id;
        opt.textContent = sec.school ? `${sec.name} — ${sec.school}` : sec.name;
        select.appendChild(opt);
      });
    }

    const validActive =
      state.activeSectionId === 'all' ||
      sections.some(sec => sec.id === state.activeSectionId);
    if (!validActive) {
      state.activeSectionId = 'all';
      writeStorage(STORAGE_KEY_ACTIVE_SECTION, 'all');
    }
    select.value = state.activeSectionId || 'all';
  }

  const createBtn = document.getElementById('btn-open-create-section');
  if (createBtn) {
    createBtn.classList.toggle('hidden', !state.canCreateSection);
  }
}

function hideWorkspaceForQuiz() {
  const tabs = document.getElementById('workspace-tabs');
  if (tabs) tabs.classList.add('hidden');

  const sectionBar = document.getElementById('section-context-bar');
  if (sectionBar) sectionBar.classList.add('hidden');

  WORKSPACE_VIEWS.forEach(v => {
    const viewEl = document.getElementById('view-' + v);
    if (viewEl) viewEl.classList.add('hidden');
  });
}

function switchWorkspaceView(viewName, options = {}) {
  const targetView = WORKSPACE_VIEWS.includes(viewName) ? viewName : 'dashboard';
  const { skipRefresh = false, manageSectionId = null } = options || {};
  currentWorkspaceView = targetView;

  const viewQuiz = document.getElementById('view-quiz');
  if (viewQuiz) viewQuiz.classList.add('hidden');

  const tabs = document.getElementById('workspace-tabs');
  if (tabs) tabs.classList.remove('hidden');

  const sectionBar = document.getElementById('section-context-bar');
  if (sectionBar) sectionBar.classList.remove('hidden');

  WORKSPACE_VIEWS.forEach(v => {
    const viewEl = document.getElementById('view-' + v);
    if (viewEl) viewEl.classList.toggle('hidden', v !== targetView);
  });

  document.querySelectorAll('#workspace-tabs .tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === targetView);
  });

  if (!skipRefresh) {
    if (targetView === 'dashboard') {
      refreshDashboard();
    } else if (targetView === 'library') {
      refreshLibrary();
    } else if (targetView === 'leaderboard') {
      refreshLeaderboard();
    } else if (targetView === 'sections') {
      if (manageSectionId) {
        Promise.resolve(refreshSections()).then(() => openSectionManager(manageSectionId));
      } else {
        refreshSections();
      }
    } else if (targetView === 'creator') {
      syncCreatorSectionOptions();
    } else if (targetView === 'admin') {
      loadAdminUsers();
    }
  }

  window.scrollTo({ top: 0, behavior: 'instant' });
}

async function handleSectionDataChanged() {
  syncSectionContextBar();
  try {
    syncCreatorSectionOptions();
  } catch {
    // Ignore if creator view DOM is not ready
  }

  const tasks = [refreshLibrary()];
  if (currentWorkspaceView === 'dashboard') {
    tasks.push(refreshDashboard());
  } else if (currentWorkspaceView === 'leaderboard') {
    tasks.push(refreshLeaderboard());
  }
  await Promise.all(tasks);
}

async function enterWorkspace() {
  document.getElementById('landing-view').classList.add('hidden');
  document.getElementById('app-view').classList.remove('hidden');

  const isAdmin = state.currentUser.role === 'admin';
  const roleBadge = document.getElementById('role-badge');
  roleBadge.textContent = isAdmin ? 'SOVEREIGN ADMIN' : 'OPERATIVE USER';
  roleBadge.className = 'badge ' + (isAdmin ? 'badge-admin' : 'badge-user');
  document.getElementById('display-name-label').textContent = state.currentUser.displayName;

  // Toggle Admin-only UI elements
  document.getElementById('nav-admin-btn').classList.toggle('hidden', !isAdmin);
  document.getElementById('admin-distribute-panel').classList.toggle('hidden', !isAdmin || Boolean(state.editingReviewerId));
  document.getElementById('client-key-wrapper').classList.toggle('hidden', state.hasServerGeminiKey);
  syncGuideRoleVisibility();

  const keyInput = document.getElementById('gemini-api-key');
  if (state.hasServerGeminiKey) {
    keyInput.value = '';
  } else {
    const savedKey = localStorage.getItem('syntax3b_gemini_key') || '';
    keyInput.value = savedKey;
  }

  await refreshSections();
  syncSectionContextBar();
  try {
    syncCreatorSectionOptions();
  } catch {
    // Ignore if creator options are not ready
  }

  switchWorkspaceView('dashboard', { skipRefresh: true });
  await Promise.all([refreshDashboard(), refreshLibrary()]);
  if (isAdmin) await loadAdminUsers();
}

async function bootstrap() {
  initAuth(enterWorkspace);
  initDashboard(switchWorkspaceView);
  initSections(handleSectionDataChanged, switchWorkspaceView);
  initLeaderboard(switchWorkspaceView);
  initLibrary();
  initCreator(switchWorkspaceView);
  initQuiz(switchWorkspaceView);
  initAdmin(handleSectionDataChanged);
  initGuide({
    navigateToView: switchWorkspaceView,
    onRestoreOnboarding: restoreOnboardingStrip
  });
  initMusicPlayer();

  // Keep workspace tabs, section context bar, and all views hidden whenever Quiz Player opens
  const viewQuiz = document.getElementById('view-quiz');
  if (viewQuiz && typeof MutationObserver !== 'undefined') {
    const quizObserver = new MutationObserver(() => {
      if (!viewQuiz.classList.contains('hidden')) {
        hideWorkspaceForQuiz();
      }
    });
    quizObserver.observe(viewQuiz, { attributes: true, attributeFilter: ['class'] });
  }

  // Global active section context selector
  const sectionSelect = document.getElementById('active-section-select');
  if (sectionSelect) {
    sectionSelect.addEventListener('change', () => {
      const nextSectionId = sectionSelect.value || 'all';
      state.activeSectionId = nextSectionId;
      writeStorage(STORAGE_KEY_ACTIVE_SECTION, nextSectionId);

      if (currentWorkspaceView === 'dashboard') {
        refreshDashboard();
      } else if (currentWorkspaceView === 'library') {
        refreshLibrary();
      } else if (currentWorkspaceView === 'leaderboard') {
        refreshLeaderboard();
      }
    });
  }

  // Global modal UX: Escape key or direct click on backdrop closes open modals
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAllModals();
    }
  });

  document.addEventListener('click', (e) => {
    if (e.target && e.target.classList && e.target.classList.contains('modal-backdrop')) {
      e.target.classList.add('hidden');
    }
  });

  // Session expiry handling
  window.addEventListener('app:session-expired', () => {
    const appView = document.getElementById('app-view');
    const landingView = document.getElementById('landing-view');
    const wasInApp = Boolean(state.currentUser) || (appView && !appView.classList.contains('hidden'));

    state.currentUser = null;
    state.editingReviewerId = null;
    state.sections = [];
    state.pendingSections = [];
    state.dashboardData = null;
    syncGuideRoleVisibility();
    closeAllModals();
    if (appView) appView.classList.add('hidden');
    if (landingView) landingView.classList.remove('hidden');

    if (wasInApp) {
      showToast('Your session expired. Please sign in again.', 'warning');
    }
  });

  document.querySelectorAll('#workspace-tabs .tab-btn').forEach(btn => {
    btn.addEventListener('click', () => switchWorkspaceView(btn.dataset.view));
  });

  // Smooth scroll-to-top button
  const scrollTopBtn = document.getElementById('btn-scroll-top');
  if (scrollTopBtn) {
    const syncScrollTopVisibility = () => {
      scrollTopBtn.classList.toggle('hidden', window.scrollY <= 360);
    };
    window.addEventListener('scroll', syncScrollTopVisibility, { passive: true });
    scrollTopBtn.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    syncScrollTopVisibility();
  }

  try {
    const session = await api('/api/session');
    state.hasServerGeminiKey = Boolean(session.hasServerGeminiKey);
    if (session.settings && typeof session.settings === 'object') {
      state.settings = { ...state.settings, ...session.settings };
    }
    if (session.user) {
      state.currentUser = session.user;
      await enterWorkspace();
    } else {
      document.getElementById('landing-view').classList.remove('hidden');
    }
  } catch (err) {
    document.getElementById('landing-view').classList.remove('hidden');
  }
}

bootstrap();
