/**
 * Dashboard.tsx — Main dashboard view.
 *
 * Orchestrates data fetching and passes game/count data down to all child
 * components. Syncs refresh timing to the backend poller's schedule
 * (which follows Steam's Expires header), showing a live countdown.
 */
import {
  type Component,
  createResource,
  createSignal,
  createEffect,
  onCleanup,
  For,
  Show,
} from 'solid-js';
import { fetchGames, fetchCurrentCounts, fetchServerStatus } from '../lib/api';
import type { Game, PlayerCount } from '../lib/api';

import { Header } from './Header';
import { StatusBar } from './StatusBar';
import { GameCard } from './GameCard';
import { DataTable } from './DataTable';
import { PlayerChart } from './PlayerChart';
import { GameSearch } from './GameSearch';
import { GameManagement } from './GameManagement';
import { ServerControls } from './ServerControls';
import { Footer } from './Footer';

/** Fallback polling interval if server status is unavailable (ms). */
const FALLBACK_POLL_MS = 60_000;

/** How often to check server status for next_poll_time (ms). */
const STATUS_CHECK_MS = 10_000;

export const Dashboard: Component = () => {
  /* ── Fetch tracked games ─────────────────────────────────── */
  const [games, { refetch: refetchGames }] = createResource<Game[]>(
    () => fetchGames(),
  );

  /* ── Fetch live counts ─────────────────────────────────────── */
  const [counts, { refetch: refetchCounts }] = createResource<PlayerCount[]>(
    () => fetchCurrentCounts(),
  );

  /* ── Track last-updated timestamp, next poll time, & error state ─ */
  const [lastUpdated, setLastUpdated] = createSignal(0);
  const [nextPollTime, setNextPollTime] = createSignal(0);
  const [fetchError, setFetchError] = createSignal(false);
  const [errorMsg, setErrorMsg] = createSignal('');

  /**
   * Fetch the backend server status to get the next_poll_time.
   * This tells us when the backend will next poll Steam, so we
   * can show a countdown and refresh data right after it does.
   */
  const pollServerStatus = async () => {
    try {
      const status = await fetchServerStatus();
      if (status.next_poll_time > 0) {
        setNextPollTime(status.next_poll_time);
      }
    } catch {
      // Non-critical — we just won't have countdown info
    }
  };

  /**
   * Refresh counts from the backend and update status signals.
   * Also fetches server status to keep the countdown synced.
   */
  const doRefresh = async () => {
    try {
      await refetchCounts();
      setLastUpdated(Math.floor(Date.now() / 1000));
      setFetchError(false);
      setErrorMsg('');
      // Also refresh server status to get updated next_poll_time
      await pollServerStatus();
    } catch (e) {
      setFetchError(true);
      setErrorMsg(e instanceof Error ? e.message : String(e));
    }
  };

  /* After initial load, stamp the update time and fetch server status. */
  const initialLoad = () => {
    if (counts.latest && lastUpdated() === 0) {
      setLastUpdated(Math.floor(Date.now() / 1000));
      pollServerStatus();
    }
  };

  /**
   * Smart polling: check server status periodically. When the backend's
   * next_poll_time has passed, refresh our data (the backend just polled
   * Steam, so fresh data is available). This keeps the frontend synced
   * to the backend's Expires-header-driven schedule.
   */
  let lastSeenPollTime = 0;

  const statusTimer = setInterval(async () => {
    try {
      const status = await fetchServerStatus();
      const npt = status.next_poll_time || 0;

      if (npt > 0) {
        setNextPollTime(npt);

        // If the next_poll_time changed (backend just completed a poll cycle),
        // refresh our data to pick up the new counts.
        if (lastSeenPollTime > 0 && npt !== lastSeenPollTime) {
          await refetchCounts();
          setLastUpdated(Math.floor(Date.now() / 1000));
          setFetchError(false);
          setErrorMsg('');
        }
        lastSeenPollTime = npt;
      }
    } catch {
      // Non-critical
    }
  }, STATUS_CHECK_MS);

  onCleanup(() => clearInterval(statusTimer));

  /* ── Derived data ─────────────────────────────────────────── */

  /** The current counts list, using `.latest` for stale-while-revalidate. */
  const liveCounts = (): PlayerCount[] => {
    initialLoad();
    return counts.latest ?? [];
  };

  /** Active games list. */
  const activeGames = (): Game[] => games.latest ?? [];

  /** Total player count across all games. */
  const totalPlayers = () => liveCounts().reduce((s, c) => s + c.player_count, 0);

  /** Max player count (for bar normalization). */
  const maxPlayers = () => Math.max(...liveCounts().map((c) => c.player_count), 1);

  /** Counts sorted by player count descending. */
  const sortedCounts = () =>
    [...liveCounts()].sort((a, b) => b.player_count - a.player_count);

  /** Lookup map from game_id to Game, for getting developer info. */
  const gamesById = (): Record<number, Game> => {
    const map: Record<number, Game> = {};
    for (const g of activeGames()) {
      map[g.id] = g;
    }
    return map;
  };

  /* ── Callbacks for child components ──────────────────────── */

  const handleGameListChanged = () => {
    refetchGames();
    doRefresh();
  };

  return (
    <>
      <Header />
      <StatusBar
        lastUpdated={lastUpdated()}
        nextPollTime={nextPollTime()}
        error={fetchError()}
        errorMessage={errorMsg()}
        onRefresh={doRefresh}
      />

      {/* Game cards grid — 3 columns on desktop, 1 on mobile */}
      <div
        class="grid grid-cols-3 max-sm:grid-cols-1"
        style={{ gap: '14px', 'margin-bottom': '24px' }}
      >
        <For each={sortedCounts()}>
          {(count, i) => (
            <GameCard
              rank={i() + 1}
              name={count.name}
              color={count.color}
              playerCount={count.player_count}
              developer={gamesById()[count.game_id]?.developer ?? ''}
              appid={count.appid}
              share={totalPlayers() > 0 ? count.player_count / totalPlayers() : 0}
              barFraction={count.player_count / maxPlayers()}
            />
          )}
        </For>
      </div>

      {/* Player history chart */}
      <Show when={activeGames().length > 0}>
        <PlayerChart games={activeGames()} />
      </Show>

      {/* Data table */}
      <Show when={liveCounts().length > 0}>
        <DataTable
          counts={sortedCounts()}
          games={activeGames()}
          updatedAt={new Date().toISOString()}
        />
      </Show>

      <Footer />

      {/* Admin controls — below footer to keep main dashboard clean */}
      <div style={{ 'margin-top': '20px', opacity: 0.7 }}>
        <div
          class="panel flex items-center px-5 py-2"
          style={{ 'margin-bottom': '8px' }}
        >
          <GameSearch
            trackedGames={activeGames()}
            onGameAdded={handleGameListChanged}
          />
        </div>

        <GameManagement
          activeGames={activeGames()}
          onChanged={handleGameListChanged}
        />

        <ServerControls />
      </div>
    </>
  );
};
