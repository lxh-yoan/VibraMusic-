import 'dotenv/config';

const AUDIUS_BASE_URL = 'https://api.audius.co/v1';
const AUDIUS_APP_NAME = 'VibraMusic';
const CACHE_TTL_MS = 60_000;

const memoryCache = new Map();

function getAudiusApiKey() {
  return (process.env.AUDIUS_API_KEY || '').trim();
}

function getCached(key) {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    memoryCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCached(key, value, ttlMs = CACHE_TTL_MS) {
  if (memoryCache.size > 250) {
    const firstKey = memoryCache.keys().next().value;
    if (firstKey) memoryCache.delete(firstKey);
  }
  memoryCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function buildAudiusHeaders() {
  const headers = {
    Accept: 'application/json',
  };
  const apiKey = getAudiusApiKey();
  if (apiKey) {
    headers['x-api-key'] = apiKey;
  }
  return headers;
}

async function audiusFetchJson(pathWithQuery) {
  const separator = pathWithQuery.includes('?') ? '&' : '?';
  const url = `${AUDIUS_BASE_URL}${pathWithQuery}${separator}app_name=${encodeURIComponent(
    AUDIUS_APP_NAME
  )}`;

  const res = await fetch(url, {
    headers: buildAudiusHeaders(),
    signal: AbortSignal.timeout(12_000),
  });

  if (!res.ok) {
    throw new Error(`Audius API error (${res.status})`);
  }

  return res.json();
}

function pickArtwork(artwork) {
  if (!artwork || typeof artwork !== 'object') return '';
  const candidate =
    artwork['480x480'] || artwork['1000x1000'] || artwork['150x150'] || '';
  return typeof candidate === 'string' && candidate.startsWith('https://') ? candidate : '';
}

function normalizeTrack(raw) {
  const user = raw?.user || {};
  return {
    id: String(raw?.id || ''),
    title: String(raw?.title || 'Sin título'),
    artistName: String(user.name || 'Artista independiente'),
    artistId: String(user.id || ''),
    artistHandle: String(user.handle || ''),
    artworkUrl: pickArtwork(raw?.artwork),
    duration: Number(raw?.duration || 0),
    genre: String(raw?.genre || 'Música'),
    playCount: Number(raw?.play_count || 0),
    favoriteCount: Number(raw?.favorite_count || 0),
  };
}

function normalizeArtist(raw) {
  return {
    id: String(raw?.id || ''),
    name: String(raw?.name || 'Artista'),
    handle: String(raw?.handle || ''),
    bio: String(raw?.bio || ''),
    avatarUrl: pickArtwork(raw?.profile_picture),
    coverUrl: pickArtwork(raw?.cover_photo),
    followerCount: Number(raw?.follower_count || 0),
    trackCount: Number(raw?.track_count || 0),
    isVerified: Boolean(raw?.is_verified),
  };
}

export async function getTrendingTracks(genre = '', time = 'week', limit = 24) {
  const safeLimit = Math.min(Math.max(Number(limit) || 24, 1), 40);
  const safeGenre = genre && genre !== 'All' && genre !== 'Todo' ? String(genre) : '';
  const safeTime = ['week', 'month', 'year', 'allTime'].includes(time) ? time : 'week';

  const cacheKey = `trending:${safeGenre}:${safeTime}:${safeLimit}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  const params = new URLSearchParams({
    limit: String(safeLimit),
    time: safeTime,
  });
  if (safeGenre) params.set('genre', safeGenre);

  const json = await audiusFetchJson(`/tracks/trending?${params.toString()}`);
  const tracks = (json?.data || []).map(normalizeTrack).filter((t) => Boolean(t.id));
  setCached(cacheKey, tracks);
  return tracks;
}

export async function searchTracks(query, limit = 24) {
  const q = String(query || '').trim();
  if (!q) return [];
  const safeLimit = Math.min(Math.max(Number(limit) || 24, 1), 36);

  const cacheKey = `searchTracks:${q.toLowerCase()}:${safeLimit}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  const params = new URLSearchParams({
    query: q,
    limit: String(safeLimit),
  });
  const json = await audiusFetchJson(`/tracks/search?${params.toString()}`);
  const tracks = (json?.data || []).map(normalizeTrack).filter((t) => Boolean(t.id));
  setCached(cacheKey, tracks);
  return tracks;
}

export async function searchArtists(query, limit = 12) {
  const q = String(query || '').trim();
  if (!q) return [];
  const safeLimit = Math.min(Math.max(Number(limit) || 12, 1), 24);

  const cacheKey = `searchArtists:${q.toLowerCase()}:${safeLimit}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  const params = new URLSearchParams({
    query: q,
    limit: String(safeLimit),
  });
  const json = await audiusFetchJson(`/users/search?${params.toString()}`);
  const artists = (json?.data || []).map(normalizeArtist).filter((a) => Boolean(a.id));
  setCached(cacheKey, artists);
  return artists;
}

export async function getTrackById(trackId) {
  const safeId = String(trackId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;

  const cacheKey = `track:${safeId}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  const json = await audiusFetchJson(`/tracks/${encodeURIComponent(safeId)}`);
  if (!json?.data) return null;
  const track = normalizeTrack(json.data);
  setCached(cacheKey, track);
  return track;
}

export async function getArtistProfile(artistId) {
  const safeId = String(artistId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;

  const cacheKey = `artistProfile:${safeId}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  const [userRes, tracksRes] = await Promise.all([
    audiusFetchJson(`/users/${encodeURIComponent(safeId)}`),
    audiusFetchJson(`/users/${encodeURIComponent(safeId)}/tracks?limit=25`),
  ]);

  if (!userRes?.data) return null;
  const result = {
    artist: normalizeArtist(userRes.data),
    tracks: (tracksRes?.data || []).map(normalizeTrack).filter((t) => Boolean(t.id)),
  };
  setCached(cacheKey, result);
  return result;
}

export async function resolveStreamUrl(trackId) {
  const safeId = String(trackId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) {
    throw new Error('ID de canción inválido');
  }

  const streamEndpoint = `${AUDIUS_BASE_URL}/tracks/${encodeURIComponent(
    safeId
  )}/stream?app_name=${encodeURIComponent(AUDIUS_APP_NAME)}`;

  const res = await fetch(streamEndpoint, {
    headers: buildAudiusHeaders(),
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });

  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get('location');
    if (location && location.startsWith('https://')) {
      return location;
    }
  }

  if (res.ok && res.url && res.url.startsWith('https://')) {
    return res.url;
  }

  throw new Error(`No se pudo resolver la transmisión (${res.status})`);
}
