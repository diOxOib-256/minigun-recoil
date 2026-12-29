import { describe, expect, it } from 'vitest';
import {
  clampCm360,
  clampDpi,
  clampGameSensitivity,
  clampTouchMultiplier,
  clampVerticalFovDeg,
  cm360ToRadPerCount,
  GAME_YAW_DEG_PER_COUNT,
  gameSensitivityToCm360,
  gameSensitivityToRadPerCount,
  radPerCountToCm360,
  resolvePcSensitivity,
} from './sensitivity.ts';

describe('sensitivity: yaw テーブル', () => {
  it('4 ゲームの yaw が仕様通り', () => {
    expect(GAME_YAW_DEG_PER_COUNT).toEqual({
      VALORANT: 0.07,
      APEX: 0.022,
      CS2: 0.022,
      OVERWATCH: 0.0066,
    });
  });
});

describe('sensitivity: ゲーム感度 → cm/360', () => {
  // cm360 = (360 / (sens * yaw * dpi)) * 2.54、dpi=800 で検算
  it('VALORANT sens 0.35 / dpi 800', () => {
    const expected = (360 / (0.35 * 0.07 * 800)) * 2.54;
    expect(gameSensitivityToCm360('VALORANT', 0.35, 800)).toBeCloseTo(expected, 10);
    expect(gameSensitivityToCm360('VALORANT', 0.35, 800)).toBeCloseTo(46.653, 3);
  });

  it('Apex Legends sens 1.5 / dpi 800', () => {
    const expected = (360 / (1.5 * 0.022 * 800)) * 2.54;
    expect(gameSensitivityToCm360('APEX', 1.5, 800)).toBeCloseTo(expected, 10);
    expect(gameSensitivityToCm360('APEX', 1.5, 800)).toBeCloseTo(34.636, 3);
  });

  it('CS2 sens 1.5 / dpi 800（Apex と同一 yaw）', () => {
    const expected = (360 / (1.5 * 0.022 * 800)) * 2.54;
    expect(gameSensitivityToCm360('CS2', 1.5, 800)).toBeCloseTo(expected, 10);
    expect(gameSensitivityToCm360('CS2', 1.5, 800)).toBeCloseTo(34.636, 3);
    expect(gameSensitivityToCm360('CS2', 1.5, 800)).toBeCloseTo(
      gameSensitivityToCm360('APEX', 1.5, 800),
      12,
    );
  });

  it('Overwatch sens 5.0 / dpi 800', () => {
    const expected = (360 / (5.0 * 0.0066 * 800)) * 2.54;
    expect(gameSensitivityToCm360('OVERWATCH', 5.0, 800)).toBeCloseTo(expected, 10);
    expect(gameSensitivityToCm360('OVERWATCH', 5.0, 800)).toBeCloseTo(34.636, 3);
  });

  it('DPI を 2 倍にすると cm/360 は半分になる', () => {
    expect(gameSensitivityToCm360('VALORANT', 0.35, 1600)).toBeCloseTo(
      gameSensitivityToCm360('VALORANT', 0.35, 800) / 2,
      10,
    );
  });

  it('ゲーム感度 → radPerCount は deg→rad 換算と一致する', () => {
    expect(gameSensitivityToRadPerCount('VALORANT', 0.35)).toBeCloseTo(
      (0.35 * 0.07 * Math.PI) / 180,
      12,
    );
    expect(gameSensitivityToRadPerCount('OVERWATCH', 5)).toBeCloseTo(
      (5 * 0.0066 * Math.PI) / 180,
      12,
    );
  });
});

describe('sensitivity: cm/360 → radPerCount', () => {
  it('radPerCount = (2π × 2.54) / (cm360 × dpi)', () => {
    const expected = (2 * Math.PI * 2.54) / (30 * 800);
    expect(cm360ToRadPerCount(30, 800)).toBeCloseTo(expected, 12);
  });

  it('cm/360 ⇄ radPerCount は往復一致する', () => {
    for (const [cm, dpi] of [
      [10, 400],
      [30, 800],
      [45.5, 1600],
      [120, 200],
    ] as const) {
      expect(radPerCountToCm360(cm360ToRadPerCount(cm, dpi), dpi)).toBeCloseTo(cm, 10);
    }
  });

  it('cm/360 が小さいほど radPerCount は大きくなる', () => {
    expect(cm360ToRadPerCount(10, 800)).toBeGreaterThan(cm360ToRadPerCount(50, 800));
  });
});

describe('sensitivity: resolvePcSensitivity', () => {
  it('CM360 モードは直接入力から radPerCount を解決する', () => {
    const r = resolvePcSensitivity({
      mode: 'CM360',
      dpi: 800,
      cm360: 40,
      gameId: 'VALORANT',
      gameSensitivity: 0.35,
    });
    expect(r.cm360).toBe(40);
    expect(r.radPerCount).toBeCloseTo(cm360ToRadPerCount(40, 800), 12);
  });

  it('GAME モードは換算後 cm/360 と整合する radPerCount を解決する', () => {
    const r = resolvePcSensitivity({
      mode: 'GAME',
      dpi: 800,
      cm360: 30,
      gameId: 'APEX',
      gameSensitivity: 1.5,
    });
    expect(r.cm360).toBeCloseTo(gameSensitivityToCm360('APEX', 1.5, 800), 12);
    expect(r.radPerCount).toBeCloseTo(cm360ToRadPerCount(r.cm360, 800), 12);
    // クランプされていない範囲では直接換算とも一致する
    expect(r.radPerCount).toBeCloseTo(gameSensitivityToRadPerCount('APEX', 1.5), 12);
  });
});

describe('sensitivity: クランプ・境界値', () => {
  it('DPI は 100〜16000 にクランプし非有限値は既定 800', () => {
    expect(clampDpi(50)).toBe(100);
    expect(clampDpi(20000)).toBe(16000);
    expect(clampDpi(800)).toBe(800);
    expect(clampDpi(Number.NaN)).toBe(800);
    expect(clampDpi(Number.POSITIVE_INFINITY)).toBe(800);
  });

  it('cm/360 は 5〜150 にクランプし非有限値は既定 30', () => {
    expect(clampCm360(1)).toBe(5);
    expect(clampCm360(999)).toBe(150);
    expect(clampCm360(30)).toBe(30);
    expect(clampCm360(Number.NaN)).toBe(30);
  });

  it('cm360ToRadPerCount は境界値でクランプして計算する', () => {
    expect(cm360ToRadPerCount(1, 800)).toBeCloseTo(cm360ToRadPerCount(5, 800), 12);
    expect(cm360ToRadPerCount(999, 800)).toBeCloseTo(cm360ToRadPerCount(150, 800), 12);
    expect(cm360ToRadPerCount(30, 10)).toBeCloseTo(cm360ToRadPerCount(30, 100), 12);
    expect(cm360ToRadPerCount(30, 99999)).toBeCloseTo(cm360ToRadPerCount(30, 16000), 12);
  });

  it('ゲーム換算の結果は cm/360 範囲にクランプされる', () => {
    // 極端に速い設定 → cm360 下限 5
    expect(gameSensitivityToCm360('VALORANT', 20, 16000)).toBe(5);
    // 極端に遅い設定 → cm360 上限 150
    expect(gameSensitivityToCm360('OVERWATCH', 0.01, 100)).toBe(150);
  });

  it('ゲーム感度・スマホ倍率・垂直FOV のクランプ', () => {
    expect(clampGameSensitivity(0, 1)).toBe(0.01);
    expect(clampGameSensitivity(100, 1)).toBe(20);
    expect(clampGameSensitivity(Number.NaN, 1.5)).toBe(1.5);
    expect(clampTouchMultiplier(0.1)).toBe(0.3);
    expect(clampTouchMultiplier(9)).toBe(2.5);
    expect(clampTouchMultiplier(1.0)).toBe(1.0);
    expect(clampTouchMultiplier(Number.NaN)).toBe(1.0);
    expect(clampVerticalFovDeg(20)).toBe(40);
    expect(clampVerticalFovDeg(120)).toBe(100);
    expect(clampVerticalFovDeg(60)).toBe(60);
    expect(clampVerticalFovDeg(Number.NaN)).toBe(60);
  });

  it('radPerCountToCm360 の不正入力は安全側へ倒れる', () => {
    expect(radPerCountToCm360(0, 800)).toBe(150);
    expect(radPerCountToCm360(-1, 800)).toBe(150);
    expect(radPerCountToCm360(Number.NaN, 800)).toBe(150);
    expect(radPerCountToCm360(1e9, 800)).toBe(5);
  });
});
