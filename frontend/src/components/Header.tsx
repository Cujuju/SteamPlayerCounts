/**
 * Header.tsx — Dashboard header with title, subtitle, and live badge.
 *
 * Displays "LIVE PLAYER COUNTS" in Rajdhani with cyan glow,
 * the Steam API subtitle, and a pulsing green LIVE indicator.
 */
import type { Component } from 'solid-js';

export const Header: Component = () => {
  return (
    <header class="flex items-start justify-between gap-3 flex-wrap" style={{ 'margin-bottom': '14px' }}>
      {/* Left: subtitle + title */}
      <div>
        <h1
          class="font-sans text-[11px] font-semibold tracking-[0.25em] uppercase mb-1"
          style={{ color: 'var(--dim)' }}
        >
          Steam Web API &middot; ISteamUserStats/GetNumberOfCurrentPlayers/v1
        </h1>
        <h2
          class="font-sans text-[28px] font-bold tracking-wide leading-none glow-cyan"
          style={{ color: 'var(--cyan)' }}
        >
          LIVE PLAYER COUNTS
        </h2>
      </div>

      {/* Right: LIVE badge */}
      <div
        class="flex items-center gap-[7px] rounded px-3 py-1.5 text-[11px] tracking-[0.15em] whitespace-nowrap"
        style={{
          color: 'var(--green)',
          background: 'rgba(57,255,20,.07)',
          border: '1px solid rgba(57,255,20,.25)',
        }}
      >
        {/* Pulsing dot */}
        <div
          class="w-[7px] h-[7px] rounded-full"
          style={{
            background: 'var(--green)',
            'box-shadow': '0 0 8px var(--green)',
            animation: 'pulse 1.6s ease-in-out infinite',
          }}
        />
        LIVE
      </div>
    </header>
  );
};
