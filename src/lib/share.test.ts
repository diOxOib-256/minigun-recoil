import { describe, expect, it } from 'vitest';
import {
  buildOgpMeta,
  buildShareParams,
  buildShareText,
  buildShareUrl,
  buildXIntentUrl,
  CANONICAL_ORIGIN,
  CANONICAL_URL,
  parseShareParams,
  parseShareScore,
} from './share.ts';

describe('正URL（canonical）', () => {
  it('kuma6box.com サブドメインを正とする', () => {
    expect(CANONICAL_ORIGIN).toBe('https://minigun-recoil.kuma6box.com');
    expect(CANONICAL_URL).toBe('https://minigun-recoil.kuma6box.com/');
  });
});

describe('parseShareParams', () => {
  it('有効な共有クエリを解析する', () => {
    expect(parseShareParams('?s=8512.340&m=burst100')).toMatchObject({
      score: 8512.34,
      scoreText: '8512.340',
      mode: 'BURST_100',
      modeParam: 'burst100',
      modeLabel: '100発',
    });
    expect(parseShareParams('https://example.com/?s=0.000&m=time15s')).toMatchObject({
      score: 0,
      mode: 'TIME_15S',
      modeLabel: '15秒',
    });
    expect(
      parseShareParams(new URLSearchParams('s=27000.000&m=time15s')),
    ).not.toBeNull();
    expect(
      parseShareParams(new URLSearchParams('s=10000.000&m=burst100')),
    ).not.toBeNull();
  });

  it.each([
    ['', '空クエリ'],
    ['?s=8512.340', 'modeなし'],
    ['?m=burst100', 'scoreなし'],
    ['?s=abc&m=burst100', '非数値'],
    ['?s=NaN&m=burst100', 'NaN'],
    ['?s=Infinity&m=burst100', 'Infinity'],
    ['?s=-1.000&m=burst100', '負数'],
    ['?s=+1.000&m=burst100', '符号付き'],
    ['?s=1e3&m=burst100', '指数表記'],
    ['?s=1.0&m=burst100', '小数桁数違い'],
    ['?s=1.0000&m=burst100', '小数桁数過剰'],
    ['?s=01.000&m=burst100', '先行ゼロ'],
    ['?s=100000.000&m=burst100', '過剰桁'],
    ['?s=10000.001&m=burst100', 'burst100上限超過'],
    ['?s=27000.001&m=time15s', 'time15s上限超過'],
    ['?s=1.000&m=BURST_100', '不正なmode値'],
    ['?s=1.000&m=unknown', '未知mode'],
    ['?s=1.000&m=burst100&x=1', '余分なパラメータ'],
    ['?s=1.000&s=2.000&m=burst100', 'score重複'],
    ['?s=1.000&m=burst100&m=time15s', 'mode重複'],
    ['?s=%201.000&m=burst100', '空白入り'],
    ['?s=1.000%0A&m=burst100', '改行入り'],
    ['?s=１.０００&m=burst100', '全角数字'],
    [`?s=${'9'.repeat(40)}.000&m=burst100`, '極端に長い数値'],
  ])('不正なクエリを null にする: %s (%s)', (query) => {
    expect(parseShareParams(query)).toBeNull();
  });
});

describe('parseShareScore', () => {
  it('モード別上限を厳密に適用する', () => {
    expect(parseShareScore('10000.000', 'BURST_100')).toBe('10000.000');
    expect(parseShareScore('10000.001', 'BURST_100')).toBeNull();
    expect(parseShareScore('27000.000', 'TIME_15S')).toBe('27000.000');
    expect(parseShareScore('27000.001', 'TIME_15S')).toBeNull();
  });
});

describe('buildShareParams / URL / 文面', () => {
  it('ラン結果から共有パラメータを作る', () => {
    expect(
      buildShareParams({ totalScore: 8512.34, mode: 'BURST_100' }),
    ).toMatchObject({ scoreText: '8512.340', modeLabel: '100発' });
    expect(
      buildShareParams({ totalScore: Number.NaN, mode: 'BURST_100' }),
    ).toBeNull();
    expect(
      buildShareParams({ totalScore: 99999, mode: 'BURST_100' }),
    ).toBeNull();
  });

  it('共有URLは origin に s と m だけを載せる', () => {
    const share = buildShareParams({ totalScore: 8512.34, mode: 'TIME_15S' })!;
    const url = buildShareUrl('https://example.com/', share);
    expect(url).toBe('https://example.com/?s=8512.340&m=time15s');
    expect(parseShareParams(url)).toMatchObject({ scoreText: '8512.340' });
  });

  it('共有文面はタイトル／スコアとモード／URL／ハッシュタグを空行区切りで並べる', () => {
    const share = buildShareParams({ totalScore: 8512.34, mode: 'BURST_100' })!;
    const shareUrl = buildShareUrl(CANONICAL_ORIGIN, share);
    const text = buildShareText(share, shareUrl);
    expect(text).toBe(
      [
        'ミニガンの反動制御',
        '100発モードでスコア8512.340でした',
        'https://minigun-recoil.kuma6box.com/?s=8512.340&m=burst100',
        '#ミニガン反動制御 #スコアアタック',
      ].join('\n\n'),
    );
    expect(text.split('\n\n')).toHaveLength(4);
    expect(text.match(/#/g)).toHaveLength(2);
  });

  it('X投稿URLは x.com/intent/post で段落構成の文面（URL含む）を渡す', () => {
    const share = buildShareParams({ totalScore: 8512.34, mode: 'TIME_15S' })!;
    const intent = new URL(
      buildXIntentUrl(share, buildShareUrl(CANONICAL_ORIGIN, share)),
    );
    expect(intent.origin + intent.pathname).toBe('https://x.com/intent/post');
    const text = intent.searchParams.get('text') ?? '';
    expect(text).toContain('15秒モードでスコア8512.340でした');
    expect(text.split('\n\n')).toContain(
      'https://minigun-recoil.kuma6box.com/?s=8512.340&m=time15s',
    );
    expect(text.split('\n\n')).toContain('#ミニガン反動制御 #スコアアタック');
    // URLは文面内の段落として渡すため、別パラメータでの二重付与はしない
    expect(intent.searchParams.get('url')).toBeNull();
  });
});

describe('buildOgpMeta', () => {
  it('有効時はスコア・モード入りのタイトルと説明文', () => {
    const share = buildShareParams({ totalScore: 8512.34, mode: 'BURST_100' })!;
    expect(buildOgpMeta(share)).toEqual({
      title: 'ミニガン反動制御 100発モード スコア8512.340',
      description: 'ミニガンの反動制御、100発モードでスコア8512.340でした。',
    });
  });

  it('null 時は固定OGPのタイトルと説明文', () => {
    expect(buildOgpMeta(null)).toEqual({
      title: 'ミニガン反動制御',
      description:
        'ミニガンの反動を打ち消して的中央を狙うスコアアタック。100発モードと15秒モード。',
    });
  });
});
