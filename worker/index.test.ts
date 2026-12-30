// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleRequest, rewriteHtmlString, type Env } from './index.ts';

const FIXED_HTML = `<!doctype html>
<html lang="ja"><head>
<meta property="og:title" content="ミニガン反動制御" />
<meta property="og:description" content="固定説明" />
<meta property="og:image" content="https://example.com/ogp.png" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:url" content="https://example.com/" />
<link rel="canonical" href="https://example.com/" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:url" content="https://example.com/" />
<meta name="twitter:title" content="ミニガン反動制御" />
<meta name="twitter:description" content="固定説明" />
<meta name="twitter:image" content="https://example.com/ogp.png" />
<title>ミニガン反動制御</title>
</head><body><div id="root"></div></body></html>`;

const FALLBACK_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);

function mockEnv(): Env {
  return {
    ASSETS: {
      async fetch(request: Request): Promise<Response> {
        const url = new URL(request.url);
        if (url.pathname === '/' || url.pathname === '/index.html') {
          return new Response(FIXED_HTML, {
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        if (url.pathname === '/ogp.png') {
          return new Response(FALLBACK_PNG.buffer as ArrayBuffer, {
            headers: { 'Content-Type': 'image/png' },
          });
        }
        return new Response('not found', { status: 404 });
      },
    },
  };
}

function stubFontFetch(): void {
  const font = readFileSync(
    new URL('../src/lib/fixtures/ogp-test-font.woff2', import.meta.url),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('fonts.googleapis.com')) {
        return new Response(
          '@font-face{font-family:"Noto Sans JP";src:url(https://fonts.gstatic.com/test.woff2) format("woff2");}',
          { headers: { 'Content-Type': 'text/css' } },
        );
      }
      if (url.includes('fonts.gstatic.com')) {
        return new Response(font.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'font/woff2' },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Worker handler: HTML OGP rewriting', () => {
  it('有効な共有URLではスコア・モード入りのOGPメタに差し替える', async () => {
    const res = await handleRequest(
      new Request('https://example.com/?s=8512.340&m=burst100'),
      mockEnv(),
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(
      'content="ミニガン反動制御 100発モード スコア8512.340"',
    );
    expect(html).toContain('100発モードでスコア8512.340でした');
    // 動的OGPのURLはアクセス元 origin ではなく正サブドメインに統一される
    expect(html).toContain(
      'content="https://minigun-recoil.kuma6box.com/api/ogp.png?s=8512.340&amp;m=burst100"',
    );
    expect(html).toContain(
      'content="https://minigun-recoil.kuma6box.com/?s=8512.340&amp;m=burst100"',
    );
    expect(html).toContain(
      'href="https://minigun-recoil.kuma6box.com/?s=8512.340&amp;m=burst100"',
    );
    // twitter:url は静的タグのまま（書き換え対象外。詳細は worker/index.ts のコメント参照）
    expect(html).toContain('name="twitter:url" content="https://example.com/"');
    expect(html).not.toContain('https://example.com/api/ogp.png');
    expect(html).toContain('summary_large_image');
    expect(html).toContain(
      '<title>ミニガン反動制御 100発モード スコア8512.340</title>',
    );
  });

  it.each([
    'https://example.com/',
    'https://example.com/?s=abc&m=burst100',
    'https://example.com/?s=-1.000&m=burst100',
    'https://example.com/?s=10000.001&m=burst100',
    'https://example.com/?s=1.000&m=unknown',
  ])('パラメータなし／不正時は固定OGPのまま返す: %s', async (url) => {
    const res = await handleRequest(new Request(url), mockEnv());
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toBe(FIXED_HTML);
    expect(html).toContain('content="固定説明"');
  });
});

describe('Worker handler: OGP image endpoint', () => {
  it('有効なパラメータで1200x630 PNG・200を返す', async () => {
    stubFontFetch();
    const res = await handleRequest(
      new Request('https://example.com/api/ogp.png?s=8512.340&m=burst100'),
      mockEnv(),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('image/png');
    const png = new Uint8Array(await res.arrayBuffer());
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    expect(view.getUint32(16)).toBe(1200);
    expect(view.getUint32(20)).toBe(630);
  });

  it.each([
    'https://example.com/api/ogp.png',
    'https://example.com/api/ogp.png?s=NaN&m=burst100',
    'https://example.com/api/ogp.png?s=99999.999&m=time15s',
    'https://example.com/api/ogp.png?s=1.000&m=BAD',
  ])('不正時は固定OGP画像を200で返す: %s', async (url) => {
    const res = await handleRequest(new Request(url), mockEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('image/png');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(bytes)).toEqual(Array.from(FALLBACK_PNG));
  });
});

describe('rewriteHtmlString', () => {
  it('meta content を差し替え、対象が無ければ content を追加する', () => {
    const html =
      '<title>x</title><meta property="og:title"><link rel="canonical" href="https://old.example/">';
    const out = rewriteHtmlString(html, {
      title: 'T & <Score>',
      canonical: 'https://minigun-recoil.kuma6box.com/?s=1.000&m=burst100',
      metas: [{ attr: 'property', key: 'og:title', content: 'A "quoted"' }],
    });
    expect(out).toContain('<title>T &amp; &lt;Score&gt;</title>');
    expect(out).toContain('content="A &quot;quoted&quot;"');
    expect(out).toContain(
      'href="https://minigun-recoil.kuma6box.com/?s=1.000&amp;m=burst100"',
    );
    expect(out).not.toContain('old.example');
  });
});
