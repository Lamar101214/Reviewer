import { api } from './api.js';
import { state } from './state.js';
import { initAuth } from './auth.js';
import { initLibrary, refreshLibrary } from './library.js';
import { initCreator } from './creator.js';
import { initQuiz } from './quiz.js';
import { initAdmin, loadAdminUsers } from './admin.js';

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
  document.getElementById('admin-distribute-panel').classList.toggle('hidden', !isAdmin);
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

  document.querySelectorAll('#workspace-tabs .tab-btn').forEach(btn => {
    btn.addEventListener('click', () => switchWorkspaceView(btn.dataset.view));
  });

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
