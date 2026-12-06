import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { config } from './config.js';
import { hashPassword, type AuthUser } from './auth.js';

const DEFAULT_OWNER_DIGEST =
  '8d6d87d16d6174b3025a19734db4c982:1aae6b33926e5c7ba113f0b5ab10c87593193144d6704b3f326720487bf75f9af060975fd3ad7e6bb73dc49168ab1cda3076fcd542ad28b94cf099f9b822967a';
const DEFAULT_ADMIN2_DIGEST =
  'a3ed67fe1d6529b00ff8aace192e8f59:6d2c2e9028a32d5fa3741b9ca4de00705f9006ed20d3d912e4d0ec569fb55c0de77aa9492542047dd264bd56abde08ccd5ae738ffa61f4f4e52db37b53bec72e';

const pool = config.databaseUrl
  ? new Pool({
      connectionString: config.databaseUrl,
      ssl: config.databaseUrl.includes('localhost')
        ? false
        : { rejectUnauthorized: false },
      max: 5,
    })
  : null;

let initPromise: Promise<void> | null = null;

export function hasDatabase(): boolean {
  return Boolean(pool);
}

export async function dbQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  if (!pool) {
    throw new Error('DATABASE_URL no configurado.');
  }
  return pool.query<T>(text, params);
}

async function runInit(): Promise<void> {
  if (!pool) return;

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'owner')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
      avatar_color TEXT NOT NULL DEFAULT '#10B981',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_login_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS playlists (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      cover_url TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS playlist_tracks (
      id SERIAL PRIMARY KEY,
      playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
      track_id TEXT NOT NULL,
      title TEXT NOT NULL,
      artist_name TEXT NOT NULL,
      artist_id TEXT NOT NULL DEFAULT '',
      artwork_url TEXT NOT NULL DEFAULT '',
      duration INTEGER NOT NULL DEFAULT 0,
      genre TEXT NOT NULL DEFAULT '',
      added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (playlist_id, track_id)
    );

    CREATE TABLE IF NOT EXISTS favorites (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      track_id TEXT NOT NULL,
      title TEXT NOT NULL,
      artist_name TEXT NOT NULL,
      artist_id TEXT NOT NULL DEFAULT '',
      artwork_url TEXT NOT NULL DEFAULT '',
      duration INTEGER NOT NULL DEFAULT 0,
      genre TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, track_id)
    );

    CREATE TABLE IF NOT EXISTS play_history (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      track_id TEXT NOT NULL,
      title TEXT NOT NULL,
      artist_name TEXT NOT NULL,
      artist_id TEXT NOT NULL DEFAULT '',
      artwork_url TEXT NOT NULL DEFAULT '',
      duration INTEGER NOT NULL DEFAULT 0,
      genre TEXT NOT NULL DEFAULT '',
      played_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS featured_tracks (
      id SERIAL PRIMARY KEY,
      track_id TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      artist_name TEXT NOT NULL,
      artist_id TEXT NOT NULL DEFAULT '',
      artwork_url TEXT NOT NULL DEFAULT '',
      duration INTEGER NOT NULL DEFAULT 0,
      genre TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS site_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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

  for (const [k, v] of Object.entries(defaultSettings)) {
    await pool.query(
      `INSERT INTO site_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
      [k, v]
    );
  }

  const ownerPasswordHash = config.ownerPasswordEnv
    ? hashPassword(config.ownerPasswordEnv)
    : DEFAULT_OWNER_DIGEST;

  const existingOwner = await pool.query<{ id: number }>(
    `SELECT id FROM users WHERE LOWER(email) = $1`,
    [config.ownerEmail]
  );

  if (existingOwner.rows.length === 0) {
    await pool.query(
      `INSERT INTO users (email, name, password_hash, role, status, avatar_color) VALUES ($1, $2, $3, 'owner', 'active', '#10B981')`,
      [config.ownerEmail, 'Yoan', ownerPasswordHash]
    );
  } else {
    const ownerId = existingOwner.rows[0].id;
    await pool.query(`UPDATE users SET role = 'owner', status = 'active' WHERE id = $1`, [ownerId]);
    if (config.ownerPasswordEnv) {
      await pool.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [
        ownerPasswordHash,
        ownerId,
      ]);
    }
  }

  const admin2PasswordHash = config.admin2PasswordEnv
    ? hashPassword(config.admin2PasswordEnv)
    : DEFAULT_ADMIN2_DIGEST;

  const existingAdmin2 = await pool.query<{ id: number; role: string }>(
    `SELECT id, role FROM users WHERE LOWER(email) = $1`,
    [config.admin2Email]
  );

  if (existingAdmin2.rows.length === 0) {
    await pool.query(
      `INSERT INTO users (email, name, password_hash, role, status, avatar_color) VALUES ($1, $2, $3, 'admin', 'active', '#38BDF8')`,
      [config.admin2Email, 'Fede', admin2PasswordHash]
    );
  } else {
    const admin2 = existingAdmin2.rows[0];
    if (admin2.role === 'user') {
      await pool.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [admin2.id]);
    }
    if (config.admin2PasswordEnv) {
      await pool.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [
        admin2PasswordHash,
        admin2.id,
      ]);
    }
  }
}

export async function ensureDatabaseReady(): Promise<void> {
  if (!pool) return;
  if (!initPromise) {
    initPromise = runInit().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export async function getUserByIdSafe(id: number): Promise<AuthUser | null> {
  if (!pool) return null;
  const res = await pool.query<AuthUser>(
    `SELECT id, email, name, role, status, avatar_color, created_at, last_login_at FROM users WHERE id = $1`,
    [id]
  );
  return res.rows[0] || null;
}

export async function getAllSettingsMap(): Promise<Record<string, string>> {
  const defaults: Record<string, string> = {
    site_name: 'VibraMusic',
    hero_title: 'Sonido sin fronteras, directo a tus oídos',
    hero_subtitle:
      'Descubre música independiente, crea tus propias playlists y escucha en alta calidad sin interrupciones.',
    maintenance_mode: 'false',
    allow_registrations: 'true',
    default_genre: 'All',
  };
  if (!pool) return defaults;
  const res = await pool.query<{ key: string; value: string }>(
    `SELECT key, value FROM site_settings`
  );
  const map: Record<string, string> = { ...defaults };
  for (const row of res.rows) {
    map[row.key] = row.value;
  }
  return map;
}
