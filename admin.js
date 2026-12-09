(() => {
  'use strict';

  let inMemoryToken = null;

  function safeImageUrl(url) {
    if (typeof url !== 'string') return '';
    const trimmed = url.trim();
    return trimmed.startsWith('https://') ? trimmed : '';
  }

  function formatTime(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function showToast(message, type = 'info') {
    let stack = document.getElementById('toastStack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'toastStack';
      stack.className = 'toast-stack';
      document.body.appendChild(stack);
    }
    const el = document.createElement('div');
    el.className = `toast-item ${
      type === 'error' ? 'is-error' : type === 'success' ? 'is-success' : ''
    }`;
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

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

  const adminState = {
    user: null,
    tab: 'stats',
    statsData: null,
    users: [],
    featured: [],
    settings: {},
    searchResults: [],
    searchTerm: '',
  };

  const bootstrapScreen = document.getElementById('adminBootstrapScreen');
  const bootstrapAlert = document.getElementById('bootstrapAlert');
  const loginScreen = document.getElementById('adminLoginScreen');
  const appScreen = document.getElementById('adminAppScreen');
  const loginAlert = document.getElementById('adminLoginAlert');
  const contentEl = document.getElementById('adminContent');
  const sectionTitleEl = document.getElementById('adminSectionTitle');

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function createThumb(src, alt) {
    const wrap = el('div', 'art-frame track-row-art');
    const safeSrc = safeImageUrl(src);
    if (safeSrc) {
      const img = document.createElement('img');
      img.src = safeSrc;
      img.alt = alt || 'Portada';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => img.classList.add('is-hidden'));
      wrap.appendChild(img);
    }
    return wrap;
  }

  function showLoginError(msg) {
    loginAlert.textContent = msg;
    loginAlert.className = 'auth-alert is-visible is-error';
  }

  function clearLoginError() {
    loginAlert.textContent = '';
    loginAlert.className = 'auth-alert';
  }

  function showBootstrapError(msg) {
    bootstrapAlert.textContent = msg;
    bootstrapAlert.className = 'auth-alert is-visible is-error';
  }

  async function checkAdminSession() {
    try {
      const [meRes, bootRes] = await Promise.all([
        apiRequest('/api/auth/me'),
        apiRequest('/api/admin/bootstrap-status'),
      ]);

      if (meRes.user && (meRes.user.role === 'admin' || meRes.user.role === 'owner')) {
        adminState.user = meRes.user;
        bootstrapScreen.style.display = 'none';
        enterAdminWorkspace();
        return;
      }

      if (bootRes.needsSetup) {
        document.getElementById('bootAdmin1Label').textContent = bootRes.admin1Email;
        document.getElementById('bootAdmin2Label').textContent = bootRes.admin2Email;
        bootstrapScreen.style.display = 'grid';
        loginScreen.style.display = 'none';
        appScreen.style.display = 'none';
        return;
      }

      if (meRes.user) {
        showLoginError(
          `La cuenta actual (${meRes.user.email}) no tiene permisos de administrador.`
        );
      }
      bootstrapScreen.style.display = 'none';
      loginScreen.style.display = 'grid';
      appScreen.style.display = 'none';
    } catch {
      bootstrapScreen.style.display = 'none';
      loginScreen.style.display = 'grid';
      appScreen.style.display = 'none';
    }
  }

  async function enterAdminWorkspace() {
    bootstrapScreen.style.display = 'none';
    loginScreen.style.display = 'none';
    appScreen.style.display = 'grid';
    document.getElementById('adminWhoName').textContent = adminState.user.name;
    document.getElementById('adminWhoRole').textContent =
      adminState.user.role === 'owner'
        ? `Owner · ${adminState.user.email}`
        : `Administrador · ${adminState.user.email}`;
    await refreshAllAdminData();
  }

  async function refreshAllAdminData() {
    try {
      const [statsRes, usersRes, featuredRes, settingsRes] = await Promise.all([
        apiRequest('/api/admin/stats'),
        apiRequest('/api/admin/users'),
        apiRequest('/api/admin/featured'),
        apiRequest('/api/admin/settings'),
      ]);
      adminState.statsData = statsRes;
      adminState.users = usersRes.users || [];
      adminState.featured = featuredRes.featured || [];
      adminState.settings = settingsRes.settings || {};
      renderTab();
    } catch (err) {
      showToast(err.message || 'No se pudieron cargar los datos del panel.', 'error');
    }
  }

  function renderTab() {
    document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-admin-tab') === adminState.tab);
    });

    contentEl.textContent = '';

    if (adminState.tab === 'stats') {
      sectionTitleEl.textContent = 'Estadísticas de la plataforma';
      renderStatsTab();
    } else if (adminState.tab === 'users') {
      sectionTitleEl.textContent = 'Gestión de usuarios y permisos';
      renderUsersTab();
    } else if (adminState.tab === 'featured') {
      sectionTitleEl.textContent = 'Canciones destacadas y contenido';
      renderFeaturedTab();
    } else if (adminState.tab === 'settings') {
      sectionTitleEl.textContent = 'Configuración general de VibraMusic';
      renderSettingsTab();
    }
  }

  function renderStatsTab() {
    const data = adminState.statsData;
    if (!data) return;
    const s = data.stats;

    const kpiGrid = el('div', 'kpi-grid');
    const cards = [
      {
        label: 'Usuarios registrados',
        value: String(s.totalUsers),
        sub: `${s.activeUsers} activos · ${s.suspendedUsers} suspendidos`,
      },
      {
        label: 'Playlists creadas',
        value: String(s.totalPlaylists),
        sub: 'Guardadas en base de datos',
      },
      {
        label: 'Canciones en favoritos',
        value: String(s.totalFavorites),
        sub: `${s.featuredCount} pistas destacadas`,
      },
      {
        label: 'Reproducciones totales',
        value: String(s.totalPlays),
        sub: `${s.totalAdmins} administradores activos`,
      },
    ];

    for (const c of cards) {
      const card = el('div', 'kpi-card');
      card.append(
        el('div', 'kpi-label', c.label),
        el('div', 'kpi-value tabular-nums', c.value),
        el('div', 'kpi-sub', c.sub)
      );
      kpiGrid.appendChild(card);
    }
    contentEl.appendChild(kpiGrid);

    const topPanel = el('section', 'panel-card');
    topPanel.appendChild(el('h2', 'section-title', 'Canciones más reproducidas'));
    if (!data.topTracks || data.topTracks.length === 0) {
      topPanel.appendChild(el('p', 'section-subtitle', 'Aún no hay reproducciones registradas.'));
    } else {
      const scroll = el('div', 'table-scroll');
      const table = el('table', 'admin-table');
      const thead = el('thead');
      const hr = el('tr');
      hr.append(
        el('th', '', '#'),
        el('th', '', 'Canción'),
        el('th', '', 'Artista'),
        el('th', '', 'Reproducciones')
      );
      thead.appendChild(hr);

      const tbody = el('tbody');
      data.topTracks.forEach((t, idx) => {
        const tr = el('tr');
        tr.append(
          el('td', 'tabular-nums', String(idx + 1)),
          el('td', '', t.title),
          el('td', '', t.artistName),
          el('td', 'tabular-nums', String(t.plays))
        );
        tbody.appendChild(tr);
      });
      table.append(thead, tbody);
      scroll.appendChild(table);
      topPanel.appendChild(scroll);
    }
    contentEl.appendChild(topPanel);

    const recPanel = el('section', 'panel-card');
    recPanel.appendChild(el('h2', 'section-title', 'Registros recientes'));
    const scroll2 = el('div', 'table-scroll');
    const table2 = el('table', 'admin-table');
    const thead2 = el('thead');
    const hr2 = el('tr');
    hr2.append(
      el('th', '', 'Nombre'),
      el('th', '', 'Correo'),
      el('th', '', 'Rol'),
      el('th', '', 'Estado')
    );
    thead2.appendChild(hr2);

    const tbody2 = el('tbody');
    for (const u of data.recentUsers || []) {
      const tr = el('tr');
      tr.append(
        el('td', '', u.name),
        el('td', '', u.email),
        el('td', '', u.role === 'owner' ? 'Owner' : u.role === 'admin' ? 'Admin' : 'Usuario'),
        el('td', '', u.status === 'active' ? 'Activo' : 'Suspendido')
      );
      tbody2.appendChild(tr);
    }
    table2.append(thead2, tbody2);
    scroll2.appendChild(table2);
    recPanel.appendChild(scroll2);
    contentEl.appendChild(recPanel);
  }

  function renderUsersTab() {
    const panel = el('section', 'panel-card');
    const head = el('div', 'section-header');
    const info = el('div');
    info.append(
      el('h2', 'section-title', `Cuentas registradas (${adminState.users.length})`),
      el(
        'p',
        'section-subtitle',
        'El rol Owner es permanente y está protegido contra cambios o eliminación.'
      )
    );
    head.appendChild(info);
    panel.appendChild(head);

    const scroll = el('div', 'table-scroll');
    const table = el('table', 'admin-table');
    const thead = el('thead');
    const hr = el('tr');
    hr.append(
      el('th', '', 'Usuario'),
      el('th', '', 'Correo'),
      el('th', '', 'Rol'),
      el('th', '', 'Estado'),
      el('th', '', 'Biblioteca'),
      el('th', '', 'Acciones')
    );
    thead.appendChild(hr);

    const tbody = el('tbody');
    const amIOwner = adminState.user.role === 'owner';

    for (const u of adminState.users) {
      const tr = el('tr');
      const isTargetOwner = u.role === 'owner';
      const isSelf = u.id === adminState.user.id;

      tr.append(el('td', '', u.name), el('td', '', u.email));

      const roleTd = el('td');
      if (isTargetOwner) {
        roleTd.appendChild(el('span', 'tabular-nums', 'Owner (Protegido)'));
      } else if (amIOwner) {
        const sel = el('select', 'role-select');
        const optUser = el('option', '', 'Usuario');
        optUser.value = 'user';
        const optAdmin = el('option', '', 'Administrador');
        optAdmin.value = 'admin';
        sel.append(optUser, optAdmin);
        sel.value = u.role;
        sel.addEventListener('change', async () => {
          try {
            await apiRequest(`/api/admin/users/${u.id}`, {
              method: 'PATCH',
              body: { role: sel.value },
            });
            showToast('Rol actualizado.', 'success');
            await refreshAllAdminData();
          } catch (err) {
            showToast(err.message || 'No se pudo cambiar el rol.', 'error');
            sel.value = u.role;
          }
        });
        roleTd.appendChild(sel);
      } else {
        roleTd.textContent = u.role === 'admin' ? 'Administrador' : 'Usuario';
      }

      const statusTd = el('td', '', u.status === 'active' ? 'Activo' : 'Suspendido');
      const libTd = el(
        'td',
        'tabular-nums',
        `${u.playlistCount} playlists · ${u.favoriteCount} fav`
      );

      const actionsTd = el('td');
      const actWrap = el('div');
      actWrap.style.display = 'flex';
      actWrap.style.gap = '8px';

      if (isTargetOwner) {
        actWrap.appendChild(el('span', 'section-subtitle', 'Cuenta protegida'));
      } else if (!isSelf && (u.role === 'user' || amIOwner)) {
        const toggleBtn = el(
          'button',
          'btn btn-secondary',
          u.status === 'active' ? 'Suspender' : 'Activar'
        );
        toggleBtn.type = 'button';
        toggleBtn.style.minHeight = '34px';
        toggleBtn.style.padding = '4px 12px';
        toggleBtn.addEventListener('click', async () => {
          try {
            await apiRequest(`/api/admin/users/${u.id}`, {
              method: 'PATCH',
              body: { status: u.status === 'active' ? 'suspended' : 'active' },
            });
            showToast('Estado actualizado.', 'success');
            await refreshAllAdminData();
          } catch (err) {
            showToast(err.message || 'Error al actualizar estado.', 'error');
          }
        });
        actWrap.appendChild(toggleBtn);

        const delBtn = el('button', 'btn btn-danger', 'Eliminar');
        delBtn.type = 'button';
        delBtn.style.minHeight = '34px';
        delBtn.style.padding = '4px 12px';
        delBtn.addEventListener('click', async () => {
          try {
            await apiRequest(`/api/admin/users/${u.id}`, { method: 'DELETE' });
            showToast('Usuario eliminado.');
            await refreshAllAdminData();
          } catch (err) {
            showToast(err.message || 'No se pudo eliminar.', 'error');
          }
        });
        actWrap.appendChild(delBtn);
      } else {
        actWrap.appendChild(el('span', 'section-subtitle', isSelf ? 'Tu cuenta' : 'Solo Owner'));
      }

      actionsTd.appendChild(actWrap);
      tr.append(roleTd, statusTd, libTd, actionsTd);
      tbody.appendChild(tr);
    }

    table.append(thead, tbody);
    scroll.appendChild(table);
    panel.appendChild(scroll);
    contentEl.appendChild(panel);
  }

  function renderFeaturedTab() {
    const searchPanel = el('section', 'panel-card');
    searchPanel.append(
      el('h2', 'section-title', 'Agregar canción destacada desde Audius'),
      el(
        'p',
        'section-subtitle',
        'Busca cualquier pista del catálogo oficial de Audius para fijarla en la portada de VibraMusic.'
      )
    );

    const form = el('form', 'featured-search-row');
    const input = el('input', 'form-input');
    input.type = 'search';
    input.placeholder = 'Buscar canción o artista en Audius...';
    input.value = adminState.searchTerm;

    const btn = el('button', 'btn btn-primary', 'Buscar en Audius');
    btn.type = 'submit';
    form.append(input, btn);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      adminState.searchTerm = q;
      btn.disabled = true;
      btn.textContent = 'Buscando...';
      try {
        const res = await apiRequest(`/api/music/search?q=${encodeURIComponent(q)}&type=tracks`);
        adminState.searchResults = res.tracks || [];
        renderTab();
      } catch (err) {
        showToast(err.message || 'Error buscando canciones.', 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Buscar en Audius';
      }
    });
    searchPanel.appendChild(form);

    if (adminState.searchResults.length > 0) {
      const resList = el('div', 'track-list');
      for (const track of adminState.searchResults.slice(0, 8)) {
        const row = el('div', 'track-row');
        row.style.gridTemplateColumns = '46px minmax(0, 1.5fr) 100px auto';
        const thumb = createThumb(track.artworkUrl, track.title);

        const main = el('div', 'track-row-main');
        main.append(
          el('div', 'track-row-title', track.title),
          el('div', 'track-row-sub', track.artistName)
        );

        const dur = el('div', 'track-row-dur tabular-nums', formatTime(track.duration));
        const addBtn = el('button', 'btn btn-primary', 'Destacar');
        addBtn.type = 'button';
        addBtn.style.minHeight = '36px';
        addBtn.addEventListener('click', async () => {
          try {
            await apiRequest('/api/admin/featured', {
              method: 'POST',
              body: {
                trackId: track.id,
                title: track.title,
                artistName: track.artistName,
                artistId: track.artistId,
                artworkUrl: track.artworkUrl,
                duration: track.duration,
                genre: track.genre,
              },
            });
            showToast(`"${track.title}" añadida a destacadas.`, 'success');
            await refreshAllAdminData();
          } catch (err) {
            showToast(err.message || 'No se pudo destacar.', 'error');
          }
        });

        row.append(thumb, main, dur, addBtn);
        resList.appendChild(row);
      }
      searchPanel.appendChild(resList);
    }
    contentEl.appendChild(searchPanel);

    const featPanel = el('section', 'panel-card');
    featPanel.appendChild(
      el('h2', 'section-title', `Canciones destacadas activas (${adminState.featured.length})`)
    );

    if (adminState.featured.length === 0) {
      featPanel.appendChild(
        el(
          'p',
          'section-subtitle',
          'Aún no hay canciones destacadas manualmente. Usa el buscador superior para añadir una.'
        )
      );
    } else {
      const list = el('div', 'track-list');
      for (const f of adminState.featured) {
        const row = el('div', 'track-row');
        row.style.gridTemplateColumns = '46px minmax(0, 1.5fr) 100px auto';
        const thumb = createThumb(f.artworkUrl, f.title);

        const main = el('div', 'track-row-main');
        main.append(
          el('div', 'track-row-title', f.title),
          el('div', 'track-row-sub', `${f.artistName} · ${f.genre}`)
        );

        const dur = el('div', 'track-row-dur tabular-nums', formatTime(f.duration));
        const remBtn = el('button', 'btn btn-danger', 'Quitar');
        remBtn.type = 'button';
        remBtn.style.minHeight = '36px';
        remBtn.addEventListener('click', async () => {
          try {
            await apiRequest(`/api/admin/featured/${encodeURIComponent(f.trackId)}`, {
              method: 'DELETE',
            });
            showToast('Canción quitada de destacadas.');
            await refreshAllAdminData();
          } catch (err) {
            showToast(err.message || 'No se pudo quitar.', 'error');
          }
        });
        row.append(thumb, main, dur, remBtn);
        list.appendChild(row);
      }
      featPanel.appendChild(list);
    }
    contentEl.appendChild(featPanel);
  }

  function renderSettingsTab() {
    const s = adminState.settings;
    const panel = el('section', 'panel-card');
    panel.append(
      el('h2', 'section-title', 'Apariencia y reglas del sitio'),
      el('p', 'section-subtitle', 'Los cambios se aplican inmediatamente en VibraMusic.')
    );

    const form = el('form');
    form.style.display = 'flex';
    form.style.flexDirection = 'column';
    form.style.gap = '18px';

    const grid = el('div', 'settings-grid');

    const fSite = el('div', 'form-field');
    fSite.append(el('label', '', 'Nombre de la plataforma'));
    const inSite = el('input', 'form-input');
    inSite.value = s.site_name || 'VibraMusic';
    fSite.appendChild(inSite);

    const fHeroTitle = el('div', 'form-field');
    fHeroTitle.append(el('label', '', 'Título principal del Hero'));
    const inHeroTitle = el('input', 'form-input');
    inHeroTitle.value = s.hero_title || '';
    fHeroTitle.appendChild(inHeroTitle);

    const fHeroSub = el('div', 'form-field');
    fHeroSub.append(el('label', '', 'Subtítulo del Hero'));
    const inHeroSub = el('input', 'form-input');
    inHeroSub.value = s.hero_subtitle || '';
    fHeroSub.appendChild(inHeroSub);

    const fGenre = el('div', 'form-field');
    fGenre.append(el('label', '', 'Género predeterminado en Inicio'));
    const selGenre = el('select', 'form-input');
    for (const g of [
      'All',
      'Electronic',
      'Hip-Hop/Rap',
      'Pop',
      'Rock',
      'R&B/Soul',
      'Ambient',
      'Latin',
    ]) {
      const opt = el('option', '', g === 'All' ? 'Todo' : g);
      opt.value = g;
      selGenre.appendChild(opt);
    }
    selGenre.value = s.default_genre || 'All';
    fGenre.appendChild(selGenre);

    grid.append(fSite, fHeroTitle, fHeroSub, fGenre);
    form.appendChild(grid);

    const toggleReg = el('label', 'toggle-row');
    const regText = el('div');
    regText.append(
      el('div', '', 'Permitir registro de nuevos usuarios'),
      el('div', 'section-subtitle', 'Desactívalo para cerrar temporalmente nuevas cuentas.')
    );
    const chkReg = el('input');
    chkReg.type = 'checkbox';
    chkReg.checked = s.allow_registrations !== 'false';
    toggleReg.append(regText, chkReg);

    const toggleMaint = el('label', 'toggle-row');
    const maintText = el('div');
    maintText.append(
      el('div', '', 'Modo mantenimiento'),
      el('div', 'section-subtitle', 'Muestra un aviso de mantenimiento en el reproductor web.')
    );
    const chkMaint = el('input');
    chkMaint.type = 'checkbox';
    chkMaint.checked = s.maintenance_mode === 'true';
    toggleMaint.append(maintText, chkMaint);

    form.append(toggleReg, toggleMaint);

    const saveRow = el('div');
    saveRow.style.display = 'flex';
    saveRow.style.justifyContent = 'flex-end';
    const saveBtn = el('button', 'btn btn-primary', 'Guardar configuración');
    saveBtn.type = 'submit';
    saveRow.appendChild(saveBtn);
    form.appendChild(saveRow);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      saveBtn.disabled = true;
      try {
        const res = await apiRequest('/api/admin/settings', {
          method: 'PUT',
          body: {
            site_name: inSite.value.trim() || 'VibraMusic',
            hero_title: inHeroTitle.value.trim(),
            hero_subtitle: inHeroSub.value.trim(),
            default_genre: selGenre.value,
            allow_registrations: chkReg.checked ? 'true' : 'false',
            maintenance_mode: chkMaint.checked ? 'true' : 'false',
          },
        });
        adminState.settings = res.settings;
        showToast('Configuración guardada.', 'success');
      } catch (err) {
        showToast(err.message || 'No se pudo guardar la configuración.', 'error');
      } finally {
        saveBtn.disabled = false;
      }
    });

    panel.appendChild(form);
    contentEl.appendChild(panel);
  }

  document.getElementById('adminBootstrapForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    bootstrapAlert.className = 'auth-alert';
    const btn = document.getElementById('bootstrapSubmitBtn');
    btn.disabled = true;
    btn.textContent = 'Configurando...';
    try {
      const admin1Password = document.getElementById('bootAdmin1Pw').value;
      const admin2Password = document.getElementById('bootAdmin2Pw').value;
      const res = await apiRequest('/api/admin/bootstrap', {
        method: 'POST',
        body: { admin1Password, admin2Password },
      });
      inMemoryToken = res.token || null;
      adminState.user = res.user;
      showToast('Administradores configurados correctamente.', 'success');
      await enterAdminWorkspace();
    } catch (err) {
      showBootstrapError(err.message || 'No se pudo completar la configuración.');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Guardar credenciales e ingresar';
    }
  });

  document.getElementById('adminLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearLoginError();
    const btn = document.getElementById('adminLoginBtn');
    btn.disabled = true;
    btn.textContent = 'Verificando...';
    try {
      const email = document.getElementById('adminEmail').value.trim();
      const password = document.getElementById('adminPassword').value;
      const res = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: { email, password },
      });
      if (!res.user || (res.user.role !== 'admin' && res.user.role !== 'owner')) {
        await apiRequest('/api/auth/logout', { method: 'POST' });
        showLoginError('Esta cuenta no tiene permisos de administrador.');
        return;
      }
      inMemoryToken = res.token || null;
      adminState.user = res.user;
      await enterAdminWorkspace();
    } catch (err) {
      showLoginError(err.message || 'Credenciales inválidas.');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Ingresar al panel';
    }
  });

  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      adminState.tab = btn.getAttribute('data-admin-tab');
      renderTab();
    });
  });

  document.getElementById('adminRefreshBtn').addEventListener('click', () => {
    refreshAllAdminData();
  });

  document.getElementById('adminLogoutBtn').addEventListener('click', async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' });
    inMemoryToken = null;
    adminState.user = null;
    loginScreen.style.display = 'grid';
    appScreen.style.display = 'none';
    showToast('Sesión administrativa cerrada.');
  });

  checkAdminSession();
})();
