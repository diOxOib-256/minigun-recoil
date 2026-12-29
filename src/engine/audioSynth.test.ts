import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MinigunAudioSynth,
  computeHitSoundParams,
  isMuted,
  playHit,
  playOverheat,
  playShot,
  playSpinUp,
  getVolume,
  setMuted,
  setVolume,
  unlockAudio,
} from './audioSynth.ts';

describe('audioSynth（AudioContext 非対応環境での安全性）', () => {
  afterEach(() => {
    setMuted(false);
    setVolume(0.35);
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

describe('computeHitSoundParams（距離→音程・音色の純粋関数）', () => {
  const DISTANCES = [0, 0.25, 0.5, 0.75, 1.0] as const;

  it('距離が増えるにつれて基音周波数（音程）が単調減少する', () => {
    const freqs = DISTANCES.map((d) => computeHitSoundParams(d).fundamentalHz);
    for (let i = 1; i < freqs.length; i += 1) {
      expect(freqs[i]).toBeLessThan(freqs[i - 1] as number);
    }
    // 中心 1760 Hz → 外縁 440 Hz の範囲
    expect(freqs[0]).toBeCloseTo(1760);
    expect(freqs[freqs.length - 1]).toBeCloseTo(440);
  });

  it('カットオフと減衰時間も距離とともに単調減少する', () => {
    const cutoffs = DISTANCES.map(
      (d) => computeHitSoundParams(d).filterCutoffHz,
    );
    const durations = DISTANCES.map(
      (d) => computeHitSoundParams(d).durationSeconds,
    );
    for (let i = 1; i < DISTANCES.length; i += 1) {
      expect(cutoffs[i]).toBeLessThan(cutoffs[i - 1] as number);
      expect(durations[i]).toBeLessThan(durations[i - 1] as number);
    }
    expect(cutoffs[0]).toBeCloseTo(8000);
    expect(cutoffs[cutoffs.length - 1]).toBeCloseTo(900);
  });

  it('中央付近はベル倍音が有効で高カットオフ、外縁はベルなし・低カットオフになる', () => {
    const center = computeHitSoundParams(0);
    const nearCenter = computeHitSoundParams(0.05, true);
    const edge = computeHitSoundParams(1);

    // 中心: ベル倍音が強く、カットオフが高い（澄んだ音）
    expect(center.bellHarmonicGain).toBeGreaterThan(0.3);
    expect(nearCenter.bellHarmonicGain).toBeGreaterThan(0.3);
    expect(center.filterCutoffHz).toBeGreaterThan(7500);
    expect(center.fundamentalHz).toBeGreaterThan(1700);

    // 外縁: ベル倍音なし、低カットオフで鈍い音
    expect(edge.bellHarmonicGain).toBe(0);
    expect(edge.bellGain).toBe(0);
    expect(edge.filterCutoffHz).toBeLessThan(1000);
    expect(edge.fundamentalHz).toBeLessThan(500);
  });

  it('ブルズアイ時は省略距離でも中心の澄んだベル音パラメータになる', () => {
    const params = computeHitSoundParams(undefined, true);
    expect(params.normalizedDistance).toBe(0);
    expect(params.fundamentalHz).toBeCloseTo(1760);
    expect(params.bellHarmonicGain).toBeGreaterThan(0.3);
    expect(params.filterCutoffHz).toBeGreaterThan(7500);
  });

  it('負値・>1・NaN・Infinity を安全にクランプする', () => {
    expect(computeHitSoundParams(-0.5).normalizedDistance).toBe(0);
    expect(computeHitSoundParams(-0.5).fundamentalHz).toBeCloseTo(1760);
    expect(computeHitSoundParams(2).normalizedDistance).toBe(1);
    expect(computeHitSoundParams(2).fundamentalHz).toBeCloseTo(440);
    expect(computeHitSoundParams(Number.NaN).normalizedDistance).toBe(1);
    expect(computeHitSoundParams(Number.NaN).fundamentalHz).toBeCloseTo(440);
    expect(computeHitSoundParams(Number.POSITIVE_INFINITY).normalizedDistance).toBe(
      1,
    );
    expect(computeHitSoundParams(Number.NEGATIVE_INFINITY).normalizedDistance).toBe(
      0,
    );
    // 省略時（通常命中）は外縁扱いで例外なく有限値を返す
    const omitted = computeHitSoundParams();
    expect(omitted.normalizedDistance).toBe(1);
    expect(Number.isFinite(omitted.fundamentalHz)).toBe(true);
    expect(Number.isFinite(omitted.filterCutoffHz)).toBe(true);
  });
});

// --- Web Audio モック ---

class MockAudioParam {
  value = 0;
  readonly setCalls: number[] = [];
  readonly rampCalls: number[] = [];

  setValueAtTime(value: number): this {
    this.value = value;
    this.setCalls.push(value);
    return this;
  }

  exponentialRampToValueAtTime(value: number): this {
    this.value = value;
    this.rampCalls.push(value);
    return this;
  }

  linearRampToValueAtTime(value: number): this {
    this.value = value;
    this.rampCalls.push(value);
    return this;
  }
}

class MockAudioNode {
  connectedTo: unknown = null;
  connect(destination: unknown): this {
    this.connectedTo = destination;
    return this;
  }
}

class MockOscillatorNode extends MockAudioNode {
  type = '';
  readonly frequency = new MockAudioParam();
  startedAt: number | null = null;
  stoppedAt: number | null = null;

  start(when: number): void {
    this.startedAt = when;
  }

  stop(when: number): void {
    this.stoppedAt = when;
  }
}

class MockGainNode extends MockAudioNode {
  readonly gain = new MockAudioParam();
}

class MockBiquadFilterNode extends MockAudioNode {
  type = '';
  readonly frequency = new MockAudioParam();
  readonly Q = { value: 0 };
}

class MockAudioContext {
  static lastInstance: MockAudioContext | null = null;
  readonly sampleRate = 48000;
  readonly currentTime = 0;
  state = 'running';
  readonly destination = {};
  readonly oscillators: MockOscillatorNode[] = [];
  readonly filters: MockBiquadFilterNode[] = [];
  readonly gains: MockGainNode[] = [];

  constructor() {
    MockAudioContext.lastInstance = this;
  }

  createGain(): MockGainNode {
    const node = new MockGainNode();
    this.gains.push(node);
    return node;
  }

  createOscillator(): MockOscillatorNode {
    const node = new MockOscillatorNode();
    this.oscillators.push(node);
    return node;
  }

  createBiquadFilter(): MockBiquadFilterNode {
    const node = new MockBiquadFilterNode();
    this.filters.push(node);
    return node;
  }

  createBuffer(
    _channels: number,
    length: number,
    sampleRate: number,
  ): { getChannelData: () => Float32Array } {
    void sampleRate;
    const data = new Float32Array(length);
    return { getChannelData: () => data };
  }

  createBufferSource(): MockAudioNode & { buffer: unknown; start: () => void } {
    return Object.assign(new MockAudioNode(), {
      buffer: null,
      start: () => undefined,
    });
  }

  resume(): Promise<void> {
    return Promise.resolve();
  }
}

describe('playHit（Web Audio モックによる距離連動の発振確認）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setMuted(false);
  });

  function installMock(): void {
    vi.stubGlobal('AudioContext', MockAudioContext);
  }

  it('距離0では高い基音とベル倍音（2.0倍 / 2.76倍）、高カットオフが設定される', () => {
    installMock();
    const synth = new MinigunAudioSynth();
    synth.unlockAudio();
    // unlock で生成されるコンテキストを共有するため再取得して記録を初期化
    const context = MockAudioContext.lastInstance as MockAudioContext;
    context.oscillators.length = 0;
    context.filters.length = 0;

    expect(() => synth.playHit(false, 0)).not.toThrow();

    expect(context.filters).toHaveLength(1);
    expect(context.filters[0]?.type).toBe('lowpass');
    expect(context.filters[0]?.frequency.value).toBeCloseTo(8000);

    // 基音＋ベル倍音2種の発振器が開始・停止される
    expect(context.oscillators.length).toBeGreaterThanOrEqual(3);
    const freqs = context.oscillators.map(
      (osc) => osc.frequency.setCalls[0] as number,
    );
    expect(freqs[0]).toBeCloseTo(1760);
    expect(freqs).toContainEqual(expect.closeTo(1760 * 2.0));
    expect(freqs).toContainEqual(expect.closeTo(1760 * 2.76));
    for (const osc of context.oscillators) {
      expect(osc.startedAt).not.toBeNull();
      expect(osc.stoppedAt).not.toBeNull();
    }
  });

  it('距離0.9では距離0より基音が低くカットオフも低く設定され、例外なく完了する', () => {
    installMock();
    const synth = new MinigunAudioSynth();
    synth.unlockAudio();
    const context = MockAudioContext.lastInstance as MockAudioContext;

    context.oscillators.length = 0;
    context.filters.length = 0;
    synth.playHit(true, 0);
    const centerFreq = context.oscillators[0]?.frequency.value as number;
    const centerCutoff = context.filters[0]?.frequency.value as number;

    context.oscillators.length = 0;
    context.filters.length = 0;
    expect(() => synth.playHit(false, 0.9)).not.toThrow();

    const edgeFreq = context.oscillators[0]?.frequency.value as number;
    const edgeCutoff = context.filters[0]?.frequency.value as number;
    expect(edgeFreq).toBeLessThan(centerFreq);
    expect(edgeFreq).toBeGreaterThan(440);
    expect(edgeFreq).toBeLessThan(600);
    expect(edgeCutoff).toBeLessThan(centerCutoff);
    expect(edgeCutoff).toBeGreaterThan(900);
    expect(edgeCutoff).toBeLessThan(2000);
    // 発振器が開始・停止まで完了する
    expect(context.oscillators.length).toBeGreaterThanOrEqual(1);
    for (const osc of context.oscillators) {
      expect(osc.startedAt).not.toBeNull();
      expect(osc.stoppedAt).not.toBeNull();
    }
  });

  it('距離未指定の旧形式 playHit(true) でも例外なくベル音が再生される', () => {
    installMock();
    const synth = new MinigunAudioSynth();
    synth.unlockAudio();
    const context = MockAudioContext.lastInstance as MockAudioContext;
    context.oscillators.length = 0;
    context.filters.length = 0;

    expect(() => synth.playHit(true)).not.toThrow();
    expect(context.oscillators[0]?.frequency.value).toBeCloseTo(1760);
    expect(context.filters[0]?.frequency.value).toBeGreaterThan(7500);
  });
});

describe('音量設定（setVolume / getVolume）', () => {
  afterEach(() => {
    setMuted(false);
    setVolume(0.35);
  });

  it('0〜1へクランプし、非有限値は無視する', () => {
    const synth = new MinigunAudioSynth();
    synth.setVolume(0.8);
    expect(synth.getVolume()).toBe(0.8);
    synth.setVolume(2);
    expect(synth.getVolume()).toBe(1);
    synth.setVolume(-1);
    expect(synth.getVolume()).toBe(0);
    synth.setVolume(Number.NaN);
    expect(synth.getVolume()).toBe(0);
  });

  it('シングルトン経由でも反映され、resetForTest で既定へ戻る', () => {
    setVolume(0.6);
    expect(getVolume()).toBe(0.6);
    const synth = new MinigunAudioSynth();
    synth.resetForTest();
    expect(synth.getVolume()).toBeCloseTo(0.35);
    expect(synth.isMuted()).toBe(false);
  });
});
