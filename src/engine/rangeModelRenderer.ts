import { projectPoint } from './camera3d.ts';
import type { Camera3D, Vec3, ViewportSize } from './camera3d.ts';
import type { GlbTriangle, ParsedGlbModel } from './glbLoader.ts';
import { RANGE_MODEL_PLACEMENTS } from './rangeAssets.ts';
import type {
  RangeAssetsSnapshot,
  RangeModelKey,
  RangeModelPlacement,
} from './rangeAssets.ts';
import { depthFogAlpha } from './rangeTextureProjector.ts';

/**
 * 部品 GLB（的スタンド・天井照明・防弾パネル）の Canvas2D 3D 描画ヘルパー。
 *
 * ワールド配置変換 → near クリップ → 背面カリング → 法線ライティング →
 * 奥から手前へのソート を純関数として提供し、RangeCanvas の
 * 点滅防止レイヤー順（layer 2〜5）へそのまま組み込める形にする。
 * 的盤（layer 6）はここでは扱わない。
 */

/** near クリップ深度。全頂点がこの値より奥にある三角形だけを描く */
export const GLB_NEAR_CLIP_DEPTH = 0.15;

/** 部品ごとの明るさ補正（天井照明は発光部品として少し明るくする） */
export const MODEL_BRIGHTNESS: Readonly<Record<RangeModelKey, number>> = {
  targetStand: 1.0,
  ceilingLight: 1.3,
  ballisticPanel: 1.0,
};

export interface WorldTriangle {
  readonly a: Vec3;
  readonly b: Vec3;
  readonly c: Vec3;
  readonly normal: Vec3;
  readonly r: number;
  readonly g: number;
  readonly bChannel: number;
}

export interface ProjectedGlbTriangle {
  readonly screen: readonly [
    { readonly x: number; readonly y: number },
    { readonly x: number; readonly y: number },
    { readonly x: number; readonly y: number },
  ];
  /** 平均深度（大きいほど奥）。層内ソートは降順（奥から手前） */
  readonly depth: number;
  readonly fill: string;
  readonly layer: number;
  readonly order: number;
  readonly modelKey: RangeModelKey;
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(255, Math.round(value)));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

/** GLB ローカル三角形へワールド配置位置（平行移動のみ）を加算する */
export function transformGlbTriangleToWorld(
  tri: GlbTriangle,
  offset: Vec3,
): WorldTriangle {
  return {
    a: { x: tri.ax + offset.x, y: tri.ay + offset.y, z: tri.az + offset.z },
    b: { x: tri.bx + offset.x, y: tri.by + offset.y, z: tri.bz + offset.z },
    c: { x: tri.cx + offset.x, y: tri.cy + offset.y, z: tri.cz + offset.z },
    normal: { x: tri.nx, y: tri.ny, z: tri.nz },
    r: tri.r,
    g: tri.g,
    bChannel: tri.b,
  };
}

/** 頂点巻き順（CCW が正面）から幾何法線を求める。退化時は零ベクトル */
export function geometricNormal(tri: WorldTriangle): Vec3 {
  const ux = tri.b.x - tri.a.x;
  const uy = tri.b.y - tri.a.y;
  const uz = tri.b.z - tri.a.z;
  const vx = tri.c.x - tri.a.x;
  const vy = tri.c.y - tri.a.y;
  const vz = tri.c.z - tri.a.z;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(len) || len <= 0) {
    return { x: 0, y: 0, z: 0 };
  }
  return { x: nx / len, y: ny / len, z: nz / len };
}

/**
 * 背面カリング: 幾何法線（正面方向）とカメラへの視線の内積が正のとき
 * 正面を向いている。退化三角形（零法線）は背面扱いで落とす。
 */
export function isFacingCamera(tri: WorldTriangle, cameraPosition: Vec3): boolean {
  const n = geometricNormal(tri);
  if (n.x === 0 && n.y === 0 && n.z === 0) {
    return false;
  }
  const centroid = {
    x: (tri.a.x + tri.b.x + tri.c.x) / 3,
    y: (tri.a.y + tri.b.y + tri.c.y) / 3,
    z: (tri.a.z + tri.b.z + tri.c.z) / 3,
  };
  const toCamera = {
    x: cameraPosition.x - centroid.x,
    y: cameraPosition.y - centroid.y,
    z: cameraPosition.z - centroid.z,
  };
  return n.x * toCamera.x + n.y * toCamera.y + n.z * toCamera.z > 0;
}

/** キーライト（左上・カメラ側）＋環境光＋距離フォグで三角形の色を求める */
export function shadeGlbTriangleColor(
  baseRgb: readonly [number, number, number],
  normal: Vec3,
  depth: number,
  brightness = 1,
): string {
  // 光源方向（光源へ向かうベクトル）: 左上・カメラ側
  const lightLen = Math.hypot(-0.45, 0.75, -0.5) || 1;
  const lx = -0.45 / lightLen;
  const ly = 0.75 / lightLen;
  const lz = -0.5 / lightLen;
  const nLen = Math.hypot(normal.x, normal.y, normal.z);
  const diffuse =
    nLen > 0
      ? clamp01(
          (normal.x * lx + normal.y * ly + normal.z * lz) / nLen,
        )
      : 0;
  const shade = (0.38 + diffuse * 0.72) * (Number.isFinite(brightness) ? brightness : 1);
  const fog = depthFogAlpha(depth);
  const fogRgb: readonly [number, number, number] = [13, 18, 27];
  const channel = (value: number, fogValue: number): number =>
    clampByte(value * shade * (1 - fog) + fogValue * fog);
  return `rgb(${channel(baseRgb[0], fogRgb[0])},${channel(baseRgb[1], fogRgb[1])},${channel(baseRgb[2], fogRgb[2])})`;
}

/**
 * 1 配置分の GLB を投影・カリング・ライティングして描画リスト化する。
 * near クリップ（全頂点 depth > 0.15）と背面カリングを通過した
 * 三角形だけを、奥から手前の順（order は挿入順の連番）で返す。
 */
export function projectRangeModel(
  model: ParsedGlbModel,
  placement: RangeModelPlacement,
  camera: Camera3D,
  viewport: ViewportSize,
  orderStart = 0,
): ProjectedGlbTriangle[] {
  const result: ProjectedGlbTriangle[] = [];
  if (!model || !Array.isArray(model.nodes)) {
    return result;
  }
  const brightness = MODEL_BRIGHTNESS[placement.modelKey] ?? 1;
  let order = orderStart;
  for (const node of model.nodes) {
    for (const localTri of node.triangles) {
      const tri = transformGlbTriangleToWorld(localTri, placement.position);
      // 非有限頂点のガード
      const coords = [
        tri.a.x, tri.a.y, tri.a.z,
        tri.b.x, tri.b.y, tri.b.z,
        tri.c.x, tri.c.y, tri.c.z,
      ];
      if (coords.some((v) => !Number.isFinite(v))) {
        continue;
      }
      if (!isFacingCamera(tri, camera.position)) {
        continue;
      }
      const pa = projectPoint(camera, tri.a, viewport);
      const pb = projectPoint(camera, tri.b, viewport);
      const pc = projectPoint(camera, tri.c, viewport);
      if (!pa || !pb || !pc) {
        continue;
      }
      // near クリップ: 1頂点でも手前なら三角形ごと落とす（引き伸ばし防止）
      if (
        pa.depth <= GLB_NEAR_CLIP_DEPTH ||
        pb.depth <= GLB_NEAR_CLIP_DEPTH ||
        pc.depth <= GLB_NEAR_CLIP_DEPTH
      ) {
        continue;
      }
      const depth = (pa.depth + pb.depth + pc.depth) / 3;
      result.push({
        screen: [
          { x: pa.x, y: pa.y },
          { x: pb.x, y: pb.y },
          { x: pc.x, y: pc.y },
        ],
        depth,
        fill: shadeGlbTriangleColor(
          [tri.r, tri.g, tri.bChannel],
          tri.normal,
          depth,
          brightness,
        ),
        layer: placement.layer,
        order,
        modelKey: placement.modelKey,
      });
      order += 1;
    }
  }
  // 奥から手前へ（層内ソートの第二キーと整合）。order で安定化する。
  result.sort((a, b) => b.depth - a.depth || a.order - b.order);
  return result;
}

/**
 * ロード済み部品 GLB 全配置（天井照明×3・防弾パネル×左右×3・的スタンド）を
 * 描画リストへ集める。未ロードの部品はスキップされ、呼び出し側が
 * 現行プロシージャル図形へフォールバックする。
 */
export function collectRangeModelTriangles(
  assets: RangeAssetsSnapshot | null | undefined,
  camera: Camera3D,
  viewport: ViewportSize,
): ProjectedGlbTriangle[] {
  if (!assets) {
    return [];
  }
  const all: ProjectedGlbTriangle[] = [];
  for (const placement of RANGE_MODEL_PLACEMENTS) {
    const model = assets.models[placement.modelKey];
    if (!model) {
      continue;
    }
    all.push(...projectRangeModel(model, placement, camera, viewport, all.length));
  }
  return all;
}

/** プロシージャル図形フォールバックが必要か（GLB 未ロード部品）の判定に使う */
export function hasRangeModel(
  assets: RangeAssetsSnapshot | null | undefined,
  modelKey: RangeModelKey,
): boolean {
  const model = assets?.models[modelKey];
  return !!model && model.totalTriangles > 0;
}
