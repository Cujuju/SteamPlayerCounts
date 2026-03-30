/**
 * ServerControls.tsx — Server status display and admin controls.
 *
 * Shows polling status, uptime, DB size, and consecutive failures.
 * Provides Pause/Resume and Shutdown buttons (requires server token).
 */
import {
  type Component,
  createSignal,
  createResource,
  Show,
} from 'solid-js';
import {
  fetchServerStatus,
  stopPolling,
  startPolling,
  restartServer,
  shutdownServer,
} from '../lib/api';
import { formatBytes, formatUptime } from '../lib/utils';

export const ServerControls: Component = () => {
  const [expanded, setExpanded] = createSignal(false);
  const [token, setToken] = createSignal('');
  const [actionBusy, setActionBusy] = createSignal(false);
  const [confirmShutdown, setConfirmShutdown] = createSignal(false);
  const [actionError, setActionError] = createSignal('');

  /* Fetch server status when expanded. */
  const [status, { refetch }] = createResource(
    () => expanded(),
    (isOpen) => (isOpen ? fetchServerStatus() : Promise.resolve(null)),
  );

  /* Toggle polling on/off. */
  const handleTogglePolling = async () => {
    if (!token()) return setActionError('Enter server token first');
    setActionBusy(true);
    setActionError('');
    try {
      const s = status.latest;
      if (s?.polling) {
        await stopPolling(token());
      } else {
        await startPolling(token());
      }
      refetch();
    } catch (e) {
      setActionError(String(e));
    } finally {
      setActionBusy(false);
    }
  };

  /* Restart the full server process (code changes take effect). */
  const handleRestart = async () => {
    if (!token()) return setActionError('Enter server token first');
    setActionBusy(true);
    setActionError('');
    try {
      await restartServer(token());
      // Server is restarting — wait a moment then try to refetch status
      setTimeout(() => refetch(), 3000);
    } catch (e) {
      setActionError(String(e));
    } finally {
      setActionBusy(false);
    }
  };

  /* Shutdown the server (with confirmation). */
  const handleShutdown = async () => {
    if (!confirmShutdown()) {
      setConfirmShutdown(true);
      return;
    }
    if (!token()) return setActionError('Enter server token first');
    setActionBusy(true);
    setActionError('');
    try {
      await shutdownServer(token());
    } catch (e) {
      setActionError(String(e));
    } finally {
      setActionBusy(false);
      setConfirmShutdown(false);
    }
  };

  return (
    <div class="panel overflow-hidden" style={{ 'margin-bottom': '20px' }}>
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
          Server Controls
        </span>
        <span class="text-[13px] font-mono">
          {expanded() ? '\u25B2' : '\u25BC'}
        </span>
      </button>

      <Show when={expanded()}>
        <div class="px-5 py-3">
          {/* Status indicators */}
          <Show when={status.latest} fallback={
            <div class="text-[12px] font-mono py-2" style={{ color: 'var(--dim)' }}>Loading status...</div>
          }>
            {(s) => (
              <div class="grid grid-cols-2 gap-x-6 gap-y-2 mb-4 max-sm:grid-cols-1">
                <StatusItem
                  label="Polling"
                  value={s().polling ? 'Active' : 'Paused'}
                  color={s().polling ? 'var(--green)' : 'var(--red)'}
                />
                <StatusItem
                  label="Poller Alive"
                  value={s().poller_alive ? 'Yes' : 'No'}
                  color={s().poller_alive ? 'var(--green)' : 'var(--red)'}
                />
                <StatusItem label="Uptime" value={formatUptime(s().uptime_s)} />
                <StatusItem label="DB Size" value={formatBytes(s().db_size_bytes)} />
                <StatusItem label="Games" value={String(s().games_count)} />
                <StatusItem
                  label="Failures"
                  value={String(s().consecutive_failures)}
                  color={s().consecutive_failures > 0 ? 'var(--red)' : 'var(--text)'}
                />
              </div>
            )}
          </Show>

          {/* Token input */}
          <div class="mb-3">
            <label
              class="block text-[10px] font-sans font-semibold tracking-[0.15em] uppercase mb-1"
              style={{ color: 'var(--dim)' }}
            >
              Server Token
            </label>
            <input
              type="password"
              class="w-full rounded px-3 py-1.5 text-[12px] font-mono outline-none"
              style={{
                background: 'var(--bg)',
                border: '1px solid var(--border)',
                color: 'var(--text)',
              }}
              placeholder="Enter server token..."
              value={token()}
              onInput={(e) => setToken(e.currentTarget.value)}
            />
          </div>

          {/* Action buttons */}
          <div class="flex gap-2 flex-wrap">
            <button
              class="rounded text-[11px] font-mono px-3 py-1.5 cursor-pointer transition-colors duration-150"
              style={{
                background: 'rgba(0,229,255,.06)',
                border: '1px solid var(--cyan)',
                color: 'var(--cyan)',
              }}
              disabled={actionBusy()}
              onClick={handleTogglePolling}
            >
              {status.latest?.polling ? 'Pause Collection' : 'Resume Collection'}
            </button>

            <button
              class="rounded text-[11px] font-mono px-3 py-1.5 cursor-pointer transition-colors duration-150"
              style={{
                background: 'rgba(255,183,0,.06)',
                border: '1px solid rgba(255,183,0,.4)',
                color: '#ffb700',
              }}
              disabled={actionBusy()}
              onClick={handleRestart}
            >
              Restart Server
            </button>

            <button
              class="rounded text-[11px] font-mono px-3 py-1.5 cursor-pointer transition-colors duration-150"
              style={{
                background: confirmShutdown() ? 'rgba(255,23,68,.15)' : 'rgba(255,23,68,.06)',
                border: `1px solid ${confirmShutdown() ? 'var(--red)' : 'rgba(255,23,68,.4)'}`,
                color: 'var(--red)',
              }}
              disabled={actionBusy()}
              onClick={handleShutdown}
            >
              {confirmShutdown() ? 'Confirm Shutdown' : 'Shutdown Server'}
            </button>

            <button
              class="rounded text-[11px] font-mono px-3 py-1.5 cursor-pointer transition-colors duration-150"
              style={{
                background: 'none',
                border: '1px solid var(--border)',
                color: 'var(--dim)',
              }}
              onClick={() => refetch()}
            >
              &#x27F3; Refresh
            </button>
          </div>

          {/* Error display */}
          <Show when={actionError()}>
            <div class="mt-2 text-[11px] font-mono" style={{ color: 'var(--red)' }}>
              {actionError()}
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
};

/* ─── Small helper for status key/value pairs ─── */
const StatusItem: Component<{ label: string; value: string; color?: string }> = (props) => (
  <div class="flex items-baseline gap-2">
    <span
      class="text-[10px] font-sans font-semibold tracking-[0.15em] uppercase"
      style={{ color: 'var(--dim)' }}
    >
      {props.label}:
    </span>
    <span
      class="text-[13px] font-mono"
      style={{ color: props.color ?? 'var(--text)' }}
    >
      {props.value}
    </span>
  </div>
);
