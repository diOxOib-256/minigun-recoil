import { describe, expect, it } from 'vitest';
import {
  advanceRunClock,
  applyLockAcquired,
  applyLockRequestFailure,
  createInitialSim,
  invalidateRun,
  isShootingLocked,
  pointerDownActionFor,
  releaseTrigger,
  shouldInvalidateOnPointerCancel,
  shouldRetryOnEscape,
  shouldRetryOnPointerLockExit,
} from './useGameLoop.ts';

type SimLike = {
  hasTriggered: boolean;
  finished: boolean;
  invalidated: boolean;
  triggerDown: boolean;
  fireAccumulator: number;
};

const sim = (patch: Partial<SimLike> = {}): SimLike => ({
  hasTriggered: false,
  finished: false,
  invalidated: false,
  triggerDown: false,
  fireAccumulator: 0,
  ...patch,
});

describe('射撃継続ロック', () => {
  it('撃つ前はロックされず、解放で停止できる', () => {
    const s = sim({ triggerDown: true, fireAccumulator: 0.5 });
    expect(isShootingLocked(s)).toBe(false);
    expect(releaseTrigger(s)).toBe(true);
    expect(s.triggerDown).toBe(false);
    expect(s.fireAccumulator).toBe(0);
  });

  it('撃ち始めたランは終局まで解放しても止まらない', () => {
    const s = sim({ hasTriggered: true, triggerDown: true, fireAccumulator: 0.5 });
    expect(isShootingLocked(s)).toBe(true);
    expect(releaseTrigger(s)).toBe(false);
    expect(s.triggerDown).toBe(true);
  });

  it('終了済みランはロック対象外', () => {
    const s = sim({ hasTriggered: true, finished: true, triggerDown: true });
    expect(isShootingLocked(s)).toBe(false);
    expect(releaseTrigger(s)).toBe(true);
  });
});

describe('意図しない中断の無効化', () => {
  it('進行中ランを無効化し発射を止める', () => {
    const s = sim({ hasTriggered: true, triggerDown: true, fireAccumulator: 0.5 });
    expect(invalidateRun(s)).toBe(true);
    expect(s.invalidated).toBe(true);
    expect(s.triggerDown).toBe(false);
    expect(isShootingLocked(s)).toBe(false);
    // 無効化後は二重に無効化されない
    expect(invalidateRun(s)).toBe(false);
  });

  it('撃つ前・終了後は無効化しない', () => {
    expect(invalidateRun(sim())).toBe(false);
    expect(invalidateRun(sim({ hasTriggered: true, finished: true }))).toBe(false);
  });
});

describe('無効化後のラン時計停止（Minor 2）', () => {
  const clockSim = (patch: Partial<{ hasTriggered: boolean; invalidated: boolean; elapsedSec: number }> = {}) => ({
    hasTriggered: true,
    finished: false,
    invalidated: false,
    elapsedSec: 3,
    ...patch,
  });

  it('進行中ランでは経過時間が進む', () => {
    const s = clockSim();
    advanceRunClock(s, 0.5);
    expect(s.elapsedSec).toBeCloseTo(3.5);
  });

  it('無効化後は経過時間が止まる（TIME_15S カウントダウン停止）', () => {
    const s = clockSim({ invalidated: true });
    advanceRunClock(s, 0.5);
    advanceRunClock(s, 1);
    expect(s.elapsedSec).toBe(3);
  });

  it('撃つ前は時計が進まない', () => {
    const s = clockSim({ hasTriggered: false, elapsedSec: 0 });
    advanceRunClock(s, 0.5);
    expect(s.elapsedSec).toBe(0);
  });
});

describe('pointercancel の対象ポインタ判定（Minor 1）', () => {
  it('主指のキャンセルは無効化対象', () => {
    expect(shouldInvalidateOnPointerCancel(7, 7)).toBe(true);
  });

  it('副指のキャンセルは無効化対象外', () => {
    expect(shouldInvalidateOnPointerCancel(7, 9)).toBe(false);
  });

  it('activePointer が無い場合は対象とする', () => {
    expect(shouldInvalidateOnPointerCancel(null, 9)).toBe(true);
  });
});

describe('Esc直リトライの判定', () => {
  it('準備中・発射中・無効化後はリトライ対象、終了済みは対象外', () => {
    expect(shouldRetryOnEscape({ finished: false })).toBe(true);
    expect(shouldRetryOnEscape({ finished: true })).toBe(false);
  });

  it('Pointer Lock解除のリトライは終了済み・意図的解除・リトライ済み・未ロック時に対象外', () => {
    const base = {
      wasLocked: true,
      finished: false,
      intentionalExit: false,
      alreadyRetried: false,
    };
    expect(shouldRetryOnPointerLockExit(base)).toBe(true);
    expect(shouldRetryOnPointerLockExit({ ...base, wasLocked: false })).toBe(false);
    expect(shouldRetryOnPointerLockExit({ ...base, finished: true })).toBe(false);
    expect(shouldRetryOnPointerLockExit({ ...base, intentionalExit: true })).toBe(false);
    expect(shouldRetryOnPointerLockExit({ ...base, alreadyRetried: true })).toBe(false);
  });
});

describe('pointerdown の動作判定（スタート時ロック）', () => {
  it('マウスロック希望・未ロック・ロック可能なら発射せずロックを取得する', () => {
    expect(
      pointerDownActionFor({
        desiredInputMethod: 'MOUSE_LOCK',
        pointerType: 'mouse',
        pointerLocked: false,
        lockUnavailable: false,
      }),
    ).toBe('request-lock');
  });

  it('ロック中・ロック不可・フリー・マウス以外は発射する', () => {
    expect(
      pointerDownActionFor({
        desiredInputMethod: 'MOUSE_LOCK',
        pointerType: 'mouse',
        pointerLocked: true,
        lockUnavailable: false,
      }),
    ).toBe('trigger');
    expect(
      pointerDownActionFor({
        desiredInputMethod: 'MOUSE_LOCK',
        pointerType: 'mouse',
        pointerLocked: false,
        lockUnavailable: true,
      }),
    ).toBe('trigger');
    expect(
      pointerDownActionFor({
        desiredInputMethod: 'MOUSE_FREE',
        pointerType: 'mouse',
        pointerLocked: false,
        lockUnavailable: false,
      }),
    ).toBe('trigger');
    expect(
      pointerDownActionFor({
        desiredInputMethod: 'MOUSE_LOCK',
        pointerType: 'touch',
        pointerLocked: false,
        lockUnavailable: false,
      }),
    ).toBe('trigger');
    expect(
      pointerDownActionFor({
        desiredInputMethod: 'TOUCH_DRAG',
        pointerType: 'touch',
        pointerLocked: false,
        lockUnavailable: false,
      }),
    ).toBe('trigger');
  });
});

describe('リトライ時の初期状態（スコア不正防止）', () => {
  const options = {
    mode: 'BURST_100' as const,
    inputMethod: 'MOUSE_LOCK' as const,
    pcRadPerCount: 0.001,
    touchMultiplier: 1,
    verticalFovDeg: 60,
    muted: false,
    seed: 42,
    onFinish: () => undefined,
  };

  it('新規ランはタイマー・残弾・スコア・コンボ相当・ヒート・発射フラグが初期化される', () => {
    const sim = createInitialSim(options);
    expect(sim.totalScore).toBe(0);
    expect(sim.lastScore).toBeNull();
    expect(sim.shots).toEqual([]);
    expect(sim.elapsedSec).toBe(0);
    expect(sim.heatRatio).toBe(0);
    expect(sim.spinRatio).toBe(0);
    expect(sim.triggerDown).toBe(false);
    expect(sim.hasTriggered).toBe(false);
    expect(sim.finished).toBe(false);
    expect(sim.invalidated).toBe(false);
    expect(sim.impacts).toEqual([]);
    expect(sim.shells).toEqual([]);
    expect(sim.yawRad).toBe(0);
    expect(sim.pitchRad).toBe(0);
  });

  it('汚れたランから作り直しても前ラン状態が引き継がれない', () => {
    const dirty = createInitialSim(options);
    dirty.totalScore = 9999;
    dirty.hasTriggered = true;
    dirty.triggerDown = true;
    dirty.elapsedSec = 10;
    dirty.heatRatio = 0.9;
    dirty.invalidated = true;
    const fresh = createInitialSim(options);
    expect(fresh.totalScore).toBe(0);
    expect(fresh.hasTriggered).toBe(false);
    expect(fresh.invalidated).toBe(false);
    expect(fresh.heatRatio).toBe(0);
    expect(fresh.elapsedSec).toBe(0);
  });
});

describe('自動ロック要求失敗時の区分維持（監査MAJOR対応）', () => {
  const lockSim = () => {
    const sim = createInitialSim({
      mode: 'BURST_100',
      inputMethod: 'MOUSE_LOCK',
      pcRadPerCount: 0.001,
      touchMultiplier: 1,
      verticalFovDeg: 60,
      muted: false,
      seed: 1,
      onFinish: () => undefined,
    });
    return sim;
  };

  it('自動要求（ジェスチャーなし）の失敗では MOUSE_LOCK を維持する', () => {
    const sim = lockSim();
    const outcome = applyLockRequestFailure(sim, {
      fromUserClick: false,
      apiAvailable: true,
    });
    expect(outcome).toBe('keep-lock');
    expect(sim.effectiveInputMethod).toBe('MOUSE_LOCK');
    expect(sim.lockUnavailable).toBe(false);
  });

  it('実クリックからの要求失敗とAPI非対応時のみフリーへフォールバックする', () => {
    const clicked = lockSim();
    expect(
      applyLockRequestFailure(clicked, {
        fromUserClick: true,
        apiAvailable: true,
      }),
    ).toBe('fallback-free');
    expect(clicked.effectiveInputMethod).toBe('MOUSE_FREE');
    expect(clicked.lockUnavailable).toBe(true);

    const noApi = lockSim();
    expect(
      applyLockRequestFailure(noApi, {
        fromUserClick: false,
        apiAvailable: false,
      }),
    ).toBe('fallback-free');
    expect(noApi.effectiveInputMethod).toBe('MOUSE_FREE');
    expect(noApi.lockUnavailable).toBe(true);
  });

  it('失敗後にクリックで再ロックできたら MOUSE_LOCK へ復元される', () => {
    const sim = lockSim();
    // いったんフリーへ落ちた状態から再ロック成功
    sim.effectiveInputMethod = 'MOUSE_FREE';
    applyLockAcquired(sim, 'MOUSE_LOCK');
    expect(sim.effectiveInputMethod).toBe('MOUSE_LOCK');
    expect(sim.pointerLocked).toBe(true);
    // マウスロック以外では区分を変えない
    const touch = lockSim();
    touch.effectiveInputMethod = 'TOUCH_DRAG';
    applyLockAcquired(touch, 'TOUCH_DRAG');
    expect(touch.effectiveInputMethod).toBe('TOUCH_DRAG');
  });
});
