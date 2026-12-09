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

  function formatCompactNumber(num) {
    const n = Number(num) || 0;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return String(n);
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

  // -------------------------------------------------------------------------
  // Audio Player Engine
  // -------------------------------------------------------------------------

  class VibraPlayer {
    constructor({ onStateChange, onTrackLogged }) {
      this.audio = new Audio();
      this.audio.preload = 'metadata';
      this.audio.volume = 0.85;

      this.queue = [];
      this.currentIndex = -1;
      this.currentTrack = null;
      this.isPlaying = false;
      this.shuffle = false;
      this.repeat = 'none';
      this.muted = false;
      this.previousVolume = 0.85;

      this.onStateChange = onStateChange;
      this.onTrackLogged = onTrackLogged;
      this.bindAudioEvents();
    }

    bindAudioEvents() {
      this.audio.addEventListener('play', () => {
        this.isPlaying = true;
        this.emit();
      });

      this.audio.addEventListener('pause', () => {
        this.isPlaying = false;
        this.emit();
      });

      this.audio.addEventListener('timeupdate', () => this.emit());
      this.audio.addEventListener('loadedmetadata', () => this.emit());

      this.audio.addEventListener('ended', () => {
        if (this.repeat === 'one') {
          this.audio.currentTime = 0;
          this.audio.play().catch(() => {});
          return;
        }
        this.next(true);
      });

      this.audio.addEventListener('error', () => {
        if (this.currentTrack) {
          showToast(`No se pudo reproducir "${this.currentTrack.title}".`, 'error');
          this.isPlaying = false;
          this.emit();
        }
      });
    }

    emit() {
      if (typeof this.onStateChange === 'function') {
        this.onStateChange(this.getState());
      }
    }

    getState() {
      const duration =
        Number.isFinite(this.audio.duration) && this.audio.duration > 0
          ? this.audio.duration
          : Number(this.currentTrack?.duration || 0);
      return {
        currentTrack: this.currentTrack,
        queue: this.queue,
        currentIndex: this.currentIndex,
        isPlaying: this.isPlaying,
        currentTime: this.audio.currentTime || 0,
        duration,
        formattedTime: formatTime(this.audio.currentTime || 0),
        formattedDuration: formatTime(duration),
        volume: this.muted ? 0 : this.audio.volume,
        muted: this.muted,
        shuffle: this.shuffle,
        repeat: this.repeat,
      };
    }

    async playTrack(track, list = null) {
      if (!track || !track.id) return;

      if (Array.isArray(list) && list.length > 0) {
        this.queue = list.slice();
        this.currentIndex = this.queue.findIndex((t) => t.id === track.id);
        if (this.currentIndex === -1) {
          this.queue.unshift(track);
          this.currentIndex = 0;
        }
      } else if (this.queue.length === 0) {
        this.queue = [track];
        this.currentIndex = 0;
      } else {
        const idx = this.queue.findIndex((t) => t.id === track.id);
        if (idx >= 0) {
          this.currentIndex = idx;
        } else {
          this.queue.splice(this.currentIndex + 1, 0, track);
          this.currentIndex = this.currentIndex + 1;
        }
      }

      this.currentTrack = track;
      this.audio.src = `/api/music/stream/${encodeURIComponent(track.id)}`;
      this.emit();

      try {
        await this.audio.play();
        this.updateMediaSession(track);
        this.logPlayHistory(track);
      } catch {
        this.isPlaying = false;
        this.emit();
      }
    }

    togglePlayPause() {
      if (!this.currentTrack) return;
      if (this.audio.paused) {
        this.audio.play().catch(() => {});
      } else {
        this.audio.pause();
      }
    }

    next(fromAutoEnd = false) {
      if (this.queue.length === 0) return;

      if (this.shuffle && this.queue.length > 1) {
        let randomIdx = Math.floor(Math.random() * this.queue.length);
        if (randomIdx === this.currentIndex) {
          randomIdx = (this.currentIndex + 1) % this.queue.length;
        }
        this.playTrack(this.queue[randomIdx]);
        return;
      }

      const nextIdx = this.currentIndex + 1;
      if (nextIdx < this.queue.length) {
        this.playTrack(this.queue[nextIdx]);
      } else if (this.repeat === 'all' || !fromAutoEnd) {
        this.playTrack(this.queue[0]);
      } else {
        this.isPlaying = false;
        this.emit();
      }
    }

    prev() {
      if (this.queue.length === 0) return;
      if (this.audio.currentTime > 3) {
        this.audio.currentTime = 0;
        return;
      }
      const prevIdx = this.currentIndex > 0 ? this.currentIndex - 1 : this.queue.length - 1;
      this.playTrack(this.queue[prevIdx]);
    }

    seekToPercent(percent) {
      const duration =
        Number.isFinite(this.audio.duration) && this.audio.duration > 0
          ? this.audio.duration
          : Number(this.currentTrack?.duration || 0);
      if (!duration) return;
      const clamped = Math.min(100, Math.max(0, Number(percent) || 0));
      this.audio.currentTime = (clamped / 100) * duration;
      this.emit();
    }

    setVolume(val) {
      const v = Math.min(1, Math.max(0, Number(val)));
      this.audio.volume = v;
      if (v > 0) {
        this.muted = false;
        this.previousVolume = v;
      } else {
        this.muted = true;
      }
      this.emit();
    }

    toggleMute() {
      if (this.muted || this.audio.volume === 0) {
        this.muted = false;
        this.audio.volume = this.previousVolume > 0 ? this.previousVolume : 0.8;
      } else {
        this.previousVolume = this.audio.volume;
        this.muted = true;
        this.audio.volume = 0;
      }
      this.emit();
    }

    toggleShuffle() {
      this.shuffle = !this.shuffle;
      this.emit();
    }

    cycleRepeat() {
      const order = ['none', 'all', 'one'];
      const idx = order.indexOf(this.repeat);
      this.repeat = order[(idx + 1) % order.length];
      this.emit();
    }

    updateMediaSession(track) {
      if (!('mediaSession' in navigator)) return;
      try {
        const artUrl = safeImageUrl(track.artworkUrl);
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title,
          artist: track.artistName,
          album: track.genre || 'VibraMusic',
          artwork: artUrl ? [{ src: artUrl, sizes: '480x480', type: 'image/jpeg' }] : [],
        });
        navigator.mediaSession.setActionHandler('play', () => this.togglePlayPause());
        navigator.mediaSession.setActionHandler('pause', () => this.togglePlayPause());
        navigator.mediaSession.setActionHandler('previoustrack', () => this.prev());
        navigator.mediaSession.setActionHandler('nexttrack', () => this.next());
      } catch {
        // unsupported mediaSession actions
      }
    }

    async logPlayHistory(track) {
      try {
        await apiRequest('/api/library/history', {
          method: 'POST',
          body: {
            trackId: track.id,
            title: track.title,
            artistName: track.artistName,
            artistId: track.artistId || '',
            artworkUrl: track.artworkUrl || '',
            duration: track.duration || 0,
            genre: track.genre || '',
          },
        });
        if (typeof this.onTrackLogged === 'function') {
          this.onTrackLogged();
        }
      } catch {
        // ignore silent logging failure
      }
    }
  }

  // -------------------------------------------------------------------------
  // Application State & SVG Helpers
  // -------------------------------------------------------------------------

  const GENRES = [
    { id: 'All', label: 'Todo' },
    { id: 'Electronic', label: 'Electronic' },
    { id: 'Hip-Hop/Rap', label: 'Hip-Hop' },
    { id: 'Pop', label: 'Pop' },
    { id: 'Rock', label: 'Rock' },
    { id: 'R&B/Soul', label: 'R&B / Soul' },
    { id: 'Ambient', label: 'Ambient' },
    { id: 'Latin', label: 'Latin' },
  ];

  const EXPLORE_TIMES = [
    { id: 'week', label: 'Esta semana' },
    { id: 'month', label: 'Este mes' },
    { id: 'year', label: 'Este año' },
    { id: 'allTime', label: 'Histórico' },
  ];

  const state = {
    user: null,
    siteConfig: {
      site_name: 'VibraMusic',
      hero_title: 'Sonido sin fronteras, directo a tus oídos',
      hero_subtitle:
        'Descubre música independiente, crea tus propias playlists y escucha en alta calidad sin interrupciones.',
      maintenance_mode: false,
      default_genre: 'All',
    },
    section: 'home',
    genre: 'All',
    exploreTime: 'week',
    searchQuery: '',
    trendingTracks: [],
    featuredTracks: [],
    searchTracks: [],
    searchArtists: [],
    favorites: [],
    favoriteIds: new Set(),
    playlists: [],
    history: [],
    activePlaylistId: null,
    activeArtistData: null,
    pendingPlaylistTrack: null,
    loadingMain: true,
  };

  let searchDebounceTimer = null;

  function svgIcon(pathD, size = 18, filled = false) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', filled ? 'currentColor' : 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const paths = Array.isArray(pathD) ? pathD : [pathD];
    for (const d of paths) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  const ICONS = {
    play: 'M6 4l15 8-15 8z',
    pause: ['M6 4h4v16H6z', 'M14 4h4v16h-4z'],
    heart:
      'M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z',
    plus: ['M12 5v14', 'M5 12h14'],
    trash: [
      'M3 6h18',
      'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6',
      'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2',
    ],
    volHigh: [
      'M11 5L6 9H2v6h4l5 4V5z',
      'M15.54 8.46a5.5 5.5 0 0 1 0 7.07',
      'M19.07 4.93a10 10 0 0 1 0 14.14',
    ],
    volMute: ['M11 5L6 9H2v6h4l5 4V5z', 'M23 9l-6 6', 'M17 9l6 6'],
    note: ['M9 18V5l12-2v13', 'M6 18a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M18 16a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function createArtFrame(src, alt, className, iconSize = 26) {
    const frame = el('div', `art-frame ${className || ''}`);
    const fallback = el('div', 'art-fallback-icon');
    fallback.setAttribute('aria-hidden', 'true');
    fallback.appendChild(svgIcon(ICONS.note, iconSize, false));
    frame.appendChild(fallback);

    const safeSrc = safeImageUrl(src);
    if (safeSrc) {
      const img = document.createElement('img');
      img.alt = alt || 'Portada';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.src = safeSrc;
      img.addEventListener('error', () => img.classList.add('is-hidden'));
      frame.appendChild(img);
    }
    return frame;
  }

  function setImgElementSrc(imgEl, src) {
    const safeSrc = safeImageUrl(src);
    if (!safeSrc) {
      imgEl.removeAttribute('src');
      imgEl.classList.add('is-hidden');
      return;
    }
    imgEl.classList.remove('is-hidden');
    imgEl.src = safeSrc;
  }

  const player = new VibraPlayer({
    onStateChange: (pState) => renderPlayerUI(pState),
    onTrackLogged: () => {
      if (state.user) {
        loadHistory(true);
      }
    },
  });

  // -------------------------------------------------------------------------
  // Data Loading
  // -------------------------------------------------------------------------

  async function loadInitialData() {
    try {
      const [cfgRes, meRes, featuredRes] = await Promise.all([
        apiRequest('/api/config'),
        apiRequest('/api/auth/me'),
        apiRequest('/api/featured'),
      ]);

      state.siteConfig = { ...state.siteConfig, ...cfgRes };
      state.user = meRes.user || null;
      state.featuredTracks = featuredRes.tracks || [];
      if (state.siteConfig.default_genre && state.siteConfig.default_genre !== 'All') {
        state.genre = state.siteConfig.default_genre;
      }

      document.title = `${state.siteConfig.site_name || 'VibraMusic'} — Música en Streaming`;
      document.querySelectorAll('[data-brand-name]').forEach((n) => {
        n.textContent = state.siteConfig.site_name || 'VibraMusic';
      });

      renderUserControls();
      if (state.user) {
        await loadUserLibrary();
      } else {
        renderSidebarPlaylists();
      }
      await loadTrending();
    } catch (err) {
      showToast(err.message || 'Error al cargar datos iniciales.', 'error');
      state.loadingMain = false;
      renderViewport();
    }
  }

  async function loadUserLibrary() {
    if (!state.user) return;
    try {
      const [favRes, plRes, histRes] = await Promise.all([
        apiRequest('/api/library/favorites'),
        apiRequest('/api/library/playlists'),
        apiRequest('/api/library/history'),
      ]);
      state.favorites = favRes.favorites || [];
      state.favoriteIds = new Set(state.favorites.map((t) => t.id));
      state.playlists = plRes.playlists || [];
      state.history = histRes.history || [];
      renderSidebarPlaylists();
    } catch {
      // ignore silent refresh error
    }
  }

  async function loadHistory(silent = false) {
    if (!state.user) return;
    try {
      const res = await apiRequest('/api/library/history');
      state.history = res.history || [];
      if (state.section === 'history' && !silent) {
        renderViewport();
      }
    } catch {
      // ignore
    }
  }

  async function loadTrending() {
    state.loadingMain = true;
    renderViewport();
    try {
      const res = await apiRequest(
        `/api/music/trending?genre=${encodeURIComponent(state.genre)}&time=${encodeURIComponent(
          state.exploreTime
        )}&limit=24`
      );
      state.trendingTracks = res.tracks || [];
    } catch (err) {
      showToast(err.message || 'Error cargando música popular.', 'error');
      state.trendingTracks = [];
    } finally {
      state.loadingMain = false;
      renderViewport();
    }
  }

  async function performSearch(query) {
    const q = query.trim();
    state.searchQuery = q;
    if (!q) {
      state.searchTracks = [];
      state.searchArtists = [];
      renderViewport();
      return;
    }
    state.section = 'search';
    updateNavHighlight();
    state.loadingMain = true;
    renderViewport();

    try {
      const res = await apiRequest(`/api/music/search?q=${encodeURIComponent(q)}&type=all`);
      state.searchTracks = res.tracks || [];
      state.searchArtists = res.artists || [];
    } catch (err) {
      showToast(err.message || 'Error en la búsqueda.', 'error');
    } finally {
      state.loadingMain = false;
      renderViewport();
    }
  }

  async function openArtistProfile(artistId) {
    if (!artistId) return;
    state.section = 'artist';
    state.loadingMain = true;
    state.activeArtistData = null;
    updateNavHighlight();
    renderViewport();

    try {
      const data = await apiRequest(`/api/music/artists/${encodeURIComponent(artistId)}`);
      state.activeArtistData = data;
    } catch (err) {
      showToast(err.message || 'No se pudo abrir el perfil del artista.', 'error');
    } finally {
      state.loadingMain = false;
      renderViewport();
    }
  }

  // -------------------------------------------------------------------------
  // Library Mutations
  // -------------------------------------------------------------------------

  async function toggleFavorite(track) {
    if (!track || !track.id) return;
    if (!state.user) {
      showToast('Inicia sesión para guardar canciones en tus favoritos.', 'error');
      return;
    }
    const isFav = state.favoriteIds.has(track.id);
    try {
      if (isFav) {
        await apiRequest(`/api/library/favorites/${encodeURIComponent(track.id)}`, {
          method: 'DELETE',
        });
        state.favoriteIds.delete(track.id);
        state.favorites = state.favorites.filter((t) => t.id !== track.id);
        showToast('Eliminada de Favoritos');
      } else {
        await apiRequest('/api/library/favorites', {
          method: 'POST',
          body: {
            trackId: track.id,
            title: track.title,
            artistName: track.artistName,
            artistId: track.artistId || '',
            artworkUrl: track.artworkUrl || '',
            duration: track.duration || 0,
            genre: track.genre || '',
          },
        });
        state.favoriteIds.add(track.id);
        state.favorites.unshift(track);
        showToast('Agregada a Favoritos', 'success');
      }
      renderPlayerUI(player.getState());
      renderViewport();
    } catch (err) {
      showToast(err.message || 'No se pudo actualizar Favoritos.', 'error');
    }
  }

  function openCreatePlaylistModal() {
    if (!state.user) {
      window.location.href = 'login.html';
      return;
    }
    document.getElementById('newPlaylistName').value = '';
    document.getElementById('newPlaylistDesc').value = '';
    document.getElementById('createPlaylistModal').classList.add('is-open');
  }

  function openAddToPlaylistModal(track) {
    if (!state.user) {
      showToast('Inicia sesión para guardar canciones en playlists.', 'error');
      return;
    }
    state.pendingPlaylistTrack = track;
    const list = document.getElementById('playlistPickerList');
    list.textContent = '';

    if (state.playlists.length === 0) {
      list.appendChild(
        el('p', 'section-subtitle', 'Aún no tienes playlists. Crea una nueva primero.')
      );
    } else {
      for (const pl of state.playlists) {
        const btn = el('button', 'playlist-picker-item');
        btn.type = 'button';
        btn.append(
          el('span', '', pl.name),
          el('span', 'playlist-nav-count tabular-nums', `${pl.tracks.length} pistas`)
        );
        btn.addEventListener('click', async () => {
          try {
            await apiRequest(`/api/library/playlists/${pl.id}/tracks`, {
              method: 'POST',
              body: {
                trackId: track.id,
                title: track.title,
                artistName: track.artistName,
                artistId: track.artistId || '',
                artworkUrl: track.artworkUrl || '',
                duration: track.duration || 0,
                genre: track.genre || '',
              },
            });
            await loadUserLibrary();
            document.getElementById('addToPlaylistModal').classList.remove('is-open');
            showToast(`Añadida a "${pl.name}"`, 'success');
            if (state.section === 'playlist') renderViewport();
          } catch (err) {
            showToast(err.message || 'Error al agregar a playlist.', 'error');
          }
        });
        list.appendChild(btn);
      }
    }
    document.getElementById('addToPlaylistModal').classList.add('is-open');
  }

  // -------------------------------------------------------------------------
  // UI Rendering
  // -------------------------------------------------------------------------

  function renderUserControls() {
    const container = document.getElementById('topbarActions');
    container.textContent = '';

    if (!state.user) {
      const loginLink = el('a', 'btn btn-primary', 'Iniciar sesión');
      loginLink.href = 'login.html';
      container.appendChild(loginLink);
      return;
    }

    if (state.user.role === 'admin' || state.user.role === 'owner') {
      const adminBtn = el('a', 'btn btn-secondary', 'Admin');
      adminBtn.href = 'admin.html';
      container.appendChild(adminBtn);
    }

    const wrap = el('div', 'user-menu-wrap');
    const trigger = el('button', 'user-trigger');
    trigger.type = 'button';
    trigger.setAttribute('aria-expanded', 'false');

    const avatar = el(
      'span',
      'user-avatar-circle',
      (state.user.name || state.user.email || 'U').slice(0, 1).toUpperCase()
    );
    avatar.style.backgroundColor = state.user.avatar_color || '#10B981';
    const label = el('span', '', state.user.name || 'Mi cuenta');
    trigger.append(avatar, label);

    const dropdown = el('div', 'user-dropdown');
    const head = el('div', 'dropdown-header');
    head.append(
      el('div', 'dropdown-header-name', state.user.name),
      el('div', 'dropdown-header-email', state.user.email)
    );
    dropdown.appendChild(head);

    const profileBtn = el('button', 'dropdown-item', 'Mi perfil');
    profileBtn.type = 'button';
    profileBtn.addEventListener('click', () => {
      dropdown.classList.remove('is-open');
      openProfileModal();
    });
    dropdown.appendChild(profileBtn);

    if (state.user.role === 'admin' || state.user.role === 'owner') {
      const adminItem = el('a', 'dropdown-item', 'Panel de administración');
      adminItem.href = 'admin.html';
      dropdown.appendChild(adminItem);
    }

    const logoutBtn = el('button', 'dropdown-item is-danger', 'Cerrar sesión');
    logoutBtn.type = 'button';
    logoutBtn.addEventListener('click', async () => {
      await apiRequest('/api/auth/logout', { method: 'POST' });
      inMemoryToken = null;
      state.user = null;
      state.favorites = [];
      state.favoriteIds.clear();
      state.playlists = [];
      state.history = [];
      renderUserControls();
      renderSidebarPlaylists();
      renderViewport();
      showToast('Sesión cerrada.');
    });
    dropdown.appendChild(logoutBtn);

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = dropdown.classList.toggle('is-open');
      trigger.setAttribute('aria-expanded', String(isOpen));
    });

    document.addEventListener('click', () => {
      dropdown.classList.remove('is-open');
      trigger.setAttribute('aria-expanded', 'false');
    });

    wrap.append(trigger, dropdown);
    container.appendChild(wrap);
  }

  function renderSidebarPlaylists() {
    const list = document.getElementById('sidebarPlaylists');
    list.textContent = '';

    if (!state.user) {
      const hint = el(
        'p',
        'track-meta-text',
        'Inicia sesión para crear y guardar tus playlists.'
      );
      hint.style.padding = '8px 12px';
      hint.style.whiteSpace = 'normal';
      list.appendChild(hint);
      return;
    }

    if (state.playlists.length === 0) {
      const empty = el('p', 'track-meta-text', 'Sin playlists aún');
      empty.style.padding = '8px 12px';
      list.appendChild(empty);
      return;
    }

    for (const pl of state.playlists) {
      const btn = el(
        'button',
        `playlist-nav-item ${
          state.section === 'playlist' && state.activePlaylistId === pl.id ? 'is-active' : ''
        }`
      );
      btn.type = 'button';
      btn.append(
        el('span', 'playlist-nav-name', pl.name),
        el('span', 'playlist-nav-count tabular-nums', String(pl.tracks.length))
      );
      btn.addEventListener('click', () => {
        state.section = 'playlist';
        state.activePlaylistId = pl.id;
        updateNavHighlight();
        renderSidebarPlaylists();
        renderViewport();
      });
      list.appendChild(btn);
    }
  }

  function updateNavHighlight() {
    document.querySelectorAll('[data-nav]').forEach((btn) => {
      const target = btn.getAttribute('data-nav');
      btn.classList.toggle('is-active', target === state.section);
    });
  }

  function createTrackCard(track, listContext) {
    const pState = player.getState();
    const isSelected = pState.currentTrack?.id === track.id;
    const isPlayingThis = isSelected && pState.isPlaying;
    const isFav = state.favoriteIds.has(track.id);

    const card = el('article', `track-card ${isSelected ? 'is-playing' : ''}`);
    card.dataset.trackId = track.id;

    const artWrap = createArtFrame(track.artworkUrl, track.title, 'track-art-wrap', 34);
    const playFab = el('button', 'track-play-fab');
    playFab.type = 'button';
    playFab.setAttribute(
      'aria-label',
      isPlayingThis ? `Pausar ${track.title}` : `Reproducir ${track.title}`
    );
    playFab.appendChild(svgIcon(isPlayingThis ? ICONS.pause : ICONS.play, 18, true));
    playFab.addEventListener('click', (e) => {
      e.stopPropagation();
      if (player.currentTrack?.id === track.id) {
        player.togglePlayPause();
      } else {
        player.playTrack(track, listContext);
      }
    });
    artWrap.appendChild(playFab);

    const titleEl = el('div', 'track-card-title', track.title);
    titleEl.title = track.title;

    const artistBtn = el('button', 'track-card-artist', track.artistName);
    artistBtn.type = 'button';
    artistBtn.title = track.artistName;
    artistBtn.addEventListener('click', () => {
      if (track.artistId) openArtistProfile(track.artistId);
    });

    const footer = el('div', 'track-card-footer');
    const metaParts = [track.genre || 'Música', formatTime(track.duration)];
    if (track.playCount) metaParts.push(formatCompactNumber(track.playCount));
    const metaText = el('span', 'track-meta-text tabular-nums', metaParts.join(' · '));

    const actions = el('div', 'track-card-actions');
    const favBtn = el('button', `icon-btn ${isFav ? 'is-active' : ''}`);
    favBtn.type = 'button';
    favBtn.title = isFav ? 'Quitar de favoritos' : 'Agregar a favoritos';
    favBtn.setAttribute('aria-label', favBtn.title);
    favBtn.appendChild(svgIcon(ICONS.heart, 16, isFav));
    favBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFavorite(track);
    });

    const addPlBtn = el('button', 'icon-btn');
    addPlBtn.type = 'button';
    addPlBtn.title = 'Agregar a playlist';
    addPlBtn.setAttribute('aria-label', 'Agregar a playlist');
    addPlBtn.appendChild(svgIcon(ICONS.plus, 16, false));
    addPlBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openAddToPlaylistModal(track);
    });

    actions.append(favBtn, addPlBtn);
    footer.append(metaText, actions);
    card.append(artWrap, titleEl, artistBtn, footer);
    return card;
  }

  function createTrackRow(track, index, listContext, extraAction = null) {
    const pState = player.getState();
    const isSelected = pState.currentTrack?.id === track.id;
    const isPlayingThis = isSelected && pState.isPlaying;
    const isFav = state.favoriteIds.has(track.id);

    const row = el('div', `track-row ${isSelected ? 'is-playing' : ''}`);
    row.dataset.trackId = track.id;
    row.dataset.trackIndex = String(index + 1);

    const numBtn = el('button', 'icon-btn track-row-num tabular-nums');
    numBtn.type = 'button';
    numBtn.style.width = '34px';
    numBtn.style.height = '34px';
    if (isPlayingThis) {
      numBtn.appendChild(svgIcon(ICONS.pause, 16, true));
    } else {
      numBtn.textContent = String(index + 1);
    }
    numBtn.addEventListener('click', () => {
      if (player.currentTrack?.id === track.id) player.togglePlayPause();
      else player.playTrack(track, listContext);
    });

    const art = createArtFrame(track.artworkUrl, track.title, 'track-row-art', 18);
    art.style.cursor = 'pointer';
    art.addEventListener('click', () => player.playTrack(track, listContext));

    const main = el('div', 'track-row-main');
    main.style.cursor = 'pointer';
    main.addEventListener('click', () => player.playTrack(track, listContext));
    main.append(
      el('div', 'track-row-title', track.title),
      el('div', 'track-row-sub', track.artistName)
    );

    const genre = el('div', 'track-row-genre', track.genre || 'Música');
    const dur = el('div', 'track-row-dur tabular-nums', formatTime(track.duration));

    const actions = el('div', 'track-row-actions');
    const favBtn = el('button', `icon-btn ${isFav ? 'is-active' : ''}`);
    favBtn.type = 'button';
    favBtn.title = isFav ? 'Quitar de favoritos' : 'Agregar a favoritos';
    favBtn.appendChild(svgIcon(ICONS.heart, 16, isFav));
    favBtn.addEventListener('click', () => toggleFavorite(track));

    const addPlBtn = el('button', 'icon-btn');
    addPlBtn.type = 'button';
    addPlBtn.title = 'Agregar a playlist';
    addPlBtn.appendChild(svgIcon(ICONS.plus, 16, false));
    addPlBtn.addEventListener('click', () => openAddToPlaylistModal(track));

    actions.append(favBtn, addPlBtn);
    if (extraAction) actions.appendChild(extraAction);

    row.append(numBtn, art, main, genre, dur, actions);
    return row;
  }

  function renderSkeletonGrid(count = 8) {
    const grid = el('div', 'track-grid');
    for (let i = 0; i < count; i++) {
      const sk = el('div', 'skeleton-card');
      const sq = el('div', 'skeleton-box');
      sq.style.aspectRatio = '1/1';
      const l1 = el('div', 'skeleton-box');
      l1.style.height = '16px';
      l1.style.width = '80%';
      const l2 = el('div', 'skeleton-box');
      l2.style.height = '13px';
      l2.style.width = '55%';
      sk.append(sq, l1, l2);
      grid.appendChild(sk);
    }
    return grid;
  }

  function renderGenreTabs(onSelect) {
    const wrap = el('div', 'filter-tabs');
    for (const g of GENRES) {
      const btn = el('button', `filter-tab ${state.genre === g.id ? 'is-active' : ''}`, g.label);
      btn.type = 'button';
      btn.addEventListener('click', () => onSelect(g.id));
      wrap.appendChild(btn);
    }
    return wrap;
  }

  function renderViewport() {
    const container = document.getElementById('mainContainer');
    container.textContent = '';

    if (state.siteConfig.maintenance_mode) {
      const banner = el(
        'div',
        'auth-alert is-visible',
        'Aviso: La plataforma se encuentra en modo mantenimiento programado.'
      );
      banner.style.padding = '12px 16px';
      banner.style.borderRadius = '12px';
      banner.style.background = 'var(--warning-soft)';
      banner.style.border = '1px solid rgba(245,158,11,0.35)';
      banner.style.color = '#fde68a';
      container.appendChild(banner);
    }

    if (state.section === 'home') renderHomeView(container);
    else if (state.section === 'explore') renderExploreView(container);
    else if (state.section === 'search') renderSearchView(container);
    else if (state.section === 'favorites') renderFavoritesView(container);
    else if (state.section === 'history') renderHistoryView(container);
    else if (state.section === 'playlist') renderPlaylistView(container);
    else if (state.section === 'artist') renderArtistView(container);
    else if (state.section === 'library') renderMobileLibraryView(container);
  }

  function createHeroWaveSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'hero-wave-art');
    svg.setAttribute('viewBox', '0 0 1200 320');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const paths = [
      'M0 240 C 220 180, 420 290, 680 210 C 900 140, 1050 220, 1200 170',
      'M0 270 C 260 210, 480 310, 740 240 C 960 180, 1080 260, 1200 210',
    ];
    paths.forEach((d, i) => {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', i === 0 ? '#10B981' : 'rgba(255,255,255,0.22)');
      p.setAttribute('stroke-width', i === 0 ? '2' : '1.2');
      svg.appendChild(p);
    });
    return svg;
  }

  function renderHomeView(container) {
    const hero = el('section', 'hero-banner');
    hero.appendChild(createHeroWaveSvg());

    const content = el('div', 'hero-content');
    content.append(
      el('span', 'hero-kicker', 'Streaming de música independiente'),
      el('h1', 'hero-title', state.siteConfig.hero_title),
      el('p', 'hero-subtitle', state.siteConfig.hero_subtitle)
    );

    const actions = el('div', 'hero-actions');
    const spotlightTrack = state.featuredTracks[0] || state.trendingTracks[0];
    const playHeroBtn = el('button', 'btn btn-primary', 'Reproducir ahora');
    playHeroBtn.type = 'button';
    playHeroBtn.addEventListener('click', () => {
      const list = state.featuredTracks.length ? state.featuredTracks : state.trendingTracks;
      if (spotlightTrack) player.playTrack(spotlightTrack, list);
    });

    const exploreBtn = el('button', 'btn btn-secondary', 'Explorar tendencias');
    exploreBtn.type = 'button';
    exploreBtn.addEventListener('click', () => {
      state.section = 'explore';
      updateNavHighlight();
      renderViewport();
    });

    actions.append(playHeroBtn, exploreBtn);
    content.appendChild(actions);
    hero.appendChild(content);

    if (spotlightTrack) {
      const spotWrap = el('div', 'hero-spotlight');
      const card = el('div', 'spotlight-card');
      card.style.cursor = 'pointer';
      card.addEventListener('click', () => {
        const list = state.featuredTracks.length ? state.featuredTracks : state.trendingTracks;
        player.playTrack(spotlightTrack, list);
      });
      const cover = createArtFrame(
        spotlightTrack.artworkUrl,
        spotlightTrack.title,
        'spotlight-cover',
        22
      );
      const meta = el('div', 'spotlight-meta');
      meta.append(
        el('div', 'spotlight-kicker', state.featuredTracks.length ? 'Destacada' : 'Tendencia #1'),
        el('div', 'spotlight-title', spotlightTrack.title),
        el('div', 'spotlight-artist', spotlightTrack.artistName)
      );
      card.append(cover, meta);
      spotWrap.appendChild(card);
      hero.appendChild(spotWrap);
    }
    container.appendChild(hero);

    if (state.featuredTracks.length > 0) {
      const featHead = el('div', 'section-header');
      const left = el('div');
      left.append(
        el('h2', 'section-title', 'Selección destacada'),
        el('p', 'section-subtitle', 'Canciones elegidas por el equipo editorial de VibraMusic')
      );
      featHead.appendChild(left);
      container.appendChild(featHead);

      const featGrid = el('div', 'track-grid');
      for (const t of state.featuredTracks) {
        featGrid.appendChild(createTrackCard(t, state.featuredTracks));
      }
      container.appendChild(featGrid);
    }

    const popHead = el('div', 'section-header');
    const popTitleWrap = el('div');
    popTitleWrap.append(
      el('h2', 'section-title', 'Música popular'),
      el('p', 'section-subtitle', 'Las pistas más reproducidas ahora mismo')
    );
    popHead.append(
      popTitleWrap,
      renderGenreTabs((genreId) => {
        state.genre = genreId;
        loadTrending();
      })
    );
    container.appendChild(popHead);

    if (state.loadingMain) {
      container.appendChild(renderSkeletonGrid(8));
    } else if (state.trendingTracks.length === 0) {
      const empty = el('div', 'empty-state');
      empty.appendChild(el('p', '', 'No se encontraron canciones para este género.'));
      container.appendChild(empty);
    } else {
      const grid = el('div', 'track-grid');
      for (const t of state.trendingTracks) {
        grid.appendChild(createTrackCard(t, state.trendingTracks));
      }
      container.appendChild(grid);
    }
  }

  function renderExploreView(container) {
    const head = el('div', 'section-header');
    const left = el('div');
    left.append(
      el('h1', 'section-title', 'Explorar catálogo'),
      el('p', 'section-subtitle', 'Filtra por género y periodo de popularidad')
    );
    const timeTabs = el('div', 'filter-tabs');
    for (const t of EXPLORE_TIMES) {
      const btn = el(
        'button',
        `filter-tab ${state.exploreTime === t.id ? 'is-active' : ''}`,
        t.label
      );
      btn.type = 'button';
      btn.addEventListener('click', () => {
        state.exploreTime = t.id;
        loadTrending();
      });
      timeTabs.appendChild(btn);
    }
    head.append(left, timeTabs);
    container.appendChild(head);

    container.appendChild(
      renderGenreTabs((genreId) => {
        state.genre = genreId;
        loadTrending();
      })
    );

    if (state.loadingMain) {
      container.appendChild(renderSkeletonGrid(12));
    } else if (state.trendingTracks.length === 0) {
      const empty = el('div', 'empty-state');
      empty.appendChild(el('p', '', 'No hay canciones disponibles en este filtro.'));
      container.appendChild(empty);
    } else {
      const grid = el('div', 'track-grid');
      for (const t of state.trendingTracks) {
        grid.appendChild(createTrackCard(t, state.trendingTracks));
      }
      container.appendChild(grid);
    }
  }

  function renderSearchView(container) {
    const head = el('div', 'section-header');
    const left = el('div');
    left.append(
      el(
        'h1',
        'section-title',
        state.searchQuery ? `Resultados para "${state.searchQuery}"` : 'Buscar música y artistas'
      ),
      el(
        'p',
        'section-subtitle',
        'Escribe el nombre de una canción, género o artista en el buscador'
      )
    );
    head.appendChild(left);
    container.appendChild(head);

    if (!state.searchQuery) {
      const empty = el('div', 'empty-state');
      empty.appendChild(
        el(
          'p',
          '',
          'Usa la barra de búsqueda superior para encontrar canciones y artistas en vivo.'
        )
      );
      container.appendChild(empty);
      return;
    }

    if (state.loadingMain) {
      container.appendChild(renderSkeletonGrid(8));
      return;
    }

    if (state.searchArtists.length > 0) {
      container.appendChild(el('h2', 'section-title', 'Artistas'));
      const artistGrid = el('div', 'artist-grid');
      for (const a of state.searchArtists) {
        const card = el('div', 'artist-card');
        card.addEventListener('click', () => openArtistProfile(a.id));
        card.append(
          createArtFrame(a.avatarUrl, a.name, 'artist-avatar', 32),
          el('div', 'artist-name', a.name),
          el(
            'div',
            'artist-meta tabular-nums',
            `${formatCompactNumber(a.followerCount)} seg. · ${a.trackCount} pistas`
          )
        );
        artistGrid.appendChild(card);
      }
      container.appendChild(artistGrid);
    }

    container.appendChild(el('h2', 'section-title', 'Canciones'));
    if (state.searchTracks.length === 0) {
      const empty = el('div', 'empty-state');
      empty.appendChild(
        el(
          'p',
          '',
          'No encontramos canciones con ese término. Prueba con otro artista o título.'
        )
      );
      container.appendChild(empty);
    } else {
      const grid = el('div', 'track-grid');
      for (const t of state.searchTracks) {
        grid.appendChild(createTrackCard(t, state.searchTracks));
      }
      container.appendChild(grid);
    }
  }

  function renderFavoritesView(container) {
    const head = el('div', 'section-header');
    const left = el('div');
    left.append(
      el('h1', 'section-title', 'Tus favoritos'),
      el('p', 'section-subtitle', `${state.favorites.length} canciones guardadas en tu cuenta`)
    );
    head.appendChild(left);

    if (state.user && state.favorites.length > 0) {
      const playAll = el('button', 'btn btn-primary', 'Reproducir todo');
      playAll.type = 'button';
      playAll.addEventListener('click', () =>
        player.playTrack(state.favorites[0], state.favorites)
      );
      head.appendChild(playAll);
    }
    container.appendChild(head);

    if (!state.user) {
      const empty = el('div', 'empty-state');
      empty.appendChild(
        el(
          'p',
          '',
          'Inicia sesión para guardar tus canciones favoritas y sincronizarlas en cualquier dispositivo.'
        )
      );
      const loginBtn = el('a', 'btn btn-primary', 'Iniciar sesión');
      loginBtn.href = 'login.html';
      empty.appendChild(loginBtn);
      container.appendChild(empty);
      return;
    }

    if (state.favorites.length === 0) {
      const empty = el('div', 'empty-state');
      empty.appendChild(
        el(
          'p',
          '',
          'Todavía no tienes canciones en favoritos. Pulsa el corazón en cualquier canción para guardarla aquí.'
        )
      );
      container.appendChild(empty);
      return;
    }

    const list = el('div', 'track-list');
    state.favorites.forEach((track, idx) => {
      list.appendChild(createTrackRow(track, idx, state.favorites));
    });
    container.appendChild(list);
  }

  function renderHistoryView(container) {
    const head = el('div', 'section-header');
    const left = el('div');
    left.append(
      el('h1', 'section-title', 'Historial de reproducción'),
      el('p', 'section-subtitle', 'Las canciones que escuchaste recientemente')
    );
    head.appendChild(left);

    if (state.user && state.history.length > 0) {
      const clearBtn = el('button', 'btn btn-secondary', 'Limpiar historial');
      clearBtn.type = 'button';
      clearBtn.addEventListener('click', async () => {
        await apiRequest('/api/library/history', { method: 'DELETE' });
        state.history = [];
        renderViewport();
        showToast('Historial borrado.');
      });
      head.appendChild(clearBtn);
    }
    container.appendChild(head);

    if (!state.user) {
      const empty = el('div', 'empty-state');
      empty.appendChild(
        el('p', '', 'Inicia sesión para conservar tu historial de reproducción.')
      );
      const loginBtn = el('a', 'btn btn-primary', 'Iniciar sesión');
      loginBtn.href = 'login.html';
      empty.appendChild(loginBtn);
      container.appendChild(empty);
      return;
    }

    if (state.history.length === 0) {
      const empty = el('div', 'empty-state');
      empty.appendChild(el('p', '', 'Aún no hay reproducciones registradas.'));
      container.appendChild(empty);
      return;
    }

    const list = el('div', 'track-list');
    state.history.forEach((track, idx) => {
      list.appendChild(createTrackRow(track, idx, state.history));
    });
    container.appendChild(list);
  }

  function renderPlaylistView(container) {
    const pl = state.playlists.find((p) => p.id === state.activePlaylistId);
    if (!pl) {
      state.section = 'home';
      renderViewport();
      return;
    }

    const header = el('div', 'collection-header');
    header.appendChild(
      createArtFrame(pl.coverUrl || pl.tracks[0]?.artworkUrl, pl.name, 'collection-cover', 40)
    );

    const info = el('div', 'collection-info');
    info.append(
      el('span', 'collection-kicker', 'Playlist personal'),
      el('h1', 'collection-title', pl.name),
      el(
        'p',
        'collection-meta',
        `${pl.description ? `${pl.description} · ` : ''}${pl.tracks.length} canciones`
      )
    );

    const actions = el('div', 'collection-actions');
    if (pl.tracks.length > 0) {
      const playBtn = el('button', 'btn btn-primary', 'Reproducir playlist');
      playBtn.type = 'button';
      playBtn.addEventListener('click', () => player.playTrack(pl.tracks[0], pl.tracks));
      actions.appendChild(playBtn);
    }

    const delBtn = el('button', 'btn btn-danger', 'Eliminar playlist');
    delBtn.type = 'button';
    delBtn.addEventListener('click', async () => {
      try {
        await apiRequest(`/api/library/playlists/${pl.id}`, { method: 'DELETE' });
        await loadUserLibrary();
        state.section = 'home';
        updateNavHighlight();
        renderViewport();
        showToast('Playlist eliminada.');
      } catch (err) {
        showToast(err.message || 'No se pudo eliminar la playlist.', 'error');
      }
    });
    actions.appendChild(delBtn);

    info.appendChild(actions);
    header.appendChild(info);
    container.appendChild(header);

    if (pl.tracks.length === 0) {
      const empty = el('div', 'empty-state');
      empty.appendChild(
        el(
          'p',
          '',
          'Esta playlist está vacía. Usa el botón + en cualquier canción para añadirla aquí.'
        )
      );
      container.appendChild(empty);
      return;
    }

    const list = el('div', 'track-list');
    pl.tracks.forEach((track, idx) => {
      const removeBtn = el('button', 'icon-btn');
      removeBtn.type = 'button';
      removeBtn.title = 'Quitar de la playlist';
      removeBtn.appendChild(svgIcon(ICONS.trash, 15, false));
      removeBtn.addEventListener('click', async () => {
        await apiRequest(
          `/api/library/playlists/${pl.id}/tracks/${encodeURIComponent(track.id)}`,
          { method: 'DELETE' }
        );
        await loadUserLibrary();
        renderViewport();
        showToast('Canción quitada de la playlist.');
      });
      list.appendChild(createTrackRow(track, idx, pl.tracks, removeBtn));
    });
    container.appendChild(list);
  }

  function renderArtistView(container) {
    if (state.loadingMain) {
      container.appendChild(renderSkeletonGrid(8));
      return;
    }
    const data = state.activeArtistData;
    if (!data || !data.artist) {
      const empty = el('div', 'empty-state');
      empty.appendChild(el('p', '', 'No se pudo cargar este artista.'));
      container.appendChild(empty);
      return;
    }

    const { artist, tracks } = data;
    const header = el('div', 'collection-header');
    header.appendChild(createArtFrame(artist.avatarUrl, artist.name, 'collection-cover', 40));

    const info = el('div', 'collection-info');
    info.append(
      el('span', 'collection-kicker', artist.isVerified ? 'Artista verificado' : 'Artista'),
      el('h1', 'collection-title', artist.name),
      el(
        'p',
        'collection-meta tabular-nums',
        `@${artist.handle} · ${formatCompactNumber(artist.followerCount)} seguidores · ${
          tracks.length
        } pistas`
      )
    );

    if (tracks.length > 0) {
      const actions = el('div', 'collection-actions');
      const playBtn = el('button', 'btn btn-primary', 'Reproducir artista');
      playBtn.type = 'button';
      playBtn.addEventListener('click', () => player.playTrack(tracks[0], tracks));
      actions.appendChild(playBtn);
      info.appendChild(actions);
    }

    header.appendChild(info);
    container.appendChild(header);

    if (tracks.length === 0) {
      const empty = el('div', 'empty-state');
      empty.appendChild(el('p', '', 'Este artista no tiene pistas disponibles actualmente.'));
      container.appendChild(empty);
      return;
    }

    const list = el('div', 'track-list');
    tracks.forEach((track, idx) => {
      list.appendChild(createTrackRow(track, idx, tracks));
    });
    container.appendChild(list);
  }

  function renderMobileLibraryView(container) {
    const head = el('div', 'section-header');
    const left = el('div');
    left.append(
      el('h1', 'section-title', 'Tu biblioteca'),
      el('p', 'section-subtitle', 'Playlists, favoritos e historial')
    );
    head.appendChild(left);

    if (state.user) {
      const newBtn = el('button', 'btn btn-primary', '+ Nueva playlist');
      newBtn.type = 'button';
      newBtn.addEventListener('click', openCreatePlaylistModal);
      head.appendChild(newBtn);
    }
    container.appendChild(head);

    const quickRow = el('div', 'hero-actions');
    const favBtn = el('button', 'btn btn-secondary', `Favoritos (${state.favorites.length})`);
    favBtn.type = 'button';
    favBtn.addEventListener('click', () => {
      state.section = 'favorites';
      renderViewport();
    });
    const histBtn = el('button', 'btn btn-secondary', `Historial (${state.history.length})`);
    histBtn.type = 'button';
    histBtn.addEventListener('click', () => {
      state.section = 'history';
      renderViewport();
    });
    quickRow.append(favBtn, histBtn);
    container.appendChild(quickRow);

    if (!state.user) {
      const empty = el('div', 'empty-state');
      empty.appendChild(
        el('p', '', 'Inicia sesión para gestionar tus playlists y canciones guardadas.')
      );
      const loginBtn = el('a', 'btn btn-primary', 'Iniciar sesión');
      loginBtn.href = 'login.html';
      empty.appendChild(loginBtn);
      container.appendChild(empty);
      return;
    }

    if (state.playlists.length === 0) {
      const empty = el('div', 'empty-state');
      empty.appendChild(
        el('p', '', 'Crea tu primera playlist para organizar tu música favorita.')
      );
      container.appendChild(empty);
      return;
    }

    const grid = el('div', 'track-grid');
    for (const pl of state.playlists) {
      const card = el('article', 'track-card');
      card.style.cursor = 'pointer';
      card.addEventListener('click', () => {
        state.section = 'playlist';
        state.activePlaylistId = pl.id;
        renderViewport();
      });
      const artWrap = createArtFrame(
        pl.coverUrl || pl.tracks[0]?.artworkUrl,
        pl.name,
        'track-art-wrap',
        34
      );
      card.append(
        artWrap,
        el('div', 'track-card-title', pl.name),
        el('div', 'track-meta-text tabular-nums', `${pl.tracks.length} canciones`)
      );
      grid.appendChild(card);
    }
    container.appendChild(grid);
  }

  // -------------------------------------------------------------------------
  // Player Bar & Mobile Sheet Rendering
  // -------------------------------------------------------------------------

  function renderPlayerUI(pState) {
    const track = pState.currentTrack;

    const coverEl = document.getElementById('playerCover');
    const titleEl = document.getElementById('playerTitle');
    const artistEl = document.getElementById('playerArtist');
    const favBtn = document.getElementById('playerFavBtn');
    const playBtn = document.getElementById('btnPlayPause');
    const seekBar = document.getElementById('seekBar');
    const curTime = document.getElementById('currentTime');
    const totTime = document.getElementById('totalTime');
    const volBar = document.getElementById('volumeBar');
    const muteBtn = document.getElementById('btnMute');
    const shuffleBtn = document.getElementById('btnShuffle');
    const repeatBtn = document.getElementById('btnRepeat');

    if (track) {
      setImgElementSrc(coverEl, track.artworkUrl);
      titleEl.textContent = track.title;
      artistEl.textContent = track.artistName;
      const isFav = state.favoriteIds.has(track.id);
      favBtn.classList.toggle('is-active', isFav);
      favBtn.textContent = '';
      favBtn.appendChild(svgIcon(ICONS.heart, 18, isFav));
    } else {
      setImgElementSrc(coverEl, '');
      titleEl.textContent = 'Selecciona una canción';
      artistEl.textContent = 'VibraMusic';
    }

    playBtn.textContent = '';
    playBtn.appendChild(svgIcon(pState.isPlaying ? ICONS.pause : ICONS.play, 18, true));

    const pct = pState.duration > 0 ? Math.min(100, (pState.currentTime / pState.duration) * 100) : 0;
    seekBar.value = String(pct);
    curTime.textContent = pState.formattedTime;
    totTime.textContent = pState.formattedDuration;

    volBar.value = String(Math.round(pState.volume * 100));
    muteBtn.textContent = '';
    muteBtn.appendChild(
      svgIcon(pState.muted || pState.volume === 0 ? ICONS.volMute : ICONS.volHigh, 18, false)
    );

    shuffleBtn.classList.toggle('is-active', pState.shuffle);
    repeatBtn.classList.toggle('is-active', pState.repeat !== 'none');
    repeatBtn.title =
      pState.repeat === 'one'
        ? 'Repetir una canción'
        : pState.repeat === 'all'
        ? 'Repetir cola'
        : 'Repetir desactivado';

    const sheet = document.getElementById('mobileSheet');
    if (sheet && track) {
      setImgElementSrc(document.getElementById('sheetCover'), track.artworkUrl);
      document.getElementById('sheetTitle').textContent = track.title;
      document.getElementById('sheetArtist').textContent = track.artistName;
      document.getElementById('sheetSeekBar').value = String(pct);
      document.getElementById('sheetCurTime').textContent = pState.formattedTime;
      document.getElementById('sheetTotTime').textContent = pState.formattedDuration;
      const sheetPlay = document.getElementById('sheetPlayBtn');
      sheetPlay.textContent = '';
      sheetPlay.appendChild(svgIcon(pState.isPlaying ? ICONS.pause : ICONS.play, 24, true));
      const sheetFav = document.getElementById('sheetFavBtn');
      const isFav = state.favoriteIds.has(track.id);
      sheetFav.classList.toggle('is-active', isFav);
      sheetFav.textContent = '';
      sheetFav.appendChild(svgIcon(ICONS.heart, 22, isFav));
    }

    document.querySelectorAll('.track-card[data-track-id]').forEach((card) => {
      const match = track && card.dataset.trackId === track.id;
      card.classList.toggle('is-playing', Boolean(match));
      const fab = card.querySelector('.track-play-fab');
      if (fab) {
        fab.textContent = '';
        fab.appendChild(svgIcon(match && pState.isPlaying ? ICONS.pause : ICONS.play, 18, true));
      }
    });

    document.querySelectorAll('.track-row[data-track-id]').forEach((row) => {
      const match = track && row.dataset.trackId === track.id;
      row.classList.toggle('is-playing', Boolean(match));
      const numBtn = row.querySelector('.track-row-num');
      if (numBtn) {
        numBtn.textContent = '';
        if (match && pState.isPlaying) {
          numBtn.appendChild(svgIcon(ICONS.pause, 16, true));
        } else {
          numBtn.textContent = row.dataset.trackIndex || '1';
        }
      }
    });
  }

  function openQueueModal() {
    const list = document.getElementById('queueList');
    list.textContent = '';
    const pState = player.getState();

    if (pState.queue.length === 0) {
      list.appendChild(el('p', 'section-subtitle', 'La cola de reproducción está vacía.'));
    } else {
      pState.queue.forEach((track, idx) => {
        const btn = el('button', 'playlist-picker-item');
        btn.type = 'button';
        if (idx === pState.currentIndex) btn.style.borderColor = 'var(--accent)';
        const left = el('span', 'playlist-nav-name', `${idx + 1}. ${track.title} — ${track.artistName}`);
        const dur = el('span', 'playlist-nav-count tabular-nums', formatTime(track.duration));
        btn.append(left, dur);
        btn.addEventListener('click', () => {
          player.playTrack(track);
          document.getElementById('queueModal').classList.remove('is-open');
        });
        list.appendChild(btn);
      });
    }
    document.getElementById('queueModal').classList.add('is-open');
  }

  function openProfileModal() {
    if (!state.user) {
      window.location.href = 'login.html';
      return;
    }
    document.getElementById('profileNameInput').value = state.user.name || '';
    document.getElementById('profileEmailDisplay').textContent = state.user.email;
    document.getElementById('profileRoleDisplay').textContent =
      state.user.role === 'owner'
        ? 'Owner'
        : state.user.role === 'admin'
        ? 'Administrador'
        : 'Oyente';
    document.getElementById(
      'profileStatsDisplay'
    ).textContent = `${state.playlists.length} playlists · ${state.favorites.length} favoritos`;
    document.getElementById('profileCurrentPw').value = '';
    document.getElementById('profileNewPw').value = '';
    document.getElementById('profileAdminLink').style.display =
      state.user.role === 'admin' || state.user.role === 'owner' ? 'inline-flex' : 'none';
    document.getElementById('profileModal').classList.add('is-open');
  }

  // -------------------------------------------------------------------------
  // Event Wiring
  // -------------------------------------------------------------------------

  function bindStaticEvents() {
    document.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-nav');
        if (target === 'profile') {
          openProfileModal();
          return;
        }
        state.section = target;
        updateNavHighlight();
        renderSidebarPlaylists();
        renderViewport();
      });
    });

    const searchInput = document.getElementById('searchInput');
    const clearBtn = document.getElementById('searchClearBtn');

    searchInput.addEventListener('input', () => {
      const val = searchInput.value;
      clearBtn.classList.toggle('is-visible', val.length > 0);
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        if (val.trim()) {
          performSearch(val);
        }
      }, 360);
    });

    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(searchDebounceTimer);
        performSearch(searchInput.value);
      }
    });

    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      clearBtn.classList.remove('is-visible');
      state.searchQuery = '';
      if (state.section === 'search') renderViewport();
    });

    document.getElementById('btnNewPlaylist').addEventListener('click', openCreatePlaylistModal);
    document.getElementById('createPlaylistForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('newPlaylistName').value.trim();
      const description = document.getElementById('newPlaylistDesc').value.trim();
      if (!name) return;
      try {
        const res = await apiRequest('/api/library/playlists', {
          method: 'POST',
          body: { name, description },
        });
        await loadUserLibrary();
        document.getElementById('createPlaylistModal').classList.remove('is-open');
        state.section = 'playlist';
        state.activePlaylistId = res.playlist.id;
        updateNavHighlight();
        renderSidebarPlaylists();
        renderViewport();
        showToast('Playlist creada', 'success');
      } catch (err) {
        showToast(err.message || 'No se pudo crear la playlist.', 'error');
      }
    });

    document.getElementById('profileForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('profileNameInput').value.trim();
      const currentPassword = document.getElementById('profileCurrentPw').value;
      const newPassword = document.getElementById('profileNewPw').value;
      try {
        const res = await apiRequest('/api/auth/profile', {
          method: 'PATCH',
          body: { name, currentPassword, newPassword },
        });
        state.user = res.user;
        renderUserControls();
        document.getElementById('profileModal').classList.remove('is-open');
        showToast('Perfil actualizado', 'success');
      } catch (err) {
        showToast(err.message || 'No se pudo actualizar el perfil.', 'error');
      }
    });

    document.getElementById('profileLogoutBtn').addEventListener('click', async () => {
      await apiRequest('/api/auth/logout', { method: 'POST' });
      inMemoryToken = null;
      state.user = null;
      state.favorites = [];
      state.favoriteIds.clear();
      state.playlists = [];
      state.history = [];
      document.getElementById('profileModal').classList.remove('is-open');
      renderUserControls();
      renderSidebarPlaylists();
      renderViewport();
      showToast('Sesión cerrada.');
    });

    document.getElementById('btnPlayPause').addEventListener('click', (e) => {
      e.stopPropagation();
      player.togglePlayPause();
    });
    document.getElementById('btnNext').addEventListener('click', (e) => {
      e.stopPropagation();
      player.next();
    });
    document.getElementById('btnPrev').addEventListener('click', (e) => {
      e.stopPropagation();
      player.prev();
    });
    document.getElementById('btnShuffle').addEventListener('click', () => player.toggleShuffle());
    document.getElementById('btnRepeat').addEventListener('click', () => player.cycleRepeat());
    document.getElementById('btnMute').addEventListener('click', () => player.toggleMute());
    document.getElementById('btnQueue').addEventListener('click', openQueueModal);

    document.getElementById('seekBar').addEventListener('input', (e) => {
      player.seekToPercent(e.target.value);
    });
    document.getElementById('volumeBar').addEventListener('input', (e) => {
      player.setVolume(Number(e.target.value) / 100);
    });

    document.getElementById('playerFavBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (player.currentTrack) toggleFavorite(player.currentTrack);
    });

    document.getElementById('playerArtist').addEventListener('click', (e) => {
      e.stopPropagation();
      if (player.currentTrack?.artistId) openArtistProfile(player.currentTrack.artistId);
    });

    document.getElementById('playerBar').addEventListener('click', () => {
      if (window.innerWidth < 1024 && player.currentTrack) {
        document.getElementById('mobileSheet').classList.add('is-open');
      }
    });
    document.getElementById('closeSheetBtn').addEventListener('click', () => {
      document.getElementById('mobileSheet').classList.remove('is-open');
    });
    document.getElementById('sheetPlayBtn').addEventListener('click', () => player.togglePlayPause());
    document.getElementById('sheetNextBtn').addEventListener('click', () => player.next());
    document.getElementById('sheetPrevBtn').addEventListener('click', () => player.prev());
    document.getElementById('sheetFavBtn').addEventListener('click', () => {
      if (player.currentTrack) toggleFavorite(player.currentTrack);
    });
    document.getElementById('sheetSeekBar').addEventListener('input', (e) => {
      player.seekToPercent(e.target.value);
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-close-modal');
        document.getElementById(id)?.classList.remove('is-open');
      });
    });
  }

  bindStaticEvents();
  renderPlayerUI(player.getState());
  loadInitialData();
})();
