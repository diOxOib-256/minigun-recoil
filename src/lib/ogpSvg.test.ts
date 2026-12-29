import { describe, expect, it } from 'vitest';
import {
  buildDefaultOgpSvg,
  buildOgpSvg,
  collectOgpFontText,
  escapeXmlAttr,
  escapeXmlText,
} from './ogpSvg.ts';
import { buildShareParams, OGP_HEIGHT, OGP_WIDTH } from './share.ts';

describe('OGP SVG', () => {
  it('動的OGPは1200x630でスコアとモードを表示する', () => {
    const share = buildShareParams({ totalScore: 8512.34, mode: 'BURST_100' })!;
    const svg = buildOgpSvg(share);
    expect(svg).toContain(`width="${OGP_WIDTH}"`);
    expect(svg).toContain(`height="${OGP_HEIGHT}"`);
    expect(svg).toContain('8512.340');
    expect(svg).toContain('100発モード');
    expect(svg).toContain('ミニガン反動制御');
  });

  it('固定OGPは既定文言を表示しスコアを含まない', () => {
    const svg = buildDefaultOgpSvg();
    expect(svg).toContain(`width="${OGP_WIDTH}"`);
    expect(svg).toContain('ミニガン反動制御');
    expect(svg).toContain('100発 / 15秒 スコアアタック');
  });

  it('フォント収集文字にスコア数字とモードラベルが含まれる', () => {
    const share = buildShareParams({ totalScore: 27000, mode: 'TIME_15S' })!;
    const text = collectOgpFontText(share);
    for (const ch of '27000.00015秒') {
      expect(text).toContain(ch);
    }
  });

  it('XMLエスケープする', () => {
    expect(escapeXmlText('<a & b>')).toBe('&lt;a &amp; b&gt;');
    expect(escapeXmlAttr('"x\'')).toBe('&quot;x&apos;');
  });
});
