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
  For,
  Show,
} from 'solid-js';
import { TimeChart } from '@dschz/solid-lightweight-charts';
import type { IChartApi } from 'lightweight-charts';
import { fetchHistory } from '../lib/api';
import type { Game } from '../lib/api';
import { getTimeRangeStart, type TimePreset } from '../lib/utils';

interface PlayerChartProps {
  games: Game[];
}

const PRESETS: TimePreset[] = ['1h', '6h', '24h', '7d', '30d', 'all'];

export const PlayerChart: Component<PlayerChartProps> = (props) => {
  const [preset, setPreset] = createSignal<TimePreset>('24h');
  let chartApi: IChartApi | undefined;

  const historySource = () => {
    const ids = props.games.map((g) => g.id);
    if (ids.length === 0) return null;
    return { ids, start: getTimeRangeStart(preset()) };
  };

  const [history] = createResource(historySource, async (src) => {
    if (!src) return null;
    return fetchHistory(src.ids, src.start);
  });

  const hasData = () => {
    const h = history.latest;
    if (!h) return false;
    return Object.values(h.data).some((points) => points.length > 0);
  };

  const seriesData = (gameId: number) => {
    const h = history.latest;
    if (!h) return [];
    const points = h.data[String(gameId)] ?? [];
    return points.map((p) => ({
      time: p.t as import('lightweight-charts').UTCTimestamp,
      value: p.v,
    }));
  };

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
        <div class="chart-container">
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
              }}
              layout={{
                background: { color: '#0d1117' },
                textColor: '#c9d4e0',
                fontFamily: "'Share Tech Mono', monospace",
                fontSize: 11,
                attributionLogo: false,
              }}
              grid={{
                vertLines: { color: '#1c2a3a' },
                horzLines: { color: '#1c2a3a' },
              }}
              crosshair={{
                horzLine: { color: '#1c2a3a', labelBackgroundColor: '#0d1117' },
                vertLine: { color: '#1c2a3a', labelBackgroundColor: '#0d1117' },
              }}
              localization={{
                priceFormatter: (price: number) => Math.round(price).toLocaleString(),
                timeFormatter: (t: number) => {
                  const d = new Date(t * 1000);
                  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
                },
              }}
              timeScale={{
                borderColor: '#1c2a3a',
                timeVisible: true,
                secondsVisible: false,
              }}
              rightPriceScale={{
                borderColor: '#1c2a3a',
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
                  />
                )}
              </For>
            </TimeChart>
          </Show>
        </div>
      </div>
    </Show>
  );
};
