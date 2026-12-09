(() => {
  'use strict';

  let inMemoryToken = null;

  async function apiRequest(path, options = {}) {
    const headers = {
      'X-Requested-With': 'VibraMusic',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(inMemoryToken ? { Authorization: `Bearer ${inMemoryToken}` } : {}),
      ...(options.headers || {}),
    };

    const res = await fetch(path, {
      credentials: 'include',
      ...options,
      headers,
      body:
        options.body && typeof options.body !== 'string'
          ? JSON.stringify(options.body)
          : options.body,
    });

    let data = null;
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { error: text };
      }
    }

    if (!res.ok) {
      const err = new Error(data?.error || `Error ${res.status}`);
      err.status = res.status;
      throw err;
    }

    return data;
  }

  const tabLogin = document.getElementById('tabLogin');
  const tabRegister = document.getElementById('tabRegister');
  const loginForm = document.getElementById('loginForm');
  const registerForm = document.getElementById('registerForm');
  const authHeading = document.getElementById('authHeading');
  const authSubheading = document.getElementById('authSubheading');
  const authAlert = document.getElementById('authAlert');

  let registrationsAllowed = true;

  function showAlert(message, type = 'error') {
    authAlert.textContent = message;
    authAlert.className = `auth-alert is-visible ${
      type === 'success' ? 'is-success' : 'is-error'
    }`;
  }

  function clearAlert() {
    authAlert.className = 'auth-alert';
    authAlert.textContent = '';
  }

  function switchTab(mode) {
    clearAlert();
    const isLogin = mode === 'login';
    tabLogin.classList.toggle('is-active', isLogin);
    tabRegister.classList.toggle('is-active', !isLogin);
    tabLogin.setAttribute('aria-selected', String(isLogin));
    tabRegister.setAttribute('aria-selected', String(!isLogin));

    loginForm.style.display = isLogin ? 'flex' : 'none';
    registerForm.style.display = isLogin ? 'none' : 'flex';

    authHeading.textContent = isLogin ? 'Bienvenido de vuelta' : 'Crea tu cuenta gratis';
    authSubheading.textContent = isLogin
      ? 'Ingresa con tu correo para sincronizar tu biblioteca.'
      : 'Guarda playlists, favoritos e historial de escucha.';

    if (!isLogin && !registrationsAllowed) {
      showAlert(
        'El registro público está deshabilitado temporalmente por el administrador.',
        'error'
      );
    }
  }

  tabLogin.addEventListener('click', () => switchTab('login'));
  tabRegister.addEventListener('click', () => switchTab('register'));

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();
    const btn = document.getElementById('loginSubmitBtn');
    btn.disabled = true;
    btn.textContent = 'Verificando...';

    try {
      const email = document.getElementById('loginEmail').value.trim();
      const password = document.getElementById('loginPassword').value;
      const res = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: { email, password },
      });
      inMemoryToken = res.token || null;
      showAlert('Inicio de sesión correcto. Abriendo VibraMusic...', 'success');
      window.location.href = 'dash.html';
    } catch (err) {
      showAlert(err.message || 'No se pudo iniciar sesión.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Entrar a VibraMusic';
    }
  });

  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();
    if (!registrationsAllowed) {
      showAlert('El registro está deshabilitado actualmente.', 'error');
      return;
    }

    const btn = document.getElementById('regSubmitBtn');
    btn.disabled = true;
    btn.textContent = 'Creando cuenta...';

    try {
      const name = document.getElementById('regName').value.trim();
      const email = document.getElementById('regEmail').value.trim();
      const password = document.getElementById('regPassword').value;
      const res = await apiRequest('/api/auth/register', {
        method: 'POST',
        body: { name, email, password },
      });
      inMemoryToken = res.token || null;
      showAlert('Cuenta creada con éxito. Entrando a VibraMusic...', 'success');
      window.location.href = 'dash.html';
    } catch (err) {
      showAlert(err.message || 'No se pudo completar el registro.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Crear cuenta';
    }
  });

  async function initAuthPage() {
    try {
      const [cfg, me] = await Promise.all([
        apiRequest('/api/config'),
        apiRequest('/api/auth/me'),
      ]);
      registrationsAllowed = cfg.allow_registrations !== false;
      if (me.user) {
        showAlert(`Ya iniciaste sesión como ${me.user.name} (${me.user.email}).`, 'success');
      }
    } catch {
      // ignore init check failure
    }
  }

  initAuthPage();
})();
