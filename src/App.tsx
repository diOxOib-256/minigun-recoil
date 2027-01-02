import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent, ReactNode } from 'react';
import HudOverlay from './components/HudOverlay.tsx';
import RangeBackground from './components/RangeBackground.tsx';
import RangeCanvas from './components/RangeCanvas.tsx';
import ResultSummary from './components/ResultSummary.tsx';
import { TUNING } from './config/tuning.ts';
import { setMuted, setVolume } from './engine/audioSynth.ts';
import { formatScore } from './engine/scoringEngine.ts';
import {
  clampCm360,
  clampDpi,
  clampGameSensitivity,
  clampTouchMultiplier,
  clampVerticalFovDeg,
  resolvePcSensitivity,
  SENSITIVITY_GAME_IDS,
  SENSITIVITY_GAME_LABELS,
} from './engine/sensitivity.ts';
import type {
  SensitivityGameId,
  SensitivityMode,
} from './engine/sensitivity.ts';
import type { WeaponRenderer } from './engine/weaponRenderer.ts';
import { useGameLoop } from './hooks/useGameLoop.ts';
import {
  getHighScoreKey,
  loadHighScores,
} from './lib/highScoreStore.ts';
import {
  loadAudioSettings,
  saveAudioSettings,
} from './lib/audioStore.ts';
import type { AudioSettings } from './lib/audioStore.ts';
import {
  loadSensitivitySettings,
  saveSensitivitySettings,
} from './lib/sensitivityStore.ts';
import type { SensitivitySettings } from './lib/sensitivityStore.ts';
import type {
  GameMode,
  HighScoreStore,
  InputMethod,
  RunSummary,
} from './types/scoreAttack.ts';

export const APP_VERSION = 'v0.8.7';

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
  pcRadPerCount: number;
  touchMultiplier: number;
  verticalFovDeg: number;
  muted: boolean;
  weaponRenderer?: WeaponRenderer;
  onBack: () => void;
  onRetry: () => void;
  onFinish: (summary: RunSummary, isNewBest: boolean) => void;
}

function GameScreen({
  mode,
  inputMethod,
  pcRadPerCount,
  touchMultiplier,
  verticalFovDeg,
  muted,
  weaponRenderer,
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
    pcRadPerCount,
    touchMultiplier,
    verticalFovDeg,
    muted,
    seed,
    onFinish,
    onEscapeRetry: onRetry,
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
      <RangeCanvas
        simRef={game.simRef}
        verticalFovDeg={verticalFovDeg}
        weaponRenderer={weaponRenderer}
      />
      <HudOverlay
        mode={mode}
        inputMethod={inputMethod}
        totalScore={snapshot.totalScore}
        lastScore={snapshot.lastScore}
        remainingShots={snapshot.remainingShots}
        remainingSeconds={snapshot.remainingSeconds}
        heatRatio={snapshot.heatRatio}
        hasTriggered={snapshot.hasTriggered}
        pointerLocked={snapshot.pointerLocked}
        lockUnavailable={snapshot.lockUnavailable}
        shootingLocked={snapshot.shootingLocked}
        invalidated={snapshot.invalidated}
        onBack={onBack}
        onRetry={onRetry}
      />
    </div>
  );
}

export interface AppProps {
  weaponRenderer?: WeaponRenderer;
}

const numberInputClass =
  'metal-input min-h-11 w-20 rounded-md px-2.5 py-2 text-sm tabular-nums text-slate-100';

/** 設定ダイアログの1行: 左=固定幅の項目名、右=コントロール（全グループ共通で整列） */
function SettingsRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[5.25rem_minmax(0,1fr)] items-center gap-2 text-sm text-slate-300">
      <span className="whitespace-nowrap">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/**
 * 編集中の文字列ドラフトを持つ数値入力。
 *
 * - 範囲内の有効値なら入力のたびに即時反映する（設定へ即保存）
 * - 空文字・範囲外・入力途中（例: `400` の途中にある `4` や `40`）はドラフトとして
 *   表示を維持するが、設定には反映しないため手入力を妨げない
 * - `onBlur`（および Enter）でクランプして確定し、空・無効入力は元の値へ戻す
 */
interface SensitivityNumberInputProps {
  ariaLabel: string;
  className?: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onCommit: (value: number) => void;
}

function SensitivityNumberInput({
  ariaLabel,
  className,
  min,
  max,
  step,
  value,
  onCommit,
}: SensitivityNumberInputProps) {
  const [draft, setDraft] = useState<string | null>(null);

  const clampToRange = useCallback(
    (parsed: number): number => Math.min(max, Math.max(min, parsed)),
    [max, min],
  );

  const commitClamped = useCallback(
    (raw: string | null) => {
      if (raw === null) {
        return;
      }
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed)) {
        onCommit(clampToRange(parsed));
      }
    },
    [clampToRange, onCommit],
  );

  const handleFocus = (): void => {
    setDraft((prev) => prev ?? String(value));
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const raw = event.target.value;
    setDraft(raw);
    const parsed = Number.parseFloat(raw);
    if (
      Number.isFinite(parsed) &&
      parsed >= min &&
      parsed <= max
    ) {
      onCommit(parsed);
    }
  };

  const handleBlur = (): void => {
    commitClamped(draft);
    setDraft(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      commitClamped(draft ?? String(value));
      setDraft(null);
      event.currentTarget.blur();
    }
  };

  return (
    <input
      type="number"
      className={className ?? numberInputClass}
      aria-label={ariaLabel}
      min={min}
      max={max}
      step={step}
      value={draft ?? String(value)}
      onFocus={handleFocus}
      onChange={handleChange}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    />
  );
}

export default function App({ weaponRenderer }: AppProps) {
  const [phase, setPhase] = useState<Phase>('title');
  const [mode, setMode] = useState<GameMode>('BURST_100');
  const [inputMethod, setInputMethod] = useState<InputMethod>(() =>
    detectInitialInputMethod(),
  );
  const [settings, setSettings] = useState<SensitivitySettings>(() =>
    loadSensitivitySettings(),
  );
  const [audioSettings, setAudioSettings] = useState<AudioSettings>(() =>
    loadAudioSettings(),
  );
  const [bestBeforeRun, setBestBeforeRun] = useState<HighScoreStore>({});
  const [runId, setRunId] = useState(0);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [isNewBest, setIsNewBest] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const settingsCloseRef = useRef<HTMLButtonElement>(null);

  const closeSettings = useCallback(() => {
    setIsSettingsOpen(false);
    settingsButtonRef.current?.focus();
  }, []);

  // 設定パネル表示中は閉じるボタンへフォーカスを移し、Escapeで閉じる
  useEffect(() => {
    if (!isSettingsOpen) {
      return;
    }
    settingsCloseRef.current?.focus();
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        closeSettings();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [closeSettings, isSettingsOpen]);

  // 設定変更のたびに localStorage へ保存する（次回起動時に復元）
  useEffect(() => {
    saveSensitivitySettings(settings);
  }, [settings]);

  // 音設定は localStorage へ保存し、起動時・変更時にシンセへ反映する
  useEffect(() => {
    saveAudioSettings(audioSettings);
    setVolume(audioSettings.volume);
    setMuted(audioSettings.muted);
  }, [audioSettings]);

  const resolvedPc = useMemo(
    () =>
      resolvePcSensitivity({
        mode: settings.pcMode,
        dpi: settings.dpi,
        cm360: settings.cm360,
        gameId: settings.gameId,
        gameSensitivity: settings.gameSensitivities[settings.gameId],
      }),
    [settings],
  );

  const bestScore =
    loadHighScores()[getHighScoreKey(mode, inputMethod)] ?? 0;

  const handleToggleMute = useCallback(() => {
    setAudioSettings((prev) => ({ ...prev, muted: !prev.muted }));
  }, []);

  const handleVolumeChange = useCallback((volume: number) => {
    if (Number.isFinite(volume)) {
      setAudioSettings((prev) => ({ ...prev, volume }));
    }
  }, []);

  const updateSettings = useCallback((patch: Partial<SensitivitySettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handlePcModeChange = useCallback(
    (value: SensitivityMode) => {
      updateSettings({ pcMode: value });
    },
    [updateSettings],
  );

  const handleGameIdChange = useCallback(
    (value: SensitivityGameId) => {
      updateSettings({ gameId: value });
    },
    [updateSettings],
  );

  const handleGameSensitivityChange = useCallback(
    (value: number) => {
      if (!Number.isFinite(value)) {
        return;
      }
      setSettings((prev) => ({
        ...prev,
        gameSensitivities: {
          ...prev.gameSensitivities,
          [prev.gameId]: clampGameSensitivity(
            value,
            prev.gameSensitivities[prev.gameId],
          ),
        },
      }));
    },
    [],
  );

  const handleTouchMultiplierChange = useCallback((value: number) => {
    setSettings((prev) => ({
      ...prev,
      touchMultiplier: clampTouchMultiplier(value),
    }));
  }, []);

  const parseNumber = (raw: string): number | null => {
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) ? value : null;
  };

  const handleStart = useCallback(() => {
    setBestBeforeRun(loadHighScores());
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
    setBestBeforeRun(loadHighScores());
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
        previousBest={
          bestBeforeRun[getHighScoreKey(summary.mode, summary.inputMethod)] ??
          0
        }
        verticalFovDeg={settings.verticalFovDeg}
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
        pcRadPerCount={resolvedPc.radPerCount}
        touchMultiplier={settings.touchMultiplier}
        verticalFovDeg={settings.verticalFovDeg}
        muted={audioSettings.muted}
        weaponRenderer={weaponRenderer}
        onBack={handleBackToTitle}
        onRetry={handleRetry}
        onFinish={handleFinish}
      />
    );
  }

  const isTouch = inputMethod === 'TOUCH_DRAG';
  const currentGameSensitivity = settings.gameSensitivities[settings.gameId];

  return (
    <main className="relative flex h-full flex-col items-center overflow-x-hidden overflow-y-auto touch-pan-y bg-[#0a0f1a] px-4 py-6 text-slate-100">
      <RangeBackground verticalFovDeg={settings.verticalFovDeg} />
      <div className="relative z-10 flex w-full flex-col items-center gap-3">
        <p className="range-title-shadow relative text-xs tracking-widest text-amber-400">{APP_VERSION}</p>
        <h1 className="range-title-shadow relative text-center text-3xl font-bold tracking-wide sm:text-4xl">
          ミニガン反動制御
        </h1>

        <div className="metal-panel flex w-full max-w-sm flex-col items-center gap-3 px-3 py-3">
        <div
          className="metal-inset flex w-full flex-wrap justify-center gap-2 px-2 py-2"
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
              className={`min-h-11 rounded-md px-4 py-2 text-sm ${
                mode === option.value
                  ? 'metal-btn metal-btn--selected font-bold'
                  : 'metal-btn text-slate-100'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          ref={settingsButtonRef}
          className="metal-btn min-h-11 w-full rounded-md px-4 py-2 text-sm text-slate-100"
          aria-haspopup="dialog"
          aria-expanded={isSettingsOpen}
          aria-controls="settings-dialog"
          onClick={() => {
            setIsSettingsOpen(true);
          }}
        >
          設定
        </button>
        </div>

        <div className="metal-panel relative flex flex-col items-center px-5 py-2">
          <span className="text-xs tracking-widest text-slate-400">BEST</span>
          <p
            className="font-mono text-3xl font-bold tabular-nums text-slate-50 sm:text-4xl"
            aria-label={`ベストスコア ${formatScore(bestScore)}`}
          >
            {formatScore(bestScore)}
          </p>
        </div>

        <button
          type="button"
          className="metal-btn metal-btn--primary min-w-44 rounded-lg px-10 py-3.5 text-lg font-bold"
          onClick={handleStart}
        >
          スタート
        </button>
      {isSettingsOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={closeSettings}
        >
          <section
            id="settings-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="設定"
            className="metal-panel flex max-h-[calc(100dvh-2rem)] w-full max-w-sm flex-col gap-3 overflow-y-auto touch-pan-y px-4 py-4"
            onClick={(event) => {
              event.stopPropagation();
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold">設定</h2>
              <button
                type="button"
                ref={settingsCloseRef}
                className="metal-btn min-h-11 rounded-md px-3.5 py-2 text-sm text-slate-100"
                aria-label="設定を閉じる"
                onClick={closeSettings}
              >
                閉じる
              </button>
            </div>
        <section aria-label="設定項目" className="flex w-full flex-col gap-2">
          {/* 入力方式は3ボタンが1行に収まるよう、ラベルを上に置くフル幅のセグメント表示にする */}
          <div className="flex min-w-0 flex-col gap-1.5 text-sm text-slate-300">
            <span className="whitespace-nowrap">入力方式</span>
            <div
              className="metal-inset grid min-w-0 grid-cols-3 gap-1 px-1.5 py-1.5"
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
                  className={`min-h-11 min-w-0 whitespace-nowrap rounded-md px-2 py-2 text-[13px] ${
                    inputMethod === option.value
                      ? 'metal-btn metal-btn--selected font-bold'
                      : 'metal-btn text-slate-100'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          {isTouch ? (
            <SettingsRow label="スマホ感度">
              <div className="flex min-w-0 items-center gap-2">
                <input
                  type="range"
                  className="metal-slider min-w-0 flex-1"
                  aria-label="スマホ感度"
                  min={TUNING.input.touchMultiplierMin}
                  max={TUNING.input.touchMultiplierMax}
                  step={TUNING.input.touchMultiplierStep}
                  value={settings.touchMultiplier}
                  onChange={(event) => {
                    handleTouchMultiplierChange(
                      Number.parseFloat(event.target.value),
                    );
                  }}
                />
                <span className="w-7 shrink-0 text-right tabular-nums">
                  {settings.touchMultiplier.toFixed(1)}
                </span>
              </div>
            </SettingsRow>
          ) : (
            <>
            <SettingsRow label="感度方式">
              <div
                className="metal-inset flex min-w-0 flex-wrap gap-1 px-1.5 py-1.5"
                role="group"
                aria-label="感度方式"
              >
                <button
                  type="button"
                  aria-pressed={settings.pcMode === 'CM360'}
                  onClick={() => {
                    handlePcModeChange('CM360');
                  }}
                  className={`min-h-11 rounded-md px-3 py-2 text-sm ${
                    settings.pcMode === 'CM360'
                      ? 'metal-btn metal-btn--selected font-bold'
                      : 'metal-btn text-slate-100'
                  }`}
                >
                  cm/360
                </button>
                <button
                  type="button"
                  aria-pressed={settings.pcMode === 'GAME'}
                  onClick={() => {
                    handlePcModeChange('GAME');
                  }}
                  className={`min-h-11 rounded-md px-3 py-2 text-sm ${
                    settings.pcMode === 'GAME'
                      ? 'metal-btn metal-btn--selected font-bold'
                      : 'metal-btn text-slate-100'
                  }`}
                >
                  ゲーム換算
                </button>
              </div>
            </SettingsRow>

              <SettingsRow label="DPI">
                <SensitivityNumberInput
                  ariaLabel="DPI"
                  min={TUNING.input.dpiMin}
                  max={TUNING.input.dpiMax}
                  step={50}
                  value={settings.dpi}
                  onCommit={(value) => {
                    updateSettings({ dpi: clampDpi(value) });
                  }}
                />
              </SettingsRow>

              {settings.pcMode === 'CM360' ? (
                <SettingsRow label="cm/360">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <SensitivityNumberInput
                      ariaLabel="cm/360"
                      min={TUNING.input.cm360Min}
                      max={TUNING.input.cm360Max}
                      step={0.5}
                      value={settings.cm360}
                      onCommit={(value) => {
                        updateSettings({ cm360: clampCm360(value) });
                      }}
                    />
                    <span>cm</span>
                  </div>
                </SettingsRow>
              ) : (
                <>
                  <SettingsRow label="ゲーム">
                    <select
                      className="metal-input min-h-11 w-full max-w-full min-w-0 rounded-md px-2.5 py-2 text-sm text-slate-100"
                      aria-label="ゲーム"
                      value={settings.gameId}
                      onChange={(event) => {
                        handleGameIdChange(
                          event.target.value as SensitivityGameId,
                        );
                      }}
                    >
                      {SENSITIVITY_GAME_IDS.map((gameId) => (
                        <option key={gameId} value={gameId}>
                          {SENSITIVITY_GAME_LABELS[gameId]}
                        </option>
                      ))}
                    </select>
                  </SettingsRow>
                  <SettingsRow label="ゲーム感度">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <SensitivityNumberInput
                        ariaLabel="ゲーム感度"
                        min={TUNING.input.gameSensitivityMin}
                        max={TUNING.input.gameSensitivityMax}
                        step={0.01}
                        value={currentGameSensitivity}
                        onCommit={(value) => {
                          handleGameSensitivityChange(value);
                        }}
                      />
                      <span
                        className="tabular-nums"
                        aria-label={`換算 ${resolvedPc.cm360.toFixed(1)} cm/360`}
                      >
                        ≒ {resolvedPc.cm360.toFixed(1)} cm/360
                      </span>
                    </div>
                  </SettingsRow>
                </>
              )}
            </>
          )}

          <SettingsRow label="音量">
            <div className="flex min-w-0 items-center gap-2">
              <input
                type="range"
                className="metal-slider min-w-0 flex-1"
                aria-label="音量"
                min={TUNING.audio.volumeMin}
                max={TUNING.audio.volumeMax}
                step={TUNING.audio.volumeStep}
                value={audioSettings.volume}
                onChange={(event) => {
                  handleVolumeChange(Number.parseFloat(event.target.value));
                }}
              />
              <span className="w-9 shrink-0 text-right tabular-nums">
                {Math.round(audioSettings.volume * 100)}%
              </span>
            </div>
          </SettingsRow>
          <SettingsRow label="音ON・OFF">
            <button
              type="button"
              className={`min-h-11 w-fit rounded-md px-3.5 py-2 text-sm ${
                audioSettings.muted
                  ? 'metal-btn metal-btn--selected font-bold'
                  : 'metal-btn text-slate-100'
              }`}
              aria-label={audioSettings.muted ? '音声オン' : 'ミュート'}
              aria-pressed={audioSettings.muted}
              onClick={handleToggleMute}
            >
              {audioSettings.muted ? '音OFF' : '音ON'}
            </button>
          </SettingsRow>

          <SettingsRow label="垂直FOV">
            <div className="flex min-w-0 items-center gap-2">
              <input
                type="range"
                className="metal-slider min-w-0 flex-1"
                aria-label="垂直FOV"
                min={TUNING.camera.verticalFovMinDeg}
                max={TUNING.camera.verticalFovMaxDeg}
                step={1}
                value={settings.verticalFovDeg}
                onChange={(event) => {
                  const value = parseNumber(event.target.value);
                  if (value !== null) {
                    updateSettings({ verticalFovDeg: clampVerticalFovDeg(value) });
                  }
                }}
              />
              <span className="w-9 shrink-0 text-right tabular-nums">
                {settings.verticalFovDeg}°
              </span>
            </div>
          </SettingsRow>
        </section>
          </section>
        </div>
      ) : null}
      </div>
    </main>
  );
}
