import { TUNING } from '../config/tuning.ts';
import type { RecoilSample } from '../types/scoreAttack.ts';

/**
 * 反動パターンエンジン（純粋関数）。
 *
 * - 上方向リフト（kickY は常に負）
 * - sin + cos 合成の左右スウェイ
 * - ヒート倍率 heatMultiplier = 1 + clampedHeat * TUNING.recoil.heatRecoilGain
 * - シード付き決定的ジッター（最大 ±TUNING.recoil.jitterMaxRatio を基本キックに乗算）
 *
 * 同一入力（shotIndex / heatRatio / seed）に対して常に同一結果を返す。
 */

/** [0, 1] にクランプする。NaN は 0 扱い。 */
function clampHeatRatio(heatRatio: number): number {
  if (!Number.isFinite(heatRatio)) {
    return 0;
  }
  return Math.min(1, Math.max(0, heatRatio));
}

/** 負数・NaN の shotIndex は 0 扱いにする。 */
function normalizeShotIndex(shotIndex: number): number {
  if (!Number.isFinite(shotIndex) || shotIndex < 0) {
    return 0;
  }
  return Math.floor(shotIndex);
}

/** 決定的ハッシュで [0, 1) の一様乱数を生成する。 */
function seededUnit(seed: number, shotIndex: number, channel: number): number {
  const safeSeed = Number.isFinite(seed) ? Math.floor(seed) : 0;
  let h =
    (safeSeed ^
      Math.imul(shotIndex + 1, 0x9e3779b1) ^
      Math.imul(channel + 1, 0x85ebca6b)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** [-ratio, ratio] のジッター乗数を返す。 */
function jitterFactor(seed: number, shotIndex: number, channel: number): number {
  const unit = seededUnit(seed, shotIndex, channel) * 2 - 1;
  return 1 + unit * TUNING.recoil.jitterMaxRatio;
}

/**
 * 指定発目・ヒート率・シードから反動サンプルを返す。
 *
 * @param shotIndex 発射番号（0始まり想定。負数は 0 扱い）
 * @param heatRatio 現在のヒート率（0〜1にクランプされる）
 * @param seed ラン単位のシード（ジッターを決定的にする）
 */
export function sampleRecoil(
  shotIndex: number,
  heatRatio: number,
  seed: number,
): RecoilSample {
  const index = normalizeShotIndex(shotIndex);
  const heat = clampHeatRatio(heatRatio);
  const heatMultiplier = 1 + heat * TUNING.recoil.heatRecoilGain;

  const sway =
    Math.sin(index * TUNING.recoil.swayFreqSin) * TUNING.recoil.swayAmpX +
    Math.cos(index * TUNING.recoil.swayFreqCos) *
      TUNING.recoil.swaySecondaryAmpX;

  const baseKickX = sway * heatMultiplier;
  const baseKickY = TUNING.recoil.baseLiftY * heatMultiplier;

  return {
    kickX: baseKickX * jitterFactor(seed, index, 0),
    kickY: baseKickY * jitterFactor(seed, index, 1),
    heatMultiplier,
  };
}
