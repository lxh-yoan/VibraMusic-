import Database from 'better-sqlite3';
import { config } from './config.ts';
import { hashPassword, type AuthUser } from './auth.ts';

const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Precomputed salted scrypt digests for initial seeded admin accounts
const DEFAULT_OWNER_DIGEST =
  '8d6d87d16d6174b3025a19734db4c982:1aae6b33926e5c7ba113f0b5ab10c87593193144d6704b3f326720487bf75f9af060975fd3ad7e6bb73dc49168ab1cda3076fcd542ad28b94cf099f9b822967a';
const DEFAULT_ADMIN2_DIGEST =
  'a3ed67fe1d6529b00ff8aace192e8f59:6d2c2e9028a32d5fa3741b9ca4de00705f9006ed20d3d912e4d0ec569fb55c0de77aa9492542047dd264bd56abde08ccd5ae738ffa61f4f4e52db37b53bec72e';

export function initDatabase(): void {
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

  const defaultSettings: Record<string, string> = {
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

  // Ensure Owner account exists and always retains 'owner' role and active status
  const ownerPasswordHash = config.ownerPasswordEnv
    ? hashPassword(config.ownerPasswordEnv)
    : DEFAULT_OWNER_DIGEST;

  const existingOwner = db
    .prepare(`SELECT id, role, status FROM users WHERE LOWER(email) = ?`)
    .get(config.ownerEmail) as { id: number; role: string; status: string } | undefined;

  if (!existingOwner) {
    db.prepare(
      `INSERT INTO users (email, name, password_hash, role, status, avatar_color) VALUES (?, ?, ?, 'owner', 'active', '#10B981')`
    ).run(config.ownerEmail, 'Yoan', ownerPasswordHash);
  } else {
    db.prepare(
      `UPDATE users SET role = 'owner', status = 'active' WHERE id = ?`
    ).run(existingOwner.id);
    if (config.ownerPasswordEnv) {
      db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(
        ownerPasswordHash,
        existingOwner.id
      );
    }
  }

  // Ensure Admin 2 account exists with admin permissions
  const admin2PasswordHash = config.admin2PasswordEnv
    ? hashPassword(config.admin2PasswordEnv)
    : DEFAULT_ADMIN2_DIGEST;

  const existingAdmin2 = db
    .prepare(`SELECT id, role FROM users WHERE LOWER(email) = ?`)
    .get(config.admin2Email) as { id: number; role: string } | undefined;

  if (!existingAdmin2) {
    db.prepare(
      `INSERT INTO users (email, name, password_hash, role, status, avatar_color) VALUES (?, ?, ?, 'admin', 'active', '#38BDF8')`
    ).run(config.admin2Email, 'Fede', admin2PasswordHash);
  } else {
    if (existingAdmin2.role === 'user') {
      db.prepare(`UPDATE users SET role = 'admin' WHERE id = ?`).run(existingAdmin2.id);
    }
    if (config.admin2PasswordEnv) {
      db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(
        admin2PasswordHash,
        existingAdmin2.id
      );
    }
  }
}

export function getUserByIdSafe(id: number): AuthUser | null {
  const row = db
    .prepare(
      `SELECT id, email, name, role, status, avatar_color, created_at, last_login_at FROM users WHERE id = ?`
    )
    .get(id) as AuthUser | undefined;
  return row || null;
}

export function getAllSettingsMap(): Record<string, string> {
  const rows = db.prepare(`SELECT key, value FROM site_settings`).all() as Array<{
    key: string;
    value: string;
  }>;
  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }
  return map;
}

export { db };
