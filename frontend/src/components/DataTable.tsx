/**
 * DataTable.tsx — Detailed data table for all tracked games.
 *
 * Columns: Game (with colored dot), Current Players, Peak, Share (% + bar), AppID.
 * On mobile the Share column is hidden and padding is compacted.
 */
import { type Component, For } from 'solid-js';
import type { PlayerCount, Game } from '../lib/api';
import { formatNumber } from '../lib/utils';

interface DataTableProps {
  /** Current live counts for every active game. */
  counts: PlayerCount[];
  /** All active games — used to look up developer names. */
  games: Game[];
  /** ISO timestamp of the most recent fetch for the table header. */
  updatedAt: string;
}

export const DataTable: Component<DataTableProps> = (props) => {
  /* Total player count across all games for share calculation. */
  const total = () => props.counts.reduce((s, c) => s + c.player_count, 0);

  /* Lookup map from game_id to Game for developer info. */
  const gamesById = (): Record<number, Game> => {
    const map: Record<number, Game> = {};
    for (const g of props.games) {
      map[g.id] = g;
    }
    return map;
  };

  /* Format the updated-at timestamp for the header */
  const formattedTime = () => {
    if (!props.updatedAt) return '\u2014';
    try {
      const d = new Date(props.updatedAt);
      return `Updated ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
    } catch {
      return '\u2014';
    }
  };

  return (
    <div class="panel overflow-hidden" style={{ 'margin-bottom': '20px' }}>
      {/* Table header bar */}
      <div
        class="flex items-center justify-between px-5 py-3 border-b"
        style={{
          'border-color': 'var(--border)',
          background: 'rgba(0,229,255,.02)',
        }}
      >
        <span
          class="font-sans text-[10px] font-semibold tracking-[0.2em] uppercase"
          style={{ color: 'var(--dim)' }}
        >
          Steam Concurrent Players
        </span>
        <span
          class="font-mono text-[11px] tracking-[0.04em]"
          style={{ color: 'var(--dim)' }}
        >
          {formattedTime()}
        </span>
      </div>

      {/* Scrollable table */}
      <div class="overflow-x-auto">
        <table class="w-full border-collapse">
          <thead>
            <tr>
              <Th>Game</Th>
              <Th>Current Players</Th>
              <Th>All-Time Low</Th>
              <Th>All-Time Peak</Th>
              <Th class="hidden sm:table-cell">Share</Th>
              <Th>AppID</Th>
            </tr>
          </thead>
          <tbody>
            <For each={props.counts}>
              {(count) => {
                const pct = () => {
                  const t = total();
                  return t > 0 ? Math.round((count.player_count / t) * 100) : 0;
                };
                return (
                  <tr
                    class="border-b transition-colors duration-150 hover:bg-[rgba(0,229,255,.02)]"
                    style={{ 'border-color': 'rgba(28,42,58,.6)' }}
                  >
                    {/* Game cell: dot + name + developer placeholder */}
                    <td class="px-5 py-[15px] text-[13px] align-middle max-sm:px-3 max-sm:py-2.5">
                      <div class="flex items-center gap-3">
                        {/* Colored dot */}
                        <div
                          class="w-2 h-2 rounded-full shrink-0"
                          style={{
                            background: count.color,
                            'box-shadow': `0 0 8px color-mix(in srgb, ${count.color} 60%, transparent)`,
                          }}
                        />
                        <div>
                          <div class="font-sans text-[15px] font-semibold leading-tight" style={{ color: 'var(--text)' }}>
                            {count.name}
                          </div>
                          <div class="text-[11px]" style={{ color: 'var(--dim)', 'margin-top': '2px' }}>
                            {gamesById()[count.game_id]?.developer ?? ''}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Current count */}
                    <td class="px-5 py-[15px] text-[13px] align-middle max-sm:px-3 max-sm:py-2.5">
                      <span
                        class="text-[18px] tracking-tight font-mono"
                        style={{ color: count.color }}
                      >
                        {formatNumber(count.player_count)}
                      </span>
                    </td>

                    {/* All-Time Low */}
                    <td class="px-5 py-[15px] text-[13px] align-middle max-sm:px-3 max-sm:py-2.5">
                      <span style={{ color: 'var(--dim)' }}>
                        {count.trough_count < 2147483647 ? formatNumber(count.trough_count) : '—'}
                      </span>
                    </td>

                    {/* All-Time Peak */}
                    <td class="px-5 py-[15px] text-[13px] align-middle max-sm:px-3 max-sm:py-2.5">
                      <span style={{ color: 'var(--text)' }}>
                        {formatNumber(count.peak_count)}
                      </span>
                    </td>

                    {/* Share — hidden on mobile */}
                    <td class="px-5 py-[15px] text-[13px] align-middle hidden sm:table-cell">
                      <div class="flex items-center gap-2">
                        <span
                          class="text-[13px] min-w-[38px] text-left font-mono"
                          style={{ color: 'var(--text)' }}
                        >
                          {pct()}%
                        </span>
                        <div
                          class="w-[72px] h-1 rounded-sm overflow-hidden"
                          style={{ background: 'rgba(255,255,255,.06)' }}
                        >
                          <div
                            class="h-full rounded-sm transition-[width] duration-700 ease-out"
                            style={{
                              width: `${pct()}%`,
                              background: `linear-gradient(90deg, color-mix(in srgb, ${count.color} 70%, #000), ${count.color})`,
                            }}
                          />
                        </div>
                      </div>
                    </td>

                    {/* AppID */}
                    <td class="px-5 py-[15px] text-[12px] align-middle max-sm:px-3 max-sm:py-2.5">
                      <span
                        class="tracking-[0.05em] font-mono"
                        style={{ color: 'var(--dim)' }}
                      >
                        {count.appid}
                      </span>
                    </td>
                  </tr>
                );
              }}
            </For>
          </tbody>
        </table>
      </div>
    </div>
  );
};

/* ─── Small helper for table header cells ─── */
import type { JSX } from 'solid-js';
const Th: Component<{ children: JSX.Element; class?: string }> = (props) => (
  <th
    class={`px-5 py-2.5 text-left font-sans text-[10px] font-semibold tracking-[0.2em] uppercase border-b max-sm:px-3 max-sm:py-2 ${props.class ?? ''}`}
    style={{ color: 'var(--dim)', 'border-color': 'var(--border)' }}
  >
    {props.children}
  </th>
);
