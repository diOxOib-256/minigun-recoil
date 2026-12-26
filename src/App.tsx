import { useCallback, useState } from 'react';
import HudOverlay from './components/HudOverlay.tsx';
import RangeCanvas from './components/RangeCanvas.tsx';
import ResultSummary from './components/ResultSummary.tsx';
import { TUNING } from './config/tuning.ts';
import { setMuted } from './engine/audioSynth.ts';
import { formatScore } from './engine/scoringEngine.ts';
import type { WeaponRenderer } from './engine/weaponRenderer.ts';
import { useGameLoop } from './hooks/useGameLoop.ts';
import {
  getHighScoreKey,
  loadHighScores,
} from './lib/highScoreStore.ts';
import type {
  GameMode,
  InputMethod,
  RunSummary,
} from './types/scoreAttack.ts';

export const APP_VERSION = 'v0.2.0';

type Phase = 'title' | 'playing' | 'result';

const MODE_OPTIONS: ReadonlyArray<{ value: GameMode; label: string }> = [
  { value: 'BURST_100', label: '100発' },
  { value: 'TIME_15S', label: '15秒' },
];

const INPUT_OPTIONS: ReadonlyArray<{ value: InputMethod; label: string }> = [
  { value: 'MOUSE_LOCK', label: 'マウスロック' },
  { value: 'MOUSE_FREE', label: 'マウスフリー' },
  { value: 'TOUCH_DRAG', label: 'タッチ' },
];

function detectInitialInputMethod(): InputMethod {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      if (window.matchMedia('(pointer: coarse)').matches) {
        return 'TOUCH_DRAG';
      }
      if (
        'ontouchstart' in window &&
        !window.matchMedia('(pointer: fine)').matches
      ) {
        return 'TOUCH_DRAG';
      }
    }
  } catch {
    // 判定失敗時はマウスロックを既定にする
  }
  return 'MOUSE_LOCK';
}

interface GameScreenProps {
  mode: GameMode;
  inputMethod: InputMethod;
  sensitivity: number;
  muted: boolean;
  weaponRenderer?: WeaponRenderer;
  onToggleMute: () => void;
  onSensitivityChange: (value: number) => void;
  onBack: () => void;
  onRetry: () => void;
  onFinish: (summary: RunSummary, isNewBest: boolean) => void;
}

function GameScreen({
  mode,
  inputMethod,
  sensitivity,
  muted,
  weaponRenderer,
  onToggleMute,
  onSensitivityChange,
  onBack,
  onRetry,
  onFinish,
}: GameScreenProps) {
  const [seed] = useState(
    () => Math.floor(Math.random() * 1_000_000_000),
  );
  const game = useGameLoop({
    mode,
    inputMethod,
    sensitivity,
    muted,
    seed,
    onFinish,
  });
  const { snapshot } = game;

  return (
    <div
      ref={game.surfaceRef}
      className="fixed inset-0 touch-none overflow-hidden bg-slate-950 select-none"
      style={{ touchAction: 'none' }}
      role="application"
      aria-label="ゲーム画面"
      onPointerDown={game.onPointerDown}
      onPointerMove={game.onPointerMove}
      onPointerUp={game.onPointerUp}
      onPointerCancel={game.onPointerCancel}
      onLostPointerCapture={game.onLostPointerCapture}
      onContextMenu={(event) => {
        event.preventDefault();
      }}
    >
      <RangeCanvas simRef={game.simRef} weaponRenderer={weaponRenderer} />
      <HudOverlay
        mode={mode}
        totalScore={snapshot.totalScore}
        lastScore={snapshot.lastScore}
        remainingShots={snapshot.remainingShots}
        remainingSeconds={snapshot.remainingSeconds}
        heatRatio={snapshot.heatRatio}
        muted={muted}
        sensitivity={sensitivity}
        onToggleMute={onToggleMute}
        onSensitivityChange={onSensitivityChange}
        onBack={onBack}
        onRetry={onRetry}
      />
    </div>
  );
}

export interface AppProps {
  weaponRenderer?: WeaponRenderer;
}

export default function App({ weaponRenderer }: AppProps) {
  const [phase, setPhase] = useState<Phase>('title');
  const [mode, setMode] = useState<GameMode>('BURST_100');
  const [inputMethod, setInputMethod] = useState<InputMethod>(() =>
    detectInitialInputMethod(),
  );
  const [sensitivity, setSensitivity] = useState<number>(
    TUNING.input.sensitivityDefault,
  );
  const [muted, setMutedState] = useState(false);
  const [runId, setRunId] = useState(0);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [isNewBest, setIsNewBest] = useState(false);

  const bestScore =
    loadHighScores()[getHighScoreKey(mode, inputMethod)] ?? 0;

  const handleToggleMute = useCallback(() => {
    setMutedState((prev) => {
      const next = !prev;
      setMuted(next);
      return next;
    });
  }, []);

  const handleSensitivityChange = useCallback((value: number) => {
    const clamped = Math.min(
      TUNING.input.sensitivityMax,
      Math.max(TUNING.input.sensitivityMin, value),
    );
    setSensitivity(clamped);
  }, []);

  const handleStart = useCallback(() => {
    setRunId((prev) => prev + 1);
    setSummary(null);
    setIsNewBest(false);
    setPhase('playing');
  }, []);

  const handleFinish = useCallback(
    (nextSummary: RunSummary, newBest: boolean) => {
      setSummary(nextSummary);
      setIsNewBest(newBest);
      setPhase('result');
    },
    [],
  );

  const handleRetry = useCallback(() => {
    setRunId((prev) => prev + 1);
    setSummary(null);
    setIsNewBest(false);
    setPhase('playing');
  }, []);

  const handleBackToTitle = useCallback(() => {
    setSummary(null);
    setPhase('title');
  }, []);

  if (phase === 'result' && summary) {
    return (
      <ResultSummary
        summary={summary}
        isNewBest={isNewBest}
        onRetry={handleRetry}
        onTitle={handleBackToTitle}
      />
    );
  }

  if (phase === 'playing') {
    return (
      <GameScreen
        key={runId}
        mode={mode}
        inputMethod={inputMethod}
        sensitivity={sensitivity}
        muted={muted}
        weaponRenderer={weaponRenderer}
        onToggleMute={handleToggleMute}
        onSensitivityChange={handleSensitivityChange}
        onBack={handleBackToTitle}
        onRetry={handleRetry}
        onFinish={handleFinish}
      />
    );
  }

  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-4 overflow-x-hidden bg-slate-950 px-4 py-10 text-slate-100">
      <p className="text-xs tracking-widest text-amber-400">{APP_VERSION}</p>
      <h1 className="text-center text-3xl font-bold sm:text-4xl">
        ミニガン反動制御
      </h1>

      <div
        className="flex flex-wrap justify-center gap-2"
        role="group"
        aria-label="モード"
      >
        {MODE_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={mode === option.value}
            onClick={() => {
              setMode(option.value);
            }}
            className={`rounded-md px-4 py-2 text-sm ${
              mode === option.value
                ? 'bg-amber-400 font-bold text-slate-950'
                : 'bg-slate-800 text-slate-100'
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>

      <div
        className="flex flex-wrap justify-center gap-2"
        role="group"
        aria-label="入力方式"
      >
        {INPUT_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={inputMethod === option.value}
            onClick={() => {
              setInputMethod(option.value);
            }}
            className={`rounded-md px-4 py-2 text-sm ${
              inputMethod === option.value
                ? 'bg-amber-400 font-bold text-slate-950'
                : 'bg-slate-800 text-slate-100'
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>

      <label className="flex items-center gap-2 text-sm text-slate-300">
        <span>感度</span>
        <input
          type="range"
          className="w-36 accent-amber-400"
          aria-label="感度"
          min={TUNING.input.sensitivityMin}
          max={TUNING.input.sensitivityMax}
          step={TUNING.input.sensitivityStep}
          value={sensitivity}
          onChange={(event) => {
            handleSensitivityChange(Number.parseFloat(event.target.value));
          }}
        />
        <span className="tabular-nums">{sensitivity.toFixed(1)}</span>
      </label>

      <p className="text-sm tabular-nums text-slate-300" aria-label="ベストスコア">
        ベスト {formatScore(bestScore)}
      </p>

      <button
        type="button"
        className="rounded-md bg-amber-400 px-8 py-3 text-base font-bold text-slate-950"
        onClick={handleStart}
      >
        スタート
      </button>
    </main>
  );
}
