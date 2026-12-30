/**
 * Cloudflare Workers エントリ（静的アセット配信＋動的OGP）。
 *
 * 従来の静的アセット配信（assets.directory = ./dist、`single-page-application`）に
 * Worker を前面に追加し、次の2点だけを横取りする。それ以外はすべて既存の
 * アセット配信にそのまま渡すため、通常のゲーム配信は壊れない。
 *
 * 1. `GET /api/ogp.png?s=...&m=...` — 有効な共有パラメータならスコア・モード入りの
 *    1200×630 PNG を返す。不正・生成失敗時は固定OGP画像（`/ogp.png`）を 200 で返す。
 * 2. `GET /?s=...&m=...`（`/` または `/index.html`）— 有効な場合のみ、index.html の
 *    OGPメタ（og:title 等）をスコア・モード入りに差し替える。
 *    パラメータなし／不正な場合は固定OGPのまま（既存メタ）にフォールバックする。
 *
 * スコアは URL 上だけに載り、サーバー側に保存しない（KV/D1/R2 等への保存なし）。
 */
import { escapeXmlAttr } from '../src/lib/ogpSvg.ts';
import {
  buildOgpImageUrl,
  buildOgpMeta,
  buildShareUrl,
  CANONICAL_ORIGIN,
  DEFAULT_OGP_IMAGE_PATH,
  OGP_CACHE_CONTROL,
  OGP_IMAGE_PATH,
  parseShareParams,
  type ShareParams,
} from '../src/lib/share.ts';
import { renderDefaultOgpPng, renderOgpPng } from './render.ts';

interface AssetsFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  ASSETS: AssetsFetcher;
}

interface MetaTarget {
  /** 属性名（property / name） */
  attr: 'property' | 'name';
  key: string;
  content: string;
}

// Cloudflare Workers のグローバル（型定義パッケージなしで最小宣言）
declare global {
  class HTMLRewriter {
    on(
      selector: string,
      handler: {
        element: (element: {
          setAttribute: (name: string, value: string) => void;
          text: (value: string) => void;
        }) => void;
      },
    ): HTMLRewriter;
    transform(response: Response): Response;
  }
}

function pngResponse(body: ArrayBuffer | Uint8Array): Response {
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
  return new Response(bytes.buffer as ArrayBuffer, {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': OGP_CACHE_CONTROL,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * 固定OGP画像を 200 で返す。
 * まず静的アセット `/ogp.png` を読み、失敗時のみ固定SVGから PNG を生成する。
 */
async function fallbackPngResponse(request: Request, env: Env): Promise<Response> {
  try {
    const assetResponse = await env.ASSETS.fetch(
      new Request(new URL(DEFAULT_OGP_IMAGE_PATH, request.url), {
        method: 'GET',
      }),
    );
    if (assetResponse.ok) {
      const bytes = new Uint8Array(await assetResponse.arrayBuffer());
      if (bytes.length > 0) {
        return pngResponse(bytes);
      }
    }
  } catch {
    // 静的アセット取得に失敗した場合は生成にフォールバックする
  }
  const png = await renderDefaultOgpPng();
  return pngResponse(png);
}

async function handleOgpImage(
  request: Request,
  env: Env,
  share: ShareParams | null,
): Promise<Response> {
  if (share !== null) {
    try {
      const png = await renderOgpPng(share);
      return pngResponse(png);
    } catch {
      // 生成失敗時は固定OGPへフォールバックする（500にしない）
    }
  }
  return fallbackPngResponse(request, env);
}

interface RewriteSpec {
  title: string;
  /** `<link rel="canonical">` の href（共有URL） */
  canonical: string;
  metas: MetaTarget[];
}

function buildRewriteSpec(share: ShareParams): RewriteSpec {
  const meta = buildOgpMeta(share);
  // 正URLは常に canonical サブドメインに統一する（workers.dev 経由のアクセスでも同じ正URLになる）
  const shareUrl = buildShareUrl(CANONICAL_ORIGIN, share);
  const imageUrl = buildOgpImageUrl(CANONICAL_ORIGIN, share);
  return {
    title: meta.title,
    canonical: shareUrl,
    metas: [
      { attr: 'property', key: 'og:title', content: meta.title },
      { attr: 'property', key: 'og:description', content: meta.description },
      { attr: 'property', key: 'og:image', content: imageUrl },
      { attr: 'property', key: 'og:image:alt', content: meta.title },
      { attr: 'property', key: 'og:url', content: shareUrl },
      // twitter:url は書き換え対象にしない: 本番 HTMLRewriter でハンドラ登録時に要素自体が消えたため、
      // 静的 index.html の正URL（ルート）のまま残す（ドメインは正サブドメインで統一される）
      { attr: 'name', key: 'twitter:title', content: meta.title },
      { attr: 'name', key: 'twitter:description', content: meta.description },
      { attr: 'name', key: 'twitter:image', content: imageUrl },
      { attr: 'name', key: 'twitter:image:alt', content: meta.title },
    ],
  };
}

/**
 * HTMLRewriter が無い環境（単体テスト等）向けの文字列置換フォールバック。
 * 本番（Workers）では HTMLRewriter を使い、同じ差し替えを行う。
 */
export function rewriteHtmlString(html: string, spec: RewriteSpec): string {
  let result = html.replace(
    /<title>[^<]*<\/title>/i,
    `<title>${escapeXmlAttr(spec.title)}</title>`,
  );
  const canonical = escapeXmlAttr(spec.canonical);
  result = result.replace(
    /<link[^>]*rel="canonical"[^>]*>/i,
    (tag) =>
      /href="[^"]*"/.test(tag)
        ? tag.replace(/href="[^"]*"/, `href="${canonical}"`)
        : tag.replace(/\/?>$/, ` href="${canonical}">`),
  );
  for (const meta of spec.metas) {
    const attrPattern = new RegExp(
      `<meta[^>]*${meta.attr}="${meta.key.replace(/:/g, '\\:')}"[^>]*>`,
      'i',
    );
    const content = escapeXmlAttr(meta.content);
    result = result.replace(attrPattern, (tag) => {
      if (/content="[^"]*"/.test(tag)) {
        return tag.replace(/content="[^"]*"/, `content="${content}"`);
      }
      return tag.replace(/\/?>$/, ` content="${content}">`);
    });
  }
  return result;
}

async function handleHtmlWithShare(
  request: Request,
  env: Env,
  share: ShareParams,
): Promise<Response> {
  const response = await env.ASSETS.fetch(request);
  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok || !contentType.includes('text/html')) {
    return response;
  }

  const spec = buildRewriteSpec(share);

  try {
    if (typeof HTMLRewriter !== 'undefined') {
      const setMeta = (content: string) => ({
        element(element: {
          setAttribute: (name: string, value: string) => void;
        }) {
          element.setAttribute('content', content);
        },
      });
      // <title> 要素は HTMLRewriter の text() で差し替えると応答が途中で
      // 切断されるため書き換えない（og:title / twitter:title が要件を満たす）。
      let rewriter = new HTMLRewriter();
      for (const meta of spec.metas) {
        rewriter = rewriter.on(
          `meta[${meta.attr}="${meta.key}"]`,
          setMeta(meta.content),
        );
      }
      rewriter = rewriter.on('link[rel="canonical"]', {
        element(element: {
          setAttribute: (name: string, value: string) => void;
        }) {
          element.setAttribute('href', spec.canonical);
        },
      });
      return rewriter.transform(response);
    }
  } catch {
    // HTMLRewriter 失敗時は文字列置換へフォールバックする
  }

  const html = await response.text();
  return new Response(rewriteHtmlString(html, spec), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
    },
  });
}

export async function handleRequest(
  request: Request,
  env: Env,
): Promise<Response> {
  const url = new URL(request.url);
  const isRead = request.method === 'GET' || request.method === 'HEAD';

  if (isRead && url.pathname === OGP_IMAGE_PATH) {
    return handleOgpImage(request, env, parseShareParams(url.searchParams));
  }

  if (
    isRead &&
    (url.pathname === '/' || url.pathname === '/index.html')
  ) {
    const share = parseShareParams(url.searchParams);
    if (share !== null) {
      return handleHtmlWithShare(request, env, share);
    }
    // パラメータなし／不正時は固定OGPのまま通常配信する
  }

  return env.ASSETS.fetch(request);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
};
