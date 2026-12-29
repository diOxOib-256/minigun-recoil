import { beforeEach, describe, expect, it } from 'vitest';
import {
  AUDIO_STORAGE_KEY,
  clearAudioSettings,
  DEFAULT_AUDIO_SETTINGS,
  loadAudioSettings,
  saveAudioSettings,
} from './audioStore.ts';

describe('audioStore', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('初期状態では既定設定を返す', () => {
    expect(loadAudioSettings()).toEqual(DEFAULT_AUDIO_SETTINGS);
  });

  it('保存した音量・ミュートを復元できる', () => {
    expect(saveAudioSettings({ volume: 0.8, muted: true })).toBe(true);
    expect(loadAudioSettings()).toEqual({ volume: 0.8, muted: true });
  });

  it('範囲外の音量はクランプされ、不正なミュート値は既定へ戻る', () => {
    localStorage.setItem(
      AUDIO_STORAGE_KEY,
      JSON.stringify({ volume: 9, muted: 'yes' }),
    );
    expect(loadAudioSettings()).toEqual({ volume: 1, muted: false });

    localStorage.setItem(
      AUDIO_STORAGE_KEY,
      JSON.stringify({ volume: -1, muted: true }),
    );
    expect(loadAudioSettings()).toEqual({ volume: 0, muted: true });
  });

  it('破損JSON・欠損フィールドでは既定値へフォールバックする', () => {
    localStorage.setItem(AUDIO_STORAGE_KEY, '{not-json');
    expect(loadAudioSettings()).toEqual(DEFAULT_AUDIO_SETTINGS);

    localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify({ muted: true }));
    expect(loadAudioSettings()).toEqual({
      volume: DEFAULT_AUDIO_SETTINGS.volume,
      muted: true,
    });

    localStorage.setItem(
      AUDIO_STORAGE_KEY,
      JSON.stringify({ volume: 'loud', muted: false }),
    );
    expect(loadAudioSettings()).toEqual(DEFAULT_AUDIO_SETTINGS);
  });

  it('clearAudioSettings で消去でき次回読み込みは既定になる', () => {
    saveAudioSettings({ volume: 0.1, muted: true });
    clearAudioSettings();
    expect(localStorage.getItem(AUDIO_STORAGE_KEY)).toBeNull();
    expect(loadAudioSettings()).toEqual(DEFAULT_AUDIO_SETTINGS);
  });
});
