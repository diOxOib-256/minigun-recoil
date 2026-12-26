import { beforeEach, describe, expect, it } from 'vitest';
import {
  HIGH_SCORE_STORAGE_KEY,
  clearHighScores,
  getHighScoreKey,
  loadHighScores,
  saveHighScore,
} from './highScoreStore.ts';

describe('highScoreStore', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('getHighScoreKey は `${mode}:${inputMethod}` 形式', () => {
    expect(getHighScoreKey('BURST_100', 'MOUSE_LOCK')).toBe('BURST_100:MOUSE_LOCK');
    expect(getHighScoreKey('TIME_15S', 'TOUCH_DRAG')).toBe('TIME_15S:TOUCH_DRAG');
  });

  it('初期状態では空オブジェクト', () => {
    expect(loadHighScores()).toEqual({});
  });

  it('saveHighScore はベスト更新時のみ保存する', () => {
    expect(saveHighScore('BURST_100', 'MOUSE_FREE', 500)).toBe(true);
    expect(loadHighScores()['BURST_100:MOUSE_FREE']).toBe(500);

    // 同点・下回るスコアは保存しない
    expect(saveHighScore('BURST_100', 'MOUSE_FREE', 500)).toBe(false);
    expect(saveHighScore('BURST_100', 'MOUSE_FREE', 300)).toBe(false);
    expect(loadHighScores()['BURST_100:MOUSE_FREE']).toBe(500);

    // 上回るスコアは更新する
    expect(saveHighScore('BURST_100', 'MOUSE_FREE', 750)).toBe(true);
    expect(loadHighScores()['BURST_100:MOUSE_FREE']).toBe(750);
  });

  it('モード・入力方式ごとに独立して保存する', () => {
    saveHighScore('BURST_100', 'MOUSE_LOCK', 100);
    saveHighScore('TIME_15S', 'MOUSE_LOCK', 200);
    saveHighScore('BURST_100', 'TOUCH_DRAG', 300);
    expect(loadHighScores()).toEqual({
      'BURST_100:MOUSE_LOCK': 100,
      'TIME_15S:MOUSE_LOCK': 200,
      'BURST_100:TOUCH_DRAG': 300,
    });
  });

  it('破損JSONでも例外なく空を返す', () => {
    localStorage.setItem(HIGH_SCORE_STORAGE_KEY, '{not-json');
    expect(loadHighScores()).toEqual({});

    localStorage.setItem(HIGH_SCORE_STORAGE_KEY, JSON.stringify(['array']));
    expect(loadHighScores()).toEqual({});

    localStorage.setItem(HIGH_SCORE_STORAGE_KEY, JSON.stringify('string'));
    expect(loadHighScores()).toEqual({});
  });

  it('不正な値は読み込み時に除外される', () => {
    localStorage.setItem(
      HIGH_SCORE_STORAGE_KEY,
      JSON.stringify({
        'BURST_100:MOUSE_FREE': 123,
        'BURST_100:MOUSE_LOCK': 'bad',
        'TIME_15S:TOUCH_DRAG': -5,
      }),
    );
    expect(loadHighScores()).toEqual({ 'BURST_100:MOUSE_FREE': 123 });
  });

  it('破損データがある状態でも新規保存できる', () => {
    localStorage.setItem(HIGH_SCORE_STORAGE_KEY, 'broken');
    expect(saveHighScore('BURST_100', 'MOUSE_FREE', 42)).toBe(true);
    expect(loadHighScores()).toEqual({ 'BURST_100:MOUSE_FREE': 42 });
  });

  it('無効なスコアは保存しない', () => {
    expect(saveHighScore('BURST_100', 'MOUSE_FREE', Number.NaN)).toBe(false);
    expect(saveHighScore('BURST_100', 'MOUSE_FREE', 0)).toBe(false);
    expect(saveHighScore('BURST_100', 'MOUSE_FREE', -1)).toBe(false);
    expect(loadHighScores()).toEqual({});
  });

  it('clearHighScores で消去できる', () => {
    saveHighScore('BURST_100', 'MOUSE_FREE', 10);
    clearHighScores();
    expect(loadHighScores()).toEqual({});
  });
});
