import { TUNING } from '../config/tuning.ts';

/**
 * Web Audio API による合成音エンジン。
 *
 * AudioContext 非対応環境（jsdom 等）やミュート時にも例外を出さない安全実装。
 * すべての再生関数は失敗しても例外を伝播させない。
 */

type AudioContextConstructor = typeof AudioContext;

/**
 * 距離連動の命中音パラメータ（的中心からの正規化距離に基づく補間結果）。
 *
 * - 中心（0）に近いほど基音が高く、ローパスが開いて澄み、ベルの倍音が強くなる
 * - 外縁（1）に近いほど基音が低く、カットオフが下がって鈍くなり、ベル倍音は消える
 * - 減衰時間は中心が長め（澄んだ鈴の余韻）、外縁は短め（18発/秒の連射でも濁らない）
 */
export interface HitSoundParams {
  /** クランプ済みの正規化距離 [0, 1]（ブルズアイ補正前） */
  normalizedDistance: number;
  /** ブルズアイ補正後の実効距離 [0, 1]（音程・音色の補間に使用） */
  effectiveNormalizedDistance: number;
  /** ブルズアイ命中として扱うかどうか */
  isBullseye: boolean;
  /** 基音周波数（Hz）。中心 1760 Hz → 外縁 440 Hz へ指数補間する */
  fundamentalHz: number;
  /** `fundamentalHz` のエイリアス */
  baseFrequencyHz: number;
  /** `fundamentalHz` のエイリアス */
  frequencyHz: number;
  /**
   * ベル倍音（2.0 倍）のゲイン [0, 0.42]。
   * 中心で最大、外縁（距離 1）では 0 になる。
   * 2.76 倍の倍音はこの値の 0.55 倍で再生される。
   */
  bellHarmonicGain: number;
  /** `bellHarmonicGain` のエイリアス */
  bellGain: number;
  /** ローパスフィルタのカットオフ周波数（Hz）。中心 8000 Hz → 外縁 900 Hz */
  filterCutoffHz: number;
  /** `filterCutoffHz` のエイリアス */
  cutoffHz: number;
  /** `filterCutoffHz` のエイリアス */
  lowPassCutoffHz: number;
  /** 命中音の総長（秒）。中心 0.20 秒 → 外縁 0.09 秒 */
  durationSeconds: number;
  /** `durationSeconds` のエイリアス */
  decaySeconds: number;
  /** 命中音のピークゲイン。中心 0.5 → 外縁 0.34（連射時の重なりでも割れにくい値） */
  peakGain: number;
  /** `peakGain` のエイリアス */
  gain: number;
  /** アタック時間（秒）。連射でもクリック感のある立ち上がりを保つ短い値 */
  attackSeconds: number;
}

/** 命中音の基音範囲（Hz） */
const HIT_CENTER_FREQ_HZ = 1760;
const HIT_EDGE_FREQ_HZ = 440;
/** 命中音ローパスのカットオフ範囲（Hz） */
const HIT_CENTER_CUTOFF_HZ = 8000;
const HIT_EDGE_CUTOFF_HZ = 900;
/** 命中音の減衰時間範囲（秒） */
const HIT_CENTER_DURATION_SECONDS = 0.2;
const HIT_EDGE_DURATION_SECONDS = 0.09;
/** 命中音のピークゲイン範囲 */
const HIT_CENTER_PEAK_GAIN = 0.5;
const HIT_EDGE_PEAK_GAIN = 0.34;
/** ベル倍音（2.0 倍成分）の最大ゲイン */
const HIT_MAX_BELL_GAIN = 0.42;
/** ベル倍音の比率: 基音に対する倍音次数 */
const HIT_BELL_PARTIAL_RATIOS: readonly number[] = [2.0, 2.76];
/** 2.76 倍倍音の相対ゲイン（2.0 倍成分に対する比） */
const HIT_BELL_SECOND_PARTIAL_GAIN_RATIO = 0.55;
/** 命中音のアタック時間（秒） */
const HIT_ATTACK_SECONDS = 0.004;

/** 正規化距離を [0, 1] へクランプする。NaN・undefined は外縁（1）として扱う。 */
export function clampHitNormalizedDistance(
  normalizedDistance?: number,
): number {
  if (typeof normalizedDistance !== 'number' || Number.isNaN(normalizedDistance)) {
    return 1;
  }
  if (normalizedDistance <= 0) {
    return 0;
  }
  if (normalizedDistance >= 1) {
    return 1;
  }
  return normalizedDistance;
}

/**
 * 距離（およびブルズアイ判定）から命中音のパラメータを算出する純粋関数。
 *
 * - `normalizedDistance` は `distanceFromCenter / targetRadius` を想定し、
 *   負値・`> 1`・`NaN`・`Infinity` は安全にクランプされる
 * - `normalizedDistance` 省略時はブルズアイなら中心（0）、通常命中なら外縁（1）とみなす
 *   （旧 `playHit(isBullseye)` 1 引数呼び出しとの互換、およびベル音）
 * - `isBullseye` の場合は実効距離をブルズアイ比率以下に補正し、澄んだベル音にする
 */
export function computeHitSoundParams(
  normalizedDistance?: number,
  isBullseye = false,
): HitSoundParams {
  const clamped =
    normalizedDistance === undefined
      ? isBullseye
        ? 0
        : 1
      : clampHitNormalizedDistance(normalizedDistance);
  const effective = isBullseye
    ? Math.min(clamped, TUNING.target.bullseyeRatio)
    : clamped;
  const closeness = 1 - effective;

  // 音程は指数補間で滑らかに下げ、octave 感のある範囲（1760 → 440 Hz）にする
  const fundamentalHz =
    HIT_CENTER_FREQ_HZ *
    Math.pow(HIT_EDGE_FREQ_HZ / HIT_CENTER_FREQ_HZ, effective);
  const filterCutoffHz =
    HIT_CENTER_CUTOFF_HZ *
    Math.pow(HIT_EDGE_CUTOFF_HZ / HIT_CENTER_CUTOFF_HZ, effective);
  const lerp = (center: number, edge: number): number =>
    center + (edge - center) * effective;
  const durationSeconds = lerp(
    HIT_CENTER_DURATION_SECONDS,
    HIT_EDGE_DURATION_SECONDS,
  );
  const peakGain = lerp(HIT_CENTER_PEAK_GAIN, HIT_EDGE_PEAK_GAIN);
  const bellHarmonicGain = HIT_MAX_BELL_GAIN * closeness * closeness;

  return {
    normalizedDistance: clamped,
    effectiveNormalizedDistance: effective,
    isBullseye,
    fundamentalHz,
    baseFrequencyHz: fundamentalHz,
    frequencyHz: fundamentalHz,
    bellHarmonicGain,
    bellGain: bellHarmonicGain,
    filterCutoffHz,
    cutoffHz: filterCutoffHz,
    lowPassCutoffHz: filterCutoffHz,
    durationSeconds,
    decaySeconds: durationSeconds,
    peakGain,
    gain: peakGain,
    attackSeconds: HIT_ATTACK_SECONDS,
  };
}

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
  private volume: number = TUNING.audio.defaultMasterVolume;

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
        this.masterGain.gain.value = this.muted ? 0 : this.volume;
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
          muted ? 0 : this.volume,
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

  /** マスター音量（0〜1）を設定する。非有限値は無視する。 */
  setVolume(volume: number): void {
    if (!Number.isFinite(volume)) {
      return;
    }
    this.volume = Math.min(1, Math.max(0, volume));
    try {
      if (this.masterGain && this.context) {
        this.masterGain.gain.setValueAtTime(
          this.muted ? 0 : this.volume,
          this.context.currentTime,
        );
      }
    } catch {
      // 音量切替の失敗でゲームを落とさない
    }
  }

  getVolume(): number {
    return this.volume;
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

  /**
   * 着弾音を再生する。
   *
   * `normalizedDistance`（中心 0 〜 外縁 1）に応じて音程・音色を連続的に変える:
   * 中央付近は高い基音＋ベルの倍音で澄んだ音、外縁ほど低く鈍い音になる。
   * ベル倍音は基音より短く減衰させ、連射時（18発/秒）にも濁りにくい。
   */
  playHit(isBullseye = false, normalizedDistance?: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const params = computeHitSoundParams(normalizedDistance, isBullseye);
      const start = ctx.currentTime;
      const end = start + params.durationSeconds;

      // 距離に応じてカットオフが下がるローパス（外縁ほど鈍い音色）
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(params.filterCutoffHz, start);
      filter.Q.value = 0.7;
      if (this.masterGain) {
        filter.connect(this.masterGain);
      } else {
        filter.connect(ctx.destination);
      }

      // 短いアタック＋指数減衰のエンベロープ（連射の重なりでも埋もれない）
      const hitGain = ctx.createGain();
      hitGain.gain.setValueAtTime(0.001, start);
      hitGain.gain.exponentialRampToValueAtTime(
        params.peakGain,
        start + params.attackSeconds,
      );
      hitGain.gain.exponentialRampToValueAtTime(0.001, end);
      hitGain.connect(filter);

      // 基音＋ベル倍音（2.0倍 / 2.76倍）。倍音は短く減衰させて鐘らしくする
      const partials: ReadonlyArray<{
        ratio: number;
        gain: number;
        durationSeconds: number;
      }> = [
        { ratio: 1, gain: 1, durationSeconds: params.durationSeconds },
        ...HIT_BELL_PARTIAL_RATIOS.map((ratio, index) => {
          const partialGain =
            index === 0
              ? params.bellHarmonicGain
              : params.bellHarmonicGain * HIT_BELL_SECOND_PARTIAL_GAIN_RATIO;
          return {
            ratio,
            gain: partialGain,
            durationSeconds:
              params.durationSeconds * (index === 0 ? 0.55 : 0.45),
          };
        }),
      ];
      for (const partial of partials) {
        if (partial.ratio !== 1 && partial.gain <= 0.001) {
          continue;
        }
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(
          params.fundamentalHz * partial.ratio,
          start,
        );
        const partialGainNode = ctx.createGain();
        partialGainNode.gain.setValueAtTime(partial.gain, start);
        if (partial.ratio !== 1) {
          partialGainNode.gain.exponentialRampToValueAtTime(
            0.001,
            start + partial.durationSeconds,
          );
        }
        partialGainNode.connect(hitGain);
        osc.connect(partialGainNode);
        osc.start(start);
        osc.stop(end);
      }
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
    this.volume = TUNING.audio.defaultMasterVolume;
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

export function playHit(isBullseye = false, normalizedDistance?: number): void {
  audioSynth.playHit(isBullseye, normalizedDistance);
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

export function setVolume(volume: number): void {
  audioSynth.setVolume(volume);
}

export function getVolume(): number {
  return audioSynth.getVolume();
}
