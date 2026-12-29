import type { PointerEvent as ReactPointerEvent } from 'react';
import { TUNING } from '../config/tuning.ts';
import { formatScore } from '../engine/scoringEngine.ts';
import type { GameMode, InputMethod } from '../types/scoreAttack.ts';

export interface HudOverlayProps {
  mode: GameMode;
  inputMethod: InputMethod;
  totalScore: number;
  lastScore: number | null;
  remainingShots: number;
  remainingSeconds: number;
  heatRatio: number;
  /** 撃ち始め済みか（未発射時の案内表示用） */
  hasTriggered?: boolean;
  /** Pointer Lock 中か */
  pointerLocked?: boolean;
  /** Pointer Lock 不可環境か（フリーフォールバック案内用） */
  lockUnavailable?: boolean;
  /** 撃ち始めて終局まで止められない状態 */
  shootingLocked?: boolean;
  /** 意図しない中断で無効化された状態 */
  invalidated?: boolean;
  /** 有効な PC 感度（cm/360）。PC 入力時の表示専用 */
  pcCm360: number;
  /** スマホ倍率。タッチ入力時のみスライダー表示 */
  touchMultiplier: number;
  onTouchMultiplierChange: (value: number) => void;
  onBack: () => void;
  onRetry: () => void;
}

function stopPropagation(event: ReactPointerEvent): void {
  event.stopPropagation();
}

export default function HudOverlay({
  mode,
  inputMethod,
  totalScore,
  lastScore,
  remainingShots,
  remainingSeconds,
  heatRatio,
  hasTriggered = false,
  pointerLocked = false,
  lockUnavailable = false,
  shootingLocked = false,
  invalidated = false,
  pcCm360,
  touchMultiplier,
  onTouchMultiplierChange,
  onBack,
  onRetry,
}: HudOverlayProps) {
  const heatPercent = Math.round(Math.min(1, Math.max(0, heatRatio)) * 100);
  const overheat = heatRatio >= TUNING.heat.overheatThreshold;
  const isTouch = inputMethod === 'TOUCH_DRAG';

  const handleTouchMultiplier = (
    event: React.ChangeEvent<HTMLInputElement>,
  ): void => {
    const value = Number.parseFloat(event.target.value);
    if (Number.isFinite(value)) {
      onTouchMultiplierChange(value);
    }
  };

  return (
    <div
      className="pointer-events-none absolute inset-x-0 top-0 z-10 px-2 pt-2 sm:px-4 sm:pt-3"
      role="group"
      aria-label="HUD"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="metal-panel flex items-baseline gap-3 px-3 py-1.5">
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
            className="metal-btn min-h-9 rounded-md px-3 py-1.5 text-xs"
            aria-label="戻る"
            onClick={onBack}
            onPointerDown={stopPropagation}
          >
            戻る
          </button>
          <button
            type="button"
            className="metal-btn min-h-9 rounded-md px-3 py-1.5 text-xs"
            aria-label="リトライ"
            onClick={onRetry}
            onPointerDown={stopPropagation}
          >
            リトライ
          </button>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <div
          className="metal-inset h-3 w-32 overflow-hidden rounded-full p-[1px] sm:w-40"
          role="progressbar"
          aria-label="ヒート"
          aria-valuenow={heatPercent}
          aria-valuemin={0}
          aria-valuemax={100}
          onPointerDown={stopPropagation}
        >
          <div
            className={`h-full rounded-full ${overheat ? 'bg-red-500' : 'bg-orange-400'}`}
            style={{ width: `${heatPercent}%` }}
          />
        </div>
        {invalidated ? (
          <span className="metal-inset rounded-md px-2 py-0.5 text-xs text-red-300" aria-label="中断のため無効。リセットで最初から">
            中断のため無効
          </span>
        ) : shootingLocked ? (
          <span className="metal-inset rounded-md px-2 py-0.5 text-xs text-amber-300" aria-label="Escでリトライ">
            Escでリトライ
          </span>
        ) : null}
        {isTouch ? (
          <label className="metal-inset pointer-events-auto flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-slate-200">
            <span aria-hidden="true">スマホ感度</span>
            <input
              type="range"
              className="metal-slider w-20 max-w-full sm:w-24"
              aria-label="スマホ感度"
              min={TUNING.input.touchMultiplierMin}
              max={TUNING.input.touchMultiplierMax}
              step={TUNING.input.touchMultiplierStep}
              value={touchMultiplier}
              onChange={handleTouchMultiplier}
              onPointerDown={stopPropagation}
            />
            <span className="tabular-nums">{touchMultiplier.toFixed(1)}</span>
          </label>
        ) : (
          <span
            className="metal-inset rounded-md px-2 py-0.5 text-xs tabular-nums text-slate-200"
            aria-label={`PC感度 ${pcCm360.toFixed(1)} cm/360`}
          >
            {pcCm360.toFixed(1)} cm/360
          </span>
        )}
      </div>

      {!hasTriggered && !invalidated ? (
        <div className="mt-8 flex justify-center sm:mt-12" aria-live="polite">
          <span className="metal-panel rounded-md px-3 py-1.5 text-sm font-bold text-amber-300">
            {isTouch
              ? 'タッチで発射開始'
              : inputMethod === 'MOUSE_LOCK' && !pointerLocked && !lockUnavailable
                ? 'クリックでロック'
                : 'クリックで発射'}
          </span>
        </div>
      ) : null}
    </div>
  );
}
