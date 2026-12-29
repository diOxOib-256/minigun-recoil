import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { TUNING } from '../config/tuning.ts';
import {
  playHit as playHitSound,
  playOverheat as playOverheatSound,
  playShot as playShotSound,
  playSpinUp as playSpinUpSound,
  setMuted as setAudioMuted,
  unlockAudio,
} from '../engine/audioSynth.ts';
import {
  RAD_PER_LOGICAL_UNIT,
  centerRayToTargetOffset,
  clampCameraAngles,
  createCamera3D,
  getCameraBasis,
  raycastRoom,
} from '../engine/camera3d.ts';
import type { Vec3 } from '../engine/camera3d.ts';
import { sampleRecoil } from '../engine/recoilPattern.ts';
import {
  createShotRecord,
  summarizeRun,
} from '../engine/scoringEngine.ts';
import { saveHighScore } from '../lib/highScoreStore.ts';
import type {
  GameMode,
  InputMethod,
  RunSummary,
  ShotRecord,
} from '../types/scoreAttack.ts';

/** 着弾痕パーティクル（リングバッファで最大数まで保持） */
export interface ImpactParticle {
  id: number;
  x: number;
  y: number;
  isBullseye: boolean;
  bornAtSec: number;
  /** 的の外側のみ: 背景面へのレイキャスト交点。的上は未設定（従来表示を維持） */
  surfacePoint?: Vec3;
  /** 的の外側のみ: 交点の面法線 */
  surfaceNormal?: Vec3;
}

/** 薬莢パーティクル（リングバッファで最大数まで保持） */
export interface ShellParticle {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  bornAtSec: number;
}

/** ゲームループの内部可変シミュレーション状態（Canvas描画が直接参照する） */
export interface GameSimState {
  mode: GameMode;
  effectiveInputMethod: InputMethod;
  /** 視点 yaw（rad、右向き正）。反動・入力で更新される正本 */
  yawRad: number;
  /** 視点 pitch（rad、上向き正） */
  pitchRad: number;
  /** 垂直FOV（度）。設定変更を描画へ即時反映するため sim にも同期保持する */
  verticalFovDeg: number;
  /** 中心光線の的平面交点から導出した論理座標（scoringEngine 互換用に同期保持） */
  aimX: number;
  aimY: number;
  spinRatio: number;
  barrelSpinRad: number;
  heatRatio: number;
  muzzleFlashRatio: number;
  muzzleTimerSec: number;
  recoilKickOffsetY: number;
  triggerDown: boolean;
  hasTriggered: boolean;
  elapsedSec: number;
  fireAccumulator: number;
  overheatWarned: boolean;
  finished: boolean;
  /** 意図しない中断で無効化されたラン。スコアは記録されず、リセット必須 */
  invalidated: boolean;
  lastScore: number | null;
  totalScore: number;
  /** Pointer Lock 中か（HUD 案内用） */
  pointerLocked: boolean;
  /** requestPointerLock が存在しない等でロック不可が確定したか（フォールバック表示用） */
  lockUnavailable: boolean;
  shots: ShotRecord[];
  impacts: ImpactParticle[];
  shells: ShellParticle[];
}

/** HUD 用の React スナップショット */
export interface GameSnapshot {
  yawRad: number;
  pitchRad: number;
  aimX: number;
  aimY: number;
  spinRatio: number;
  heatRatio: number;
  muzzleFlashRatio: number;
  totalScore: number;
  lastScore: number | null;
  shotsFired: number;
  remainingShots: number;
  remainingSeconds: number;
  effectiveInputMethod: InputMethod;
  finished: boolean;
  /** 撃ち始めて終局まで止められない状態（HUD表示用） */
  shootingLocked: boolean;
  /** 意図しない中断で無効化された状態（HUD表示用） */
  invalidated: boolean;
  /** 撃ち始め済みか（発射案内表示用） */
  hasTriggered: boolean;
  /** Pointer Lock 中か（発射案内表示用） */
  pointerLocked: boolean;
  /** Pointer Lock 不可環境で MOUSE_FREE へ確定フォールバックしたか */
  lockUnavailable: boolean;
}

/** 射撃継続ロックの対象となる最小状態 */
export interface ShootingLockState {
  hasTriggered: boolean;
  finished: boolean;
  invalidated: boolean;
}

/** 撃ち始めてから終局（100発撃ち切り／15秒終了）まで射撃を止められない状態か */
export function isShootingLocked(sim: ShootingLockState): boolean {
  return sim.hasTriggered && !sim.finished && !sim.invalidated;
}

/**
 * トリガー解放。ロック中は無効化されて戻り値 false（射撃は止まらない）。
 * ロック中でない場合のみ停止し true を返す。
 */
export function releaseTrigger(
  sim: ShootingLockState & { triggerDown: boolean; fireAccumulator: number },
): boolean {
  if (isShootingLocked(sim)) {
    return false;
  }
  sim.triggerDown = false;
  sim.fireAccumulator = 0;
  return true;
}

/**
 * 意図しない中断（Pointer Lock解除・タブ非表示・ウィンドウblur・pointercancel）で
 * ランを無効化する。無効化後は発射せず、スコアも記録されない（リセット必須）。
 * 撃ち始める前／終了後は対象外で false。
 */
export function invalidateRun(
  sim: ShootingLockState & { triggerDown: boolean; fireAccumulator: number },
): boolean {
  if (!sim.hasTriggered || sim.finished || sim.invalidated) {
    return false;
  }
  sim.invalidated = true;
  sim.triggerDown = false;
  sim.fireAccumulator = 0;
  return true;
}

/**
 * ラン時計を進める。無効化後は残り時間（TIME_15S）のカウントダウンも止める。
 * 有効な dt の間だけ、撃ち始めたランでのみ経過時間を加算する。
 */
export function advanceRunClock(
  sim: ShootingLockState & { elapsedSec: number },
  dt: number,
): void {
  if (!sim.hasTriggered || sim.invalidated) {
    return;
  }
  if (!Number.isFinite(dt) || dt <= 0) {
    return;
  }
  sim.elapsedSec += dt;
}

/**
 * pointercancel でランを無効化すべきか。主指（activePointer）のキャンセルだけを
 * 対象とし、モバイルのマルチタッチで副指がキャンセルされても無効化しない。
 * activePointer が無い場合は従来どおり対象とする。
 */
export function shouldInvalidateOnPointerCancel(
  activePointerId: number | null,
  eventPointerId: number,
): boolean {
  return activePointerId === null || activePointerId === eventPointerId;
}

/** Esc 直リトライ可否: プレイ中（準備中・発射中・無効化後）のみ。終了済みは対象外。 */
export function shouldRetryOnEscape(sim: { finished: boolean }): boolean {
  return !sim.finished;
}

/**
 * Pointer Lock 解除（Esc でブラウザが先に解除するケース）を直リトライすべきか。
 * 意図的解除（終局・破棄）・終了済み・リトライ済み・ロック中でなかった場合は対象外。
 */
export function shouldRetryOnPointerLockExit(state: {
  wasLocked: boolean;
  finished: boolean;
  intentionalExit: boolean;
  alreadyRetried: boolean;
}): boolean {
  return (
    state.wasLocked &&
    !state.finished &&
    !state.intentionalExit &&
    !state.alreadyRetried
  );
}

/**
 * pointerdown の動作: マウスロック希望かつ未ロックかつロック可能ならロック取得のみ
 * （そのクリックでは発射しない）。それ以外（ロック中・ロック不可・他入力）は発射。
 */
export function pointerDownActionFor(state: {
  desiredInputMethod: InputMethod;
  pointerType: string;
  pointerLocked: boolean;
  lockUnavailable: boolean;
}): 'request-lock' | 'trigger' {
  if (
    state.desiredInputMethod === 'MOUSE_LOCK' &&
    state.pointerType === 'mouse' &&
    !state.pointerLocked &&
    !state.lockUnavailable
  ) {
    return 'request-lock';
  }
  return 'trigger';
}

/** ロック要求失敗時の扱い。自動要求（ジェスチャーなし）の失敗では入力区分を維持する。 */
export type LockRequestFailureOutcome = 'fallback-free' | 'keep-lock';

/**
 * ロック要求失敗の適用:
 * - requestPointerLock API 非対応: ロック不可を確定しフリーへフォールバック
 * - 実クリックからの明示的要求の失敗: フリーへフォールバック
 * - 自動要求（マウント時・ジェスチャーなし）の失敗: MOUSE_LOCK のまま維持し
 *   「クリックでロック」導線を出す（区分混在と再ロック不能を防ぐ）
 */
export function applyLockRequestFailure(
  sim: Pick<GameSimState, 'effectiveInputMethod' | 'lockUnavailable'>,
  failure: { fromUserClick: boolean; apiAvailable: boolean },
): LockRequestFailureOutcome {
  if (!failure.apiAvailable) {
    sim.lockUnavailable = true;
    sim.effectiveInputMethod = 'MOUSE_FREE';
    return 'fallback-free';
  }
  if (failure.fromUserClick) {
    // フリー確定後に次クリックがロック再試行で止まらないようロック不可を明示する
    sim.lockUnavailable = true;
    sim.effectiveInputMethod = 'MOUSE_FREE';
    return 'fallback-free';
  }
  return 'keep-lock';
}

/** ロック成功時の適用: 希望入力がマウスロックなら区分を MOUSE_LOCK へ復元する（防御）。 */
export function applyLockAcquired(
  sim: Pick<GameSimState, 'effectiveInputMethod' | 'pointerLocked'>,
  desiredInputMethod: InputMethod,
): void {
  if (desiredInputMethod === 'MOUSE_LOCK') {
    sim.effectiveInputMethod = 'MOUSE_LOCK';
  }
  sim.pointerLocked = true;
}

export interface UseGameLoopOptions {
  mode: GameMode;
  inputMethod: InputMethod;
  /** PC 感度: マウス 1 カウントあたりの回転角（rad/count、cm/360 基準） */
  pcRadPerCount: number;
  /** スマホ（タッチドラッグ）倍率。PC 感度とは独立 */
  touchMultiplier: number;
  /** 垂直FOV（度）。RangeCanvas がリアルタイムに参照する */
  verticalFovDeg: number;
  muted: boolean;
  seed: number;
  onFinish: (summary: RunSummary, isNewBest: boolean) => void;
  /** Esc 押下（keydown / Pointer Lock解除）で確認なしにランを破棄してリトライする */
  onEscapeRetry?: () => void;
}

export interface UseGameLoopReturn {
  surfaceRef: RefObject<HTMLDivElement | null>;
  simRef: RefObject<GameSimState>;
  snapshot: GameSnapshot;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onLostPointerCapture: (event: ReactPointerEvent<HTMLDivElement>) => void;
}

/** 薬莢の表示寿命（秒）。描画上の演出定数。 */
const SHELL_LIFE_SECONDS = 0.85;
/** 薬莢の重力（論理座標/s²）は的半径から導出する係数。 */
const SHELL_GRAVITY_FACTOR = 2.4;
/** 薬莢の初速下限（論理座標/s） */
const SHELL_INITIAL_SPEED = 150;

function roundScoreValue(value: number): number {
  const factor = 10 ** TUNING.scoring.scoreDecimals;
  return Math.round(value * factor) / factor;
}

/** 視点角をクランプし、中心光線の的平面交点から論理座標 aimX/aimY を再導出する。 */
function clampAim(sim: GameSimState): void {
  const clamped = clampCameraAngles(sim.yawRad, sim.pitchRad);
  sim.yawRad = clamped.yawRad;
  sim.pitchRad = clamped.pitchRad;
  const offset = centerRayToTargetOffset(
    createCamera3D({ yawRad: sim.yawRad, pitchRad: sim.pitchRad }),
  );
  sim.aimX = offset.offsetX;
  sim.aimY = offset.offsetY;
}

function remainingSecondsFor(sim: GameSimState): number {
  const duration = TUNING.firing.timeModeDurationSeconds;
  if (!sim.hasTriggered) {
    return duration;
  }
  return Math.max(0, duration - sim.elapsedSec);
}

function toSnapshot(sim: GameSimState): GameSnapshot {
  return {
    yawRad: sim.yawRad,
    pitchRad: sim.pitchRad,
    aimX: sim.aimX,
    aimY: sim.aimY,
    spinRatio: sim.spinRatio,
    heatRatio: sim.heatRatio,
    muzzleFlashRatio: sim.muzzleFlashRatio,
    totalScore: sim.totalScore,
    lastScore: sim.lastScore,
    shotsFired: sim.shots.length,
    remainingShots: Math.max(
      0,
      TUNING.firing.burstShotCount - sim.shots.length,
    ),
    remainingSeconds: remainingSecondsFor(sim),
    effectiveInputMethod: sim.effectiveInputMethod,
    finished: sim.finished,
    shootingLocked: isShootingLocked(sim),
    invalidated: sim.invalidated,
    hasTriggered: sim.hasTriggered,
    pointerLocked: sim.pointerLocked,
    lockUnavailable: sim.lockUnavailable,
  };
}

export function createInitialSim(options: UseGameLoopOptions): GameSimState {
  return {
    mode: options.mode,
    effectiveInputMethod: options.inputMethod,
    yawRad: 0,
    pitchRad: 0,
    verticalFovDeg: options.verticalFovDeg,
    aimX: 0,
    aimY: 0,
    spinRatio: 0,
    barrelSpinRad: 0,
    heatRatio: 0,
    muzzleFlashRatio: 0,
    muzzleTimerSec: 0,
    recoilKickOffsetY: 0,
    triggerDown: false,
    hasTriggered: false,
    elapsedSec: 0,
    fireAccumulator: 0,
    overheatWarned: false,
    finished: false,
    invalidated: false,
    lastScore: null,
    totalScore: 0,
    pointerLocked: false,
    lockUnavailable: false,
    shots: [],
    impacts: [],
    shells: [],
  };
}

export function useGameLoop(options: UseGameLoopOptions): UseGameLoopReturn {
  const simRef = useRef<GameSimState | null>(null);
  if (simRef.current === null) {
    simRef.current = createInitialSim(options);
  }

  const [snapshot, setSnapshot] = useState<GameSnapshot>(() =>
    toSnapshot(simRef.current as GameSimState),
  );

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const settingsRef = useRef({
    pcRadPerCount: options.pcRadPerCount,
    touchMultiplier: options.touchMultiplier,
    verticalFovDeg: options.verticalFovDeg,
    inputMethod: options.inputMethod,
    seed: options.seed,
  });
  settingsRef.current = {
    pcRadPerCount: options.pcRadPerCount,
    touchMultiplier: options.touchMultiplier,
    verticalFovDeg: options.verticalFovDeg,
    inputMethod: options.inputMethod,
    seed: options.seed,
  };
  // FOV は描画参照用に sim へも同期する（プレイ中変更も即時反映）
  if (simRef.current) {
    simRef.current.verticalFovDeg = options.verticalFovDeg;
  }
  const onFinishRef = useRef(options.onFinish);
  onFinishRef.current = options.onFinish;

  const lastPosRef = useRef<{ x: number; y: number } | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const particleSeqRef = useRef(0);
  const lockRequestedRef = useRef(false);
  const lockRequestFromClickRef = useRef(false);
  const lockRequestSeqRef = useRef(0);
  const lockActiveRef = useRef(false);
  const intentionalUnlockRef = useRef(false);
  const escapeRetryDoneRef = useRef(false);
  const onEscapeRetryRef = useRef(options.onEscapeRetry);
  onEscapeRetryRef.current = options.onEscapeRetry;

  // ミュート同期
  useEffect(() => {
    setAudioMuted(options.muted);
  }, [options.muted]);

  const syncSnapshot = useCallback(() => {
    const sim = simRef.current;
    if (sim) {
      setSnapshot(toSnapshot(sim));
    }
  }, []);

  const fallbackToFree = useCallback(() => {
    const sim = simRef.current;
    if (!sim || sim.finished) {
      return;
    }
    if (sim.effectiveInputMethod !== 'MOUSE_FREE') {
      sim.effectiveInputMethod = 'MOUSE_FREE';
    }
    lockActiveRef.current = false;
    sim.pointerLocked = false;
    lastPosRef.current = null;
    setSnapshot(toSnapshot(sim));
  }, []);

  /** 意図しない中断で進行中のランを無効化する（スコア不正防止）。変化時のみ通知する */
  const invalidateIfActive = useCallback(() => {
    const sim = simRef.current;
    if (!sim) {
      return;
    }
    if (invalidateRun(sim)) {
      lastPosRef.current = null;
      setSnapshot(toSnapshot(sim));
    }
  }, []);

  const exitPointerLockIfHeld = useCallback(() => {
    try {
      const el = surfaceRef.current;
      if (
        el &&
        typeof document !== 'undefined' &&
        document.pointerLockElement === el &&
        typeof document.exitPointerLock === 'function'
      ) {
        intentionalUnlockRef.current = true;
        document.exitPointerLock();
      }
    } catch {
      // 無視する
    }
  }, []);

  /** ロック要求失敗を種類別に処理する（自動要求の失敗では区分を維持する） */
  const handleLockRequestFailure = useCallback(
    (fromUserClick: boolean, apiAvailable: boolean) => {
      lockRequestedRef.current = false;
      lockRequestFromClickRef.current = false;
      const sim = simRef.current;
      if (!sim || sim.finished) {
        return;
      }
      const outcome = applyLockRequestFailure(sim, {
        fromUserClick,
        apiAvailable,
      });
      if (outcome === 'fallback-free') {
        fallbackToFree();
      } else {
        // MOUSE_LOCK のまま維持（「クリックでロック」導線を表示）
        setSnapshot(toSnapshot(sim));
      }
    },
    [fallbackToFree],
  );

  const tryRequestPointerLock = useCallback(
    (requestOptions?: { fromUserClick?: boolean }) => {
      const fromUserClick = requestOptions?.fromUserClick ?? false;
      const el = surfaceRef.current;
      if (!el || typeof el.requestPointerLock !== 'function') {
        handleLockRequestFailure(fromUserClick, false);
        return;
      }
      lockRequestedRef.current = true;
      lockRequestFromClickRef.current = fromUserClick;
      const requestSeq = ++lockRequestSeqRef.current;
      try {
        const request = el.requestPointerLock as () => unknown;
        const result: unknown = request.call(el);
        if (result instanceof Promise) {
          void result.catch(() => {
            // 古い要求の遅延した拒否で新しい要求／ロック状態を壊さない
            if (lockRequestSeqRef.current === requestSeq) {
              handleLockRequestFailure(fromUserClick, true);
            }
          });
        }
      } catch {
        handleLockRequestFailure(fromUserClick, true);
      }
    },
    [handleLockRequestFailure],
  );

  /** Esc による直リトライ（重複発火を1回に抑制し、途中スコアは保存しない） */
  const retryOnEscape = useCallback(() => {
    const sim = simRef.current;
    if (!sim || escapeRetryDoneRef.current || !shouldRetryOnEscape(sim)) {
      return;
    }
    escapeRetryDoneRef.current = true;
    intentionalUnlockRef.current = true;
    sim.triggerDown = false;
    sim.fireAccumulator = 0;
    exitPointerLockIfHeld();
    onEscapeRetryRef.current?.();
  }, [exitPointerLockIfHeld]);

  // スタート時点（マウント時）で Pointer Lock に入る。自動要求の失敗時は区分を維持し
  // 「クリックでロック」導線を出す（ジェスチャーなし要求はブラウザに拒否されうるため）
  useEffect(() => {
    if (options.inputMethod === 'MOUSE_LOCK') {
      tryRequestPointerLock();
    }
    // マウント時のみ（設定はラン生成時に固定）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pointer Lock の拒否・解除を自動フォールバック
  useEffect(() => {
    if (typeof document === 'undefined') {
      return undefined;
    }
    const handleChange = (): void => {
      const el = surfaceRef.current;
      const sim = simRef.current;
      if (el && document.pointerLockElement === el) {
        lockActiveRef.current = true;
        // 再ロック時は前回の意図的解除／リトライ抑制を解除する
        intentionalUnlockRef.current = false;
        escapeRetryDoneRef.current = false;
        if (sim) {
          applyLockAcquired(sim, settingsRef.current.inputMethod);
          setSnapshot(toSnapshot(sim));
        }
        return;
      }
      if (lockActiveRef.current) {
        lockActiveRef.current = false;
        if (sim) {
          sim.pointerLocked = false;
        }
        // Esc でブラウザが先にロック解除するケース: 確認なしで直リトライ
        // （終局等の意図的解除は retryOnEscape / finishRun 側で除外済み）
        if (
          sim &&
          shouldRetryOnPointerLockExit({
            wasLocked: true,
            finished: sim.finished,
            intentionalExit: intentionalUnlockRef.current,
            alreadyRetried: escapeRetryDoneRef.current,
          })
        ) {
          retryOnEscape();
          return;
        }
        if (!intentionalUnlockRef.current) {
          invalidateIfActive();
        }
        fallbackToFree();
      }
    };
    const handleError = (): void => {
      if (lockRequestedRef.current) {
        handleLockRequestFailure(lockRequestFromClickRef.current, true);
      }
    };
    document.addEventListener('pointerlockchange', handleChange);
    document.addEventListener('pointerlockerror', handleError);
    return () => {
      document.removeEventListener('pointerlockchange', handleChange);
      document.removeEventListener('pointerlockerror', handleError);
    };
  }, [fallbackToFree, handleLockRequestFailure, invalidateIfActive, retryOnEscape]);

  // Esc キー（ロック外・キーイベントが届く環境）で直リトライ。
  // Pointer Lock 中はブラウザが先に解除しこちらの keydown が来ない場合があるため、
  // そのケースは pointerlockchange 側で処理する（二重発火は retryOnEscape で抑制）。
  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.repeat) {
        return;
      }
      retryOnEscape();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [retryOnEscape]);

  // タブ非表示・ウィンドウblurによる中断は進行中のランを無効化する
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      return undefined;
    }
    const handleVisibility = (): void => {
      if (document.hidden) {
        invalidateIfActive();
      }
    };
    const handleBlur = (): void => {
      invalidateIfActive();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('blur', handleBlur);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('blur', handleBlur);
    };
  }, [invalidateIfActive]);

  const finishRun = useCallback(() => {
    const sim = simRef.current;
    if (!sim || sim.finished || sim.invalidated) {
      return;
    }
    sim.finished = true;
    sim.triggerDown = false;
    const summary = summarizeRun({
      mode: sim.mode,
      inputMethod: sim.effectiveInputMethod,
      shots: sim.shots,
      maxPossibleScore:
        sim.mode === 'BURST_100'
          ? TUNING.firing.burstShotCount * TUNING.scoring.maxShotScore
          : undefined,
    });
    const isNewBest = saveHighScore(
      sim.mode,
      sim.effectiveInputMethod,
      summary.totalScore,
    );
    exitPointerLockIfHeld();
    setSnapshot(toSnapshot(sim));
    onFinishRef.current(summary, isNewBest);
  }, [exitPointerLockIfHeld]);

  const fireOneShot = useCallback(() => {
    const sim = simRef.current;
    if (!sim || sim.finished) {
      return;
    }
    const shotIndex = sim.shots.length;
    const sample = sampleRecoil(
      shotIndex,
      sim.heatRatio,
      settingsRef.current.seed,
    );
    // 反動は論理座標を直接動かさず、視点 (yaw/pitch) 自体を押し上げる
    // kickY は負（上方向）のため pitch は増加し、kickX の符号で yaw がスウェイする。
    sim.yawRad += sample.kickX * RAD_PER_LOGICAL_UNIT;
    sim.pitchRad -= sample.kickY * RAD_PER_LOGICAL_UNIT;
    clampAim(sim);

    const record = createShotRecord(
      shotIndex,
      Math.round(sim.elapsedSec * 1000),
      sim.aimX,
      sim.aimY,
      TUNING.target.targetRadius,
    );
    sim.shots.push(record);
    sim.totalScore = roundScoreValue(sim.totalScore + record.score);
    sim.lastScore = record.score;

    sim.heatRatio = Math.min(
      1,
      sim.heatRatio + TUNING.heat.heatPerShot,
    );
    if (sim.heatRatio >= TUNING.heat.overheatThreshold) {
      if (!sim.overheatWarned) {
        sim.overheatWarned = true;
        playOverheatSound();
      }
    } else {
      sim.overheatWarned = false;
    }

    playShotSound();
    // 命中音は命中時のみ再生し、中心からの距離を音程・音色へ反映する
    if (record.score > 0) {
      playHitSound(
        record.isBullseye,
        record.distanceFromCenter / TUNING.target.targetRadius,
      );
    }

    sim.muzzleTimerSec = TUNING.particles.muzzleFlashSeconds;
    sim.muzzleFlashRatio = 1;
    const kickCap = Math.abs(TUNING.recoil.baseLiftY) * 3;
    sim.recoilKickOffsetY = Math.min(
      kickCap,
      sim.recoilKickOffsetY + Math.abs(sample.kickY),
    );

    // 的の外側は背景面への交点と法線を固定する（面上の円として透視変形表示するため）。
    // 的の上（半径内）は従来表示を維持し、交点は付けない。
    let surfacePoint: Vec3 | undefined;
    let surfaceNormal: Vec3 | undefined;
    if (record.distanceFromCenter > TUNING.target.targetRadius) {
      const basis = getCameraBasis({ yawRad: sim.yawRad, pitchRad: sim.pitchRad });
      const cam = createCamera3D({ yawRad: sim.yawRad, pitchRad: sim.pitchRad });
      const hit = raycastRoom(cam.position, basis.forward);
      if (hit) {
        surfacePoint = hit.point;
        surfaceNormal = hit.normal;
      }
    }

    particleSeqRef.current += 1;
    sim.impacts.push({
      id: particleSeqRef.current,
      x: record.offsetX,
      y: record.offsetY,
      isBullseye: record.isBullseye,
      bornAtSec: sim.elapsedSec,
      ...(surfacePoint && surfaceNormal
        ? { surfacePoint, surfaceNormal }
        : {}),
    });
    while (sim.impacts.length > TUNING.particles.maxImpactParticles) {
      sim.impacts.shift();
    }

    particleSeqRef.current += 1;
    sim.shells.push({
      id: particleSeqRef.current,
      x: (Math.random() * 2 - 1) * TUNING.target.targetRadius * 0.05,
      y: TUNING.target.targetRadius * 1.3,
      vx:
        (Math.random() * 2 - 1) * SHELL_INITIAL_SPEED * 0.6 +
        SHELL_INITIAL_SPEED * 0.25,
      vy: -(SHELL_INITIAL_SPEED * (0.8 + Math.random() * 0.5)),
      bornAtSec: sim.elapsedSec,
    });
    while (sim.shells.length > TUNING.particles.maxShellParticles) {
      sim.shells.shift();
    }
  }, []);

  const stepSimulation = useCallback(
    (rawDt: number) => {
      const sim = simRef.current;
      if (!sim || sim.finished) {
        return;
      }
      const dt = Math.min(
        Number.isFinite(rawDt) && rawDt > 0 ? rawDt : 0,
        TUNING.firing.maxDtSeconds,
      );
      if (dt <= 0) {
        return;
      }

      // 無効化後は TIME_15S のカウントダウンも止める（advanceRunClock が保証）
      advanceRunClock(sim, dt);

      // 常時冷却（発射時の加熱は fireOneShot 側で加算）
      sim.heatRatio = Math.max(
        0,
        sim.heatRatio - TUNING.heat.heatCoolPerSecond * dt,
      );

      // バレル累積回転角（スピンアップ〜連射〜減速まで連続回転）
      if (sim.spinRatio > 0) {
        sim.barrelSpinRad =
          (sim.barrelSpinRad +
            dt * sim.spinRatio * TUNING.firing.barrelSpinRadPerSecond) %
          (Math.PI * 200);
      }

      if (sim.triggerDown) {
        if (sim.spinRatio < 1) {
          sim.spinRatio = Math.min(
            1,
            sim.spinRatio + dt / TUNING.firing.spinUpSeconds,
          );
          if (sim.spinRatio >= 1) {
            sim.fireAccumulator = 0;
          }
        } else {
          sim.fireAccumulator += dt * TUNING.firing.fireRatePerSecond;
          while (sim.fireAccumulator >= 1) {
            sim.fireAccumulator -= 1;
            fireOneShot();
            if (sim.finished) {
              return;
            }
            if (
              sim.mode === 'BURST_100' &&
              sim.shots.length >= TUNING.firing.burstShotCount
            ) {
              finishRun();
              return;
            }
          }
        }
      } else {
        sim.spinRatio = Math.max(
          0,
          sim.spinRatio - dt / TUNING.firing.spinUpSeconds,
        );
        sim.fireAccumulator = 0;
      }

      if (sim.muzzleTimerSec > 0) {
        sim.muzzleTimerSec -= dt;
        sim.muzzleFlashRatio = Math.max(
          0,
          sim.muzzleTimerSec / TUNING.particles.muzzleFlashSeconds,
        );
      } else {
        sim.muzzleFlashRatio = 0;
      }

      // 反動オフセットの減衰
      const decay =
        1 - (dt / TUNING.particles.muzzleFlashSeconds) * 0.4;
      sim.recoilKickOffsetY = Math.max(
        0,
        sim.recoilKickOffsetY * Math.max(0, decay),
      );

      // 薬莢パーティクル更新
      const gravity = TUNING.target.targetRadius * SHELL_GRAVITY_FACTOR;
      if (sim.shells.length > 0) {
        sim.shells = sim.shells.filter(
          (shell) => sim.elapsedSec - shell.bornAtSec <= SHELL_LIFE_SECONDS,
        );
        for (const shell of sim.shells) {
          shell.vy += gravity * dt;
          shell.x += shell.vx * dt;
          shell.y += shell.vy * dt;
        }
      }

      if (
        sim.mode === 'TIME_15S' &&
        sim.hasTriggered &&
        sim.elapsedSec >= TUNING.firing.timeModeDurationSeconds
      ) {
        finishRun();
      }
    },
    [fireOneShot, finishRun],
  );

  // 固定上限クランプ付き RAF ループ
  useEffect(() => {
    let rafId = 0;
    let lastTs: number | null = null;
    const tick = (now: number): void => {
      if (lastTs === null) {
        lastTs = now;
      }
      const rawDt = (now - lastTs) / 1000;
      lastTs = now;
      stepSimulation(rawDt);
      syncSnapshot();
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      exitPointerLockIfHeld();
    };
  }, [stepSimulation, syncSnapshot, exitPointerLockIfHeld]);

  const triggerPress = useCallback(() => {
    const sim = simRef.current;
    if (!sim || sim.finished || sim.invalidated) {
      return;
    }
    unlockAudio();
    if (!sim.triggerDown) {
      sim.triggerDown = true;
      if (!sim.hasTriggered) {
        sim.hasTriggered = true;
        sim.elapsedSec = 0;
      }
      if (sim.spinRatio < 1) {
        playSpinUpSound(TUNING.firing.spinUpSeconds);
      }
    }
    setSnapshot(toSnapshot(sim));
  }, []);

  const triggerRelease = useCallback(() => {
    const sim = simRef.current;
    if (!sim) {
      return;
    }
    // 撃ち始めたランは終局まで止められない（releaseTrigger がロック中は無効化する）。
    // 途中でやめる場合は HUD のリトライ／戻る（リセット）でのみランが破棄される。
    if (releaseTrigger(sim)) {
      setSnapshot(toSnapshot(sim));
    }
  }, []);

  const applyAimDelta = useCallback(
    (dx: number, dy: number, radPerUnit: number) => {
      const sim = simRef.current;
      if (!sim || sim.finished) {
        return;
      }
      if (
        !Number.isFinite(dx) ||
        !Number.isFinite(dy) ||
        !Number.isFinite(radPerUnit) ||
        radPerUnit <= 0
      ) {
        return;
      }
      // 入力変位（マウスはカウント、タッチは px）へ rad/count（PC）または
      // rad/px（スマホ倍率換算）を直接乗じて yaw/pitch へ反映する。
      // 下へ動かす（dy 正）と視点は下がる（pitch 減少）。
      sim.yawRad += dx * radPerUnit;
      sim.pitchRad -= dy * radPerUnit;
      clampAim(sim);
      setSnapshot(toSnapshot(sim));
    },
    [],
  );

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const sim = simRef.current;
      if (!sim || sim.finished) {
        return;
      }
      lastPosRef.current = { x: event.clientX, y: event.clientY };
      activePointerIdRef.current = event.pointerId;
      if (event.pointerType === 'touch') {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // キャプチャ不可でもドラッグは継続する
        }
      }
      const action = pointerDownActionFor({
        desiredInputMethod: settingsRef.current.inputMethod,
        pointerType: event.pointerType,
        pointerLocked:
          typeof document !== 'undefined' &&
          surfaceRef.current !== null &&
          document.pointerLockElement === surfaceRef.current,
        lockUnavailable: sim.lockUnavailable,
      });
      if (action === 'request-lock') {
        // ロック取得のためのクリックでは発射せず、視点ロック後に次クリックで発射する
        tryRequestPointerLock({ fromUserClick: true });
        // requestPointerLock が存在しない環境では tryRequestPointerLock 内で
        // フリーへ確定フォールバックするため、その場合はこのクリックで発射する
        if (simRef.current?.lockUnavailable) {
          triggerPress();
        }
        return;
      }
      triggerPress();
    },
    [triggerPress, tryRequestPointerLock],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const sim = simRef.current;
      if (!sim || sim.finished) {
        return;
      }
      const { pcRadPerCount, touchMultiplier } = settingsRef.current;

      if (sim.effectiveInputMethod === 'MOUSE_LOCK') {
        const el = surfaceRef.current;
        if (
          el &&
          typeof document !== 'undefined' &&
          document.pointerLockElement === el
        ) {
          const movementX =
            typeof event.movementX === 'number' ? event.movementX : 0;
          const movementY =
            typeof event.movementY === 'number' ? event.movementY : 0;
          // PC（cm/360 基準）の radPerCount をそのまま yaw/pitch へ反映する
          applyAimDelta(movementX, movementY, pcRadPerCount);
        }
        lastPosRef.current = { x: event.clientX, y: event.clientY };
        return;
      }

      const last = lastPosRef.current;
      if (!last) {
        lastPosRef.current = { x: event.clientX, y: event.clientY };
        return;
      }
      const dx = event.clientX - last.x;
      const dy = event.clientY - last.y;
      lastPosRef.current = { x: event.clientX, y: event.clientY };

      if (sim.effectiveInputMethod === 'TOUCH_DRAG') {
        if (
          activePointerIdRef.current !== null &&
          activePointerIdRef.current !== event.pointerId
        ) {
          return;
        }
        // スマホは PC 設定と分離した倍率スライダー値のみで換算する
        applyAimDelta(
          dx,
          dy,
          touchMultiplier * TUNING.input.touchScale * RAD_PER_LOGICAL_UNIT,
        );
        return;
      }

      // MOUSE_FREE: ドラッグ/移動の相対変位にも PC の radPerCount を適用する
      applyAimDelta(dx, dy, pcRadPerCount);
    },
    [applyAimDelta],
  );

  const handlePointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (
        activePointerIdRef.current === null ||
        activePointerIdRef.current === event.pointerId
      ) {
        activePointerIdRef.current = null;
        triggerRelease();
      }
      if (event.pointerType === 'touch') {
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // キャプチャされていなくても無視する
        }
      }
    },
    [triggerRelease],
  );

  // システム都合のキャンセルは意図しない中断としてランを無効化する
  // （通常の指離しは pointerup 側で処理され、こちらには来ない）
  const onPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      // 主指のキャンセルのみ無効化対象（副指のキャンセルではランを無効化しない）
      if (shouldInvalidateOnPointerCancel(activePointerIdRef.current, event.pointerId)) {
        invalidateIfActive();
      }
      handlePointerEnd(event);
    },
    [handlePointerEnd, invalidateIfActive],
  );

  const onLostPointerCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (
        activePointerIdRef.current === null ||
        activePointerIdRef.current === event.pointerId
      ) {
        activePointerIdRef.current = null;
        lastPosRef.current = null;
        triggerRelease();
      }
    },
    [triggerRelease],
  );

  return {
    surfaceRef,
    simRef: simRef as RefObject<GameSimState>,
    snapshot,
    onPointerDown,
    onPointerMove,
    onPointerUp: handlePointerEnd,
    onPointerCancel,
    onLostPointerCapture,
  };
}
