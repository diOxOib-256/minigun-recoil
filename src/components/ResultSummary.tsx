import { useEffect, useRef, useState } from 'react';
import RangeBackground from './RangeBackground.tsx';
import { TUNING } from '../config/tuning.ts';
import { formatScore, getBestDiffLabel } from '../engine/scoringEngine.ts';
import {
  buildShareParams,
  buildShareUrl,
  buildXIntentUrl,
} from '../lib/share.ts';
import type { RunSummary } from '../types/scoreAttack.ts';

export interface ResultSummaryProps {
  summary: RunSummary;
  isNewBest: boolean;
  /** ラン前のベストスコア（差分表示用）。省略時は差分を表示しない */
  previousBest?: number;
  /** 背景プレビューの垂直FOV。省略時は既定値 */
  verticalFovDeg?: number;
  onRetry: () => void;
  onTitle: () => void;
}

/** 着弾散らばりSVGの表示半径（論理座標） */
const VIEW_RADIUS = TUNING.target.targetRadius * 1.2;
/** コピー完了表示の保持時間（ミリ秒） */
const COPIED_FEEDBACK_MS = 1500;
/** 同心円の半径比率 */
const RING_RATIOS = [1, 0.8, 0.6, 0.4, 0.2] as const;

function clampToView(x: number, y: number): { cx: number; cy: number } {
  const distance = Math.hypot(x, y);
  const max = VIEW_RADIUS * 0.98;
  if (distance <= max || distance === 0) {
    return { cx: x, cy: y };
  }
  const scale = max / distance;
  return { cx: x * scale, cy: y * scale };
}

export default function ResultSummary({
  summary,
  isNewBest,
  previousBest,
  verticalFovDeg,
  onRetry,
  onTitle,
}: ResultSummaryProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async (): Promise<void> => {
    const text = `ミニガン反動制御 ${formatScore(summary.totalScore)}`;
    let success = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        success = true;
      }
    } catch {
      success = false;
    }
    if (!success) {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        success = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        success = false;
      }
    }
    if (success) {
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
      }, COPIED_FEEDBACK_MS);
    }
  };

  const diffLabel =
    previousBest !== undefined
      ? getBestDiffLabel(summary.totalScore, previousBest)
      : null;

  const shareParams = buildShareParams(summary);
  const xShareUrl =
    shareParams !== null
      ? buildXIntentUrl(
          shareParams,
          buildShareUrl(window.location.origin, shareParams),
        )
      : null;

  return (
    <main className="relative flex min-h-full flex-col items-center justify-center overflow-x-hidden bg-[#0a0f1a] px-4 py-6 text-slate-100">
      <RangeBackground verticalFovDeg={verticalFovDeg} />
      <div className="relative z-10 flex w-full max-w-md flex-col items-center gap-4">
        <div className="metal-panel flex w-full flex-col items-center gap-4 px-4 py-4">
        <div className="relative flex flex-col items-center gap-1">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <p
              className="font-mono text-4xl font-bold tabular-nums tracking-tight text-slate-50 sm:text-5xl"
              aria-label={`スコア ${formatScore(summary.totalScore)}`}
            >
              {formatScore(summary.totalScore)}
            </p>
            {isNewBest ? (
              <span className="rounded-md border border-amber-200 bg-amber-400 px-2 py-0.5 text-xs font-bold text-slate-950 shadow-[0_2px_8px_rgba(245,158,11,0.5)]">
                NEW BEST
              </span>
            ) : null}
          </div>
          {diffLabel ? (
            <p
              className={`font-mono text-sm font-bold tabular-nums ${
                isNewBest || diffLabel.startsWith('+')
                  ? 'text-emerald-300'
                  : diffLabel.startsWith('-')
                    ? 'text-red-300'
                    : 'text-slate-300'
              }`}
              aria-label={`ベストとの差 ${diffLabel}`}
            >
              {diffLabel}
            </p>
          ) : null}
          {previousBest !== undefined && (isNewBest || previousBest > 0) ? (
            <p
              className="font-mono text-xs tabular-nums text-slate-400"
              aria-label={`ベスト ${formatScore(isNewBest ? summary.totalScore : previousBest)}`}
            >
              BEST {formatScore(isNewBest ? summary.totalScore : previousBest)}
            </p>
          ) : null}
        </div>

        <div className="metal-inset w-full max-w-[340px] rounded-lg p-2">
        <svg
          viewBox={`${-VIEW_RADIUS} ${-VIEW_RADIUS} ${VIEW_RADIUS * 2} ${VIEW_RADIUS * 2}`}
          className="h-auto w-full"
          role="img"
          aria-label="着弾散らばり"
        >
          {RING_RATIOS.map((ratio) => (
            <circle
              key={ratio}
              cx={0}
              cy={0}
              r={TUNING.target.targetRadius * ratio}
              fill="none"
              stroke={ratio === 0.2 ? '#f59e0b' : '#475569'}
              strokeWidth={ratio === 1 ? 2 : 1}
            />
          ))}
          <circle
            cx={0}
            cy={0}
            r={TUNING.target.targetRadius * TUNING.target.bullseyeRatio}
            fill="#f59e0b"
          />
          <line
            x1={-TUNING.target.targetRadius * 0.08}
            y1={0}
            x2={TUNING.target.targetRadius * 0.08}
            y2={0}
            stroke="#64748b"
            strokeWidth={1}
          />
          <line
            x1={0}
            y1={-TUNING.target.targetRadius * 0.08}
            x2={0}
            y2={TUNING.target.targetRadius * 0.08}
            stroke="#64748b"
            strokeWidth={1}
          />
          {summary.meanRadius > 0 ? (
            <circle
              cx={0}
              cy={0}
              r={Math.min(summary.meanRadius, VIEW_RADIUS * 0.98)}
              fill="none"
              stroke="#38bdf8"
              strokeWidth={1.5}
              strokeDasharray="6 4"
            />
          ) : null}
          {summary.shots.map((shot) => {
            const { cx, cy } = clampToView(shot.offsetX, shot.offsetY);
            return (
              <circle
                key={shot.index}
                data-shot-index={shot.index}
                cx={cx}
                cy={cy}
                r={5}
                fill={shot.isBullseye ? '#fbbf24' : '#e2e8f0'}
                fillOpacity={0.9}
              />
            );
          })}
        </svg>
        </div>

        <dl className="flex gap-4 text-center text-sm">
          <div>
            <dt className="text-xs text-slate-400">精度</dt>
            <dd className="tabular-nums">
              {`${summary.accuracyPercent.toFixed(1)}%`}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">平均誤差</dt>
            <dd className="tabular-nums">{`${summary.meanRadius.toFixed(1)}px`}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">ブルズアイ</dt>
            <dd className="tabular-nums">{summary.bullseyeCount}</dd>
          </div>
        </dl>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            className="metal-btn metal-btn--primary rounded-md px-4 py-2 text-sm font-bold"
            onClick={onRetry}
          >
            リトライ
          </button>
          {xShareUrl !== null ? (
            <a
              href={xShareUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="metal-btn rounded-md px-4 py-2 text-sm text-slate-100"
            >
              Xで共有
            </a>
          ) : null}
          <button
            type="button"
            className="metal-btn rounded-md px-4 py-2 text-sm text-slate-100"
            onClick={() => {
              void handleCopy();
            }}
          >
            共有コピー
          </button>
          <button
            type="button"
            className="metal-btn rounded-md px-4 py-2 text-sm text-slate-100"
            onClick={onTitle}
          >
            タイトル
          </button>
        </div>
        <span aria-live="polite" className="h-4 text-xs text-emerald-300">
          {copied ? 'コピー済' : ''}
        </span>
      </div>
    </main>
  );
}
