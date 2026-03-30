/**
 * Dashboard.tsx — Main dashboard view.
 *
 * Orchestrates data fetching and passes game/count data down to all child
 * components. Polls /api/games/current every 60 seconds for live updates.
 */
import {
  type Component,
  createResource,
  createSignal,
  onCleanup,
  For,
  Show,
} from 'solid-js';
import { fetchGames, fetchCurrentCounts } from '../lib/api';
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

/** Polling interval in milliseconds. */
const POLL_INTERVAL = 60_000;

export const Dashboard: Component = () => {
  /* ── Fetch tracked games ─────────────────────────────────── */
  const [games, { refetch: refetchGames }] = createResource<Game[]>(
    () => fetchGames(),
  );

  /* ── Fetch live counts (polled) ──────────────────────────── */
  const [counts, { refetch: refetchCounts }] = createResource<PlayerCount[]>(
    () => fetchCurrentCounts(),
  );

  /* ── Track last-updated timestamp & error state ──────────── */
  const [lastUpdated, setLastUpdated] = createSignal(0);
  const [fetchError, setFetchError] = createSignal(false);
  const [errorMsg, setErrorMsg] = createSignal('');

  /**
   * Wrapper that refetches counts and updates status signals.
   * Called both on manual refresh and by the interval timer.
   */
  const doRefresh = async () => {
    try {
      await refetchCounts();
      setLastUpdated(Math.floor(Date.now() / 1000));
      setFetchError(false);
      setErrorMsg('');
    } catch (e) {
      setFetchError(true);
      setErrorMsg(e instanceof Error ? e.message : String(e));
    }
  };

  /* After initial load, stamp the update time. */
  /* Use createEffect-like approach: when counts resolve for the first time. */
  const initialLoad = () => {
    if (counts.latest && lastUpdated() === 0) {
      setLastUpdated(Math.floor(Date.now() / 1000));
    }
  };

  /* Set up 60-second polling interval. */
  const pollTimer = setInterval(doRefresh, POLL_INTERVAL);
  onCleanup(() => clearInterval(pollTimer));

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

      {/* Game management controls */}
      <div style={{ 'margin-bottom': '14px' }}>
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

      <Footer />
    </>
  );
};
