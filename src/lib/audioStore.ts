import { TUNING } from '../config/tuning.ts';

/** 音量・ミュート設定の localStorage 保存（タイトル画面で変更） */
export const AUDIO_STORAGE_KEY = 'minigun-recoil:audio-settings';

export interface AudioSettings {
  /** マスター音量（0〜1） */
  volume: number;
  muted: boolean;
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  volume: TUNING.audio.defaultMasterVolume,
  muted: false,
};

/** 任意の入力をクランプ済みの正規設定へ寄せる（破損時は既定値） */
export function sanitizeAudioSettings(input: unknown): AudioSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ...DEFAULT_AUDIO_SETTINGS };
  }
  const raw = input as Record<string, unknown>;
  const volume =
    typeof raw.volume === 'number' && Number.isFinite(raw.volume)
      ? Math.min(TUNING.audio.volumeMax, Math.max(TUNING.audio.volumeMin, raw.volume))
      : DEFAULT_AUDIO_SETTINGS.volume;
  return { volume, muted: raw.muted === true };
}

/** 保存済み設定を読み込む。利用不可・破損時は既定設定を返す。 */
export function loadAudioSettings(): AudioSettings {
  try {
    if (typeof localStorage === 'undefined') {
      return sanitizeAudioSettings(null);
    }
    const raw = localStorage.getItem(AUDIO_STORAGE_KEY);
    if (!raw) {
      return sanitizeAudioSettings(null);
    }
    return sanitizeAudioSettings(JSON.parse(raw) as unknown);
  } catch {
    return sanitizeAudioSettings(null);
  }
}

/** 設定をクランプして保存する。保存できたら true。 */
export function saveAudioSettings(settings: AudioSettings): boolean {
  try {
    if (typeof localStorage === 'undefined') {
      return false;
    }
    localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(sanitizeAudioSettings(settings)));
    return true;
  } catch {
    return false;
  }
}

/** テスト・リセット用に設定を消去する。 */
export function clearAudioSettings(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(AUDIO_STORAGE_KEY);
    }
  } catch {
    // 無視する
  }
}
