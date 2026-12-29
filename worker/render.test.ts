// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildShareParams } from '../src/lib/share.ts';
import { renderDefaultOgpPng, renderOgpPng } from './render.ts';

const font = new Uint8Array(
  readFileSync(new URL('../src/lib/fixtures/ogp-test-font.woff2', import.meta.url)),
);

function expectPng1200x630(png: Uint8Array): void {
  expect(Array.from(png.slice(0, 4))).toEqual([137, 80, 78, 71]);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  expect(view.getUint32(16)).toBe(1200);
  expect(view.getUint32(20)).toBe(630);
  expect(png.length).toBeGreaterThan(5000);
}

describe('OGP PNG generation', () => {
  it('スコア・モード入りの1200x630 PNGを生成する（サブセットフォント fixture）', async () => {
    const share = buildShareParams({ totalScore: 8512.34, mode: 'BURST_100' })!;
    const png = await renderOgpPng(share, { fontBuffers: [font] });
    expectPng1200x630(png);
  });

  it('固定OGPの1200x630 PNGを生成する', async () => {
    const png = await renderDefaultOgpPng({ fontBuffers: [font] });
    expectPng1200x630(png);
  });
});
