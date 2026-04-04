/**
 * GameSearch.tsx — Modal for searching and adding games from the Steam store.
 *
 * Opens via a "+ Add Game" button. Uses debounced search (300ms) against
 * /api/search. Each result has an "Add" button that calls POST /api/games.
 * Games already tracked show an "Already tracked" label instead.
 */
import {
  type Component,
  createSignal,
  createResource,
  For,
  Show,
  onCleanup,
} from 'solid-js';
import { searchGames, addGame } from '../lib/api';
import type { Game } from '../lib/api';

interface GameSearchProps {
  /** Currently tracked games — used to show "Already tracked". */
  trackedGames: Game[];
  /** Called after a game is successfully added so the parent can refetch. */
  onGameAdded: () => void;
}

export const GameSearch: Component<GameSearchProps> = (props) => {
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [debouncedQuery, setDebouncedQuery] = createSignal('');
  const [adding, setAdding] = createSignal<number | null>(null); // appid being added

  /* Debounce the search query by 300ms */
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  const updateQuery = (val: string) => {
    setQuery(val);
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => setDebouncedQuery(val.trim()), 300);
  };
  onCleanup(() => clearTimeout(debounceTimer));

  /* Fetch search results whenever the debounced query changes. */
  const [results] = createResource(
    () => (debouncedQuery().length >= 2 ? debouncedQuery() : null),
    (q) => (q ? searchGames(q) : Promise.resolve([])),
  );

  /* Set of already-tracked appids for quick lookup. */
  const trackedAppIds = () => new Set(props.trackedGames.map((g) => g.appid));

  /* Handle adding a game */
  const handleAdd = async (appid: number, name: string) => {
    setAdding(appid);
    try {
      await addGame(appid, name);
      props.onGameAdded();
    } catch (e) {
      console.error('Failed to add game:', e);
    } finally {
      setAdding(null);
    }
  };

  return (
    <>
      {/* Trigger button */}
      <button
        class="rounded text-[13px] font-mono tracking-[0.04em] px-2.5 py-0.5 cursor-pointer transition-colors duration-150 whitespace-nowrap"
        style={{
          background: 'none',
          border: '1px solid var(--border)',
          color: 'var(--dim)',
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.borderColor = 'var(--cyan)';
          e.currentTarget.style.color = 'var(--cyan)';
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.borderColor = 'var(--border)';
          e.currentTarget.style.color = 'var(--dim)';
        }}
        onClick={() => setOpen(true)}
      >
        &#xFF0B; Add Game
      </button>

      {/* Modal overlay */}
      <Show when={open()}>
        <div
          class="fixed inset-0 z-[1001] flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,.85)' }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div
            class="w-full max-w-lg max-h-[80vh] flex flex-col max-sm:max-w-none max-sm:max-h-full max-sm:h-full max-sm:rounded-none"
            style={{
              background: 'var(--panel)',
              border: '1px solid var(--cyan)',
              'border-radius': '4px',
              'box-shadow': '0 8px 32px rgba(0,0,0,.9)',
              'z-index': '1002',
            }}
          >
            {/* Header */}
            <div class="flex items-center justify-between px-5 py-3 border-b" style={{ 'border-color': 'var(--border)' }}>
              <span class="font-sans text-[14px] font-semibold" style={{ color: 'var(--cyan)' }}>
                Add Game
              </span>
              <button
                class="text-[18px] cursor-pointer leading-none"
                style={{ color: 'var(--dim)', background: 'none', border: 'none' }}
                onClick={() => setOpen(false)}
              >
                &#x2715;
              </button>
            </div>

            {/* Search input */}
            <div class="px-5 py-3">
              <input
                type="text"
                placeholder="Search Steam games..."
                class="w-full rounded px-3 py-2 text-[13px] font-mono outline-none"
                style={{
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                  color: 'var(--text)',
                }}
                value={query()}
                onInput={(e) => updateQuery(e.currentTarget.value)}
                autofocus
              />
            </div>

            {/* Results list */}
            <div class="flex-1 overflow-y-auto px-5 pb-4">
              <Show when={results.loading}>
                <div class="text-[12px] py-4 text-center" style={{ color: 'var(--dim)' }}>
                  Searching...
                </div>
              </Show>

              <Show when={results.latest && results.latest.length > 0}>
                <For each={results.latest}>
                  {(result) => {
                    const tracked = () => trackedAppIds().has(result.appid);
                    return (
                      <div
                        class="flex items-center justify-between py-2.5 border-b gap-3"
                        style={{ 'border-color': 'rgba(28,42,58,.5)' }}
                      >
                        <div class="min-w-0">
                          <div class="font-sans text-[14px] font-semibold truncate" style={{ color: 'var(--text)' }}>
                            {result.name}
                          </div>
                          <div class="text-[11px] font-mono" style={{ color: 'var(--dim)' }}>
                            AppID {result.appid} &middot; {result.platforms}
                          </div>
                        </div>
                        <Show
                          when={!tracked()}
                          fallback={
                            <span class="text-[11px] font-mono whitespace-nowrap" style={{ color: 'var(--dim)' }}>
                              Already tracked
                            </span>
                          }
                        >
                          <button
                            class="rounded text-[11px] font-mono px-2.5 py-1 cursor-pointer whitespace-nowrap transition-colors duration-150"
                            style={{
                              background: 'rgba(0,229,255,.08)',
                              border: '1px solid var(--cyan)',
                              color: 'var(--cyan)',
                            }}
                            disabled={adding() === result.appid}
                            onClick={() => handleAdd(result.appid, result.name)}
                          >
                            {adding() === result.appid ? 'Adding...' : 'Add'}
                          </button>
                        </Show>
                      </div>
                    );
                  }}
                </For>
              </Show>

              <Show when={!results.loading && debouncedQuery().length >= 2 && results.latest?.length === 0}>
                <div class="text-[12px] py-4 text-center" style={{ color: 'var(--dim)' }}>
                  No results found
                </div>
              </Show>
            </div>
          </div>
        </div>
      </Show>
    </>
  );
};
