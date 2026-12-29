import { describe, expect, it } from 'vitest';
import { TUNING } from '../config/tuning.ts';
import type { ShotRecord } from '../types/scoreAttack.ts';
import {
  calculateShotScore,
  computeScoreDiff,
  createShotRecord,
  formatScore,
  formatScoreDiff,
  getBestDiffLabel,
  summarizeRun,
} from './scoringEngine.ts';

const R = TUNING.target.targetRadius;

describe('calculateShotScore', () => {
  it('中心は満点でブルズアイ', () => {
    const result = calculateShotScore(0, 0);
    expect(result.distanceFromCenter).toBe(0);
    expect(result.score).toBe(100);
    expect(result.isBullseye).toBe(true);
  });

  it('距離に応じたスコアになる（指数カーブ）', () => {
    const half = calculateShotScore(R / 2, 0);
    const expected = Math.round(100 * Math.pow(0.5, TUNING.scoring.scoreExponent) * 1000) / 1000;
    expect(half.score).toBe(expected);
    expect(half.isBullseye).toBe(false);
  });

  it('境界値: d === targetRadius で 0 点', () => {
    expect(calculateShotScore(R, 0).score).toBe(0);
    expect(calculateShotScore(0, R).score).toBe(0);
    expect(calculateShotScore(R * 2, 0).score).toBe(0);
  });

  it('境界値直内は正のスコア（0.000表示になる極小値もあり得る）', () => {
    const result = calculateShotScore(R - 1, 0);
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.isBullseye).toBe(false);
  });

  it('ブルズアイ境界ちょうどはブルズアイ、少し外はブルズアイでない', () => {
    const edge = R * TUNING.target.bullseyeRatio;
    expect(calculateShotScore(edge, 0).isBullseye).toBe(true);
    expect(calculateShotScore(edge + 0.001, 0).isBullseye).toBe(false);
  });

  it('NaN は 0 点でブルズアイでない', () => {
    const result = calculateShotScore(Number.NaN, 0);
    expect(result.score).toBe(0);
    expect(result.isBullseye).toBe(false);
    expect(calculateShotScore(0, Number.NaN).score).toBe(0);
  });

  it('targetRadius <= 0 は 0 点', () => {
    expect(calculateShotScore(0, 0, 0).score).toBe(0);
    expect(calculateShotScore(0, 0, -10).score).toBe(0);
    expect(calculateShotScore(0, 0, Number.NaN).score).toBe(0);
  });

  it('カスタム targetRadius が使える', () => {
    expect(calculateShotScore(0, 0, 50).score).toBe(100);
    expect(calculateShotScore(50, 0, 50).score).toBe(0);
  });

  it('スコアは小数第3位に丸められる', () => {
    const { score } = calculateShotScore(37, 53);
    expect(Math.round(score * 1000)).toBe(score * 1000);
  });

  it('斜め方向でも hypot で距離を測る', () => {
    const result = calculateShotScore(3, 4, 100);
    expect(result.distanceFromCenter).toBe(5);
  });
});

describe('formatScore', () => {
  it('常に小数第3位固定', () => {
    expect(formatScore(0)).toBe('0.000');
    expect(formatScore(100)).toBe('100.000');
    expect(formatScore(12.3)).toBe('12.300');
    expect(formatScore(12.3456)).toBe('12.346');
  });

  it('NaN / 非有限値は 0.000', () => {
    expect(formatScore(Number.NaN)).toBe('0.000');
    expect(formatScore(Number.POSITIVE_INFINITY)).toBe('0.000');
  });
});

describe('createShotRecord / summarizeRun', () => {
  const shots: ShotRecord[] = [
    createShotRecord(0, 0, 0, 0),
    createShotRecord(1, 50, R / 2, 0),
    createShotRecord(2, 100, R * 2, 0),
  ];

  it('createShotRecord が記録を組み立てる', () => {
    expect(shots[0]).toMatchObject({ index: 0, score: 100, isBullseye: true });
    expect(shots[2].score).toBe(0);
  });

  it('summarizeRun が集計する（オブジェクト形式）', () => {
    const summary = summarizeRun({
      mode: 'BURST_100',
      inputMethod: 'MOUSE_FREE',
      shots,
      playedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(summary.mode).toBe('BURST_100');
    expect(summary.totalScore).toBeCloseTo(shots[0].score + shots[1].score, 3);
    expect(summary.maxPossibleScore).toBe(300);
    expect(summary.accuracyPercent).toBeCloseTo((2 / 3) * 100, 3);
    expect(summary.meanRadius).toBeCloseTo((0 + R / 2 + R * 2) / 3, 3);
    expect(summary.bullseyeCount).toBe(1);
    expect(summary.playedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(summary.shots).toHaveLength(3);
  });

  it('summarizeRun が位置引数形式でも動作する', () => {
    const summary = summarizeRun('TIME_15S', 'TOUCH_DRAG', shots, '2026-01-01T00:00:00.000Z');
    expect(summary.mode).toBe('TIME_15S');
    expect(summary.inputMethod).toBe('TOUCH_DRAG');
    expect(summary.bullseyeCount).toBe(1);
  });

  it('summarizeRun が配列先頭形式でも動作する', () => {
    const summary = summarizeRun(shots, 'BURST_100', 'MOUSE_LOCK');
    expect(summary.mode).toBe('BURST_100');
    expect(summary.inputMethod).toBe('MOUSE_LOCK');
    expect(summary.bullseyeCount).toBe(1);
  });

  it('発射なしの集計はゼロになる', () => {
    const summary = summarizeRun({
      mode: 'BURST_100',
      inputMethod: 'MOUSE_LOCK',
      shots: [],
      playedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(summary.totalScore).toBe(0);
    expect(summary.maxPossibleScore).toBe(0);
    expect(summary.accuracyPercent).toBe(0);
    expect(summary.meanRadius).toBe(0);
    expect(summary.bullseyeCount).toBe(0);
  });

  it('playedAt 未指定時は ISO 文字列が入る', () => {
    const summary = summarizeRun({ mode: 'BURST_100', inputMethod: 'MOUSE_FREE', shots: [] });
    expect(new Date(summary.playedAt).toISOString()).toBe(summary.playedAt);
  });
});

describe('ベストとの差分（computeScoreDiff / formatScoreDiff / getBestDiffLabel）', () => {
  it('スコアがベスト未満なら負の差分になる', () => {
    expect(computeScoreDiff(900, 1000)).toBe(-100);
    expect(formatScoreDiff(computeScoreDiff(900, 1000))).toBe('-100.000');
    expect(getBestDiffLabel(900, 1000)).toBe('-100.000');
  });

  it('スコアがベストを超えれば正の差分になる', () => {
    expect(computeScoreDiff(1050.5, 1000)).toBe(50.5);
    expect(formatScoreDiff(50.5)).toBe('+50.500');
    expect(getBestDiffLabel(1050.5, 1000)).toBe('+50.500');
  });

  it('同点なら ±0.000、ベストなし（0）は差分ラベルなし', () => {
    expect(formatScoreDiff(0)).toBe('±0.000');
    expect(getBestDiffLabel(1000, 1000)).toBe('±0.000');
    expect(getBestDiffLabel(500, 0)).toBeNull();
    expect(getBestDiffLabel(500, Number.NaN)).toBeNull();
  });

  it('非有限値は安全に 0 扱いになり小数第3位へ丸める', () => {
    expect(computeScoreDiff(Number.NaN, 100)).toBe(-100);
    expect(formatScoreDiff(Number.NaN)).toBe('±0.000');
    expect(computeScoreDiff(100.0004, 100)).toBe(0);
    expect(computeScoreDiff(100.0016, 100)).toBe(0.002);
  });
});
