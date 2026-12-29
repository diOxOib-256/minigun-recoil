import { TUNING } from '../config/tuning.ts';

/**
 * PC 感度（cm/360 基準）とゲーム換算の純粋ロジック。
 *
 * ## 出典と計算式
 * - 対応ゲームの yaw（deg/count、感度 1.0 でマウス 1 カウントが回転する角度）:
 *   - VALORANT: `0.07` deg/count
 *   - Apex Legends: `0.022` deg/count
 *   - CS2: `0.022` deg/count
 *   - Overwatch: `0.0066` deg/count
 * - ゲーム感度 → cm/360: `cm360 = (360 / (gameSensitivity * yaw * dpi)) * 2.54`
 *   （`gameSensitivity * yaw * dpi` = 1インチあたりの回転角（deg/inch）。
 *   360° をそれで割ると 360° 回転に必要なマウス移動距離（inch）が得られ、×2.54 で cm 換算する）
 * - cm/360 → rad/count: `radPerCount = (2 * Math.PI * 2.54) / (cm360 * dpi)`
 *   （`(cm360 / 2.54) * dpi` = 360°あたりのカウント数。360° = 2π rad をそのカウント数で割る）
 */

export type SensitivityMode = 'CM360' | 'GAME';
export type SensitivityGameId = 'VALORANT' | 'APEX' | 'CS2' | 'OVERWATCH';

export const SENSITIVITY_GAME_IDS: readonly SensitivityGameId[] = [
  'VALORANT',
  'APEX',
  'CS2',
  'OVERWATCH',
] as const;

export const SENSITIVITY_GAME_LABELS: Record<SensitivityGameId, string> = {
  VALORANT: 'VALORANT',
  APEX: 'Apex Legends',
  CS2: 'CS2',
  OVERWATCH: 'Overwatch',
};

/** ゲーム別 yaw（deg/count）。出典は上記コメントおよび README を参照。 */
export const GAME_YAW_DEG_PER_COUNT: Record<SensitivityGameId, number> = {
  VALORANT: 0.07,
  APEX: 0.022,
  CS2: 0.022,
  OVERWATCH: 0.0066,
};

/** ゲームごとの既定感度（おおむね同じ cm/360 帯になる代表値） */
export const DEFAULT_GAME_SENSITIVITIES: Record<SensitivityGameId, number> = {
  VALORANT: 0.35,
  APEX: 1.5,
  CS2: 1.5,
  OVERWATCH: 5.0,
};

export const DPI_MIN = TUNING.input.dpiMin;
export const DPI_MAX = TUNING.input.dpiMax;
export const DPI_DEFAULT = TUNING.input.dpiDefault;
export const CM360_MIN = TUNING.input.cm360Min;
export const CM360_MAX = TUNING.input.cm360Max;
export const CM360_DEFAULT = TUNING.input.cm360Default;
export const GAME_SENSITIVITY_MIN = TUNING.input.gameSensitivityMin;
export const GAME_SENSITIVITY_MAX = TUNING.input.gameSensitivityMax;
export const TOUCH_MULTIPLIER_MIN = TUNING.input.touchMultiplierMin;
export const TOUCH_MULTIPLIER_MAX = TUNING.input.touchMultiplierMax;
export const TOUCH_MULTIPLIER_DEFAULT = TUNING.input.touchMultiplierDefault;
export const VERTICAL_FOV_MIN = TUNING.camera.verticalFovMinDeg;
export const VERTICAL_FOV_MAX = TUNING.camera.verticalFovMaxDeg;
export const VERTICAL_FOV_DEFAULT = TUNING.camera.verticalFovDeg;

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

export function clampDpi(value: number): number {
  return clampFinite(value, DPI_MIN, DPI_MAX, DPI_DEFAULT);
}

export function clampCm360(value: number): number {
  return clampFinite(value, CM360_MIN, CM360_MAX, CM360_DEFAULT);
}

export function clampGameSensitivity(value: number, fallback: number): number {
  return clampFinite(value, GAME_SENSITIVITY_MIN, GAME_SENSITIVITY_MAX, fallback);
}

export function clampTouchMultiplier(value: number): number {
  return clampFinite(value, TOUCH_MULTIPLIER_MIN, TOUCH_MULTIPLIER_MAX, TOUCH_MULTIPLIER_DEFAULT);
}

export function clampVerticalFovDeg(value: number): number {
  return clampFinite(value, VERTICAL_FOV_MIN, VERTICAL_FOV_MAX, VERTICAL_FOV_DEFAULT);
}

export function isSensitivityGameId(value: unknown): value is SensitivityGameId {
  return (
    value === 'VALORANT' || value === 'APEX' || value === 'CS2' || value === 'OVERWATCH'
  );
}

/** cm/360 と DPI からマウス 1 カウントあたりの回転角（rad/count）を求める。 */
export function cm360ToRadPerCount(cm360: number, dpi: number): number {
  const cm = clampCm360(cm360);
  const d = clampDpi(dpi);
  return (2 * Math.PI * 2.54) / (cm * d);
}

/** rad/count と DPI から cm/360 を求める（cm360ToRadPerCount の逆変換）。 */
export function radPerCountToCm360(radPerCount: number, dpi: number): number {
  const d = clampDpi(dpi);
  if (!Number.isFinite(radPerCount) || radPerCount <= 0) {
    return CM360_MAX;
  }
  return clampCm360((2 * Math.PI * 2.54) / (radPerCount * d));
}

/**
 * ゲーム名＋感度値＋DPI から cm/360 へ換算する。
 * `cm360 = (360 / (gameSensitivity * yaw * dpi)) * 2.54`
 */
export function gameSensitivityToCm360(
  gameId: SensitivityGameId,
  gameSensitivity: number,
  dpi: number,
): number {
  const yaw = GAME_YAW_DEG_PER_COUNT[gameId] ?? GAME_YAW_DEG_PER_COUNT.VALORANT;
  const sens = clampGameSensitivity(
    gameSensitivity,
    DEFAULT_GAME_SENSITIVITIES[gameId] ?? DEFAULT_GAME_SENSITIVITIES.VALORANT,
  );
  const d = clampDpi(dpi);
  return clampCm360((360 / (sens * yaw * d)) * 2.54);
}

/** ゲーム名＋感度値から rad/count を直接求める（DPI に依存しない）。 */
export function gameSensitivityToRadPerCount(
  gameId: SensitivityGameId,
  gameSensitivity: number,
): number {
  const yaw = GAME_YAW_DEG_PER_COUNT[gameId] ?? GAME_YAW_DEG_PER_COUNT.VALORANT;
  const sens = clampGameSensitivity(
    gameSensitivity,
    DEFAULT_GAME_SENSITIVITIES[gameId] ?? DEFAULT_GAME_SENSITIVITIES.VALORANT,
  );
  return (sens * yaw * Math.PI) / 180;
}

/** PC 感度設定（純粋ロジック側の入力形）。 */
export interface PcSensitivityInput {
  mode: SensitivityMode;
  dpi: number;
  cm360: number;
  gameId: SensitivityGameId;
  gameSensitivity: number;
}

export interface ResolvedPcSensitivity {
  /** 有効な cm/360（ゲーム換算時は換算後、クランプ済み） */
  cm360: number;
  /** マウス 1 カウントあたりの回転角（rad/count） */
  radPerCount: number;
  dpi: number;
}

/** 設定モードに応じて有効な cm/360 と radPerCount を解決する。 */
export function resolvePcSensitivity(input: PcSensitivityInput): ResolvedPcSensitivity {
  const dpi = clampDpi(input.dpi);
  if (input.mode === 'GAME') {
    const cm360 = gameSensitivityToCm360(input.gameId, input.gameSensitivity, dpi);
    // radPerCount は cm360 経由で求めることで、cm/360 クランプ時も一貫させる
    return { cm360, radPerCount: cm360ToRadPerCount(cm360, dpi), dpi };
  }
  const cm360 = clampCm360(input.cm360);
  return { cm360, radPerCount: cm360ToRadPerCount(cm360, dpi), dpi };
}
