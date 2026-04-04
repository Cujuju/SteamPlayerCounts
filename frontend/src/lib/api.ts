/**
 * api.ts — Typed API client for the SteamPlayerCounts backend.
 *
 * All endpoints are relative (proxied via Vite in dev).
 * Every function throws an `ApiError` on non-2xx responses.
 */

// ─── Response Types ────────────────────────────────────────────────

/** A tracked game as returned by GET /api/games */
export interface Game {
  id: number;
  appid: number;
  name: string;
  developer: string;
  color: string;
  peak_count: number;
  trough_count: number;
  active: number;       // 1 = active, 0 = soft-deleted
  created_at: string;
}

/** A live player count snapshot from GET /api/games/current */
export interface PlayerCount {
  game_id: number;
  appid: number;
  name: string;
  color: string;
  peak_count: number;
  trough_count: number;
  player_count: number;
  timestamp: string;
}

/** A single history data-point {t: epoch, v: count} */
export interface HistoryPoint {
  t: number;
  v: number;
}

/** GET /api/history response shape */
export interface HistoryResponse {
  data: Record<string, HistoryPoint[]>;   // keyed by game_id
  downsampled: boolean;
}

/** Steam store search result from GET /api/search */
export interface SearchResult {
  appid: number;
  name: string;
  price: string;
  platforms: string;
}

/** GET /api/server/status response */
export interface ServerStatus {
  polling: boolean;
  poller_alive: boolean;
  uptime_s: number;
  games_count: number;
  db_size_bytes: number;
  consecutive_failures: number;
  current_poll_interval: number;
  next_poll_time: number;
  token: string;
}

// ─── Error Class ───────────────────────────────────────────────────

export class ApiError extends Error {
  status: number;
  statusText: string;
  body: string;

  constructor(status: number, statusText: string, body: string) {
    super(`API ${status} ${statusText}: ${body}`);
    this.name = 'ApiError';
    this.status = status;
    this.statusText = statusText;
    this.body = body;
  }
}

// ─── Internal Helper ───────────────────────────────────────────────

/** Perform a fetch and throw ApiError on non-2xx. */
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new ApiError(res.status, res.statusText, body);
  }
  return res.json() as Promise<T>;
}

// ─── Public API Functions ──────────────────────────────────────────

/** Fetch all tracked games. Pass `true` to include soft-deleted games. */
export function fetchGames(includeInactive = false): Promise<Game[]> {
  const qs = includeInactive ? '?include_inactive=true' : '';
  return request<Game[]>(`/api/games${qs}`);
}

/** Fetch the latest live player counts for all active games. */
export function fetchCurrentCounts(): Promise<PlayerCount[]> {
  return request<PlayerCount[]>('/api/games/current');
}

/** Fetch historical player-count time series.
 *  @param gameIds  Array of game IDs
 *  @param start    Optional epoch start (seconds)
 *  @param end      Optional epoch end (seconds)
 */
export function fetchHistory(
  gameIds: number[],
  start?: number,
  end?: number,
): Promise<HistoryResponse> {
  const params = new URLSearchParams();
  params.set('game_ids', gameIds.join(','));
  if (start !== undefined) params.set('start', String(start));
  if (end !== undefined) params.set('end', String(end));
  return request<HistoryResponse>(`/api/history?${params.toString()}`);
}

/** Search the Steam store for games matching `query`. */
export function searchGames(query: string): Promise<SearchResult[]> {
  return request<SearchResult[]>(
    `/api/search?q=${encodeURIComponent(query)}`,
  );
}

/** Add a game to the tracked list. */
export function addGame(appid: number, name: string): Promise<Game> {
  return request<Game>('/api/games', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appid, name }),
  });
}

/** Reorder tracked games. Each ID's position becomes its sort_order. */
export function reorderGames(gameIds: number[]): Promise<Game[]> {
  return request<Game[]>('/api/games/reorder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ game_ids: gameIds }),
  });
}

/** Soft-delete (deactivate) a tracked game. */
export function removeGame(id: number): Promise<Game> {
  return request<Game>(`/api/games/${id}`, { method: 'DELETE' });
}

/** Re-activate a previously deleted game. */
export function reactivateGame(id: number): Promise<Game> {
  return request<Game>(`/api/games/${id}/reactivate`, { method: 'POST' });
}

/** Fetch backend server status. */
export function fetchServerStatus(): Promise<ServerStatus> {
  return request<ServerStatus>('/api/server/status');
}

/** Stop the polling loop (requires auth token). */
export function stopPolling(token: string): Promise<ServerStatus> {
  return request<ServerStatus>('/api/server/stop-polling', {
    method: 'POST',
    headers: { 'X-Server-Token': token },
  });
}

/** Start the polling loop (requires auth token). */
export function startPolling(token: string): Promise<ServerStatus> {
  return request<ServerStatus>('/api/server/start-polling', {
    method: 'POST',
    headers: { 'X-Server-Token': token },
  });
}

/** Restart the backend server process (requires auth token). */
export function restartServer(
  token: string,
): Promise<{ status: string }> {
  return request<{ status: string }>('/api/server/restart', {
    method: 'POST',
    headers: { 'X-Server-Token': token },
  });
}

/** Shut down the backend server (requires auth token). */
export function shutdownServer(
  token: string,
): Promise<{ status: string }> {
  return request<{ status: string }>('/api/server/shutdown', {
    method: 'POST',
    headers: { 'X-Server-Token': token },
  });
}
