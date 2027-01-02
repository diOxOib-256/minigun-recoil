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
  onBack,
  onRetry,
}: HudOverlayProps) {
  const heatPercent = Math.round(Math.min(1, Math.max(0, heatRatio)) * 100);
  const overheat = heatRatio >= TUNING.heat.overheatThreshold;
  const isTouch = inputMethod === 'TOUCH_DRAG';

  const isBurst = mode === 'BURST_100';
  const remainingPercent = Math.round(
    Math.min(
      1,
      Math.max(
        0,
        isBurst
          ? remainingShots / TUNING.firing.burstShotCount
          : remainingSeconds / TUNING.firing.timeModeDurationSeconds,
      ),
    ) * 100,
  );

  return (
    <div
      className="pointer-events-none absolute inset-0 z-10"
      role="group"
      aria-label="HUD"
    >
      {/* 上部中央: スコア＋直下の戻る/リトライ（カメラ追従なしで画面に固定） */}
      <div className="absolute inset-x-0 top-0 flex flex-col items-center px-2 pt-2 sm:pt-3">
        <div className="metal-panel flex items-baseline justify-center gap-3 px-3 py-1.5">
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
        </div>

        <div className="pointer-events-auto mt-1.5 flex items-center justify-center gap-2">
          <button
            type="button"
            className="metal-btn min-h-11 min-w-11 rounded-md px-3.5 py-2 text-xs"
            aria-label="戻る"
            onClick={onBack}
            onPointerDown={stopPropagation}
          >
            戻る
          </button>
          <button
            type="button"
            className="metal-btn min-h-11 min-w-11 rounded-md px-3.5 py-2 text-xs"
            aria-label="リトライ"
            onClick={onRetry}
            onPointerDown={stopPropagation}
          >
            リトライ
          </button>
        </div>

        {invalidated ? (
          <span
            className="metal-inset mt-1.5 rounded-md px-2 py-0.5 text-xs text-red-300"
            aria-label="中断のため無効。リトライで最初から"
          >
            中断のため無効
          </span>
        ) : shootingLocked && !isTouch ? (
          <span
            className="metal-inset mt-1.5 rounded-md px-2 py-0.5 text-xs text-amber-300"
            aria-label="Escでリトライ"
          >
            Escでリトライ
          </span>
        ) : null}

        {!hasTriggered && !invalidated ? (
          <div className="mt-2 flex justify-center" aria-live="polite">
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

      {/* 下部左右: 残弾/残時間（左下）とヒート（右下）。中央のミニガン本体は避ける */}
      <div className="absolute inset-x-0 bottom-0 px-2 pb-2 sm:px-4 sm:pb-3">
        <div className="flex items-end justify-between gap-2">
          <div className="metal-panel flex w-36 items-center gap-1.5 px-2 py-1.5 sm:w-52 sm:gap-2">
            <span className="shrink-0 text-[10px] text-slate-400">
              {isBurst ? '残弾' : '残時間'}
            </span>
            <div
              className="metal-inset h-3 min-w-0 flex-1 overflow-hidden rounded-full p-[1px]"
              role="progressbar"
              aria-label={isBurst ? '残弾ゲージ' : '残時間ゲージ'}
              aria-valuenow={remainingPercent}
              aria-valuemin={0}
              aria-valuemax={100}
              onPointerDown={stopPropagation}
            >
              <div
                className="h-full rounded-full bg-slate-200"
                style={{ width: `${remainingPercent}%` }}
              />
            </div>
            <span
              className="shrink-0 text-sm font-bold tabular-nums text-slate-100"
              aria-label={
                isBurst
                  ? `残弾 ${remainingShots}`
                  : `残時間 ${remainingSeconds.toFixed(2)}秒`
              }
            >
              {isBurst ? remainingShots : `${remainingSeconds.toFixed(2)}s`}
            </span>
          </div>

          <div className="metal-panel flex w-36 items-center gap-1.5 px-2 py-1.5 sm:w-52 sm:gap-2">
            <span className="shrink-0 text-[10px] text-slate-400">ヒート</span>
            <div
              className="metal-inset h-3 min-w-0 flex-1 overflow-hidden rounded-full p-[1px]"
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
            <span
              className="w-8 shrink-0 text-right text-sm tabular-nums text-slate-200"
              aria-hidden="true"
            >
              {heatPercent}%
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
