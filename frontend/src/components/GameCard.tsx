/**
 * GameCard.tsx — Individual game card displaying rank, name, player count,
 * a relative share bar, and game metadata.
 *
 * The top border accent line and text colors are driven by the game's `color` field.
 */
import type { Component } from 'solid-js';
import { formatNumber } from '../lib/utils';

interface GameCardProps {
  rank: number;
  name: string;
  color: string;
  playerCount: number;
  developer: string;
  appid: number;
  /** Fraction of total players (0..1) for the relative bar. */
  share: number;
  /** Fraction relative to the max-count game (0..1) for bar width. */
  barFraction: number;
}

export const GameCard: Component<GameCardProps> = (props) => {
  return (
    <div
      class="panel relative overflow-hidden px-5 py-[18px]"
      style={{ '--game-color': props.color }}
    >
      {/* Top accent line */}
      <div
        class="absolute top-0 left-0 right-0 h-[2px]"
        style={{
          background: `linear-gradient(90deg, transparent, ${props.color}, transparent)`,
        }}
      />

      {/* Rank label */}
      <div
        class="font-sans text-[10px] font-semibold tracking-[0.2em] uppercase mb-[5px]"
        style={{ color: 'var(--dim)' }}
      >
        Rank #{props.rank}
      </div>

      {/* Game name */}
      <div
        class="font-sans text-[16px] font-bold mb-3 leading-tight"
        style={{ color: props.color }}
      >
        {props.name}
      </div>

      {/* Player count — large number with neon glow */}
      <div
        class="text-[32px] tracking-tight leading-none mb-2 font-mono"
        style={{
          color: props.color,
          'text-shadow': `0 0 24px color-mix(in srgb, ${props.color} 30%, transparent)`,
        }}
      >
        {formatNumber(props.playerCount)}
      </div>

      {/* Subtitle: AppID + developer */}
      <div
        class="text-[11px] tracking-[0.04em]"
        style={{ color: 'var(--dim)' }}
      >
        AppID {props.appid} &middot; {props.developer}
      </div>

      {/* Relative bar */}
      <div
        class="mt-3.5 h-[3px] rounded-sm overflow-hidden"
        style={{ background: 'rgba(255,255,255,.06)' }}
      >
        <div
          class="h-full rounded-sm transition-[width] duration-700 ease-out"
          style={{
            width: `${Math.round(props.barFraction * 100)}%`,
            background: `linear-gradient(90deg, color-mix(in srgb, ${props.color} 70%, #000), ${props.color})`,
          }}
        />
      </div>

      {/* Sparkline placeholder */}
      <div class="mt-2 h-6" />
    </div>
  );
};
