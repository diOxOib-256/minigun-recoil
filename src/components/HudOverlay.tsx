import type { PointerEvent as ReactPointerEvent } from 'react';
import { TUNING } from '../config/tuning.ts';
import { formatScore } from '../engine/scoringEngine.ts';
import type { GameMode } from '../types/scoreAttack.ts';

export interface HudOverlayProps {
  mode: GameMode;
  totalScore: number;
  lastScore: number | null;
  remainingShots: number;
  remainingSeconds: number;
  heatRatio: number;
  muted: boolean;
  sensitivity: number;
  onToggleMute: () => void;
  onSensitivityChange: (value: number) => void;
  onBack: () => void;
  onRetry: () => void;
}

function stopPropagation(event: ReactPointerEvent): void {
  event.stopPropagation();
}

export default function HudOverlay({
  mode,
  totalScore,
  lastScore,
  remainingShots,
  remainingSeconds,
  heatRatio,
  muted,
  sensitivity,
  onToggleMute,
  onSensitivityChange,
  onBack,
  onRetry,
}: HudOverlayProps) {
  const heatPercent = Math.round(Math.min(1, Math.max(0, heatRatio)) * 100);
  const overheat = heatRatio >= TUNING.heat.overheatThreshold;

  const handleSensitivity = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const value = Number.parseFloat(event.target.value);
    if (Number.isFinite(value)) {
      onSensitivityChange(value);
    }
  };

  return (
    <div
      className="pointer-events-none absolute inset-x-0 top-0 z-10 px-2 pt-2 sm:px-4 sm:pt-3"
      role="group"
      aria-label="HUD"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="flex items-baseline gap-3">
          <div
            className="text-xl font-bold tabular-nums text-slate-50 sm:text-2xl"
            aria-label={`スコア ${formatScore(totalScore)}`}
          >
            {formatScore(totalScore)}
          </div>
          <div
            className="text-sm tabular-nums text-amber-300"
            aria-label={`直近弾 ${formatScore(lastScore ?? 0)}`}
          >
            +{formatScore(lastScore ?? 0)}
          </div>
          <div
            className="text-sm tabular-nums text-slate-300"
            aria-label={
              mode === 'BURST_100'
                ? `残弾 ${remainingShots}`
                : `残時間 ${remainingSeconds.toFixed(2)}秒`
            }
          >
            {mode === 'BURST_100'
              ? remainingShots
              : `${remainingSeconds.toFixed(2)}s`}
          </div>
        </div>

        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            className="rounded-md bg-slate-800/90 px-2 py-1 text-xs text-slate-100"
            aria-label="戻る"
            onClick={onBack}
            onPointerDown={stopPropagation}
          >
            戻る
          </button>
          <button
            type="button"
            className="rounded-md bg-slate-800/90 px-2 py-1 text-xs text-slate-100"
            aria-label="リトライ"
            onClick={onRetry}
            onPointerDown={stopPropagation}
          >
            リトライ
          </button>
          <button
            type="button"
            className="rounded-md bg-slate-800/90 px-2 py-1 text-xs text-slate-100"
            aria-label={muted ? '音声オン' : 'ミュート'}
            aria-pressed={muted}
            onClick={onToggleMute}
            onPointerDown={stopPropagation}
          >
            {muted ? '音OFF' : '音ON'}
          </button>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <div
          className="h-2 w-32 overflow-hidden rounded bg-slate-800 sm:w-40"
          role="progressbar"
          aria-label="ヒート"
          aria-valuenow={heatPercent}
          aria-valuemin={0}
          aria-valuemax={100}
          onPointerDown={stopPropagation}
        >
          <div
            className={`h-full ${overheat ? 'bg-red-500' : 'bg-orange-400'}`}
            style={{ width: `${heatPercent}%` }}
          />
        </div>
        <label className="pointer-events-auto flex items-center gap-1 text-xs text-slate-300">
          <span aria-hidden="true">感度</span>
          <input
            type="range"
            className="w-20 accent-amber-400 sm:w-24"
            aria-label="感度"
            min={TUNING.input.sensitivityMin}
            max={TUNING.input.sensitivityMax}
            step={TUNING.input.sensitivityStep}
            value={sensitivity}
            onChange={handleSensitivity}
            onPointerDown={stopPropagation}
          />
          <span className="tabular-nums">{sensitivity.toFixed(1)}</span>
        </label>
      </div>
    </div>
  );
}
