import { afterEach, describe, expect, it } from 'vitest';
import {
  MinigunAudioSynth,
  isMuted,
  playHit,
  playOverheat,
  playShot,
  playSpinUp,
  setMuted,
  unlockAudio,
} from './audioSynth.ts';

describe('audioSynth（AudioContext 非対応環境での安全性）', () => {
  afterEach(() => {
    setMuted(false);
  });

  it('unlockAudio は AudioContext が無くても例外なく false を返す', () => {
    // jsdom には AudioContext が無い想定（ある環境でも例外なしを確認）
    expect(() => unlockAudio()).not.toThrow();
    expect(typeof unlockAudio()).toBe('boolean');
  });

  it('ミュート時の再生系関数は例外を出さない', () => {
    setMuted(true);
    expect(isMuted()).toBe(true);
    expect(() => playSpinUp()).not.toThrow();
    expect(() => playShot()).not.toThrow();
    expect(() => playHit(true)).not.toThrow();
    expect(() => playHit()).not.toThrow();
    expect(() => playOverheat()).not.toThrow();
  });

  it('クラス単体でも安全に動作する', () => {
    const synth = new MinigunAudioSynth();
    expect(() => {
      synth.unlockAudio();
      synth.playSpinUp();
      synth.playShot();
      synth.playHit(true);
      synth.playOverheat();
      synth.setMuted(true);
      synth.setMuted(false);
      synth.resetForTest();
    }).not.toThrow();
    expect(synth.isMuted()).toBe(false);
  });
});
