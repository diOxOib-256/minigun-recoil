/**
 * X共有リンクと動的OGP用の共有パラメータ仕様（純粋ロジック）。
 *
 * 共有URL形式: `/?s=<スコア>&m=<モード>`
 * - `s`: 小数第3位固定のスコア文字列（例: `8512.340`）。`formatScore` の出力形式のみ許可する。
 * - `m`: モードパラメータ。`burst100`（BURST_100）/ `time15s`（TIME_15S）のみ許可する。
 *
 * サーバー側にスコアは保存しない（URLに載る値のみ）。不正なパラメータはすべて
 * `null` を返し、呼び出し側は固定OGPへフォールバックすること。
 */
import { formatScore } from '../engine/scoringEngine.ts';
import type { GameMode } from '../types/scoreAttack.ts';

export const OGP_WIDTH = 1200;
export const OGP_HEIGHT = 630;
/** 正のURL（canonical）: kuma6box.com のサブドメイン。OGP・SNS共有はすべてこの origin を使う */
export const CANONICAL_ORIGIN = 'https://minigun-recoil.kuma6box.com';
export const CANONICAL_URL = `${CANONICAL_ORIGIN}/`;
/** 固定OGP（パラメータなし／不正時に使う既定値） */
export const DEFAULT_OGP_TITLE = 'ミニガン反動制御';
export const DEFAULT_OGP_DESCRIPTION =
  'ミニガンの反動を打ち消して的中央を狙うスコアアタック。100発モードと15秒モード。';
export const DEFAULT_OGP_IMAGE_PATH = '/ogp.png';
/** 動的OGP画像エンドポイント */
export const OGP_IMAGE_PATH = '/api/ogp.png';
export const OGP_CACHE_CONTROL = 'public, max-age=86400, s-maxage=604800, immutable';

/** URL上のモード値 */
export const MODE_PARAMS: Readonly<Record<GameMode, string>> = {
  BURST_100: 'burst100',
  TIME_15S: 'time15s',
};

/** モードの表示ラベル */
export const MODE_LABELS: Readonly<Record<GameMode, string>> = {
  BURST_100: '100発',
  TIME_15S: '15秒',
};

/**
 * モードごとのスコア上限（厳密バリデーション用）。
 * BURST_100: 100発 × 100点 = 10000。TIME_15S: 18発/秒 × 15秒 × 100点 = 27000。
 */
export const MODE_MAX_SCORES: Readonly<Record<GameMode, number>> = {
  BURST_100: 10000,
  TIME_15S: 27000,
};

/** スコア文字列: 整数部最大5桁（先行ゼロ不可）+ 小数第3位固定のみ */
const SCORE_PATTERN = /^(0|[1-9]\d{0,4})\.\d{3}$/;
/** クエリ全体の長さ上限（過剰な入力の早期拒否） */
const MAX_QUERY_LENGTH = 64;

export interface ShareParams {
  /** 数値化したスコア */
  score: number;
  /** 小数第3位固定のスコア文字列（表示・OGPにそのまま使う正規形） */
  scoreText: string;
  mode: GameMode;
  /** URL上のモード値（`burst100` / `time15s`） */
  modeParam: string;
  /** 表示ラベル（`100発` / `15秒`） */
  modeLabel: string;
}

export function gameModeToParam(mode: GameMode): string {
  return MODE_PARAMS[mode];
}

export function paramToGameMode(param: string): GameMode | null {
  if (param === MODE_PARAMS.BURST_100) return 'BURST_100';
  if (param === MODE_PARAMS.TIME_15S) return 'TIME_15S';
  return null;
}

/**
 * スコア文字列を厳密に検証する。
 * NaN・負数・過剰桁・指数表記・符号・空白・不正文字・上限超過はいずれも null。
 */
export function parseShareScore(raw: string, mode: GameMode): string | null {
  if (raw.length > 9 || !SCORE_PATTERN.test(raw)) {
    return null;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    return null;
  }
  if (value > MODE_MAX_SCORES[mode]) {
    return null;
  }
  // 小数第3位に丸めた値と一致すること（二重丸めによるすり抜け防止）
  if (Math.round(value * 1000) / 1000 !== value) {
    return null;
  }
  return raw;
}

/**
 * クエリ（URLSearchParams / URL文字列 / クエリ文字列）から共有パラメータを取り出す。
 * `s` と `m` が各1件ずつ、他のパラメータが一切ない場合のみ有効。それ以外は null。
 */
export function parseShareParams(
  input: URLSearchParams | URL | string,
): ShareParams | null {
  let params: URLSearchParams;
  let queryLength: number;
  if (input instanceof URLSearchParams) {
    params = input;
    queryLength = input.toString().length;
  } else if (input instanceof URL) {
    params = input.searchParams;
    queryLength = input.search.length;
  } else {
    const queryStart = input.indexOf('?');
    const query = queryStart >= 0 ? input.slice(queryStart + 1) : input;
    const hashStart = query.indexOf('#');
    const bareQuery = hashStart >= 0 ? query.slice(0, hashStart) : query;
    params = new URLSearchParams(bareQuery);
    queryLength = bareQuery.length;
  }
  if (queryLength === 0 || queryLength > MAX_QUERY_LENGTH) {
    return null;
  }

  const keys = [...params.keys()];
  if (keys.length !== 2 || keys.some((key) => key !== 's' && key !== 'm')) {
    return null;
  }
  const scores = params.getAll('s');
  const modes = params.getAll('m');
  if (scores.length !== 1 || modes.length !== 1) {
    return null;
  }

  const mode = paramToGameMode(modes[0]);
  if (mode === null) {
    return null;
  }
  const scoreText = parseShareScore(scores[0], mode);
  if (scoreText === null) {
    return null;
  }

  return {
    score: Number(scoreText),
    scoreText,
    mode,
    modeParam: MODE_PARAMS[mode],
    modeLabel: MODE_LABELS[mode],
  };
}

/** ラン結果から共有パラメータを作る（不正な結果の場合は null）。 */
export function buildShareParams(input: {
  totalScore: number;
  mode: GameMode;
}): ShareParams | null {
  const modeLabel = MODE_LABELS[input.mode];
  if (modeLabel === undefined || !Number.isFinite(input.totalScore)) {
    return null;
  }
  const scoreText = formatScore(input.totalScore);
  const validated = parseShareScore(scoreText, input.mode);
  if (validated === null) {
    return null;
  }
  return {
    score: Number(validated),
    scoreText: validated,
    mode: input.mode,
    modeParam: MODE_PARAMS[input.mode],
    modeLabel,
  };
}

/** 共有URLを構築する（origin のみにスコアとモードを載せる。サーバー保存なし）。 */
export function buildShareUrl(
  origin: string,
  share: ShareParams,
): string {
  const base = origin.replace(/\/+$/, '');
  return `${base}/?s=${encodeURIComponent(share.scoreText)}&m=${encodeURIComponent(share.modeParam)}`;
}

/** 動的OGP画像URLを構築する。 */
export function buildOgpImageUrl(origin: string, share: ShareParams): string {
  const base = origin.replace(/\/+$/, '');
  return `${base}${OGP_IMAGE_PATH}?s=${encodeURIComponent(share.scoreText)}&m=${encodeURIComponent(share.modeParam)}`;
}

const SHARE_HASHTAGS = ['ミニガン反動制御', 'スコアアタック', 'ブラウザゲーム'] as const;

/** スコア帯（大きいほど良い。モードごとに閾値が異なる） */
export type ShareScoreBand = 'high' | 'mid' | 'low';

/**
 * モード別のスコア帯判定（小数第3位固定の数値スコアで判定）。
 * - BURST_100: >= 7000 で high、>= 3000 で mid、それ以外 low
 * - TIME_15S: >= 18000 で high、>= 8000 で mid、それ以外 low
 */
export function getShareScoreBand(share: ShareParams): ShareScoreBand {
  const thresholds =
    share.mode === 'BURST_100'
      ? { high: 7000, mid: 3000 }
      : { high: 18000, mid: 8000 };
  if (share.score >= thresholds.high) {
    return 'high';
  }
  if (share.score >= thresholds.mid) {
    return 'mid';
  }
  return 'low';
}

const SHARE_HEADLINE_BY_BAND: Readonly<Record<ShareScoreBand, string>> = {
  high: '暴れるミニガンを力でねじ伏せた！！このスコア、超えられるもんなら超えてみろ！！',
  mid: '暴れるミニガンに食らいついた！！これ以上ねじ伏せられるやついる！？',
  low: '暴れるミニガンに完全敗北！！天井を蜂の巣にして終わったんだが、誰か敵をとってくれ！！',
};

/**
 * X投稿画面に載せる共有文面。
 * スコア帯の見出し／モードとスコア／URL／ハッシュタグを空行区切りの段落に分け、
 * 改行を入れて読みやすくする（URLは文面内の段落として含める）。
 */
export function buildShareText(share: ShareParams, shareUrl: string): string {
  return [
    SHARE_HEADLINE_BY_BAND[getShareScoreBand(share)],
    `【${share.modeLabel}モード】スコア ${share.scoreText}`,
    shareUrl,
    SHARE_HASHTAGS.map((tag) => `#${tag}`).join(' '),
  ].join('\n\n');
}

/**
 * Xの投稿画面URLを構築する（押すだけでは投稿しない）。
 * `https://x.com/intent/post` へ文面（共有URL入りの段落構成）だけを渡す。
 */
export function buildXIntentUrl(share: ShareParams, shareUrl: string): string {
  const params = new URLSearchParams({
    text: buildShareText(share, shareUrl),
  });
  return `https://x.com/intent/post?${params.toString()}`;
}

export interface OgpMeta {
  title: string;
  description: string;
}

/** og:title / og:description（twitter:title / twitter:description も同値を使う）。 */
export function buildOgpMeta(share: ShareParams | null): OgpMeta {
  if (share === null) {
    return {
      title: DEFAULT_OGP_TITLE,
      description: DEFAULT_OGP_DESCRIPTION,
    };
  }
  return {
    title: `${DEFAULT_OGP_TITLE} ${share.modeLabel}モード スコア${share.scoreText}`,
    description: `ミニガンの反動制御、${share.modeLabel}モードでスコア${share.scoreText}でした。`,
  };
}
