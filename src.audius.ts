import { config } from './config.ts';

export interface NormalizedTrack {
  id: string;
  title: string;
  artistName: string;
  artistId: string;
  artistHandle: string;
  artworkUrl: string;
  duration: number;
  genre: string;
  playCount: number;
  favoriteCount: number;
}

export interface NormalizedArtist {
  id: string;
  name: string;
  handle: string;
  bio: string;
  avatarUrl: string;
  coverUrl: string;
  followerCount: number;
  trackCount: number;
  isVerified: boolean;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const memoryCache = new Map<string, CacheEntry<unknown>>();
const CACHE_TTL_MS = 60_000;

function getCached<T>(key: string): T | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    memoryCache.delete(key);
    return null;
  }
  return entry.value as T;
}

function setCached<T>(key: string, value: T, ttlMs = CACHE_TTL_MS): void {
  if (memoryCache.size > 200) {
    const firstKey = memoryCache.keys().next().value;
    if (firstKey) memoryCache.delete(firstKey);
  }
  memoryCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function buildAudiusHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (config.audiusApiKey) {
    headers['x-api-key'] = config.audiusApiKey;
  }
  return headers;
}

async function audiusFetchJson<T>(pathWithQuery: string): Promise<T> {
  const separator = pathWithQuery.includes('?') ? '&' : '?';
  const url = `${config.audiusBaseUrl}${pathWithQuery}${separator}app_name=${encodeURIComponent(
    config.audiusAppName
  )}`;
  const res = await fetch(url, {
    headers: buildAudiusHeaders(),
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`Audius API error (${res.status})`);
  }
  return (await res.json()) as T;
}

function pickArtwork(artwork: Record<string, unknown> | null | undefined): string {
  if (!artwork || typeof artwork !== 'object') return '';
  const candidate =
    (artwork['480x480'] as string) ||
    (artwork['1000x1000'] as string) ||
    (artwork['150x150'] as string) ||
    '';
  return typeof candidate === 'string' && candidate.startsWith('https://') ? candidate : '';
}

function normalizeTrack(raw: Record<string, any>): NormalizedTrack {
  const user = (raw.user as Record<string, any>) || {};
  return {
    id: String(raw.id || ''),
    title: String(raw.title || 'Sin título'),
    artistName: String(user.name || 'Artista independiente'),
    artistId: String(user.id || ''),
    artistHandle: String(user.handle || ''),
    artworkUrl: pickArtwork(raw.artwork),
    duration: Number(raw.duration || 0),
    genre: String(raw.genre || 'Música'),
    playCount: Number(raw.play_count || 0),
    favoriteCount: Number(raw.favorite_count || 0),
  };
}

function normalizeArtist(raw: Record<string, any>): NormalizedArtist {
  return {
    id: String(raw.id || ''),
    name: String(raw.name || 'Artista'),
    handle: String(raw.handle || ''),
    bio: String(raw.bio || ''),
    avatarUrl: pickArtwork(raw.profile_picture),
    coverUrl: pickArtwork(raw.cover_photo),
    followerCount: Number(raw.follower_count || 0),
    trackCount: Number(raw.track_count || 0),
    isVerified: Boolean(raw.is_verified),
  };
}

export async function getTrendingTracks(
  genre = '',
  time = 'week',
  limit = 24
): Promise<NormalizedTrack[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 40);
  const safeGenre = genre && genre !== 'All' && genre !== 'Todo' ? genre : '';
  const safeTime = ['week', 'month', 'year', 'allTime'].includes(time) ? time : 'week';
  const cacheKey = `trending:${safeGenre}:${safeTime}:${safeLimit}`;
  const cached = getCached<NormalizedTrack[]>(cacheKey);
  if (cached) return cached;

  const params = new URLSearchParams({
    limit: String(safeLimit),
    time: safeTime,
  });
  if (safeGenre) params.set('genre', safeGenre);

  const json = await audiusFetchJson<{ data?: Array<Record<string, any>> }>(
    `/tracks/trending?${params.toString()}`
  );
  const tracks = (json.data || []).map(normalizeTrack).filter((t) => Boolean(t.id));
  setCached(cacheKey, tracks);
  return tracks;
}

export async function searchTracks(query: string, limit = 24): Promise<NormalizedTrack[]> {
  const q = query.trim();
  if (!q) return [];
  const safeLimit = Math.min(Math.max(limit, 1), 36);
  const cacheKey = `searchTracks:${q.toLowerCase()}:${safeLimit}`;
  const cached = getCached<NormalizedTrack[]>(cacheKey);
  if (cached) return cached;

  const params = new URLSearchParams({
    query: q,
    limit: String(safeLimit),
  });
  const json = await audiusFetchJson<{ data?: Array<Record<string, any>> }>(
    `/tracks/search?${params.toString()}`
  );
  const tracks = (json.data || []).map(normalizeTrack).filter((t) => Boolean(t.id));
  setCached(cacheKey, tracks);
  return tracks;
}

export async function searchArtists(query: string, limit = 12): Promise<NormalizedArtist[]> {
  const q = query.trim();
  if (!q) return [];
  const safeLimit = Math.min(Math.max(limit, 1), 24);
  const cacheKey = `searchArtists:${q.toLowerCase()}:${safeLimit}`;
  const cached = getCached<NormalizedArtist[]>(cacheKey);
  if (cached) return cached;

  const params = new URLSearchParams({
    query: q,
    limit: String(safeLimit),
  });
  const json = await audiusFetchJson<{ data?: Array<Record<string, any>> }>(
    `/users/search?${params.toString()}`
  );
  const artists = (json.data || []).map(normalizeArtist).filter((a) => Boolean(a.id));
  setCached(cacheKey, artists);
  return artists;
}

export async function getTrackById(trackId: string): Promise<NormalizedTrack | null> {
  const safeId = trackId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;
  const cacheKey = `track:${safeId}`;
  const cached = getCached<NormalizedTrack>(cacheKey);
  if (cached) return cached;

  const json = await audiusFetchJson<{ data?: Record<string, any> }>(
    `/tracks/${encodeURIComponent(safeId)}`
  );
  if (!json.data) return null;
  const track = normalizeTrack(json.data);
  setCached(cacheKey, track);
  return track;
}

export async function getArtistProfile(
  artistId: string
): Promise<{ artist: NormalizedArtist; tracks: NormalizedTrack[] } | null> {
  const safeId = artistId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;
  const cacheKey = `artistProfile:${safeId}`;
  const cached = getCached<{ artist: NormalizedArtist; tracks: NormalizedTrack[] }>(cacheKey);
  if (cached) return cached;

  const [userRes, tracksRes] = await Promise.all([
    audiusFetchJson<{ data?: Record<string, any> }>(`/users/${encodeURIComponent(safeId)}`),
    audiusFetchJson<{ data?: Array<Record<string, any>> }>(
      `/users/${encodeURIComponent(safeId)}/tracks?limit=25`
    ),
  ]);
  if (!userRes.data) return null;
  const result = {
    artist: normalizeArtist(userRes.data),
    tracks: (tracksRes.data || []).map(normalizeTrack).filter((t) => Boolean(t.id)),
  };
  setCached(cacheKey, result);
  return result;
}

export async function resolveStreamUrl(trackId: string): Promise<string> {
  const safeId = trackId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) {
    throw new Error('ID de canción inválido');
  }
  const streamEndpoint = `${config.audiusBaseUrl}/tracks/${encodeURIComponent(
    safeId
  )}/stream?app_name=${encodeURIComponent(config.audiusAppName)}`;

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
