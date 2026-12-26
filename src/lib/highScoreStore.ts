import type {
  GameMode,
  HighScoreStore,
  InputMethod,
} from '../types/scoreAttack.ts';

/**
 * ハイスコアの localStorage 保存。
 * キーは `${mode}:${inputMethod}` 形式。破損JSON・不正値に対して耐性を持つ。
 */

export const HIGH_SCORE_STORAGE_KEY = 'minigun-recoil:high-scores';

export function getHighScoreKey(mode: GameMode, inputMethod: InputMethod): string {
  return `${mode}:${inputMethod}`;
}

function validateStore(parsed: unknown): HighScoreStore {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }
  const store: HighScoreStore = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      store[key] = value;
    }
  }
  return store;
}

/** 保存済みハイスコアを読み込む。利用不可・破損時は空オブジェクトを返す。 */
export function loadHighScores(): HighScoreStore {
  try {
    if (typeof localStorage === 'undefined') {
      return {};
    }
    const raw = localStorage.getItem(HIGH_SCORE_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    return validateStore(JSON.parse(raw) as unknown);
  } catch {
    return {};
  }
}

/**
 * ベストスコアを更新した場合のみ保存する。
 * @returns 保存した（ベスト更新した）場合は true、それ以外は false
 */
export function saveHighScore(
  mode: GameMode,
  inputMethod: InputMethod,
  score: number,
): boolean {
  if (!Number.isFinite(score) || score <= 0) {
    return false;
  }
  try {
    if (typeof localStorage === 'undefined') {
      return false;
    }
    const store = loadHighScores();
    const key = getHighScoreKey(mode, inputMethod);
    const current = store[key] ?? 0;
    if (score <= current) {
      return false;
    }
    store[key] = score;
    localStorage.setItem(HIGH_SCORE_STORAGE_KEY, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

/** テスト・リセット用にハイスコアをすべて消去する。 */
export function clearHighScores(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(HIGH_SCORE_STORAGE_KEY);
    }
  } catch {
    // 無視する
  }
}
