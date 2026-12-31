import {
  clipPolygonNearPlane,
  compareDepthThenOrder,
  expandScreenTriangle,
  fanTriangulate,
  projectCameraSpacePoint,
  worldToCameraSpace,
} from './nearClip.ts';
import type { CameraClipVertex } from './nearClip.ts';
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

/** near クリップ深度。カメラ空間でこの深度より手前の部分をポリゴンクリップで切断する */
export const GLB_NEAR_CLIP_DEPTH = 0.15;

/** GLB 三角形の継ぎ目クラック防止膨張量（px） */
export const GLB_SCREEN_EXPANSION_PX = 0.5;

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
 * カメラ空間で near 平面（0.15）へポリゴンクリップし、残った部分を扇形分割して
 * 描く（1頂点が手前に入っても三角形を丸ごと捨てない）。
 * 奥から手前の順（量子化深度→安定インデックス）で返す。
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
      // near クリップ: カメラ空間でポリゴンごと切断し、残部を扇形分割する
      const camPoly: CameraClipVertex[] = [tri.a, tri.b, tri.c].map((p) =>
        worldToCameraSpace(camera, p),
      );
      const clipped = clipPolygonNearPlane(camPoly, GLB_NEAR_CLIP_DEPTH);
      if (clipped.length < 3) {
        continue;
      }
      const screenPoly: { x: number; y: number; depth: number }[] = [];
      let valid = true;
      for (const v of clipped) {
        const p = projectCameraSpacePoint(camera, v, viewport);
        if (!p) {
          valid = false;
          break;
        }
        screenPoly.push(p);
      }
      if (!valid || screenPoly.length < 3) {
        continue;
      }
      const depth =
        screenPoly.reduce((sum, p) => sum + p.depth, 0) / screenPoly.length;
      const fill = shadeGlbTriangleColor(
        [tri.r, tri.g, tri.bChannel],
        tri.normal,
        depth,
        brightness,
      );
      const indexed = clipped.map((v, i) => ({ v, s: screenPoly[i] }));
      for (const [a, b, c] of fanTriangulate(indexed)) {
        const expanded = expandScreenTriangle(
          [
            { x: a.s.x, y: a.s.y },
            { x: b.s.x, y: b.s.y },
            { x: c.s.x, y: c.s.y },
          ],
          GLB_SCREEN_EXPANSION_PX,
        );
        result.push({
          screen: [
            { x: expanded[0].x, y: expanded[0].y },
            { x: expanded[1].x, y: expanded[1].y },
            { x: expanded[2].x, y: expanded[2].y },
          ],
          depth,
          fill,
          layer: placement.layer,
          order,
          modelKey: placement.modelKey,
        });
        order += 1;
      }
    }
  }
  // 奥から手前へ（量子化深度→安定インデックス）。同値深度でも入れ替わらない。
  result.sort((a, b) => compareDepthThenOrder(a.depth, a.order, b.depth, b.order));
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
