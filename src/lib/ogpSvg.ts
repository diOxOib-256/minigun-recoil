/**
 * 1200×630 OGP画像用のSVG構築（純粋ロジック）。
 * `share` が null の場合は固定OGP画像（既定デザイン）を描く。
 * 動的OGPの文字はすべて検証済みの数値・固定ラベルからのみ組み立てる。
 */
import {
  OGP_HEIGHT,
  OGP_WIDTH,
  type ShareParams,
} from './share.ts';

const FONT_FAMILY = 'Noto Sans JP';

/** すべてのデザインで使う固定文字（フォントサブセット取得用） */
export const OGP_STATIC_FONT_TEXT =
  'ミニガン反動制御スコア100発15秒モード的中央を狙え反動を打ち消して・アタック0123456789.,/-';

export function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escapeXmlAttr(value: string): string {
  return escapeXmlText(value).replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** 描画に必要な文字だけを集め、Google Fonts のサブセット取得に使う */
export function collectOgpFontText(share: ShareParams | null): string {
  const parts = [OGP_STATIC_FONT_TEXT];
  if (share !== null) {
    parts.push(share.scoreText, share.modeLabel, 'スコア');
  }
  const seen = new Set<string>();
  for (const part of parts) {
    for (const ch of part) {
      const code = ch.codePointAt(0) ?? 0;
      if (code <= 0x1f || code === 0x7f || code > 0xffff) continue;
      seen.add(ch);
    }
  }
  return Array.from(seen).join('');
}

function targetRings(cx: number, cy: number): string[] {
  const rings = [
    { r: 230, stroke: '#475569', width: 3, fill: 'none' },
    { r: 184, stroke: '#64748b', width: 2, fill: 'none' },
    { r: 138, stroke: '#475569', width: 2, fill: 'none' },
    { r: 92, stroke: '#64748b', width: 2, fill: 'none' },
    { r: 46, stroke: '#f59e0b', width: 2, fill: 'none' },
    { r: 16, stroke: 'none', width: 0, fill: '#f59e0b' },
  ];
  return rings.map(
    (ring) =>
      `<circle cx="${cx}" cy="${cy}" r="${ring.r}" fill="${ring.fill}" stroke="${ring.stroke}" stroke-width="${ring.width}"/>`,
  );
}

function background(): string[] {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OGP_WIDTH}" height="${OGP_HEIGHT}" viewBox="0 0 ${OGP_WIDTH} ${OGP_HEIGHT}">`,
    '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">',
    '<stop offset="0" stop-color="#0a0f1a"/><stop offset="1" stop-color="#111827"/>',
    '</linearGradient></defs>',
    `<rect width="${OGP_WIDTH}" height="${OGP_HEIGHT}" fill="url(#bg)"/>`,
    '<circle cx="1060" cy="80" r="280" fill="#f59e0b" opacity="0.08"/>',
    '<circle cx="80" cy="580" r="220" fill="#38bdf8" opacity="0.07"/>',
  ];
}

/** 固定OGP（既定）画像のSVG */
export function buildDefaultOgpSvg(): string {
  return [
    ...background(),
    ...targetRings(1030, 315),
    `<text x="80" y="210" font-family="${FONT_FAMILY}" font-size="84" font-weight="700" fill="#f8fafc">${escapeXmlText('ミニガン反動制御')}</text>`,
    `<text x="84" y="278" font-family="${FONT_FAMILY}" font-size="36" font-weight="700" fill="#fbbf24">${escapeXmlText('反動を打ち消して的中央を狙え')}</text>`,
    `<text x="84" y="340" font-family="${FONT_FAMILY}" font-size="30" font-weight="700" fill="#94a3b8">${escapeXmlText('100発 / 15秒 スコアアタック')}</text>`,
    `<text x="84" y="592" font-family="${FONT_FAMILY}" font-size="22" font-weight="700" fill="#64748b">${escapeXmlText('ミニガン反動制御')}</text>`,
    '</svg>',
  ].join('');
}

/** スコア・モード入りの動的OGP画像SVG */
export function buildOgpSvg(share: ShareParams): string {
  return [
    ...background(),
    ...targetRings(1030, 315),
    `<text x="80" y="150" font-family="${FONT_FAMILY}" font-size="40" font-weight="700" fill="#fbbf24">${escapeXmlText('ミニガン反動制御')}</text>`,
    `<text x="80" y="222" font-family="${FONT_FAMILY}" font-size="44" font-weight="700" fill="#e2e8f0">${escapeXmlText(`${share.modeLabel}モード`)}</text>`,
    `<text x="80" y="292" font-family="${FONT_FAMILY}" font-size="30" font-weight="700" fill="#94a3b8">${escapeXmlText('スコア')}</text>`,
    `<text x="76" y="424" font-family="${FONT_FAMILY}" font-size="124" font-weight="700" fill="#f8fafc">${escapeXmlText(share.scoreText)}</text>`,
    `<text x="80" y="592" font-family="${FONT_FAMILY}" font-size="22" font-weight="700" fill="#64748b">${escapeXmlText('ミニガン反動制御')}</text>`,
    '</svg>',
  ].join('');
}
