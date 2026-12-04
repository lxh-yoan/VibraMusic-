import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

const runtimeSessionSecret = crypto.randomBytes(32).toString('hex');

export const config = {
  port: Number(process.env.PORT || 3000),
  isProduction: process.env.NODE_ENV === 'production',
  audiusApiKey: process.env.AUDIUS_API_KEY || '',
  audiusBaseUrl: 'https://api.audius.co/v1',
  audiusAppName: 'VibraMusic',
  sessionSecret: process.env.SESSION_SECRET || runtimeSessionSecret,
  sessionCookieName: 'vibramusic_session',
  sessionTtlMs: 1000 * 60 * 60 * 24 * 7, // 7 days
  dbPath: path.resolve(process.cwd(), 'vibramusic.db'),
  ownerEmail: (process.env.OWNER_EMAIL || 'yoan@owner.com').toLowerCase(),
  ownerPasswordEnv: process.env.OWNER_PASSWORD || '',
  admin2Email: (process.env.ADMIN2_EMAIL || 'fedezyljx@gmail.com').toLowerCase(),
  admin2PasswordEnv: process.env.ADMIN2_PASSWORD || '',
};
