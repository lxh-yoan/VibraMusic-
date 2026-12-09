import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  ADMIN1_EMAIL,
  claimAdminBootstrap,
  db,
  getAdminBootstrapStatus,
  getAllSettingsMap,
  getUserByIdSafe,
  hashPassword,
  initDatabase,
  verifyPassword,
} from './db.js';
import {
  getArtistProfile,
  getTrackById,
  getTrendingTracks,
  resolveStreamUrl,
  searchArtists,
  searchTracks,
} from './audius.js';

const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const JWT_SECRET =
  (process.env.JWT_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');
const SESSION_COOKIE_NAME = 'vibramusic_jwt';
const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 days

const AVATAR_COLORS = ['#10B981', '#38BDF8', '#F59E0B', '#EC4899', '#8B5CF6', '#14B8A6'];

initDatabase();

const app = express();
app.set('trust proxy', 1);

// ---------------------------------------------------------------------------
// JWT & Security Helpers
// ---------------------------------------------------------------------------

function signJwtToken(user) {
  return jwt.sign(
    {
      userId: user.id,
      email: user.email,
      role: user.role,
    },
    JWT_SECRET,
    { expiresIn: SESSION_TTL_SEC }
  );
}

function verifyJwtToken(token) {
  if (!token || typeof token !== 'string') return null;
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (!decoded || typeof decoded.userId !== 'number') return null;
    return decoded;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function isSecureRequest(req) {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim() === 'https') {
    return true;
  }
  return Boolean(req.secure || IS_PRODUCTION);
}

function setSessionCookie(req, res, token) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    `Max-Age=${SESSION_TTL_SEC}`,
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'HttpOnly', 'Path=/', 'Max-Age=0'];
  if (isSecureRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function extractToken(req) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME] || null;
}

function verifyCsrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    next();
    return;
  }
  if (req.headers['x-requested-with'] === 'VibraMusic') {
    next();
    return;
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    next();
    return;
  }
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (origin && host) {
    try {
      const originUrl = new URL(origin);
      if (originUrl.host === host) {
        next();
        return;
      }
    } catch {
      // invalid origin
    }
  }
  res.status(403).json({ error: 'Solicitud bloqueada por validación de origen.' });
}

function requireAuth(req, res, next) {
  if (!req.user) {
    res.status(401).json({ error: 'Debes iniciar sesión para realizar esta acción.' });
    return;
  }
  if (req.user.status === 'suspended') {
    res.status(403).json({ error: 'Tu cuenta ha sido suspendida por un administrador.' });
    return;
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) {
    res.status(401).json({ error: 'Autenticación de administrador requerida.' });
    return;
  }
  if (req.user.status === 'suspended') {
    res.status(403).json({ error: 'Tu cuenta está suspendida.' });
    return;
  }
  if (req.user.role !== 'admin' && req.user.role !== 'owner') {
    res.status(403).json({ error: 'Acceso denegado. Se requieren permisos de administrador.' });
    return;
  }
  next();
}

function sanitizeUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (trimmed.startsWith('https://')) {
    return trimmed.slice(0, 1000);
  }
  return '';
}

function sanitizeTrackPayload(body) {
  const trackId = String(body?.trackId || body?.id || '')
    .trim()
    .slice(0, 100);
  const title = String(body?.title || '')
    .trim()
    .slice(0, 200);
  const artistName = String(body?.artistName || body?.artist_name || 'Artista')
    .trim()
    .slice(0, 150);
  const artistId = String(body?.artistId || body?.artist_id || '')
    .trim()
    .slice(0, 100);
  const artworkUrl = sanitizeUrl(body?.artworkUrl || body?.artwork_url);
  const duration = Math.max(0, Math.min(86400, Number(body?.duration || 0) || 0));
  const genre = String(body?.genre || 'Música')
    .trim()
    .slice(0, 80);
  return { trackId, title, artistName, artistId, artworkUrl, duration, genre };
}

// ---------------------------------------------------------------------------
// API Router
// ---------------------------------------------------------------------------

const api = express.Router();
api.use(express.json({ limit: '512kb' }));
api.use(verifyCsrf);

api.use((req, _res, next) => {
  const token = extractToken(req);
  if (!token) {
    req.user = null;
    next();
    return;
  }
  const payload = verifyJwtToken(token);
  if (!payload) {
    req.user = null;
    next();
    return;
  }
  const user = getUserByIdSafe(payload.userId);
  if (!user || user.status === 'suspended') {
    req.user = null;
    next();
    return;
  }
  req.user = user;
  next();
});

// Public Config & Featured Tracks
api.get('/config', (_req, res) => {
  const settings = getAllSettingsMap();
  res.json({
    site_name: settings.site_name || 'VibraMusic',
    hero_title: settings.hero_title || 'Sonido sin fronteras, directo a tus oídos',
    hero_subtitle: settings.hero_subtitle || '',
    maintenance_mode: settings.maintenance_mode === 'true',
    allow_registrations: settings.allow_registrations !== 'false',
    default_genre: settings.default_genre || 'All',
  });
});

api.get('/featured', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT track_id AS id, title, artist_name AS artistName, artist_id AS artistId, artwork_url AS artworkUrl, duration, genre, note, sort_order AS sortOrder FROM featured_tracks ORDER BY sort_order ASC, id DESC`
    )
    .all();
  res.json({ tracks: rows });
});

// Auth Endpoints
api.get('/auth/me', (req, res) => {
  res.json({ user: req.user || null });
});

api.post('/auth/register', (req, res) => {
  const settings = getAllSettingsMap();
  if (settings.allow_registrations === 'false') {
    res
      .status(403)
      .json({ error: 'El registro de nuevos usuarios está deshabilitado temporalmente.' });
    return;
  }

  const email = String(req.body?.email || '')
    .trim()
    .toLowerCase();
  const name = String(req.body?.name || '').trim();
  const password = String(req.body?.password || '');

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Ingresa un correo electrónico válido.' });
    return;
  }
  if (!name || name.length < 2 || name.length > 60) {
    res.status(400).json({ error: 'El nombre debe tener entre 2 y 60 caracteres.' });
    return;
  }
  if (password.length < 6 || password.length > 128) {
    res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres.' });
    return;
  }

  const existing = db.prepare(`SELECT id FROM users WHERE LOWER(email) = ?`).get(email);
  if (existing) {
    res.status(409).json({ error: 'Ya existe una cuenta registrada con este correo.' });
    return;
  }

  const passwordHash = hashPassword(password);
  const avatarColor = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
  const info = db
    .prepare(
      `INSERT INTO users (email, name, password_hash, role, status, avatar_color, last_login_at) VALUES (?, ?, ?, 'user', 'active', ?, datetime('now'))`
    )
    .run(email, name, passwordHash, avatarColor);

  const user = getUserByIdSafe(Number(info.lastInsertRowid));
  if (!user) {
    res.status(500).json({ error: 'Error al crear la cuenta.' });
    return;
  }

  const token = signJwtToken(user);
  setSessionCookie(req, res, token);
  res.status(201).json({ user, token });
});

api.post('/auth/login', (req, res) => {
  const email = String(req.body?.email || '')
    .trim()
    .toLowerCase();
  const password = String(req.body?.password || '');

  if (!email || !password) {
    res.status(400).json({ error: 'Ingresa tu correo y contraseña.' });
    return;
  }

  const row = db
    .prepare(`SELECT id, email, name, password_hash, role, status FROM users WHERE LOWER(email) = ?`)
    .get(email);

  if (!row || !verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: 'Correo o contraseña incorrectos.' });
    return;
  }

  if (row.status === 'suspended') {
    res.status(403).json({ error: 'Tu cuenta está suspendida. Contacta al administrador.' });
    return;
  }

  db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(row.id);
  const user = getUserByIdSafe(row.id);
  if (!user) {
    res.status(500).json({ error: 'Error al iniciar sesión.' });
    return;
  }

  const token = signJwtToken(user);
  setSessionCookie(req, res, token);
  res.json({ user, token });
});

api.post('/auth/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

api.patch('/auth/profile', requireAuth, (req, res) => {
  const user = req.user;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  const currentPassword =
    typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';

  if (name) {
    if (name.length < 2 || name.length > 60) {
      res.status(400).json({ error: 'El nombre debe tener entre 2 y 60 caracteres.' });
      return;
    }
    db.prepare(`UPDATE users SET name = ? WHERE id = ?`).run(name, user.id);
  }

  if (newPassword) {
    if (newPassword.length < 6 || newPassword.length > 128) {
      res.status(400).json({ error: 'La nueva contraseña debe tener al menos 6 caracteres.' });
      return;
    }
    const row = db.prepare(`SELECT password_hash FROM users WHERE id = ?`).get(user.id);
    if (!row || !verifyPassword(currentPassword, row.password_hash)) {
      res.status(401).json({ error: 'La contraseña actual no es correcta.' });
      return;
    }
    db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(
      hashPassword(newPassword),
      user.id
    );
  }

  res.json({ user: getUserByIdSafe(user.id) });
});

// Audius Official Music Proxy (API token stays strictly on server)
api.get('/music/trending', async (req, res) => {
  try {
    const genre = String(req.query.genre || '');
    const time = String(req.query.time || 'week');
    const limit = Number(req.query.limit || 24);
    const tracks = await getTrendingTracks(genre, time, limit);
    res.json({ tracks });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'No se pudo conectar con Audius.',
    });
  }
});

api.get('/music/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const type = String(req.query.type || 'all');
    if (!q) {
      res.json({ tracks: [], artists: [] });
      return;
    }
    const [tracks, artists] = await Promise.all([
      type === 'artists' ? Promise.resolve([]) : searchTracks(q, 24),
      type === 'tracks' ? Promise.resolve([]) : searchArtists(q, 10),
    ]);
    res.json({ tracks, artists });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Error en la búsqueda de Audius.',
    });
  }
});

api.get('/music/artists/:id', async (req, res) => {
  try {
    const profile = await getArtistProfile(String(req.params.id || ''));
    if (!profile) {
      res.status(404).json({ error: 'Artista no encontrado.' });
      return;
    }
    res.json(profile);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'No se pudo cargar el artista.',
    });
  }
});

api.get('/music/tracks/:id', async (req, res) => {
  try {
    const track = await getTrackById(String(req.params.id || ''));
    if (!track) {
      res.status(404).json({ error: 'Canción no encontrada.' });
      return;
    }
    res.json({ track });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'No se pudo cargar la canción.',
    });
  }
});

api.get('/music/stream/:id', async (req, res) => {
  try {
    const streamUrl = await resolveStreamUrl(String(req.params.id || ''));
    res.redirect(302, streamUrl);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'No se pudo iniciar la reproducción.',
    });
  }
});

// User Library: Favorites, Playlists, History
api.get('/library/favorites', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT track_id AS id, title, artist_name AS artistName, artist_id AS artistId, artwork_url AS artworkUrl, duration, genre, created_at AS createdAt FROM favorites WHERE user_id = ? ORDER BY id DESC`
    )
    .all(req.user.id);
  res.json({ favorites: rows });
});

api.post('/library/favorites', requireAuth, (req, res) => {
  const track = sanitizeTrackPayload(req.body);
  if (!track.trackId || !track.title) {
    res.status(400).json({ error: 'Datos de canción inválidos.' });
    return;
  }

  db.prepare(
    `INSERT OR REPLACE INTO favorites (user_id, track_id, title, artist_name, artist_id, artwork_url, duration, genre) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    req.user.id,
    track.trackId,
    track.title,
    track.artistName,
    track.artistId,
    track.artworkUrl,
    track.duration,
    track.genre
  );

  res.status(201).json({ ok: true, track });
});

api.delete('/library/favorites/:trackId', requireAuth, (req, res) => {
  const trackId = String(req.params.trackId || '').trim();
  db.prepare(`DELETE FROM favorites WHERE user_id = ? AND track_id = ?`).run(
    req.user.id,
    trackId
  );
  res.json({ ok: true });
});

api.get('/library/playlists', requireAuth, (req, res) => {
  const playlists = db
    .prepare(
      `SELECT id, name, description, cover_url AS coverUrl, created_at AS createdAt, updated_at AS updatedAt FROM playlists WHERE user_id = ? ORDER BY id DESC`
    )
    .all(req.user.id);

  const getTracks = db.prepare(
    `SELECT track_id AS id, title, artist_name AS artistName, artist_id AS artistId, artwork_url AS artworkUrl, duration, genre, added_at AS addedAt FROM playlist_tracks WHERE playlist_id = ? ORDER BY id ASC`
  );

  const enriched = playlists.map((pl) => {
    const tracks = getTracks.all(pl.id);
    return {
      ...pl,
      coverUrl: pl.coverUrl || tracks[0]?.artworkUrl || '',
      tracks,
    };
  });

  res.json({ playlists: enriched });
});

api.post('/library/playlists', requireAuth, (req, res) => {
  const name = String(req.body?.name || '').trim();
  const description = String(req.body?.description || '')
    .trim()
    .slice(0, 240);
  if (!name || name.length > 80) {
    res
      .status(400)
      .json({ error: 'El nombre de la playlist debe tener entre 1 y 80 caracteres.' });
    return;
  }

  const info = db
    .prepare(`INSERT INTO playlists (user_id, name, description) VALUES (?, ?, ?)`)
    .run(req.user.id, name, description);

  const created = db
    .prepare(
      `SELECT id, name, description, cover_url AS coverUrl, created_at AS createdAt, updated_at AS updatedAt FROM playlists WHERE id = ?`
    )
    .get(Number(info.lastInsertRowid));

  res.status(201).json({ playlist: { ...created, tracks: [] } });
});

api.patch('/library/playlists/:id', requireAuth, (req, res) => {
  const playlistId = Number(req.params.id);
  const owned = db
    .prepare(`SELECT id FROM playlists WHERE id = ? AND user_id = ?`)
    .get(playlistId, req.user.id);
  if (!owned) {
    res.status(404).json({ error: 'Playlist no encontrada.' });
    return;
  }

  const name = String(req.body?.name || '').trim();
  const description =
    typeof req.body?.description === 'string'
      ? req.body.description.trim().slice(0, 240)
      : undefined;
  if (!name || name.length > 80) {
    res.status(400).json({ error: 'Nombre de playlist inválido.' });
    return;
  }

  if (description !== undefined) {
    db.prepare(
      `UPDATE playlists SET name = ?, description = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(name, description, playlistId);
  } else {
    db.prepare(`UPDATE playlists SET name = ?, updated_at = datetime('now') WHERE id = ?`).run(
      name,
      playlistId
    );
  }
  res.json({ ok: true });
});

api.delete('/library/playlists/:id', requireAuth, (req, res) => {
  const playlistId = Number(req.params.id);
  const result = db
    .prepare(`DELETE FROM playlists WHERE id = ? AND user_id = ?`)
    .run(playlistId, req.user.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Playlist no encontrada.' });
    return;
  }
  res.json({ ok: true });
});

api.post('/library/playlists/:id/tracks', requireAuth, (req, res) => {
  const playlistId = Number(req.params.id);
  const owned = db
    .prepare(`SELECT id FROM playlists WHERE id = ? AND user_id = ?`)
    .get(playlistId, req.user.id);
  if (!owned) {
    res.status(404).json({ error: 'Playlist no encontrada.' });
    return;
  }

  const track = sanitizeTrackPayload(req.body);
  if (!track.trackId || !track.title) {
    res.status(400).json({ error: 'Canción inválida.' });
    return;
  }

  db.prepare(
    `INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, title, artist_name, artist_id, artwork_url, duration, genre) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    playlistId,
    track.trackId,
    track.title,
    track.artistName,
    track.artistId,
    track.artworkUrl,
    track.duration,
    track.genre
  );
  db.prepare(`UPDATE playlists SET updated_at = datetime('now') WHERE id = ?`).run(playlistId);

  res.status(201).json({ ok: true });
});

api.delete('/library/playlists/:id/tracks/:trackId', requireAuth, (req, res) => {
  const playlistId = Number(req.params.id);
  const trackId = String(req.params.trackId || '').trim();
  const owned = db
    .prepare(`SELECT id FROM playlists WHERE id = ? AND user_id = ?`)
    .get(playlistId, req.user.id);
  if (!owned) {
    res.status(404).json({ error: 'Playlist no encontrada.' });
    return;
  }
  db.prepare(`DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?`).run(
    playlistId,
    trackId
  );
  res.json({ ok: true });
});

api.get('/library/history', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT id, track_id AS trackId, title, artist_name AS artistName, artist_id AS artistId, artwork_url AS artworkUrl, duration, genre, played_at AS playedAt FROM play_history WHERE user_id = ? ORDER BY id DESC LIMIT 60`
    )
    .all(req.user.id);

  const history = rows.map((r) => ({
    historyId: r.id,
    id: r.trackId,
    title: r.title,
    artistName: r.artistName,
    artistId: r.artistId,
    artworkUrl: r.artworkUrl,
    duration: r.duration,
    genre: r.genre,
    playedAt: r.playedAt,
  }));
  res.json({ history });
});

api.post('/library/history', (req, res) => {
  const track = sanitizeTrackPayload(req.body);
  if (!track.trackId || !track.title) {
    res.status(400).json({ error: 'Canción inválida.' });
    return;
  }
  const userId = req.user ? req.user.id : null;
  db.prepare(
    `INSERT INTO play_history (user_id, track_id, title, artist_name, artist_id, artwork_url, duration, genre) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    userId,
    track.trackId,
    track.title,
    track.artistName,
    track.artistId,
    track.artworkUrl,
    track.duration,
    track.genre
  );
  res.status(201).json({ ok: true });
});

api.delete('/library/history', requireAuth, (req, res) => {
  db.prepare(`DELETE FROM play_history WHERE user_id = ?`).run(req.user.id);
  res.json({ ok: true });
});

// Admin Bootstrap (First-run claim when env secrets are not yet configured)
api.get('/admin/bootstrap-status', (_req, res) => {
  res.json(getAdminBootstrapStatus());
});

api.post('/admin/bootstrap', (req, res) => {
  const status = getAdminBootstrapStatus();
  if (!status.needsSetup) {
    res.status(403).json({ error: 'Las cuentas de administrador ya están configuradas.' });
    return;
  }

  const admin1Password = String(req.body?.admin1Password || '');
  const admin2Password = String(req.body?.admin2Password || '');

  if (admin1Password.length < 6 || admin1Password.length > 128) {
    res
      .status(400)
      .json({ error: 'La contraseña del Administrador 1 debe tener al menos 6 caracteres.' });
    return;
  }
  if (admin2Password && (admin2Password.length < 6 || admin2Password.length > 128)) {
    res
      .status(400)
      .json({ error: 'La contraseña del Administrador 2 debe tener al menos 6 caracteres.' });
    return;
  }

  try {
    const owner = claimAdminBootstrap({ admin1Password, admin2Password });
    const token = signJwtToken(owner);
    setSessionCookie(req, res, token);
    res.status(201).json({ user: owner, token });
  } catch (err) {
    res.status(403).json({ error: err instanceof Error ? err.message : 'No autorizado.' });
  }
});

// Admin Panel Protected Endpoints
api.get('/admin/stats', requireAdmin, (_req, res) => {
  const totalUsers = db.prepare(`SELECT COUNT(*) AS c FROM users`).get().c;
  const activeUsers = db
    .prepare(`SELECT COUNT(*) AS c FROM users WHERE status = 'active'`)
    .get().c;
  const suspendedUsers = db
    .prepare(`SELECT COUNT(*) AS c FROM users WHERE status = 'suspended'`)
    .get().c;
  const totalAdmins = db
    .prepare(`SELECT COUNT(*) AS c FROM users WHERE role IN ('admin', 'owner')`)
    .get().c;
  const totalPlaylists = db.prepare(`SELECT COUNT(*) AS c FROM playlists`).get().c;
  const totalFavorites = db.prepare(`SELECT COUNT(*) AS c FROM favorites`).get().c;
  const totalPlays = db.prepare(`SELECT COUNT(*) AS c FROM play_history`).get().c;
  const featuredCount = db.prepare(`SELECT COUNT(*) AS c FROM featured_tracks`).get().c;

  const topTracks = db
    .prepare(
      `SELECT track_id AS id, title, artist_name AS artistName, artwork_url AS artworkUrl, COUNT(*) AS plays FROM play_history GROUP BY track_id ORDER BY plays DESC LIMIT 8`
    )
    .all();

  const recentUsers = db
    .prepare(
      `SELECT id, email, name, role, status, created_at AS createdAt FROM users ORDER BY id DESC LIMIT 6`
    )
    .all();

  res.json({
    stats: {
      totalUsers,
      activeUsers,
      suspendedUsers,
      totalAdmins,
      totalPlaylists,
      totalFavorites,
      totalPlays,
      featuredCount,
    },
    topTracks,
    recentUsers,
  });
});

api.get('/admin/users', requireAdmin, (_req, res) => {
  const users = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.role, u.status, u.avatar_color AS avatarColor, u.created_at AS createdAt, u.last_login_at AS lastLoginAt,
       (SELECT COUNT(*) FROM playlists p WHERE p.user_id = u.id) AS playlistCount,
       (SELECT COUNT(*) FROM favorites f WHERE f.user_id = u.id) AS favoriteCount
       FROM users u ORDER BY CASE u.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.id ASC`
    )
    .all();
  res.json({ users });
});

api.patch('/admin/users/:id', requireAdmin, (req, res) => {
  const targetId = Number(req.params.id);
  const target = db
    .prepare(`SELECT id, email, name, role, status FROM users WHERE id = ?`)
    .get(targetId);

  if (!target) {
    res.status(404).json({ error: 'Usuario no encontrado.' });
    return;
  }

  const nextRole = typeof req.body?.role === 'string' ? req.body.role : target.role;
  const nextStatus = typeof req.body?.status === 'string' ? req.body.status : target.status;
  const nextName =
    typeof req.body?.name === 'string' && req.body.name.trim()
      ? req.body.name.trim().slice(0, 60)
      : target.name;

  if (target.role === 'owner' || target.email.toLowerCase() === ADMIN1_EMAIL) {
    if (nextRole !== 'owner' || nextStatus !== 'active') {
      res.status(403).json({
        error: 'El usuario Owner es permanente y no se le pueden quitar permisos ni suspender.',
      });
      return;
    }
  }

  if (!['user', 'admin', 'owner'].includes(nextRole)) {
    res.status(400).json({ error: 'Rol inválido.' });
    return;
  }
  if (nextRole === 'owner' && target.role !== 'owner') {
    res.status(403).json({ error: 'No se puede asignar el rol de Owner a otra cuenta.' });
    return;
  }
  if (!['active', 'suspended'].includes(nextStatus)) {
    res.status(400).json({ error: 'Estado inválido.' });
    return;
  }

  if (nextRole !== target.role && req.user.role !== 'owner') {
    res.status(403).json({ error: 'Solo el Owner puede cambiar roles de administrador.' });
    return;
  }

  if (target.id === req.user.id && nextStatus === 'suspended') {
    res.status(400).json({ error: 'No puedes suspender tu propia cuenta.' });
    return;
  }

  db.prepare(`UPDATE users SET name = ?, role = ?, status = ? WHERE id = ?`).run(
    nextName,
    nextRole,
    nextStatus,
    targetId
  );

  res.json({ user: getUserByIdSafe(targetId) });
});

api.delete('/admin/users/:id', requireAdmin, (req, res) => {
  const targetId = Number(req.params.id);
  const target = db.prepare(`SELECT id, email, role FROM users WHERE id = ?`).get(targetId);

  if (!target) {
    res.status(404).json({ error: 'Usuario no encontrado.' });
    return;
  }
  if (target.role === 'owner' || target.email.toLowerCase() === ADMIN1_EMAIL) {
    res.status(403).json({ error: 'No está permitido eliminar al Owner.' });
    return;
  }
  if (target.id === req.user.id) {
    res.status(400).json({ error: 'No puedes eliminar tu propia cuenta.' });
    return;
  }
  if (target.role === 'admin' && req.user.role !== 'owner') {
    res.status(403).json({ error: 'Solo el Owner puede eliminar a otros administradores.' });
    return;
  }

  db.prepare(`DELETE FROM users WHERE id = ?`).run(targetId);
  res.json({ ok: true });
});

api.get('/admin/featured', requireAdmin, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT id, track_id AS trackId, title, artist_name AS artistName, artist_id AS artistId, artwork_url AS artworkUrl, duration, genre, note, sort_order AS sortOrder, created_at AS createdAt FROM featured_tracks ORDER BY sort_order ASC, id DESC`
    )
    .all();
  res.json({ featured: rows });
});

api.post('/admin/featured', requireAdmin, async (req, res) => {
  try {
    let track = sanitizeTrackPayload(req.body);
    const note = String(req.body?.note || '')
      .trim()
      .slice(0, 140);

    if (track.trackId && !track.title) {
      const audiusTrack = await getTrackById(track.trackId);
      if (!audiusTrack) {
        res.status(404).json({ error: 'No se encontró la canción en Audius.' });
        return;
      }
      track = {
        trackId: audiusTrack.id,
        title: audiusTrack.title,
        artistName: audiusTrack.artistName,
        artistId: audiusTrack.artistId,
        artworkUrl: audiusTrack.artworkUrl,
        duration: audiusTrack.duration,
        genre: audiusTrack.genre,
      };
    }

    if (!track.trackId || !track.title) {
      res.status(400).json({ error: 'Debes indicar una canción válida para destacar.' });
      return;
    }

    db.prepare(
      `INSERT OR REPLACE INTO featured_tracks (track_id, title, artist_name, artist_id, artwork_url, duration, genre, note, added_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      track.trackId,
      track.title,
      track.artistName,
      track.artistId,
      track.artworkUrl,
      track.duration,
      track.genre,
      note,
      req.user.id
    );

    res.status(201).json({ ok: true, track });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Error al destacar canción.',
    });
  }
});

api.delete('/admin/featured/:trackId', requireAdmin, (req, res) => {
  const trackId = String(req.params.trackId || '').trim();
  db.prepare(`DELETE FROM featured_tracks WHERE track_id = ?`).run(trackId);
  res.json({ ok: true });
});

api.get('/admin/settings', requireAdmin, (_req, res) => {
  res.json({ settings: getAllSettingsMap() });
});

api.put('/admin/settings', requireAdmin, (req, res) => {
  const allowedKeys = [
    'site_name',
    'hero_title',
    'hero_subtitle',
    'maintenance_mode',
    'allow_registrations',
    'default_genre',
  ];
  const upsert = db.prepare(
    `INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  );

  for (const key of allowedKeys) {
    if (req.body && key in req.body) {
      const val = String(req.body[key] ?? '')
        .trim()
        .slice(0, 300);
      upsert.run(key, val);
    }
  }

  res.json({ settings: getAllSettingsMap() });
});

app.use('/api', api);

// ---------------------------------------------------------------------------
// Strict Allowlist Serving for Flat Public Frontend Files Only
// (Never serves server.js, db.js, audius.js, .env, or vibramusic.db)
// ---------------------------------------------------------------------------

const ROOT_DIR = process.cwd();
const PUBLIC_FILES = new Map([
  ['/', 'dash.html'],
  ['/dash', 'dash.html'],
  ['/dash.html', 'dash.html'],
  ['/login', 'login.html'],
  ['/login.html', 'login.html'],
  ['/admin', 'admin.html'],
  ['/admin.html', 'admin.html'],
  ['/style.css', 'style.css'],
  ['/app.js', 'app.js'],
  ['/auth.js', 'auth.js'],
  ['/admin.js', 'admin.js'],
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
};

for (const [routePath, filename] of PUBLIC_FILES.entries()) {
  app.get(routePath, (_req, res) => {
    const filePath = path.resolve(ROOT_DIR, filename);
    if (!filePath.startsWith(ROOT_DIR + path.sep) || !fs.existsSync(filePath)) {
      res.status(404).send('Archivo no encontrado.');
      return;
    }
    const ext = path.extname(filename);
    res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
    res.sendFile(filePath);
  });
}

app.use((_req, res) => {
  res.status(404).send('Ruta no encontrada.');
});

if (!process.env.VERCEL) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`VibraMusic servidor activo en http://0.0.0.0:${PORT}`);
  });
}

export default app;
