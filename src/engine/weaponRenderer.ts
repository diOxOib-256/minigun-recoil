import { TUNING } from '../config/tuning.ts';
import { loadGlbModel } from './glbLoader.ts';
import type { GlbTriangle, ParsedGlbModel } from './glbLoader.ts';
import {
  clipPolygonNearPlane,
  compareDepthThenOrder,
  expandScreenTriangle,
  fanTriangulate,
} from './nearClip.ts';
import type { CameraClipVertex } from './nearClip.ts';

/**
 * 武器レンダラーのモデル差し替え抽象レイヤー。
 *
 * Google Colab CLI で生成した軽量 3D モデル（public/models/minigun.glb）を
 * Canvas2D 上で 3D 透視投影・バレル回転・反動後退・ヒート発光込みで描画する
 * `GlbMinigunRenderer` を既定実装とし、ロード中やフォールバック用に
 * `PlaceholderMinigunRenderer` も保持する。
 */

/** 1フレーム分の武器描画状態 */
export interface WeaponRenderState {
  /** 照準のX座標（スクリーン座標 px） */
  aimX: number;
  /** 照準のY座標（スクリーン座標 px） */
  aimY: number;
  /** バレルの向き（ラジアン） */
  barrelAngleRad: number;
  /** バレル回転率（0〜1想定。スピンアップ進捗） */
  spinRatio: number;
  /** バレル累積回転角（ラジアン。省略時は spinRatio から自動進行） */
  barrelSpinRad?: number;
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

export const PLACEHOLDER_WEAPON_MANIFEST: WeaponAssetManifest = {
  id: 'placeholder-minigun',
  label: 'Placeholder Minigun',
  kind: 'placeholder',
};

export const MINIGUN_GLB_MANIFEST: WeaponAssetManifest = {
  id: 'minigun-glb-v1',
  label: 'Colab 3D Minigun (GLB)',
  kind: 'external',
  assetUrl: '/models/minigun.glb',
};

export const DEFAULT_WEAPON_MANIFEST: WeaponAssetManifest = MINIGUN_GLB_MANIFEST;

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

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/**
 * Canvas2D による仮描画実装（フォールバック・単体テスト用）。
 */
export class PlaceholderMinigunRenderer implements WeaponRenderer {
  readonly manifest: WeaponAssetManifest;
  private disposed = false;

  constructor(manifest: WeaponAssetManifest = PLACEHOLDER_WEAPON_MANIFEST) {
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

    const baseX = width / 2;
    const baseY = height * 0.82 + kickY;
    const barrelLength = Math.min(width, height) * 0.22;
    const bodyRadius = Math.min(width, height) * 0.07;
    const spinAngle =
      state.barrelSpinRad !== undefined && Number.isFinite(state.barrelSpinRad)
        ? state.barrelSpinRad
        : spin * Math.PI * 2;

    ctx.save();
    try {
      ctx.clearRect(0, 0, width, height);

      ctx.translate(baseX, baseY);
      ctx.rotate(angle);

      ctx.fillStyle = '#1f2937';
      ctx.beginPath();
      ctx.arc(0, 0, bodyRadius, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#111827';
      for (let i = 0; i < 6; i += 1) {
        const a = spinAngle + (i * Math.PI) / 3;
        const offsetX = Math.cos(a) * bodyRadius * 0.45;
        const offsetY = Math.sin(a) * bodyRadius * 0.45;
        ctx.beginPath();
        ctx.arc(offsetX, offsetY, bodyRadius * 0.28, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#374151';
        ctx.fillRect(
          offsetX - bodyRadius * 0.16,
          offsetY - barrelLength,
          bodyRadius * 0.32,
          barrelLength,
        );
        ctx.fillStyle = '#111827';
      }

      if (heat > 0) {
        ctx.globalAlpha = heat * 0.85;
        ctx.fillStyle =
          heat > TUNING.heat.overheatThreshold ? '#ef4444' : '#f97316';
        ctx.beginPath();
        ctx.arc(
          0,
          -barrelLength * 0.45,
          bodyRadius * (0.5 + heat * 0.6),
          0,
          Math.PI * 2,
        );
        ctx.fill();
        ctx.globalAlpha = 1;
      }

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
        ctx.arc(
          0,
          -barrelLength - bodyRadius * 0.2,
          bodyRadius * 0.35 * flash,
          0,
          Math.PI * 2,
        );
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    } finally {
      ctx.restore();
    }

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

interface ProjectedTriangle {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly depth: number;
  readonly fill: string;
  /** 安定タイブレーク用の挿入順インデックス（ノード順→三角形順→ファン順） */
  readonly order: number;
}

/** 武器カメラ空間の near クリップ深度（従来の丸ごと捨て境界と同一値） */
export const WEAPON_NEAR_CLIP_DEPTH = 0.6;
/** 武器三角形の継ぎ目クラック防止膨張量（px） */
export const WEAPON_SCREEN_EXPANSION_PX = 0.5;

interface Point3D {
  x: number;
  y: number;
  z: number;
}

/**
 * Google Colab CLI で生成した軽量 GLB モデル（public/models/minigun.glb）を
 * Canvas2D 上でリアルタイム 3D 描画するレンダラー。
 *
 * - "barrels" ノード: スピンアップ〜連射に合わせてローカル Y 軸周りに連続回転
 * - ヒート演出: ヒート率上昇でバレル先端からオレンジ→白熱レッドへ発光＋周囲熱気グロー
 * - 反動演出: recoilKickOffsetY に応じて 3D モデル全体が後方へキックバック＆微振動
 * - マズルフラッシュ: 3D 銃口先端の投影座標に多層フラッシュを描画
 */
export class GlbMinigunRenderer implements WeaponRenderer {
  readonly manifest: WeaponAssetManifest;
  private model: ParsedGlbModel | null;
  private fallback: PlaceholderMinigunRenderer;
  private disposed = false;
  private internalSpinRad = 0;

  constructor(
    manifest: WeaponAssetManifest = MINIGUN_GLB_MANIFEST,
    preloadedModel?: ParsedGlbModel,
  ) {
    this.manifest = manifest;
    this.model = preloadedModel ?? null;
    this.fallback = new PlaceholderMinigunRenderer(manifest);

    if (!this.model && manifest.assetUrl && typeof fetch === 'function') {
      void loadGlbModel(manifest.assetUrl)
        .then((parsed) => {
          if (!this.disposed) {
            this.model = parsed;
          }
        })
        .catch(() => {
          // ロード失敗時はプレースホルダー描画を維持する
        });
    }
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

    if (!this.model) {
      this.fallback.render(ctx, state);
      return;
    }

    const aimX = finiteOr(state.aimX, width / 2);
    const aimY = finiteOr(state.aimY, height / 2);
    const spin = clamp01(state.spinRatio);
    const heat = clamp01(state.heatRatio);
    const flash = clamp01(state.muzzleFlashRatio);
    const kickY = Math.max(0, finiteOr(state.recoilKickOffsetY, 0));

    if (
      state.barrelSpinRad !== undefined &&
      Number.isFinite(state.barrelSpinRad)
    ) {
      this.internalSpinRad = state.barrelSpinRad;
    } else {
      this.internalSpinRad += spin * 0.42;
    }
    const spinRad = this.internalSpinRad;

    // 照準位置に応じた自然なヨー・ピッチ追従（見やすい範囲にクランプ）
    const normAimX = Math.max(-1, Math.min(1, (aimX - width / 2) / (width * 0.5)));
    const normAimY = Math.max(
      -1,
      Math.min(1, (aimY - height * 0.42) / (height * 0.45)),
    );
    const yawRad = normAimX * 0.24;
    // 基本俯角（上から見下ろすタクティカル視点）＋照準上下＋反動跳ね上がり
    const basePitchRad = 0.56;
    const pitchRad =
      basePitchRad + normAimY * 0.14 - Math.min(0.14, kickY * 0.008);

    // 3D 反動後退と発射時マイクロ振動
    const kickBackUnits = Math.min(0.42, kickY * 0.018);
    const jitterX =
      flash > 0 ? Math.sin(spinRad * 7.3) * 0.025 * flash : 0;
    const jitterZ =
      flash > 0 ? Math.cos(spinRad * 5.1) * 0.02 * flash : 0;

    // カメラ・投影パラメータ（390px スマホ〜PC までバランス良く収まるスケール）
    const minDim = Math.min(width, height);
    const screenOriginX = width * 0.5;
    const screenOriginY = height * 0.88;
    const focalLength = minDim * 0.72;
    const cameraDist = 4.05;

    const cosSpin = Math.cos(spinRad);
    const sinSpin = Math.sin(spinRad);
    const cosYaw = Math.cos(yawRad);
    const sinYaw = Math.sin(yawRad);
    const cosPitch = Math.cos(pitchRad);
    const sinPitch = Math.sin(pitchRad);

    // 3D 変換: ローカル (+Y 前方, +X 右, +Z 上) -> カメラ空間 (cx 右, cy 下, cz 奥)
    const transformPoint = (
      lx: number,
      ly: number,
      lz: number,
      rotateBarrel: boolean,
    ): Point3D => {
      let x = lx;
      let y = ly;
      let z = lz;

      if (rotateBarrel) {
        const rx = x * cosSpin - z * sinSpin;
        const rz = x * sinSpin + z * cosSpin;
        x = rx;
        z = rz;
      }

      // 反動後退 (-Y) + 発射振動
      x += jitterX;
      y -= kickBackUnits;
      z += jitterZ;

      // ヨー回転（Z軸周り）
      const yx = x * cosYaw - y * sinYaw;
      const yy = x * sinYaw + y * cosYaw;
      x = yx;
      y = yy;

      // ピッチ回転（X軸周り: 正のピッチで銃口(+Y)が画面上・奥へ傾く）
      const py = y * cosPitch - z * sinPitch;
      const pz = y * sinPitch + z * cosPitch;
      y = py;
      z = pz;

      // カメラ空間へ変換: 奥行きは cameraDist + y、画面上方向は -y(奥) & +z(上)
      const camX = x;
      const camY = -z - y * 0.52;
      const camZ = cameraDist + y * 0.85;
      return { x: camX, y: camY, z: camZ };
    };

    const transformNormal = (
      nx: number,
      ny: number,
      nz: number,
      rotateBarrel: boolean,
    ): Point3D => {
      let x = nx;
      let y = ny;
      let z = nz;
      if (rotateBarrel) {
        const rx = x * cosSpin - z * sinSpin;
        const rz = x * sinSpin + z * cosSpin;
        x = rx;
        z = rz;
      }
      const yx = x * cosYaw - y * sinYaw;
      const yy = x * sinYaw + y * cosYaw;
      x = yx;
      y = yy;
      const py = y * cosPitch - z * sinPitch;
      const pz = y * sinPitch + z * cosPitch;
      return { x, y: -pz - py * 0.52, z: py * 0.85 };
    };

    const project = (pt: Point3D): { sx: number; sy: number } => {
      const invZ = focalLength / Math.max(0.6, pt.z);
      return {
        sx: screenOriginX + pt.x * invZ,
        sy: screenOriginY + pt.y * invZ,
      };
    };

    // キーライト（左上前方）とクールリムライト（右奥）
    const lightX = -0.45;
    const lightY = -0.72;
    const lightZ = -0.53;
    const rimX = 0.65;
    const rimY = -0.25;
    const rimZ = 0.72;
    const overheat = heat >= TUNING.heat.overheatThreshold;
    const pulse = overheat ? 0.5 + 0.5 * Math.sin(spinRad * 2.5 + 1.2) : 0;

    const drawList: ProjectedTriangle[] = [];
    let drawOrder = 0;

    const pushTriangles = (
      triangles: readonly GlbTriangle[],
      isBarrels: boolean,
    ): void => {
      for (let i = 0; i < triangles.length; i += 1) {
        const tri = triangles[i];
        const pa = transformPoint(tri.ax, tri.ay, tri.az, isBarrels);
        const pb = transformPoint(tri.bx, tri.by, tri.bz, isBarrels);
        const pc = transformPoint(tri.cx, tri.cy, tri.cz, isBarrels);

        // near クリップ: カメラ空間でポリゴンごと切断（丸ごと捨てない）
        const camPoly: CameraClipVertex[] = [pa, pb, pc].map((p) => ({
          x: p.x, y: p.y, z: p.z,
        }));
        const clipped = clipPolygonNearPlane(camPoly, WEAPON_NEAR_CLIP_DEPTH);
        if (clipped.length < 3) {
          continue;
        }
        const screenPoly = clipped.map((v) => project({ x: v.x, y: v.y, z: v.z }));
        const triDepth =
          clipped.reduce((sum, v) => sum + v.z, 0) / clipped.length;

        const n = transformNormal(tri.nx, tri.ny, tri.nz, isBarrels);
        const nLen = Math.hypot(n.x, n.y, n.z) || 1;
        const nnx = n.x / nLen;
        const nny = n.y / nLen;
        const nnz = n.z / nLen;

        const diffuse = Math.max(0, nnx * lightX + nny * lightY + nnz * lightZ);
        const rim = Math.max(0, nnx * rimX + nny * rimY + nnz * rimZ);
        const shade = 0.34 + diffuse * 0.72;

        let r = tri.r * shade + rim * 28;
        let g = tri.g * shade + rim * 42;
        let b = tri.b * shade + rim * 64;

        // バレルのヒート発光（銃口側ほど強くオレンジ→白熱レッドへ）
        if (isBarrels && heat > 0.04) {
          const tipWeight = clamp01((tri.centerY - 0.15) / 1.75);
          const glow = clamp01(heat * (0.35 + tipWeight * 0.95));
          const hotR = 255;
          const hotG = overheat ? 78 + pulse * 85 : 138 - glow * 45;
          const hotB = overheat ? 24 + pulse * 30 : 20;
          r = r * (1 - glow * 0.85) + hotR * glow * 0.95;
          g = g * (1 - glow * 0.85) + hotG * glow * 0.95;
          b = b * (1 - glow * 0.85) + hotB * glow * 0.95;
        }

        // マズルフラッシュの反射照り返し
        if (flash > 0.05 && tri.centerY > 0.5) {
          const flashReflect = flash * clamp01((tri.centerY - 0.5) / 1.4) * 0.45;
          r += 255 * flashReflect;
          g += 205 * flashReflect;
          b += 95 * flashReflect;
        }

        const fill = `rgb(${clampByte(r)},${clampByte(g)},${clampByte(b)})`;
        // 扇形分割した各部分三角形へスクリーン空間背面カリング＋微小膨張を適用
        for (const [fa, fb, fc] of fanTriangulate(screenPoly)) {
          const cross =
            (fb.sx - fa.sx) * (fc.sy - fa.sy) -
            (fb.sy - fa.sy) * (fc.sx - fa.sx);
          if (cross <= 0) {
            continue;
          }
          const expanded = expandScreenTriangle(
            [
              { x: fa.sx, y: fa.sy },
              { x: fb.sx, y: fb.sy },
              { x: fc.sx, y: fc.sy },
            ],
            WEAPON_SCREEN_EXPANSION_PX,
          );
          drawList.push({
            x0: expanded[0].x,
            y0: expanded[0].y,
            x1: expanded[1].x,
            y1: expanded[1].y,
            x2: expanded[2].x,
            y2: expanded[2].y,
            depth: triDepth,
            fill,
            order: drawOrder,
          });
          drawOrder += 1;
        }
      }
    };

    for (const node of this.model.nodes) {
      pushTriangles(node.triangles, node.name === 'barrels');
    }

    // Painter's Algorithm（奥から手前へ。量子化深度→安定インデックスで固定）
    drawList.sort((a, b) => compareDepthThenOrder(a.depth, a.order, b.depth, b.order));

    const barrelMid = project(transformPoint(0, 1.28, 0, false));
    const muzzleTip = project(transformPoint(0, 2.04, 0, false));

    ctx.save();
    try {
      ctx.clearRect(0, 0, width, height);

      // バレル周囲の熱気オーラ（ヒート中〜オーバーヒート、ソフトな放射グラデーション）
      if (heat > 0.2) {
        const auraRadius = minDim * (0.1 + heat * 0.1);
        const auraAlpha = Math.min(0.65, (heat - 0.15) * (overheat ? 0.78 : 0.52));
        ctx.save();
        try {
          if (typeof ctx.createRadialGradient === 'function') {
            const grad = ctx.createRadialGradient(
              barrelMid.sx,
              barrelMid.sy,
              auraRadius * 0.08,
              barrelMid.sx,
              barrelMid.sy,
              auraRadius,
            );
            const innerRgb = overheat ? '239, 68, 68' : '249, 115, 22';
            grad.addColorStop(0, `rgba(${innerRgb}, ${auraAlpha.toFixed(3)})`);
            grad.addColorStop(
              0.55,
              `rgba(${innerRgb}, ${(auraAlpha * 0.42).toFixed(3)})`,
            );
            grad.addColorStop(1, `rgba(${innerRgb}, 0)`);
            ctx.fillStyle = grad;
          } else {
            ctx.globalAlpha = auraAlpha;
            ctx.fillStyle = overheat ? '#ef4444' : '#f97316';
          }
          ctx.beginPath();
          ctx.arc(barrelMid.sx, barrelMid.sy, auraRadius, 0, Math.PI * 2);
          ctx.fill();
        } finally {
          ctx.restore();
        }
      }

      // 3D ポリゴン描画
      for (let i = 0; i < drawList.length; i += 1) {
        const t = drawList[i];
        ctx.fillStyle = t.fill;
        ctx.beginPath();
        ctx.moveTo(t.x0, t.y0);
        ctx.lineTo(t.x1, t.y1);
        ctx.lineTo(t.x2, t.y2);
        ctx.closePath();
        ctx.fill();
      }

      // スピンアップ回転ブラーリング（高速回転中の視認性強化）
      if (spin > 0.25) {
        ctx.save();
        try {
          ctx.globalAlpha = Math.min(0.55, spin * 0.5);
          ctx.strokeStyle = overheat ? '#fca5a5' : '#e2e8f0';
          ctx.lineWidth = Math.max(1.2, minDim * 0.004);
          const ringR = minDim * 0.042;
          ctx.beginPath();
          ctx.arc(
            muzzleTip.sx,
            muzzleTip.sy + minDim * 0.012,
            ringR,
            spinRad,
            spinRad + Math.PI * (0.6 + spin * 0.9),
          );
          ctx.stroke();
        } finally {
          ctx.restore();
        }
      }

      // 3D 銃口マズルフラッシュ
      if (flash > 0.02) {
        const outerR = minDim * (0.055 + flash * 0.075);
        const innerR = outerR * 0.42;
        ctx.save();
        try {
          ctx.globalAlpha = flash * 0.95;
          ctx.fillStyle = '#fbbf24';
          ctx.beginPath();
          for (let i = 0; i < 10; i += 1) {
            const a = spinRad * 0.7 + (i * Math.PI) / 5;
            const r = i % 2 === 0 ? outerR : innerR;
            const px = muzzleTip.sx + Math.cos(a) * r;
            const py = muzzleTip.sy + Math.sin(a) * r;
            if (i === 0) {
              ctx.moveTo(px, py);
            } else {
              ctx.lineTo(px, py);
            }
          }
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = '#fef9c3';
          ctx.beginPath();
          ctx.arc(muzzleTip.sx, muzzleTip.sy, innerR * 0.85, 0, Math.PI * 2);
          ctx.fill();
        } finally {
          ctx.restore();
        }
      }
    } finally {
      ctx.restore();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.model = null;
    this.fallback.dispose();
  }
}

/**
 * レンダラーファクトリ。
 * manifest の kind に応じて実装を差し替えられる拡張点。
 */
export function createWeaponRenderer(
  manifest: WeaponAssetManifest = DEFAULT_WEAPON_MANIFEST,
): WeaponRenderer {
  switch (manifest.kind) {
    case 'external':
      return new GlbMinigunRenderer(manifest);
    case 'sprite':
      return new PlaceholderMinigunRenderer(manifest);
    case 'placeholder':
    default:
      return new PlaceholderMinigunRenderer(manifest);
  }
}
