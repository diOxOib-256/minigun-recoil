import { TUNING } from '../config/tuning.ts';

/**
 * 武器レンダラーのモデル差し替え抽象レイヤー。
 *
 * 後から Colab CLI で生成した 3D レンダリング画像 / スプライトシート /
 * WebGL モデル等に差し替えられるよう、描画状態（WeaponRenderState）と
 * アセット情報（WeaponAssetManifest）を描画実装（WeaponRenderer）から明確に分離する。
 * ゲーム側は `createWeaponRenderer(manifest?)` ファクトリ経由でのみ
 * レンダラーを取得し、具体的な描画方式に依存しない。
 */

/** 1フレーム分の武器描画状態 */
export interface WeaponRenderState {
  /** 照準のX座標（論理座標） */
  aimX: number;
  /** 照準のY座標（論理座標） */
  aimY: number;
  /** バレルの向き（ラジアン） */
  barrelAngleRad: number;
  /** バレル回転率（0〜1想定。スピンアップ進捗） */
  spinRatio: number;
  /** ヒート率（0〜1想定） */
  heatRatio: number;
  /** マズルフラッシュ率（0〜1想定。大きいほど強く表示） */
  muzzleFlashRatio: number;
  /** 反動による後退オフセットY */
  recoilKickOffsetY: number;
  /** 描画先キャンバス幅 */
  width: number;
  /** 描画先キャンバス高さ */
  height: number;
}

/** 差し替え可能な武器アセットの識別情報 */
export interface WeaponAssetManifest {
  id: string;
  label: string;
  kind: 'placeholder' | 'sprite' | 'external';
  assetUrl?: string;
}

export const DEFAULT_WEAPON_MANIFEST: WeaponAssetManifest = {
  id: 'placeholder-minigun',
  label: 'Placeholder Minigun',
  kind: 'placeholder',
};

/** 武器描画インターフェース。具体実装はこの形に合わせる。 */
export interface WeaponRenderer {
  readonly manifest: WeaponAssetManifest;
  render(ctx: CanvasRenderingContext2D, state: WeaponRenderState): void;
  dispose?(): void;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

/**
 * Canvas2D による仮描画実装。
 * 回転する6連バレル + ヒートグロー + マズルフラッシュを描く。
 * 実アセット導入後はこのクラスを差し替え（またはファクトリの分岐を追加）するだけよい。
 */
export class PlaceholderMinigunRenderer implements WeaponRenderer {
  readonly manifest: WeaponAssetManifest;
  private disposed = false;

  constructor(manifest: WeaponAssetManifest = DEFAULT_WEAPON_MANIFEST) {
    this.manifest = manifest;
  }

  render(ctx: CanvasRenderingContext2D, state: WeaponRenderState): void {
    if (this.disposed || !ctx || !state) {
      return;
    }

    const width = finiteOr(state.width, 0);
    const height = finiteOr(state.height, 0);
    if (width <= 0 || height <= 0) {
      return;
    }

    const aimX = finiteOr(state.aimX, width / 2);
    const aimY = finiteOr(state.aimY, height / 2);
    const angle = finiteOr(state.barrelAngleRad, 0);
    const spin = clamp01(state.spinRatio);
    const heat = clamp01(state.heatRatio);
    const flash = clamp01(state.muzzleFlashRatio);
    const kickY = finiteOr(state.recoilKickOffsetY, 0);

    // 武器の基点は画面下部中央。反動で後退（+Y）し、照準方向へ回転する。
    const baseX = width / 2;
    const baseY = height * 0.82 + kickY;
    const barrelLength = Math.min(width, height) * 0.22;
    const bodyRadius = Math.min(width, height) * 0.07;
    const spinAngle = spin * Math.PI * 2;

    ctx.save();
    try {
      ctx.clearRect(0, 0, width, height);

      ctx.translate(baseX, baseY);
      ctx.rotate(angle);

      // 本体
      ctx.fillStyle = '#1f2937';
      ctx.beginPath();
      ctx.arc(0, 0, bodyRadius, 0, Math.PI * 2);
      ctx.fill();

      // 回転する6連バレル（バレル指向方向 = -Y を前方とする）
      ctx.fillStyle = '#111827';
      for (let i = 0; i < 6; i += 1) {
        const a = spinAngle + (i * Math.PI) / 3;
        const offsetX = Math.cos(a) * bodyRadius * 0.45;
        const offsetY = Math.sin(a) * bodyRadius * 0.45;
        ctx.beginPath();
        ctx.arc(offsetX, offsetY, bodyRadius * 0.28, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#374151';
        ctx.fillRect(offsetX - bodyRadius * 0.16, offsetY - barrelLength, bodyRadius * 0.32, barrelLength);
        ctx.fillStyle = '#111827';
      }

      // ヒートグロー: ヒート率が高いほど赤く発光する
      if (heat > 0) {
        ctx.globalAlpha = heat * 0.85;
        ctx.fillStyle = heat > TUNING.heat.overheatThreshold ? '#ef4444' : '#f97316';
        ctx.beginPath();
        ctx.arc(0, -barrelLength * 0.45, bodyRadius * (0.5 + heat * 0.6), 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      // マズルフラッシュ
      if (flash > 0) {
        ctx.globalAlpha = flash;
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.moveTo(-bodyRadius * 0.5, -barrelLength);
        ctx.lineTo(0, -barrelLength - bodyRadius * (1 + flash * 1.4));
        ctx.lineTo(bodyRadius * 0.5, -barrelLength);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#fef3c7';
        ctx.beginPath();
        ctx.arc(0, -barrelLength - bodyRadius * 0.2, bodyRadius * 0.35 * flash, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    } finally {
      ctx.restore();
    }

    // 照準方向の補助点（描画責務の確認用。ゲーム側の照準描画とは独立）
    ctx.save();
    try {
      ctx.fillStyle = 'rgba(248, 250, 252, 0.6)';
      ctx.beginPath();
      ctx.arc(aimX, aimY, 2, 0, Math.PI * 2);
      ctx.fill();
    } finally {
      ctx.restore();
    }
  }

  dispose(): void {
    this.disposed = true;
  }
}

/**
 * レンダラーファクトリ。
 * manifest の kind に応じて実装を差し替えられる拡張点。
 * 現在は sprite / external もプレースホルダー描画にフォールバックする
 * （実アセット読み込みは後続ステップでここに追加する）。
 */
export function createWeaponRenderer(
  manifest: WeaponAssetManifest = DEFAULT_WEAPON_MANIFEST,
): WeaponRenderer {
  switch (manifest.kind) {
    case 'sprite':
    case 'external':
      // TODO(Step 2以降): assetUrl のスプライト / 外部モデル描画に差し替え
      return new PlaceholderMinigunRenderer(manifest);
    case 'placeholder':
    default:
      return new PlaceholderMinigunRenderer(manifest);
  }
}
