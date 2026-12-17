import { api, showToast } from './api.js';
import { state } from './state.js';

let passwordToggleAttached = false;

function resetPasswordFields(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  root.querySelectorAll('.password-toggle[data-toggle-pass]').forEach(btn => {
    const input = document.getElementById(btn.dataset.togglePass);
    if (input) input.type = 'password';
    btn.textContent = 'Show';
    btn.setAttribute('aria-label', 'Show password');
  });
}

function initPasswordToggles() {
  if (passwordToggleAttached) return;
  passwordToggleAttached = true;

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('button.password-toggle[data-toggle-pass]');
    if (!btn) return;
    const input = document.getElementById(btn.dataset.togglePass);
    if (!input) return;
    const isPassword = input.type === 'password';
    input.type = isPassword ? 'text' : 'password';
    btn.textContent = isPassword ? 'Hide' : 'Show';
    btn.setAttribute('aria-label', isPassword ? 'Hide password' : 'Show password');
  });

  if (typeof MutationObserver !== 'undefined') {
    ['unlock-modal', 'password-modal', 'admin-create-user-modal', 'admin-reset-pass-modal'].forEach(modalId => {
      const modal = document.getElementById(modalId);
      if (!modal) return;
      const observer = new MutationObserver(() => {
        resetPasswordFields(modal);
      });
      observer.observe(modal, { attributes: true, attributeFilter: ['class'] });
    });
  }
}

export function initAuth(onAuthenticated) {
  initPasswordToggles();

  const loginForm = document.getElementById('login-form');
  const registerForm = document.getElementById('register-form');
  const tabSignin = document.getElementById('tab-signin');
  const tabSignup = document.getElementById('tab-signup');
  const errBox = document.getElementById('auth-error');

  const showAuthBanner = (message, variant = 'error') => {
    errBox.className = variant === 'gold'
      ? 'alert alert-gold'
      : (variant === 'success' ? 'alert alert-success' : 'alert alert-error');
    errBox.textContent = message;
    errBox.classList.remove('hidden');
  };

  const switchToSigninTab = (keepBanner = false) => {
    loginForm.classList.remove('hidden');
    registerForm.classList.add('hidden');
    tabSignin.className = 'btn-primary btn-sm';
    tabSignup.className = 'btn-secondary btn-sm';
    if (!keepBanner) errBox.classList.add('hidden');
    resetPasswordFields(loginForm);
    resetPasswordFields(registerForm);
  };

  tabSignin.addEventListener('click', () => {
    switchToSigninTab(false);
  });

  tabSignup.addEventListener('click', () => {
    loginForm.classList.add('hidden');
    registerForm.classList.remove('hidden');
    tabSignup.className = 'btn-primary btn-sm';
    tabSignin.className = 'btn-secondary btn-sm';
    errBox.classList.add('hidden');
    resetPasswordFields(loginForm);
    resetPasswordFields(registerForm);
  });

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.classList.add('hidden');
    try {
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: document.getElementById('login-username').value,
          password: document.getElementById('login-password').value
        })
      });
      state.currentUser = data.user;
      onAuthenticated();
    } catch (err) {
      showAuthBanner(err.message, 'error');
    }
  });

  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.classList.add('hidden');
    const submittedUsername = document.getElementById('reg-username').value.trim();
    try {
      const data = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          displayName: document.getElementById('reg-display').value,
          username: submittedUsername,
          password: document.getElementById('reg-password').value
        })
      });

      if (data.pendingApproval === true) {
        registerForm.reset();
        switchToSigninTab(true);
        const loginUserEl = document.getElementById('login-username');
        if (loginUserEl && submittedUsername) {
          loginUserEl.value = submittedUsername;
        }
        const pendingMsg =
          data.message ||
          'Account created! Your account is awaiting Administrator approval before you can sign in.';
        showAuthBanner(pendingMsg, 'gold');
        showToast('Account created — waiting for Admin approval.', 'warning');
        return;
      }

      state.currentUser = data.user;
      onAuthenticated();
    } catch (err) {
      showAuthBanner(err.message, 'error');
    }
  });

  // Change Password Modal Flow
  const btnOpenPassword = document.getElementById('btn-open-password');
  const passwordModal = document.getElementById('password-modal');
  const passwordError = document.getElementById('password-error');
  const passwordForm = document.getElementById('password-form');
  const curPasswordInput = document.getElementById('cur-password');
  const newPasswordInput = document.getElementById('new-password');
  const confirmNewPasswordInput = document.getElementById('confirm-new-password');
  const btnCancelPassword = document.getElementById('btn-cancel-password');
  const btnSubmitPassword = document.getElementById('btn-submit-password');

  if (btnOpenPassword && passwordModal && passwordForm) {
    btnOpenPassword.addEventListener('click', () => {
      curPasswordInput.value = '';
      newPasswordInput.value = '';
      confirmNewPasswordInput.value = '';
      resetPasswordFields(passwordModal);
      passwordError.classList.add('hidden');
      passwordModal.classList.remove('hidden');
      curPasswordInput.focus();
    });

    btnCancelPassword.addEventListener('click', () => {
      resetPasswordFields(passwordModal);
      passwordModal.classList.add('hidden');
    });

    passwordForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      passwordError.classList.add('hidden');

      const currentPassword = curPasswordInput.value;
      const newPassword = newPasswordInput.value;
      const confirmNewPassword = confirmNewPasswordInput.value;

      if (!currentPassword) {
        passwordError.textContent = 'Please enter your current password.';
        passwordError.classList.remove('hidden');
        return;
      }
      if (newPassword.length < 6) {
        passwordError.textContent = 'New password must be at least 6 characters.';
        passwordError.classList.remove('hidden');
        return;
      }
      if (newPassword.length > 72) {
        passwordError.textContent = 'New password must be 72 characters or fewer.';
        passwordError.classList.remove('hidden');
        return;
      }
      if (newPassword !== confirmNewPassword) {
        passwordError.textContent = 'New password and confirmation do not match.';
        passwordError.classList.remove('hidden');
        return;
      }
      if (newPassword === currentPassword) {
        passwordError.textContent = 'New password must be different from your current password.';
        passwordError.classList.remove('hidden');
        return;
      }

      if (btnSubmitPassword.disabled) return;
      btnSubmitPassword.disabled = true;
      btnSubmitPassword.textContent = 'Updating...';

      try {
        await api('/api/auth/change-password', {
          method: 'POST',
          body: JSON.stringify({ currentPassword, newPassword })
        });
        curPasswordInput.value = '';
        newPasswordInput.value = '';
        confirmNewPasswordInput.value = '';
        passwordModal.classList.add('hidden');
        showToast('Password updated successfully!', 'success');
      } catch (err) {
        passwordError.textContent = err.message;
        passwordError.classList.remove('hidden');
      } finally {
        btnSubmitPassword.disabled = false;
        btnSubmitPassword.textContent = 'Update Password';
      }
    });
  }

  document.getElementById('btn-logout').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch (err) {
      console.error('Logout error:', err);
    } finally {
      state.currentUser = null;
      location.reload();
    }
  });
}
