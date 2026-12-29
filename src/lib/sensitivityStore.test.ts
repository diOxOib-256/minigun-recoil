import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearSensitivitySettings,
  DEFAULT_SENSITIVITY_SETTINGS,
  loadSensitivitySettings,
  saveSensitivitySettings,
  SENSITIVITY_STORAGE_KEY,
} from './sensitivityStore.ts';

describe('sensitivityStore', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('初期状態では既定設定を返す', () => {
    expect(loadSensitivitySettings()).toEqual(DEFAULT_SENSITIVITY_SETTINGS);
  });

  it('保存した設定を復元できる', () => {
    const settings = {
      ...DEFAULT_SENSITIVITY_SETTINGS,
      pcMode: 'GAME' as const,
      dpi: 1600,
      cm360: 42.5,
      gameId: 'CS2' as const,
      gameSensitivities: {
        VALORANT: 0.4,
        APEX: 1.2,
        CS2: 2.0,
        OVERWATCH: 6.0,
      },
      touchMultiplier: 1.8,
      verticalFovDeg: 75,
    };
    expect(saveSensitivitySettings(settings)).toBe(true);
    expect(loadSensitivitySettings()).toEqual(settings);
  });

  it('破損JSONでは既定設定へ復帰する', () => {
    localStorage.setItem(SENSITIVITY_STORAGE_KEY, '{not-json');
    expect(loadSensitivitySettings()).toEqual(DEFAULT_SENSITIVITY_SETTINGS);

    localStorage.setItem(SENSITIVITY_STORAGE_KEY, JSON.stringify(['array']));
    expect(loadSensitivitySettings()).toEqual(DEFAULT_SENSITIVITY_SETTINGS);

    localStorage.setItem(SENSITIVITY_STORAGE_KEY, JSON.stringify('string'));
    expect(loadSensitivitySettings()).toEqual(DEFAULT_SENSITIVITY_SETTINGS);

    localStorage.setItem(SENSITIVITY_STORAGE_KEY, JSON.stringify(null));
    expect(loadSensitivitySettings()).toEqual(DEFAULT_SENSITIVITY_SETTINGS);
  });

  it('範囲外の値はクランプされ、不正な列挙値は既定へ戻る', () => {
    localStorage.setItem(
      SENSITIVITY_STORAGE_KEY,
      JSON.stringify({
        pcMode: 'BROKEN',
        dpi: 99999,
        cm360: 1,
        gameId: 'NOPE',
        gameSensitivities: { VALORANT: 999, APEX: 'bad', CS2: 1.5 },
        touchMultiplier: 99,
        verticalFovDeg: 10,
      }),
    );
    const loaded = loadSensitivitySettings();
    expect(loaded.pcMode).toBe('CM360');
    expect(loaded.dpi).toBe(16000);
    expect(loaded.cm360).toBe(5);
    expect(loaded.gameId).toBe('VALORANT');
    expect(loaded.gameSensitivities.VALORANT).toBe(20);
    expect(loaded.gameSensitivities.APEX).toBe(DEFAULT_SENSITIVITY_SETTINGS.gameSensitivities.APEX);
    expect(loaded.gameSensitivities.CS2).toBe(1.5);
    expect(loaded.gameSensitivities.OVERWATCH).toBe(
      DEFAULT_SENSITIVITY_SETTINGS.gameSensitivities.OVERWATCH,
    );
    expect(loaded.touchMultiplier).toBe(2.5);
    expect(loaded.verticalFovDeg).toBe(40);
  });

  it('欠損フィールドは既定値で補完される', () => {
    localStorage.setItem(SENSITIVITY_STORAGE_KEY, JSON.stringify({ dpi: 1200 }));
    const loaded = loadSensitivitySettings();
    expect(loaded.dpi).toBe(1200);
    expect(loaded.cm360).toBe(DEFAULT_SENSITIVITY_SETTINGS.cm360);
    expect(loaded.touchMultiplier).toBe(DEFAULT_SENSITIVITY_SETTINGS.touchMultiplier);
    expect(loaded.verticalFovDeg).toBe(DEFAULT_SENSITIVITY_SETTINGS.verticalFovDeg);
  });

  it('PC 設定とスマホ倍率は独立している', () => {
    // PC 側だけ変更してもスマホ倍率は変わらない
    saveSensitivitySettings({
      ...DEFAULT_SENSITIVITY_SETTINGS,
      dpi: 400,
      cm360: 20,
      touchMultiplier: 1.0,
    });
    let loaded = loadSensitivitySettings();
    expect(loaded.dpi).toBe(400);
    expect(loaded.cm360).toBe(20);
    expect(loaded.touchMultiplier).toBe(1.0);

    // スマホ倍率だけ変更しても PC 設定は変わらない
    saveSensitivitySettings({ ...loaded, touchMultiplier: 2.2 });
    loaded = loadSensitivitySettings();
    expect(loaded.touchMultiplier).toBe(2.2);
    expect(loaded.dpi).toBe(400);
    expect(loaded.cm360).toBe(20);
    expect(loaded.pcMode).toBe(DEFAULT_SENSITIVITY_SETTINGS.pcMode);

    // cm/360 直接値とゲーム換算の入力も互いに消えない
    saveSensitivitySettings({
      ...loaded,
      pcMode: 'GAME',
      gameId: 'APEX',
      gameSensitivities: { ...loaded.gameSensitivities, APEX: 1.8 },
    });
    loaded = loadSensitivitySettings();
    expect(loaded.pcMode).toBe('GAME');
    expect(loaded.cm360).toBe(20);
    expect(loaded.gameSensitivities.APEX).toBe(1.8);
    expect(loaded.gameSensitivities.VALORANT).toBe(
      DEFAULT_SENSITIVITY_SETTINGS.gameSensitivities.VALORANT,
    );
  });

  it('saveSensitivitySettings は範囲外入力もクランプして保存する', () => {
    expect(
      saveSensitivitySettings({
        ...DEFAULT_SENSITIVITY_SETTINGS,
        dpi: 1,
        cm360: 9999,
        touchMultiplier: 0,
        verticalFovDeg: 500,
      }),
    ).toBe(true);
    const loaded = loadSensitivitySettings();
    expect(loaded.dpi).toBe(100);
    expect(loaded.cm360).toBe(150);
    expect(loaded.touchMultiplier).toBe(0.3);
    expect(loaded.verticalFovDeg).toBe(100);
  });

  it('clearSensitivitySettings で消去でき、次回読み込みは既定になる', () => {
    saveSensitivitySettings({ ...DEFAULT_SENSITIVITY_SETTINGS, dpi: 3200 });
    clearSensitivitySettings();
    expect(localStorage.getItem(SENSITIVITY_STORAGE_KEY)).toBeNull();
    expect(loadSensitivitySettings()).toEqual(DEFAULT_SENSITIVITY_SETTINGS);
  });

  it('既定設定オブジェクトを直接書き換えても汚染されない', () => {
    const loaded = loadSensitivitySettings();
    loaded.gameSensitivities.VALORANT = 9;
    loaded.dpi = 1234;
    expect(DEFAULT_SENSITIVITY_SETTINGS.gameSensitivities.VALORANT).not.toBe(9);
    expect(DEFAULT_SENSITIVITY_SETTINGS.dpi).toBe(800);
  });
});
