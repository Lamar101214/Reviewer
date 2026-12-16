import { api } from './api.js';
import { state } from './state.js';

export function initAuth(onAuthenticated) {
  const loginForm = document.getElementById('login-form');
  const registerForm = document.getElementById('register-form');
  const tabSignin = document.getElementById('tab-signin');
  const tabSignup = document.getElementById('tab-signup');
  const errBox = document.getElementById('auth-error');

  tabSignin.addEventListener('click', () => {
    loginForm.classList.remove('hidden');
    registerForm.classList.add('hidden');
    tabSignin.className = 'btn-primary btn-sm';
    tabSignup.className = 'btn-secondary btn-sm';
    errBox.classList.add('hidden');
  });

  tabSignup.addEventListener('click', () => {
    loginForm.classList.add('hidden');
    registerForm.classList.remove('hidden');
    tabSignup.className = 'btn-primary btn-sm';
    tabSignin.className = 'btn-secondary btn-sm';
    errBox.classList.add('hidden');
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
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.classList.add('hidden');
    try {
      const data = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          displayName: document.getElementById('reg-display').value,
          username: document.getElementById('reg-username').value,
          password: document.getElementById('reg-password').value
        })
      });
      state.currentUser = data.user;
      onAuthenticated();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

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
