import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config();

const fallbackSessionSecret = crypto
  .createHash('sha256')
  .update(
    process.env.SESSION_SECRET ||
      process.env.POSTGRES_URL ||
      process.env.DATABASE_URL ||
      process.env.AUDIUS_API_KEY ||
      'vibramusic-vercel-session-fallback'
  )
  .digest('hex');

export const config = {
  port: Number(process.env.PORT || 3000),
  isProduction: process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL),
  audiusApiKey: process.env.AUDIUS_API_KEY || '',
  audiusBaseUrl: 'https://api.audius.co/v1',
  audiusAppName: 'VibraMusic',
  sessionSecret: process.env.SESSION_SECRET || fallbackSessionSecret,
  sessionCookieName: 'vibramusic_session',
  sessionTtlMs: 1000 * 60 * 60 * 24 * 7,
  databaseUrl:
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    '',
  ownerEmail: (process.env.OWNER_EMAIL || 'yoan@owner.com').toLowerCase(),
  ownerPasswordEnv: process.env.OWNER_PASSWORD || '',
  admin2Email: (process.env.ADMIN2_EMAIL || 'fedezyljx@gmail.com').toLowerCase(),
  admin2PasswordEnv: process.env.ADMIN2_PASSWORD || '',
};
