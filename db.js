import path from 'node:path';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';

const DB_PATH = process.env.VERCEL
  ? '/tmp/vibramusic.db'
  : path.resolve(process.cwd(), 'vibramusic.db');
const db = new Database(DB_PATH);
if (!process.env.VERCEL) {
  db.pragma('journal_mode = WAL');
}
db.pragma('foreign_keys = ON');

export const ADMIN1_EMAIL = (process.env.ADMIN1_EMAIL || 'jhoan@owner.com').trim().toLowerCase();
export const ADMIN2_EMAIL = (process.env.ADMIN2_EMAIL || 'fabian@admin.com').trim().toLowerCase();

export function hashPassword(password) {
  return bcrypt.hashSync(String(password), 10);
}

export function verifyPassword(password, storedHash) {
  if (!password || !storedHash || typeof storedHash !== 'string') return false;
  if (!storedHash.startsWith('$2')) return false;
  try {
    return bcrypt.compareSync(String(password), storedHash);
  } catch {
    return false;
  }
}

function syncEnvAdminAccount({ email, name, passwordEnv, role, avatarColor }) {
  const existing = db
    .prepare(`SELECT id, role, status FROM users WHERE LOWER(email) = ?`)
    .get(email);

  if (passwordEnv && passwordEnv.trim().length > 0) {
    const passwordHash = hashPassword(passwordEnv.trim());
    if (!existing) {
      db.prepare(
        `INSERT INTO users (email, name, password_hash, role, status, avatar_color) VALUES (?, ?, ?, ?, 'active', ?)`
      ).run(email, name, passwordHash, role, avatarColor);
    } else {
      db.prepare(
        `UPDATE users SET password_hash = ?, role = ?, status = 'active' WHERE id = ?`
      ).run(passwordHash, role, existing.id);
    }
    return;
  }

  if (existing) {
    const nextRole = role === 'owner' ? 'owner' : existing.role === 'user' ? 'admin' : existing.role;
    db.prepare(`UPDATE users SET role = ?, status = 'active' WHERE id = ?`).run(
      nextRole,
      existing.id
    );
  }
}

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'owner')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
      avatar_color TEXT NOT NULL DEFAULT '#10B981',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_login_at TEXT
    );

    CREATE TABLE IF NOT EXISTS playlists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      cover_url TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS playlist_tracks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      playlist_id INTEGER NOT NULL,
      track_id TEXT NOT NULL,
      title TEXT NOT NULL,
      artist_name TEXT NOT NULL,
      artist_id TEXT NOT NULL DEFAULT '',
      artwork_url TEXT NOT NULL DEFAULT '',
      duration INTEGER NOT NULL DEFAULT 0,
      genre TEXT NOT NULL DEFAULT '',
      added_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (playlist_id, track_id),
      FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS favorites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      track_id TEXT NOT NULL,
      title TEXT NOT NULL,
      artist_name TEXT NOT NULL,
      artist_id TEXT NOT NULL DEFAULT '',
      artwork_url TEXT NOT NULL DEFAULT '',
      duration INTEGER NOT NULL DEFAULT 0,
      genre TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, track_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS play_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      track_id TEXT NOT NULL,
      title TEXT NOT NULL,
      artist_name TEXT NOT NULL,
      artist_id TEXT NOT NULL DEFAULT '',
      artwork_url TEXT NOT NULL DEFAULT '',
      duration INTEGER NOT NULL DEFAULT 0,
      genre TEXT NOT NULL DEFAULT '',
      played_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS featured_tracks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      track_id TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      artist_name TEXT NOT NULL,
      artist_id TEXT NOT NULL DEFAULT '',
      artwork_url TEXT NOT NULL DEFAULT '',
      duration INTEGER NOT NULL DEFAULT 0,
      genre TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      added_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (added_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS site_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const defaultSettings = {
    site_name: 'VibraMusic',
    hero_title: 'Sonido sin fronteras, directo a tus oídos',
    hero_subtitle:
      'Descubre música independiente, crea tus propias playlists y escucha en alta calidad sin interrupciones.',
    maintenance_mode: 'false',
    allow_registrations: 'true',
    default_genre: 'All',
  };

  const insertSetting = db.prepare(
    `INSERT OR IGNORE INTO site_settings (key, value) VALUES (?, ?)`
  );
  for (const [k, v] of Object.entries(defaultSettings)) {
    insertSetting.run(k, v);
  }

  syncEnvAdminAccount({
    email: ADMIN1_EMAIL,
    name: 'Jhoan',
    passwordEnv: process.env.ADMIN1_PASSWORD || '',
    role: 'owner',
    avatarColor: '#10B981',
  });

  syncEnvAdminAccount({
    email: ADMIN2_EMAIL,
    name: 'Fabian',
    passwordEnv: process.env.ADMIN2_PASSWORD || '',
    role: 'admin',
    avatarColor: '#38BDF8',
  });
}

export function getAdminBootstrapStatus() {
  const hasEnvAdminPasswords = Boolean(
    (process.env.ADMIN1_PASSWORD || '').trim() || (process.env.ADMIN2_PASSWORD || '').trim()
  );
  if (hasEnvAdminPasswords) {
    return { needsSetup: false, admin1Email: ADMIN1_EMAIL, admin2Email: ADMIN2_EMAIL };
  }

  const ownerRow = db
    .prepare(
      `SELECT id FROM users WHERE LOWER(email) = ? AND password_hash LIKE '$2%'`
    )
    .get(ADMIN1_EMAIL);

  return {
    needsSetup: !ownerRow,
    admin1Email: ADMIN1_EMAIL,
    admin2Email: ADMIN2_EMAIL,
  };
}

export function claimAdminBootstrap({ admin1Password, admin2Password }) {
  const tx = db.transaction(() => {
    const status = getAdminBootstrapStatus();
    if (!status.needsSetup) {
      throw new Error('Las cuentas de administrador ya fueron configuradas.');
    }

    const p1Hash = hashPassword(admin1Password);
    const existing1 = db
      .prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
      .get(ADMIN1_EMAIL);
    let ownerId;

    if (!existing1) {
      const info1 = db
        .prepare(
          `INSERT INTO users (email, name, password_hash, role, status, avatar_color, last_login_at) VALUES (?, 'Jhoan', ?, 'owner', 'active', '#10B981', datetime('now'))`
        )
        .run(ADMIN1_EMAIL, p1Hash);
      ownerId = Number(info1.lastInsertRowid);
    } else {
      db.prepare(
        `UPDATE users SET password_hash = ?, role = 'owner', status = 'active', last_login_at = datetime('now') WHERE id = ?`
      ).run(p1Hash, existing1.id);
      ownerId = existing1.id;
    }

    if (admin2Password && admin2Password.length >= 6) {
      const p2Hash = hashPassword(admin2Password);
      const existing2 = db
        .prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
        .get(ADMIN2_EMAIL);
      if (!existing2) {
        db.prepare(
          `INSERT INTO users (email, name, password_hash, role, status, avatar_color) VALUES (?, 'Fabian', ?, 'admin', 'active', '#38BDF8')`
        ).run(ADMIN2_EMAIL, p2Hash);
      } else {
        db.prepare(
          `UPDATE users SET password_hash = ?, role = 'admin', status = 'active' WHERE id = ?`
        ).run(p2Hash, existing2.id);
      }
    }

    return getUserByIdSafe(ownerId);
  });

  return tx();
}

export function getUserByIdSafe(id) {
  const row = db
    .prepare(
      `SELECT id, email, name, role, status, avatar_color, created_at, last_login_at FROM users WHERE id = ?`
    )
    .get(id);
  return row || null;
}

export function getAllSettingsMap() {
  const rows = db.prepare(`SELECT key, value FROM site_settings`).all();
  const map = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }
  return map;
}

export { db };
