/**
 * OGP画像のラスタライズ（Cloudflare Workers 向け）。
 * SVG を @cf-wasm/resvg で 1200×630 PNG に変換する。
 * フォントは必要な文字だけの Noto Sans JP サブセットを Google Fonts から取得する
 * （moneydistributer の動的OGP実装と同方式）。取得結果をキャッシュし、
 * 失敗した場合はキャッシュせず呼び出し側の固定OGPフォールバックに委ねる。
 */
import {
  buildDefaultOgpSvg,
  buildOgpSvg,
  collectOgpFontText,
} from '../src/lib/ogpSvg.ts';
import { OGP_HEIGHT, OGP_WIDTH, type ShareParams } from '../src/lib/share.ts';

const FONT_FAMILY = 'Noto Sans JP';

// 解決済みのバイト列のみを保持する。未解決Promiseをリクエスト間で共有すると
// Cloudflare Workers で I/O の帰属エラーになるため共有しない。
const fontCache = new Map<string, Uint8Array[]>();

function fontCacheKey(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return `${text.length}:${hash.toString(36)}`;
}

/** 必要な文字だけの Noto Sans JP サブセット（WOFF2）を取得する */
export async function fetchGoogleFontBuffers(
  text: string,
): Promise<Uint8Array[]> {
  const key = fontCacheKey(text);
  const cached = fontCache.get(key);
  if (cached) {
    return cached;
  }

  const cssUrl =
    'https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@700&display=swap' +
    `&text=${encodeURIComponent(text)}`;
  const cssResponse = await fetch(cssUrl, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    },
  });
  if (!cssResponse.ok) {
    throw new Error(`font css fetch failed: ${cssResponse.status}`);
  }
  const css = await cssResponse.text();
  const urls = Array.from(
    new Set(
      Array.from(css.matchAll(/url\((https:[^)]+)\)/g)).map((m) => m[1]),
    ),
  );
  if (urls.length === 0) {
    throw new Error('font css contains no url');
  }
  const buffers = await Promise.all(
    urls.map(async (url) => {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`font fetch failed: ${response.status}`);
      }
      return new Uint8Array(await response.arrayBuffer());
    }),
  );

  // 取得完了後にのみキャッシュへ保存する（失敗時は保存しない）
  if (fontCache.size > 20) {
    fontCache.clear();
  }
  fontCache.set(key, buffers);
  return buffers;
}

export interface RenderOgpPngOptions {
  fontBuffers?: Uint8Array[];
  fetchFonts?: (text: string) => Promise<Uint8Array[]>;
}

async function renderSvgToPng(
  svg: string,
  share: ShareParams | null,
  options?: RenderOgpPngOptions,
): Promise<Uint8Array> {
  const fontBuffers =
    options?.fontBuffers ??
    (await (options?.fetchFonts ?? fetchGoogleFontBuffers)(
      collectOgpFontText(share),
    ));

  const { Resvg } = await import('@cf-wasm/resvg');
  const resvg = await Resvg.async(svg, {
    font: {
      fontBuffers,
      loadSystemFonts: false,
      defaultFontFamily: FONT_FAMILY,
      sansSerifFamily: FONT_FAMILY,
    },
    fitTo: { mode: 'width', value: OGP_WIDTH },
  });

  try {
    if (resvg.width !== OGP_WIDTH || resvg.height !== OGP_HEIGHT) {
      throw new Error(`unexpected ogp size: ${resvg.width}x${resvg.height}`);
    }
    const rendered = resvg.render();
    try {
      return new Uint8Array(rendered.asPng());
    } finally {
      rendered.free();
    }
  } finally {
    resvg.free();
  }
}

/** スコア・モード入りのOGP PNG（1200×630）を生成する */
export async function renderOgpPng(
  share: ShareParams,
  options?: RenderOgpPngOptions,
): Promise<Uint8Array> {
  return renderSvgToPng(buildOgpSvg(share), share, options);
}

/** 固定OGP PNG（1200×630）を生成する（静的アセット取得失敗時の最終フォールバック）。 */
export async function renderDefaultOgpPng(
  options?: RenderOgpPngOptions,
): Promise<Uint8Array> {
  return renderSvgToPng(buildDefaultOgpSvg(), null, options);
}
