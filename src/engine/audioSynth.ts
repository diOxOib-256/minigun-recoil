import { TUNING } from '../config/tuning.ts';

/**
 * Web Audio API による合成音エンジン。
 *
 * AudioContext 非対応環境（jsdom 等）やミュート時にも例外を出さない安全実装。
 * すべての再生関数は失敗しても例外を伝播させない。
 */

type AudioContextConstructor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextConstructor | undefined {
  const scope = globalThis as unknown as {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  return scope.AudioContext ?? scope.webkitAudioContext;
}

export class MinigunAudioSynth {
  private context: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private muted = false;
  private readonly masterVolume = TUNING.audio.defaultMasterVolume;

  /** AudioContext を生成・再開する。利用できなければ false を返す（例外は出さない）。 */
  unlockAudio(): boolean {
    try {
      if (!this.context) {
        const Ctor = getAudioContextConstructor();
        if (!Ctor) {
          return false;
        }
        this.context = new Ctor();
        this.masterGain = this.context.createGain();
        this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;
        this.masterGain.connect(this.context.destination);
      }
      if (this.context.state === 'suspended') {
        void this.context.resume();
      }
      return true;
    } catch {
      return false;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    try {
      if (this.masterGain && this.context) {
        this.masterGain.gain.setValueAtTime(
          muted ? 0 : this.masterVolume,
          this.context.currentTime,
        );
      }
    } catch {
      // ミュート切替の失敗でゲームを落とさない
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  private ensureContext(): AudioContext | null {
    if (this.muted) {
      return null;
    }
    if (!this.unlockAudio()) {
      return null;
    }
    return this.context;
  }

  private newGain(
    ctx: AudioContext,
    peak: number,
    durationSeconds: number,
  ): { gain: GainNode; start: number; end: number } {
    const gain = ctx.createGain();
    const start = ctx.currentTime;
    const end = start + durationSeconds;
    gain.gain.setValueAtTime(peak, start);
    gain.gain.exponentialRampToValueAtTime(0.001, end);
    if (this.masterGain) {
      gain.connect(this.masterGain);
    } else {
      gain.connect(ctx.destination);
    }
    return { gain, start, end };
  }

  /** バレル回転のスピンアップ音を再生する。 */
  playSpinUp(durationSeconds: number = TUNING.firing.spinUpSeconds): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const duration = Number.isFinite(durationSeconds) && durationSeconds > 0
        ? durationSeconds
        : TUNING.firing.spinUpSeconds;
      const { gain, start } = this.newGain(ctx, 0.5, duration);
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(80, start);
      osc.frequency.exponentialRampToValueAtTime(720, start + duration);
      osc.connect(gain);
      osc.start(start);
      osc.stop(start + duration);
    } catch {
      // 音声失敗は無視する
    }
  }

  /** 発射音を再生する。 */
  playShot(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const duration = 0.08;
      const { gain, start, end } = this.newGain(ctx, 0.9, duration);

      // ノイズ成分
      const buffer = ctx.createBuffer(1, Math.max(1, Math.floor(ctx.sampleRate * duration)), ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
      }
      const noise = ctx.createBufferSource();
      noise.buffer = buffer;
      noise.connect(gain);
      noise.start(start);

      // 低い胴鳴り成分
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(160, start);
      osc.frequency.exponentialRampToValueAtTime(50, end);
      osc.connect(gain);
      osc.start(start);
      osc.stop(end);
    } catch {
      // 音声失敗は無視する
    }
  }

  /** 着弾音を再生する。ブルズアイ時は高い成功音を重ねる。 */
  playHit(isBullseye = false): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const duration = isBullseye ? 0.22 : 0.1;
      const { gain, start } = this.newGain(ctx, isBullseye ? 0.6 : 0.4, duration);
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(isBullseye ? 1180 : 520, start);
      if (isBullseye) {
        osc.frequency.exponentialRampToValueAtTime(1760, start + duration);
      }
      osc.connect(gain);
      osc.start(start);
      osc.stop(start + duration);
    } catch {
      // 音声失敗は無視する
    }
  }

  /** オーバーヒート警告音を再生する。 */
  playOverheat(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const duration = 0.35;
      const { gain, start } = this.newGain(ctx, 0.55, duration);
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(220, start);
      osc.frequency.linearRampToValueAtTime(110, start + duration);
      osc.connect(gain);
      osc.start(start);
      osc.stop(start + duration);
    } catch {
      // 音声失敗は無視する
    }
  }

  /** テスト等のための内部状態リセット。 */
  resetForTest(): void {
    this.muted = false;
    this.context = null;
    this.masterGain = null;
  }
}

/** シングルトンの共有インスタンス */
export const audioSynth = new MinigunAudioSynth();

export function unlockAudio(): boolean {
  return audioSynth.unlockAudio();
}

export function playSpinUp(durationSeconds?: number): void {
  audioSynth.playSpinUp(durationSeconds);
}

export function playShot(): void {
  audioSynth.playShot();
}

export function playHit(isBullseye = false): void {
  audioSynth.playHit(isBullseye);
}

export function playOverheat(): void {
  audioSynth.playOverheat();
}

export function setMuted(muted: boolean): void {
  audioSynth.setMuted(muted);
}

export function isMuted(): boolean {
  return audioSynth.isMuted();
}
