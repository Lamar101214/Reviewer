import { api, showToast } from './api.js';
import { state } from './state.js';
import { initAuth } from './auth.js';
import { initLibrary, refreshLibrary } from './library.js';
import { initCreator } from './creator.js';
import { initQuiz } from './quiz.js';
import { initAdmin, loadAdminUsers } from './admin.js';

function closeAllModals() {
  document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach(modal => {
    modal.classList.add('hidden');
  });
}

function switchWorkspaceView(viewName) {
  document.getElementById('view-quiz').classList.add('hidden');
  document.getElementById('workspace-tabs').classList.remove('hidden');

  ['library', 'creator', 'admin'].forEach(v => {
    document.getElementById('view-' + v).classList.toggle('hidden', v !== viewName);
  });

  document.querySelectorAll('#workspace-tabs .tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  if (viewName === 'admin') {
    loadAdminUsers();
  }

  window.scrollTo({ top: 0, behavior: 'instant' });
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

  const keyInput = document.getElementById('gemini-api-key');
  if (state.hasServerGeminiKey) {
    keyInput.value = '';
  } else {
    const savedKey = localStorage.getItem('syntax3b_gemini_key') || '';
    keyInput.value = savedKey;
  }

  await refreshLibrary();
  if (isAdmin) await loadAdminUsers();
}

async function bootstrap() {
  initAuth(enterWorkspace);
  initLibrary();
  initCreator(switchWorkspaceView);
  initQuiz(switchWorkspaceView);
  initAdmin();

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
