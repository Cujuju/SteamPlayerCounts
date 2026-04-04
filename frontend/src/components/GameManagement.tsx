/**
 * GameManagement.tsx — Collapsible panel for managing tracked games.
 *
 * Lists active games with a remove (trash) button, and inactive/deleted
 * games with a re-add button. Uses soft-delete and reactivate endpoints.
 */
import {
  type Component,
  createSignal,
  createResource,
  For,
  Show,
} from 'solid-js';
import { fetchGames, removeGame, reactivateGame, reorderGames } from '../lib/api';
import type { Game } from '../lib/api';
import { GameSearch } from './GameSearch';

interface GameManagementProps {
  /** Currently active games (passed from parent to stay in sync). */
  activeGames: Game[];
  /** Called after a game is removed or reactivated so the parent can refetch. */
  onChanged: () => void;
}

export const GameManagement: Component<GameManagementProps> = (props) => {
  const [expanded, setExpanded] = createSignal(false);
  const [busy, setBusy] = createSignal<number | null>(null);

  /* Fetch all games including inactive when the panel is expanded. */
  const [allGames, { refetch }] = createResource(
    () => expanded(),
    (isOpen) => (isOpen ? fetchGames(true) : Promise.resolve([])),
  );

  const inactiveGames = () => (allGames.latest ?? []).filter((g) => g.active === 0);

  /* Move a game up or down in the sort order */
  const handleMove = async (index: number, direction: 'up' | 'down') => {
    const games = [...props.activeGames];
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= games.length) return;
    // Swap positions
    [games[index], games[targetIndex]] = [games[targetIndex], games[index]];
    const newOrder = games.map((g) => g.id);
    try {
      await reorderGames(newOrder);
      props.onChanged();
    } catch (e) {
      console.error('Failed to reorder games:', e);
    }
  };

  /* Remove an active game */
  const handleRemove = async (id: number) => {
    setBusy(id);
    try {
      await removeGame(id);
      props.onChanged();
      refetch();
    } catch (e) {
      console.error('Failed to remove game:', e);
    } finally {
      setBusy(null);
    }
  };

  /* Reactivate an inactive game */
  const handleReactivate = async (id: number) => {
    setBusy(id);
    try {
      await reactivateGame(id);
      props.onChanged();
      refetch();
    } catch (e) {
      console.error('Failed to reactivate game:', e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div class="panel overflow-hidden" style={{ 'margin-bottom': '8px' }}>
      {/* Toggle bar */}
      <button
        class="w-full flex items-center justify-between px-5 py-3 cursor-pointer text-left"
        style={{
          background: 'rgba(0,229,255,.02)',
          border: 'none',
          color: 'var(--dim)',
        }}
        onClick={() => setExpanded(!expanded())}
      >
        <span class="font-sans text-[10px] font-semibold tracking-[0.2em] uppercase">
          Manage Tracked Games
        </span>
        <span class="text-[13px] font-mono">
          {expanded() ? '\u25B2' : '\u25BC'}
        </span>
      </button>

      <Show when={expanded()}>
        <div class="px-5 py-3">
          {/* Active games */}
          <div
            class="text-[10px] font-sans font-semibold tracking-[0.2em] uppercase mb-2"
            style={{ color: 'var(--dim)' }}
          >
            Active ({props.activeGames.length})
          </div>
          <For each={props.activeGames}>
            {(game, i) => (
              <div
                class="flex items-center justify-between py-2 border-b"
                style={{ 'border-color': 'rgba(28,42,58,.5)' }}
              >
                <div class="flex items-center gap-2">
                  <div
                    class="w-2 h-2 rounded-full shrink-0"
                    style={{ background: game.color }}
                  />
                  <span class="font-sans text-[13px] font-semibold" style={{ color: 'var(--text)' }}>
                    {game.name}
                  </span>
                  <span class="text-[11px] font-mono" style={{ color: 'var(--dim)' }}>
                    ({game.appid})
                  </span>
                </div>
                <div class="flex items-center gap-1">
                  {/* Move up */}
                  <button
                    class="text-[11px] cursor-pointer px-1.5 py-0.5 rounded transition-colors duration-150"
                    style={{
                      background: 'none',
                      border: '1px solid var(--border)',
                      color: i() === 0 ? 'var(--border)' : 'var(--dim)',
                      cursor: i() === 0 ? 'default' : 'pointer',
                    }}
                    disabled={i() === 0}
                    onClick={() => handleMove(i(), 'up')}
                    title="Move up"
                  >
                    ▲
                  </button>
                  {/* Move down */}
                  <button
                    class="text-[11px] cursor-pointer px-1.5 py-0.5 rounded transition-colors duration-150"
                    style={{
                      background: 'none',
                      border: '1px solid var(--border)',
                      color: i() === props.activeGames.length - 1 ? 'var(--border)' : 'var(--dim)',
                      cursor: i() === props.activeGames.length - 1 ? 'default' : 'pointer',
                    }}
                    disabled={i() === props.activeGames.length - 1}
                    onClick={() => handleMove(i(), 'down')}
                    title="Move down"
                  >
                    ▼
                  </button>
                  {/* Remove */}
                  <button
                    class="text-[13px] cursor-pointer px-2 py-0.5 rounded transition-colors duration-150"
                    style={{
                      background: 'none',
                      border: '1px solid var(--border)',
                      color: 'var(--red)',
                    }}
                    disabled={busy() === game.id}
                    onClick={() => handleRemove(game.id)}
                    title="Remove game"
                  >
                    {busy() === game.id ? '...' : '\u{1F5D1}'}
                  </button>
                </div>
              </div>
            )}
          </For>

          {/* Add game row */}
          <div
            class="flex items-center py-2.5 border-b"
            style={{ 'border-color': 'rgba(28,42,58,.5)' }}
          >
            <GameSearch
              trackedGames={props.activeGames}
              onGameAdded={() => { props.onChanged(); refetch(); }}
            />
          </div>

          {/* Inactive games */}
          <Show when={inactiveGames().length > 0}>
            <div
              class="text-[10px] font-sans font-semibold tracking-[0.2em] uppercase mb-2 mt-4"
              style={{ color: 'var(--dim)' }}
            >
              Inactive ({inactiveGames().length})
            </div>
            <For each={inactiveGames()}>
              {(game) => (
                <div
                  class="flex items-center justify-between py-2 border-b"
                  style={{ 'border-color': 'rgba(28,42,58,.5)' }}
                >
                  <div class="flex items-center gap-2">
                    <div
                      class="w-2 h-2 rounded-full shrink-0 opacity-40"
                      style={{ background: game.color }}
                    />
                    <span class="font-sans text-[13px] opacity-50" style={{ color: 'var(--text)' }}>
                      {game.name}
                    </span>
                    <span class="text-[11px] font-mono opacity-50" style={{ color: 'var(--dim)' }}>
                      ({game.appid})
                    </span>
                  </div>
                  <button
                    class="text-[11px] font-mono cursor-pointer px-2.5 py-0.5 rounded transition-colors duration-150"
                    style={{
                      background: 'rgba(57,255,20,.06)',
                      border: '1px solid rgba(57,255,20,.25)',
                      color: 'var(--green)',
                    }}
                    disabled={busy() === game.id}
                    onClick={() => handleReactivate(game.id)}
                  >
                    {busy() === game.id ? '...' : 'Re-add'}
                  </button>
                </div>
              )}
            </For>
          </Show>
        </div>
      </Show>
    </div>
  );
};
