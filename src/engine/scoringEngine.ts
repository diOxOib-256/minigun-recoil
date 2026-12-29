import { TUNING } from '../config/tuning.ts';
import type {
  GameMode,
  InputMethod,
  RunSummary,
  ShotRecord,
} from '../types/scoreAttack.ts';

/**
 * スコア計算エンジン（純粋関数）。
 *
 * - d = Math.hypot(offsetX, offsetY)
 * - d >= targetRadius、NaN、targetRadius <= 0 の場合は score 0
 * - それ以外は 100 * (1 - d / targetRadius) ^ scoreExponent を小数第3位に丸める
 * - d <= targetRadius * bullseyeRatio の場合はブルズアイ
 */

export interface ShotScoreResult {
  distanceFromCenter: number;
  score: number;
  isBullseye: boolean;
}

function roundScore(score: number): number {
  const factor = 10 ** TUNING.scoring.scoreDecimals;
  return Math.round(score * factor) / factor;
}

/**
 * 1発分のスコアを計算する。
 * `targetRadius` 省略時は TUNING.target.targetRadius を使用する。
 */
export function calculateShotScore(
  offsetX: number,
  offsetY: number,
  targetRadius: number = TUNING.target.targetRadius,
): ShotScoreResult {
  const distance = Math.hypot(offsetX, offsetY);
  const distanceFromCenter = Number.isNaN(distance) ? 0 : distance;

  // NaN（offset 等）・無効な targetRadius・的範囲外は 0 点
  if (
    Number.isNaN(distance) ||
    !Number.isFinite(targetRadius) ||
    targetRadius <= 0 ||
    distance >= targetRadius
  ) {
    return { distanceFromCenter, score: 0, isBullseye: false };
  }

  const raw =
    TUNING.scoring.maxShotScore *
    Math.pow(1 - distance / targetRadius, TUNING.scoring.scoreExponent);

  return {
    distanceFromCenter,
    score: roundScore(raw),
    isBullseye: distance <= targetRadius * TUNING.target.bullseyeRatio,
  };
}

/** スコアを常に小数第3位固定で文字列化する。非有限値は 0.000 扱い。 */
export function formatScore(score: number): string {
  const safe = Number.isFinite(score) ? score : 0;
  return safe.toFixed(TUNING.scoring.scoreDecimals);
}

/** スコアとラン前ベストとの差（小数第3位に丸め）。非有限値は 0 扱い。 */
export function computeScoreDiff(score: number, bestBefore: number): number {
  const safeScore = Number.isFinite(score) ? score : 0;
  const safeBest = Number.isFinite(bestBefore) && bestBefore > 0 ? bestBefore : 0;
  return roundScore(safeScore - safeBest);
}

/** 差分を符号付きで文字列化する（+N / -N / ±0.000）。 */
export function formatScoreDiff(diff: number): string {
  const rounded = roundScore(Number.isFinite(diff) ? diff : 0);
  if (rounded > 0) {
    return `+${formatScore(rounded)}`;
  }
  if (rounded < 0) {
    return `-${formatScore(-rounded)}`;
  }
  return `±${formatScore(0)}`;
}

/**
 * リザルト画面のベスト差表示ラベル。
 * 新ベスト時（ベスト前 > 0）・ベスト未満時は差分、初回新ベスト・ベストなしは null。
 */
export function getBestDiffLabel(
  score: number,
  bestBefore: number,
): string | null {
  const safeBest = Number.isFinite(bestBefore) && bestBefore > 0 ? bestBefore : 0;
  if (safeBest <= 0) {
    return null;
  }
  return formatScoreDiff(computeScoreDiff(score, safeBest));
}

/** オフセットとタイムスタンプから ShotRecord を生成するヘルパー。 */
export function createShotRecord(
  index: number,
  timestampMs: number,
  offsetX: number,
  offsetY: number,
  targetRadius: number = TUNING.target.targetRadius,
): ShotRecord {
  const { distanceFromCenter, score, isBullseye } = calculateShotScore(
    offsetX,
    offsetY,
    targetRadius,
  );
  return {
    index,
    timestampMs,
    offsetX,
    offsetY,
    distanceFromCenter,
    score,
    isBullseye,
  };
}

export interface SummarizeRunInput {
  mode: GameMode;
  inputMethod: InputMethod;
  shots: ShotRecord[];
  playedAt?: string;
  maxPossibleScore?: number;
}

/**
 * ランの集計（RunSummary）を生成する。
 * オブジェクト形式と位置引数形式（mode, inputMethod, shots, playedAt?）の両方を受け付ける。
 *
 * - totalScore: 各発スコアの合計（小数第3位に丸め）
 * - maxPossibleScore: 発数 × maxShotScore（未指定時）
 * - accuracyPercent: スコア > 0 の発射割合（%）。発射なしは 0
 * - meanRadius: 中心からの平均距離。発射なしは 0
 */
export function summarizeRun(input: SummarizeRunInput): RunSummary;
export function summarizeRun(
  mode: GameMode,
  inputMethod: InputMethod,
  shots: ShotRecord[],
  playedAt?: string,
): RunSummary;
export function summarizeRun(
  shots: ShotRecord[],
  mode: GameMode,
  inputMethod: InputMethod,
  playedAt?: string,
): RunSummary;
export function summarizeRun(
  inputOrMode: SummarizeRunInput | GameMode | ShotRecord[],
  maybeInputMethod?: InputMethod | GameMode,
  maybeShots?: ShotRecord[] | InputMethod,
  maybePlayedAt?: string | ShotRecord[],
  maybePlayedAt2?: string,
): RunSummary {
  const input: SummarizeRunInput = Array.isArray(inputOrMode)
    ? {
        mode: (maybeInputMethod as GameMode) ?? 'BURST_100',
        inputMethod: (maybeShots as InputMethod) ?? 'MOUSE_FREE',
        shots: inputOrMode,
        playedAt: typeof maybePlayedAt === 'string' ? maybePlayedAt : maybePlayedAt2,
      }
    : typeof inputOrMode === 'string'
      ? {
          mode: inputOrMode,
          inputMethod: (maybeInputMethod as InputMethod) ?? 'MOUSE_FREE',
          shots: (maybeShots as ShotRecord[]) ?? [],
          playedAt: typeof maybePlayedAt === 'string' ? maybePlayedAt : undefined,
        }
      : inputOrMode;

  const shots = Array.isArray(input.shots) ? [...input.shots] : [];
  const totalScore = roundScore(
    shots.reduce((sum, shot) => sum + (Number.isFinite(shot.score) ? shot.score : 0), 0),
  );
  const maxPossibleScore =
    input.maxPossibleScore !== undefined && Number.isFinite(input.maxPossibleScore)
      ? input.maxPossibleScore
      : shots.length * TUNING.scoring.maxShotScore;

  const hitCount = shots.filter((shot) => Number.isFinite(shot.score) && shot.score > 0).length;
  const accuracyPercent =
    shots.length === 0 ? 0 : roundScore((hitCount / shots.length) * 100);

  const radii = shots
    .map((shot) => shot.distanceFromCenter)
    .filter((d) => Number.isFinite(d));
  const meanRadius =
    radii.length === 0
      ? 0
      : roundScore(radii.reduce((sum, d) => sum + d, 0) / radii.length);

  return {
    mode: input.mode,
    inputMethod: input.inputMethod,
    totalScore,
    maxPossibleScore,
    accuracyPercent,
    meanRadius,
    bullseyeCount: shots.filter((shot) => shot.isBullseye).length,
    shots,
    playedAt: input.playedAt ?? new Date().toISOString(),
  };
}
