/**
 * StatusBar.tsx — Polling status display + refresh / screenshot controls.
 *
 * Shows "Live — last updated X seconds ago" (green) when healthy,
 * or an error message (red) when fetching failed.
 */
import { type Component, createSignal, onCleanup } from 'solid-js';

interface StatusBarProps {
  /** Epoch seconds of last successful fetch, or 0 if none. */
  lastUpdated: number;
  /** Whether the most recent fetch errored. */
  error: boolean;
  /** Human-readable error message when `error` is true. */
  errorMessage?: string;
  /** Callback to trigger a manual refresh. */
  onRefresh: () => void;
}

export const StatusBar: Component<StatusBarProps> = (props) => {
  /* Tick every second to keep the "X seconds ago" label fresh. */
  const [now, setNow] = createSignal(Math.floor(Date.now() / 1000));
  const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
  onCleanup(() => clearInterval(timer));

  /* Derived: seconds since the last successful update */
  const ago = () => {
    if (props.lastUpdated === 0) return 0;
    return Math.max(0, now() - props.lastUpdated);
  };

  /* Format the elapsed seconds nicely */
  const agoLabel = () => {
    const s = ago();
    if (s < 60) return `${s} second${s !== 1 ? 's' : ''} ago`;
    const m = Math.floor(s / 60);
    return `${m} minute${m !== 1 ? 's' : ''} ago`;
  };

  return (
    <div class="flex items-center gap-3 flex-wrap" style={{ 'margin-bottom': '20px' }}>
      {/* Status text */}
      <div
        class="flex-1 text-[13px] font-mono tracking-[0.04em]"
        style={{ color: 'var(--dim)' }}
      >
        {props.error ? (
          <span>
            <span style={{ color: 'var(--red)' }}>&#10007;</span>{' '}
            {props.errorMessage ?? 'Fetch failed'}
          </span>
        ) : props.lastUpdated === 0 ? (
          <span>
            <span
              class="inline-block"
              style={{ animation: 'spin .8s linear infinite' }}
            >
              &#x27F3;
            </span>{' '}
            Fetching live data...
          </span>
        ) : (
          <span>
            <span style={{ color: 'var(--green)' }}>&#10003;</span>{' '}
            Live &mdash; last updated{' '}
            <span style={{ color: 'var(--text)' }}>{agoLabel()}</span>
          </span>
        )}
      </div>

      {/* Screenshot stub button */}
      <button
        class="flex items-center justify-center h-[26px] w-[32px] rounded cursor-pointer transition-colors duration-150"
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
        title="Copy screenshot to clipboard"
      >
        <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5 fill-current">
          <path d="M9 3L7.17 5H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3.17L15 3H9zm3 15a5 5 0 1 1 0-10 5 5 0 0 1 0 10zm0-2a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
        </svg>
      </button>

      {/* Refresh button */}
      <button
        class="rounded text-[13px] font-mono tracking-[0.04em] px-2.5 py-0.5 cursor-pointer transition-colors duration-150"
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
        onClick={() => props.onRefresh()}
      >
        &#x27F3; Refresh
      </button>
    </div>
  );
};
