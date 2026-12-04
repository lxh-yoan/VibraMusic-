import { apiRequest, formatTime, safeImageUrl, showToast } from './api.js';

export class VibraPlayer {
  constructor({ onStateChange, onTrackLogged }) {
    this.audio = new Audio();
    this.audio.preload = 'metadata';
    this.audio.volume = 0.85;

    this.queue = [];
    this.currentIndex = -1;
    this.currentTrack = null;
    this.isPlaying = false;
    this.shuffle = false;
    this.repeat = 'none'; // 'none' | 'all' | 'one'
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

    this.audio.addEventListener('timeupdate', () => {
      this.emit();
    });

    this.audio.addEventListener('loadedmetadata', () => {
      this.emit();
    });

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
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artistName,
        album: track.genre || 'VibraMusic',
        artwork: [{ src: safeImageUrl(track.artworkUrl), sizes: '480x480', type: 'image/jpeg' }],
      });
      navigator.mediaSession.setActionHandler('play', () => this.togglePlayPause());
      navigator.mediaSession.setActionHandler('pause', () => this.togglePlayPause());
      navigator.mediaSession.setActionHandler('previoustrack', () => this.prev());
      navigator.mediaSession.setActionHandler('nexttrack', () => this.next());
    } catch {
      // ignore unsupported mediaSession actions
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
      // silent fail for background history logging
    }
  }
}
