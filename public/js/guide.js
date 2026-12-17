import { showToast } from './api.js';
import { state } from './state.js';

const GUIDE_TABS = ['quickstart', 'study', 'sections', 'create', 'admin'];

let initialized = false;
let activeTab = 'quickstart';
let navigateFn = null;
let restoreOnboardingFn = null;

function isAdminUser() {
  return state.currentUser?.role === 'admin';
}

function isSignedIn() {
  return Boolean(state.currentUser);
}

function isEditableTarget(el) {
  if (!el || !(el instanceof Element)) return false;
  if (el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
    return true;
  }
  return Boolean(el.isContentEditable);
}

function detectContextTab() {
  if (!isSignedIn()) return 'quickstart';

  const isVisible = (id) => {
    const el = document.getElementById(id);
    return Boolean(el && !el.classList.contains('hidden'));
  };

  if (isVisible('view-quiz')) return 'study';
  if (isVisible('view-sections') || isVisible('view-leaderboard')) return 'sections';
  if (isVisible('view-creator')) return 'create';
  if (isVisible('view-admin') && isAdminUser()) return 'admin';
  return 'quickstart';
}

export function syncGuideRoleVisibility() {
  const adminTabBtn = document.querySelector('#guide-tabs [data-guide-tab="admin"]');
  const adminPanel = document.getElementById('guide-panel-admin');
  const adminAllowed = isAdminUser();

  if (adminTabBtn) {
    adminTabBtn.classList.toggle('hidden', !adminAllowed);
  }
  if (!adminAllowed && adminPanel) {
    adminPanel.classList.add('hidden');
  }
  if (!adminAllowed && activeTab === 'admin') {
    setGuideTab('quickstart');
  }

  const restoreBtn = document.getElementById('btn-guide-restore-onboarding');
  if (restoreBtn) {
    restoreBtn.classList.toggle('hidden', !isSignedIn());
  }
}

export function setGuideTab(tabName) {
  const adminAllowed = isAdminUser();
  let target = GUIDE_TABS.includes(tabName) ? tabName : 'quickstart';
  if (target === 'admin' && !adminAllowed) {
    target = 'quickstart';
  }
  activeTab = target;

  document.querySelectorAll('#guide-tabs [data-guide-tab]').forEach((btn) => {
    const isSelected = btn.dataset.guideTab === target;
    btn.classList.toggle('btn-primary', isSelected && target !== 'admin');
    btn.classList.toggle('btn-gold', isSelected && target === 'admin');
    btn.classList.toggle('btn-secondary', !isSelected);
    btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
  });

  GUIDE_TABS.forEach((key) => {
    const panel = document.getElementById(`guide-panel-${key}`);
    if (!panel) return;
    const shouldShow = key === target && (key !== 'admin' || adminAllowed);
    panel.classList.toggle('hidden', !shouldShow);
  });

  const bodyEl = document.getElementById('guide-modal-body');
  if (bodyEl) {
    bodyEl.scrollTop = 0;
  }
}

export function openGuideModal(explicitTab = null) {
  const modal = document.getElementById('guide-modal');
  if (!modal) return;

  syncGuideRoleVisibility();
  const targetTab = explicitTab || detectContextTab();
  setGuideTab(targetTab);

  modal.classList.remove('hidden');

  const closeBtn = document.getElementById('btn-close-guide');
  if (closeBtn) {
    closeBtn.focus();
  }
}

export function closeGuideModal() {
  const modal = document.getElementById('guide-modal');
  if (modal) {
    modal.classList.add('hidden');
  }
}

function handleQuickJump(destination) {
  closeGuideModal();

  if (!isSignedIn()) {
    const loginInput = document.getElementById('login-username');
    const authCard = document.querySelector('.auth-card');
    if (authCard && typeof authCard.scrollIntoView === 'function') {
      authCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (loginInput) {
      setTimeout(() => loginInput.focus(), 180);
    }
    showToast('Sign in or create an account first to jump right in!', 'info');
    return;
  }

  if (destination === 'onboarding') {
    if (typeof restoreOnboardingFn === 'function') {
      restoreOnboardingFn();
    } else {
      try {
        localStorage.removeItem('syntax_onboarding_dismissed_v1');
      } catch {
        // Ignore storage errors
      }
      const strip = document.getElementById('dashboard-onboarding');
      if (strip) strip.classList.remove('hidden');
    }
    if (typeof navigateFn === 'function') {
      navigateFn('dashboard');
    }
    showToast('Home Quick-Start Checklist restored!', 'success');
    return;
  }

  if (destination === 'join') {
    const viewQuiz = document.getElementById('view-quiz');
    if (viewQuiz && !viewQuiz.classList.contains('hidden') && typeof navigateFn === 'function') {
      navigateFn('dashboard');
    }
    const joinBtn = document.getElementById('btn-open-join-section');
    if (joinBtn) {
      joinBtn.click();
    } else {
      const joinModal = document.getElementById('join-section-modal');
      if (joinModal) joinModal.classList.remove('hidden');
    }
    return;
  }

  if (destination === 'admin') {
    if (!isAdminUser()) {
      showToast('Admin Command Center is only available to Sovereign Admins.', 'warning');
      return;
    }
    if (typeof navigateFn === 'function') {
      navigateFn('admin');
    }
    return;
  }

  if (['library', 'creator', 'sections', 'dashboard', 'leaderboard'].includes(destination)) {
    if (typeof navigateFn === 'function') {
      navigateFn(destination);
    }
  }
}

export function initGuide({ navigateToView, onRestoreOnboarding } = {}) {
  navigateFn = typeof navigateToView === 'function' ? navigateToView : null;
  restoreOnboardingFn = typeof onRestoreOnboarding === 'function' ? onRestoreOnboarding : null;

  if (initialized) {
    syncGuideRoleVisibility();
    return;
  }
  initialized = true;

  const navGuideBtn = document.getElementById('btn-open-guide');
  if (navGuideBtn) {
    navGuideBtn.addEventListener('click', () => openGuideModal());
  }

  const landingGuideBtn = document.getElementById('btn-landing-guide');
  if (landingGuideBtn) {
    landingGuideBtn.addEventListener('click', () => openGuideModal('quickstart'));
  }

  const closeBtn = document.getElementById('btn-close-guide');
  if (closeBtn) {
    closeBtn.addEventListener('click', closeGuideModal);
  }

  const doneBtn = document.getElementById('btn-guide-done');
  if (doneBtn) {
    doneBtn.addEventListener('click', closeGuideModal);
  }

  const tabsEl = document.getElementById('guide-tabs');
  if (tabsEl) {
    tabsEl.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-guide-tab]');
      if (!btn) return;
      setGuideTab(btn.dataset.guideTab);
    });
  }

  const modal = document.getElementById('guide-modal');
  if (modal) {
    modal.addEventListener('click', (e) => {
      const jumpBtn = e.target.closest('[data-guide-go]');
      if (!jumpBtn) return;
      const dest = jumpBtn.dataset.guideGo;
      if (dest) {
        handleQuickJump(dest);
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    const guideModal = document.getElementById('guide-modal');
    if (!guideModal) return;

    if (e.key === 'Escape' && !guideModal.classList.contains('hidden')) {
      closeGuideModal();
      return;
    }

    if (
      e.key === '?' &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !isEditableTarget(e.target)
    ) {
      e.preventDefault();
      if (guideModal.classList.contains('hidden')) {
        openGuideModal();
      } else {
        closeGuideModal();
      }
    }
  });

  syncGuideRoleVisibility();
}
