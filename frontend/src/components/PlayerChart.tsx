/**
 * PlayerChart.tsx — TradingView Lightweight Charts integration.
 *
 * Uses @dschz/solid-lightweight-charts to render one line series per game.
 * Fetches history from /api/history and supports time-range preset buttons.
 */
import {
  type Component,
  createSignal,
  createResource,
  createEffect,
  createMemo,
  onCleanup,
  For,
  Show,
} from 'solid-js';
import { TimeChart } from '@dschz/solid-lightweight-charts';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import { fetchHistory } from '../lib/api';
import type { Game, HistoryPoint } from '../lib/api';
import { getTimeRangeStart, type TimePreset } from '../lib/utils';

// Chart theme colors — must be hex strings (Lightweight Charts doesn't support CSS vars).
// Keep in sync with index.css theme tokens.
const CHART_BG = '#0d1117';     // --panel
const CHART_TEXT = '#c9d4e0';   // --text
const CHART_GRID = '#1c2a3a';   // --border

/** Tooltip entry for a single series at the crosshair position. */
interface TooltipEntry {
  name: string;
  color: string;
  value: number;
  high: number;
  low: number;
}

interface PlayerChartProps {
  games: Game[];
}

/** Debounce delay for adjacent-data prefetch (ms). */
const PREFETCH_DEBOUNCE_MS = 300;

const PRESETS: TimePreset[] = ['1h', '6h', '24h', '7d', '30d', 'all'];

export const PlayerChart: Component<PlayerChartProps> = (props) => {
  const [preset, setPreset] = createSignal<TimePreset>('24h');
  const [tooltipEntries, setTooltipEntries] = createSignal<TooltipEntry[]>([]);
  const [crosshairActive, setCrosshairActive] = createSignal(false);
  // Track visible time range for computing viewport H/L
  const [visibleRange, setVisibleRange] = createSignal<{ from: number; to: number } | null>(null);
  let chartApi: IChartApi | undefined;

  // Map game ID → series API so we can read values from crosshair events
  const seriesMap = new Map<number, ISeriesApi<SeriesType>>();

  // --- Data management: merged history across preset + prefetched chunks ---
  // Keyed by game ID string → sorted array of {t, v} points.
  const [mergedData, setMergedData] = createSignal<Record<string, HistoryPoint[]>>({});
  // Track the epoch range we've already loaded so we don't re-fetch.
  const [loadedRange, setLoadedRange] = createSignal<{ start: number; end: number } | null>(null);
  // Tracks whether a prefetch is in-flight to avoid duplicate requests.
  let prefetching = false;
  // Debounce timer for prefetch triggers.
  let prefetchTimer: ReturnType<typeof setTimeout> | undefined;

  /** Merge new history points into existing data, deduplicating by timestamp. */
  function mergeHistory(
    existing: Record<string, HistoryPoint[]>,
    incoming: Record<string, HistoryPoint[]>,
  ): Record<string, HistoryPoint[]> {
    const result: Record<string, HistoryPoint[]> = { ...existing };
    for (const [gid, points] of Object.entries(incoming)) {
      const prev = result[gid] ?? [];
      // Merge and deduplicate by timestamp, then sort
      const byTime = new Map<number, HistoryPoint>();
      for (const p of prev) byTime.set(p.t, p);
      for (const p of points) byTime.set(p.t, p);
      result[gid] = Array.from(byTime.values()).sort((a, b) => a.t - b.t);
    }
    return result;
  }

  // Primary data fetch — triggered by preset or game list changes
  const historySource = () => {
    const ids = props.games.map((g) => g.id);
    if (ids.length === 0) return null;
    return { ids, start: getTimeRangeStart(preset()) };
  };

  const [history] = createResource(historySource, async (src) => {
    if (!src) return null;
    return fetchHistory(src.ids, src.start);
  });

  // When primary fetch completes, reset merged data and loaded range
  createEffect(() => {
    const h = history.latest;
    if (!h) return;
    const now = Math.floor(Date.now() / 1000);
    const start = getTimeRangeStart(preset());
    setMergedData(h.data);
    setLoadedRange({ start, end: now });
  });

  const hasData = () => {
    const d = mergedData();
    return Object.values(d).some((points) => points.length > 0);
  };

  const seriesData = (gameId: number) => {
    const d = mergedData();
    const points = d[String(gameId)] ?? [];
    return points.map((p) => ({
      time: p.t as import('lightweight-charts').UTCTimestamp,
      value: p.v,
    }));
  };

  /** Viewport H/L entries — shown when crosshair is not active. */
  const viewportHLEntries = createMemo((): Omit<TooltipEntry, 'value'>[] => {
    const range = visibleRange();
    const data = mergedData();
    if (!range) return [];
    return props.games.map((game) => {
      const points = data[String(game.id)] ?? [];
      let high = 0;
      let low = Infinity;
      // Filter to visible range
      for (const p of points) {
        if (p.t >= range.from && p.t <= range.to) {
          if (p.v > high) high = p.v;
          if (p.v < low) low = p.v;
        }
      }
      if (low === Infinity) low = 0;
      return { name: game.name, color: game.color, high, low };
    });
  });

  /** Prefetch data adjacent to the current loaded range when user scrolls near an edge. */
  function schedulePrefetch(visibleStart: number, visibleEnd: number) {
    if (prefetchTimer) clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(() => triggerPrefetch(visibleStart, visibleEnd), PREFETCH_DEBOUNCE_MS);
  }

  async function triggerPrefetch(visibleStart: number, visibleEnd: number) {
    const range = loadedRange();
    if (!range || prefetching) return;
    // 'all' preset means everything is already loaded
    if (preset() === 'all') return;

    const ids = props.games.map((g) => g.id);
    if (ids.length === 0) return;

    const visibleSpan = visibleEnd - visibleStart;
    // Threshold: trigger when the visible edge is within 20% of loaded boundary
    const threshold = visibleSpan * 0.2;

    let fetchStart: number | undefined;
    let fetchEnd: number | undefined;

    // User scrolled left — need older data
    if (visibleStart < range.start + threshold) {
      fetchStart = range.start - visibleSpan;
      fetchEnd = range.start;
    }
    // User scrolled right — need newer data
    if (visibleEnd > range.end - threshold) {
      fetchStart = range.end;
      fetchEnd = Math.floor(Date.now() / 1000);
    }

    if (fetchStart === undefined || fetchEnd === undefined) return;
    if (fetchStart >= fetchEnd) return;

    prefetching = true;
    try {
      const resp = await fetchHistory(ids, fetchStart, fetchEnd);
      setMergedData((prev) => mergeHistory(prev, resp.data));
      setLoadedRange((prev) => prev ? {
        start: Math.min(prev.start, fetchStart!),
        end: Math.max(prev.end, fetchEnd!),
      } : null);
    } catch (err) {
      console.warn('[chart] prefetch failed:', err);
    } finally {
      prefetching = false;
    }
  }

  // Cleanup debounce timer on unmount
  onCleanup(() => { if (prefetchTimer) clearTimeout(prefetchTimer); });

  createEffect(() => {
    const h = history.latest;
    if (!h || !chartApi) return;
    requestAnimationFrame(() => {
      chartApi?.timeScale().fitContent();
    });
  });

  return (
    <Show when={hasData()}>
      <div class="panel overflow-hidden" style={{ 'margin-bottom': '20px' }}>
        <div
          class="flex items-center justify-between px-5 py-3 border-b flex-wrap gap-2"
          style={{ 'border-color': 'var(--border)' }}
        >
          <span
            class="font-sans text-[10px] font-semibold tracking-[0.2em] uppercase"
            style={{ color: 'var(--dim)' }}
          >
            Player History
          </span>
          <div class="flex gap-1">
            <For each={PRESETS}>
              {(p) => (
                <button
                  class="rounded text-[11px] font-mono tracking-wide px-2.5 py-0.5 cursor-pointer transition-colors duration-150"
                  style={{
                    background: preset() === p ? 'rgba(0,229,255,.12)' : 'none',
                    border: `1px solid ${preset() === p ? 'var(--cyan)' : 'var(--border)'}`,
                    color: preset() === p ? 'var(--cyan)' : 'var(--dim)',
                  }}
                  onClick={() => setPreset(p)}
                >
                  {p.toUpperCase()}
                </button>
              )}
            </For>
          </div>
        </div>

        {/* Chart — uses autoSize, container sets dimensions via CSS */}
        <div class="chart-container" style={{ position: 'relative' }}>
          <Show
            when={props.games.length > 0}
            fallback={
              <div
                class="flex items-center justify-center h-full text-[13px]"
                style={{ color: 'var(--dim)' }}
              >
                No games tracked
              </div>
            }
          >
            <TimeChart
              autoSize={true}
              onCreateChart={(chart) => {
                chartApi = chart;
                requestAnimationFrame(() => chart.timeScale().fitContent());

                // Prefetch adjacent data when the user scrolls near loaded boundaries
                chart.timeScale().subscribeVisibleTimeRangeChange((range) => {
                  if (!range) return;
                  const from = typeof range.from === 'number' ? range.from : 0;
                  const to = typeof range.to === 'number' ? range.to : 0;
                  if (from > 0 && to > 0) {
                    setVisibleRange({ from, to });
                    schedulePrefetch(from, to);
                  }
                });

                // Crosshair tooltip: read each series value at the hovered timestamp
                chart.subscribeCrosshairMove((param) => {
                  if (!param.time || param.seriesData.size === 0) {
                    setTooltipEntries([]);
                    setCrosshairActive(false);
                    return;
                  }
                  setCrosshairActive(true);
                  const entries: TooltipEntry[] = [];
                  const data = mergedData();
                  for (const game of props.games) {
                    const series = seriesMap.get(game.id);
                    if (!series) continue;
                    const dataPoint = param.seriesData.get(series);
                    if (!dataPoint || !('value' in dataPoint)) continue;
                    // Compute high/low from all loaded data for this game
                    const points = data[String(game.id)] ?? [];
                    let high = 0;
                    let low = Infinity;
                    for (const p of points) {
                      if (p.v > high) high = p.v;
                      if (p.v < low) low = p.v;
                    }
                    if (low === Infinity) low = 0;
                    entries.push({
                      name: game.name,
                      color: game.color,
                      value: dataPoint.value as number,
                      high,
                      low,
                    });
                  }
                  setTooltipEntries(entries);
                });
              }}
              layout={{
                background: { color: CHART_BG },
                textColor: CHART_TEXT,
                fontFamily: "'Share Tech Mono', monospace",
                fontSize: 11,
                attributionLogo: false,
              }}
              grid={{
                vertLines: { color: CHART_GRID },
                horzLines: { color: CHART_GRID },
              }}
              crosshair={{
                horzLine: { color: CHART_GRID, labelBackgroundColor: CHART_BG },
                vertLine: { color: CHART_GRID, labelBackgroundColor: CHART_BG },
              }}
              localization={{
                priceFormatter: (price: number) => Math.round(price).toLocaleString(),
                timeFormatter: (t: number) => {
                  const d = new Date(t * 1000);
                  return d.toLocaleDateString([], { month: 'short', day: 'numeric' })
                    + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
                },
              }}
              timeScale={{
                borderColor: CHART_GRID,
                timeVisible: true,
                secondsVisible: false,
              }}
              rightPriceScale={{
                borderColor: CHART_GRID,
              }}
            >
              <For each={props.games}>
                {(game) => (
                  <TimeChart.Series
                    type="Line"
                    data={seriesData(game.id)}
                    color={game.color}
                    lineWidth={2}
                    priceLineVisible={false}
                    lastValueVisible={true}
                    onCreateSeries={(series) => {
                      seriesMap.set(game.id, series as ISeriesApi<SeriesType>);
                    }}
                    onRemoveSeries={() => {
                      seriesMap.delete(game.id);
                    }}
                    autoscaleInfoProvider={(original: () => import('lightweight-charts').AutoscaleInfo | null) => {
                      // Clamp the Y-axis minimum to 0 — player counts can't be negative
                      const res = original();
                      if (res?.priceRange) {
                        res.priceRange.minValue = Math.max(0, res.priceRange.minValue);
                      }
                      return res;
                    }}
                  />
                )}
              </For>
            </TimeChart>

            {/* Pinned tooltip — top-left overlay.
                Shows crosshair values when hovering, viewport H/L when idle. */}
            <Show when={crosshairActive() ? tooltipEntries().length > 0 : viewportHLEntries().length > 0}>
              <div
                style={{
                  position: 'absolute',
                  top: '8px',
                  left: '8px',
                  'z-index': '10',
                  background: 'rgba(13, 17, 23, 0.85)',
                  border: '1px solid var(--border)',
                  'border-radius': '4px',
                  padding: '6px 10px',
                  'pointer-events': 'none',
                  'font-family': "'Share Tech Mono', monospace",
                  'font-size': '11px',
                  'line-height': '1.6',
                }}
              >
                <table style={{ 'border-collapse': 'collapse' }}>
                  <Show when={crosshairActive()} fallback={
                    /* Viewport H/L — no current value, just H and L */
                    <For each={viewportHLEntries()}>
                      {(entry) => (
                        <tr>
                          <td style={{ 'padding-right': '6px', 'vertical-align': 'middle' }}>
                            <span style={{ display: 'inline-block', width: '8px', height: '8px', 'border-radius': '2px', background: entry.color }} />
                          </td>
                          <td style={{ color: 'var(--dim)', 'padding-right': '12px' }}>{entry.name}</td>
                          <td style={{ color: 'rgba(255,255,255,0.45)' }}>H</td>
                          <td style={{ color: entry.color, 'text-align': 'right' }}>{Math.round(entry.high).toLocaleString()}</td>
                          <td style={{ color: 'var(--dim)', 'padding-right': '2px' }}>,</td>
                          <td style={{ color: 'rgba(255,255,255,0.45)' }}>L</td>
                          <td style={{ color: entry.color, 'text-align': 'right' }}>{Math.round(entry.low).toLocaleString()}</td>
                        </tr>
                      )}
                    </For>
                  }>
                    {/* Crosshair active — show current value + H/L */}
                    <For each={tooltipEntries()}>
                      {(entry) => (
                        <tr>
                          <td style={{ 'padding-right': '6px', 'vertical-align': 'middle' }}>
                            <span style={{ display: 'inline-block', width: '8px', height: '8px', 'border-radius': '2px', background: entry.color }} />
                          </td>
                          <td style={{ color: 'var(--dim)', 'padding-right': '12px' }}>{entry.name}</td>
                          <td style={{ color: entry.color, 'text-align': 'right', 'padding-right': '4px' }}>
                            {Math.round(entry.value).toLocaleString()}
                          </td>
                          <td style={{ color: 'var(--dim)' }}>(</td>
                          <td style={{ color: 'rgba(255,255,255,0.45)' }}>H</td>
                          <td style={{ color: entry.color, 'text-align': 'right' }}>{Math.round(entry.high).toLocaleString()}</td>
                          <td style={{ color: 'var(--dim)', 'padding-right': '2px' }}>,</td>
                          <td style={{ color: 'rgba(255,255,255,0.45)' }}>L</td>
                          <td style={{ color: entry.color, 'text-align': 'right' }}>{Math.round(entry.low).toLocaleString()}</td>
                          <td style={{ color: 'var(--dim)' }}>)</td>
                        </tr>
                      )}
                    </For>
                  </Show>
                </table>
              </div>
            </Show>
          </Show>
        </div>
      </div>
    </Show>
  );
};
