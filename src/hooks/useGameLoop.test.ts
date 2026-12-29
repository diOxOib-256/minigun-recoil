import { describe, expect, it } from 'vitest';
import {
  advanceRunClock,
  invalidateRun,
  isShootingLocked,
  releaseTrigger,
  shouldInvalidateOnPointerCancel,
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
