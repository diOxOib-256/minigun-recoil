import {
  clampCm360,
  clampDpi,
  clampGameSensitivity,
  clampTouchMultiplier,
  clampVerticalFovDeg,
  DEFAULT_GAME_SENSITIVITIES,
  isSensitivityGameId,
  SENSITIVITY_GAME_IDS,
} from '../engine/sensitivity.ts';
import type {
  SensitivityGameId,
  SensitivityMode,
} from '../engine/sensitivity.ts';

/**
 * 感度・FOV 設定の localStorage 保存（Phase 2）。
 * highScoreStore と同様に try/catch・localStorage 不在耐性・破損JSONフォールバック・
 * 範囲クランプ付きで保存する。PC 設定（cm/360・ゲーム換算・DPI）と
 * スマホ倍率（touchMultiplier）は別フィールドとして独立に扱う。
 */

export const SENSITIVITY_STORAGE_KEY = 'minigun-recoil:sensitivity-settings';

export interface SensitivitySettings {
  /** PC 感度の入力方式: cm/360 直接 / ゲーム換算 */
  pcMode: SensitivityMode;
  dpi: number;
  cm360: number;
  gameId: SensitivityGameId;
  /** ゲームごとの感度値（ゲーム切替時に値が混ざらないようゲーム別に保持） */
  gameSensitivities: Record<SensitivityGameId, number>;
  /** スマホ（タッチドラッグ）倍率。PC 設定とは完全に独立 */
  touchMultiplier: number;
  /** 垂直FOV（度） */
  verticalFovDeg: number;
}

export const DEFAULT_SENSITIVITY_SETTINGS: SensitivitySettings = {
  pcMode: 'CM360',
  dpi: 800,
  cm360: 30,
  gameId: 'VALORANT',
  gameSensitivities: { ...DEFAULT_GAME_SENSITIVITIES },
  touchMultiplier: 1.0,
  verticalFovDeg: 60,
};

function numOrDefault(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 任意の入力をクランプ済みの正規設定へ寄せる（欠損・不正値は既定値へフォールバック）。 */
export function sanitizeSensitivitySettings(input: unknown): SensitivitySettings {
  const defaults = DEFAULT_SENSITIVITY_SETTINGS;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ...defaults,
      gameSensitivities: { ...defaults.gameSensitivities },
    };
  }
  const raw = input as Record<string, unknown>;

  const rawGameSens =
    raw.gameSensitivities && typeof raw.gameSensitivities === 'object' && !Array.isArray(raw.gameSensitivities)
      ? (raw.gameSensitivities as Record<string, unknown>)
      : {};
  const gameSensitivities = { ...defaults.gameSensitivities };
  for (const gameId of SENSITIVITY_GAME_IDS) {
    gameSensitivities[gameId] = clampGameSensitivity(
      numOrDefault(rawGameSens[gameId], defaults.gameSensitivities[gameId]),
      defaults.gameSensitivities[gameId],
    );
  }

  return {
    pcMode: raw.pcMode === 'GAME' ? 'GAME' : 'CM360',
    dpi: clampDpi(numOrDefault(raw.dpi, defaults.dpi)),
    cm360: clampCm360(numOrDefault(raw.cm360, defaults.cm360)),
    gameId: isSensitivityGameId(raw.gameId) ? raw.gameId : defaults.gameId,
    gameSensitivities,
    touchMultiplier: clampTouchMultiplier(
      numOrDefault(raw.touchMultiplier, defaults.touchMultiplier),
    ),
    verticalFovDeg: clampVerticalFovDeg(
      numOrDefault(raw.verticalFovDeg, defaults.verticalFovDeg),
    ),
  };
}

/** 保存済み設定を読み込む。利用不可・破損時は既定設定を返す。 */
export function loadSensitivitySettings(): SensitivitySettings {
  try {
    if (typeof localStorage === 'undefined') {
      return sanitizeSensitivitySettings(null);
    }
    const raw = localStorage.getItem(SENSITIVITY_STORAGE_KEY);
    if (!raw) {
      return sanitizeSensitivitySettings(null);
    }
    return sanitizeSensitivitySettings(JSON.parse(raw) as unknown);
  } catch {
    return sanitizeSensitivitySettings(null);
  }
}

/** 設定をクランプして保存する。保存できたら true。 */
export function saveSensitivitySettings(settings: SensitivitySettings): boolean {
  try {
    if (typeof localStorage === 'undefined') {
      return false;
    }
    const sanitized = sanitizeSensitivitySettings(settings);
    localStorage.setItem(SENSITIVITY_STORAGE_KEY, JSON.stringify(sanitized));
    return true;
  } catch {
    return false;
  }
}

/** テスト・リセット用に設定を消去する。 */
export function clearSensitivitySettings(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(SENSITIVITY_STORAGE_KEY);
    }
  } catch {
    // 無視する
  }
}
