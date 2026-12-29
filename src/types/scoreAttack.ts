/**
 * スコアアタック全体で共有する型定義。
 * ゲームモード・入力方式・1発ごとの記録・ラン概要をここに集約する。
 */

/** ゲームモード: 100発バースト / 15秒タイム */
export type GameMode = 'BURST_100' | 'TIME_15S';

/** 照準入力方式 */
export type InputMethod = 'MOUSE_LOCK' | 'MOUSE_FREE' | 'TOUCH_DRAG';

/** 2次元ベクトル（論理座標系） */
export interface Vec2 {
  x: number;
  y: number;
}

/** 1発分の着弾記録 */
export interface ShotRecord {
  index: number;
  timestampMs: number;
  offsetX: number;
  offsetY: number;
  distanceFromCenter: number;
  score: number;
  isBullseye: boolean;
}

/** 反動エンジンが1発分返すキック量 */
export interface RecoilSample {
  kickX: number;
  kickY: number;
  heatMultiplier: number;
}

/** 1ランの設定 */
export interface RunSettings {
  mode: GameMode;
  inputMethod: InputMethod;
  /** PC 感度（rad/count、cm/360 基準） */
  pcRadPerCount: number;
  /** スマホ倍率（PC 感度とは独立） */
  touchMultiplier: number;
  /** 垂直FOV（度） */
  verticalFovDeg: number;
  muted: boolean;
  seed: number;
}

/** 1ランの集計結果 */
export interface RunSummary {
  mode: GameMode;
  inputMethod: InputMethod;
  totalScore: number;
  maxPossibleScore: number;
  accuracyPercent: number;
  meanRadius: number;
  bullseyeCount: number;
  shots: ShotRecord[];
  playedAt: string;
}

/** ハイスコア保存形式: `${mode}:${inputMethod}` → ベストスコア */
export type HighScoreStore = Record<string, number>;
