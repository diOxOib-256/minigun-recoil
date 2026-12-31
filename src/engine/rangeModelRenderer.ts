import {
  clipPolygonNearPlane,
  compareDepthThenOrder,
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
  /**
   * 頂点ごとのカメラ空間深度（screen と同順）。
   * 深度バッファ描画で透視補間（1/z 線形）してピクセル単位の前後判定に使う。
   */
  readonly depths: readonly [number, number, number];
  /** 平均深度（大きいほど奥）。Painter フォールバック・互換用に保持する */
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
 * 背面カリング: 面の正面方向とカメラへの視線の内積が正のとき正面を向いている。
 *
 * 正面方向は glTF の格納法線（`tri.normal`）を優先する。生成 GLB の一部には
 * 巻き方向と格納法線が食い違う面があり（的盤背板ディスク側壁など）、
 * 幾何法線（巻き方向）だけで判定すると本来見える面が消えたり背面が
 * 出たりする。格納法線が零ベクトルのときだけ幾何法線へフォールバックし、
 * 両方零の退化三角形は背面扱いで落とす。
 */
export function isFacingCamera(tri: WorldTriangle, cameraPosition: Vec3): boolean {
  const stored = tri.normal;
  const storedLen = Math.hypot(stored.x, stored.y, stored.z);
  const n =
    Number.isFinite(storedLen) && storedLen > 0
      ? { x: stored.x / storedLen, y: stored.y / storedLen, z: stored.z / storedLen }
      : geometricNormal(tri);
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
        // 画面膨張はしない: 膨張は輪郭をはみ出させ（柱の端での滲み）、
        // 深度バッファ描画では共有辺の被覆で継ぎ目も生じないため不要。
        result.push({
          screen: [
            { x: a.s.x, y: a.s.y },
            { x: b.s.x, y: b.s.y },
            { x: c.s.x, y: c.s.y },
          ],
          depths: [a.s.depth, b.s.depth, c.s.depth],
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

/**
 * GLB 三角形群のピクセル単位深度バッファ描画。
 *
 * 従来の Painter's Algorithm（三角形平均深度順）では、大きさの違う
 * 重なり合う面（例: 的スタンド横桟の長い前面と、その手前に5mmだけ
 * 貼られた黄色ハザード板）で平均深度がカメラの yaw 符号で反転し、
 * 黄色部が現れたり消えたりしていた。距離で順序を決めるのではなく
 * 頂点深度を透視補間（1/z 線形）してピクセルごとに最も近い面だけを
 * 残すため、カメラ角度によらず前後関係が安定する。
 * 呼び出し側は同じ layer の三角形群をまとめて渡すこと（前後関係は
 * 層内でのみ解決し、層間の順序は従来どおり描画順で決まる）。
 */

/** 深度比較の同値許容幅（ワールド単位。モデル内の最小面オフセット数mmより十分小さい） */
export const GLB_DEPTH_TIE_EPSILON = 1e-5;

export interface GlbRasterBuffer {
  readonly width: number;
  readonly height: number;
  /** RGBA ピクセル（未描画ピクセルは alpha 0） */
  readonly data: Uint8ClampedArray;
  /** ピクセルごとの最も近いカメラ深度 */
  readonly depth: Float32Array;
  /** 同値深度時のタイブレーク用 order（小さい方が優先） */
  readonly order: Int32Array;
  /** 前回ラスタライズで書き込んだピクセル一覧（クリア高速化用） */
  readonly written: Uint32Array;
  writtenCount: number;
  /** 書き込みのあった矩形範囲（部分転送用）。書込なし時は right < left */
  dirtyLeft: number;
  dirtyTop: number;
  dirtyRight: number;
  dirtyBottom: number;
}

/** 空のラスタバッファを生成する（全ピクセル未描画・深度無限大） */
export function createGlbRasterBuffer(width: number, height: number): GlbRasterBuffer {
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  return {
    width: w,
    height: h,
    data: new Uint8ClampedArray(w * h * 4),
    depth: new Float32Array(w * h).fill(Number.POSITIVE_INFINITY),
    order: new Int32Array(w * h).fill(Number.MAX_SAFE_INTEGER),
    written: new Uint32Array(w * h),
    writtenCount: 0,
    dirtyLeft: 0,
    dirtyTop: 0,
    dirtyRight: -1,
    dirtyBottom: -1,
  };
}

/**
 * ラスタバッファを初期状態（未描画）へ戻す。
 * 全面 fill はせず、前回書き込んだピクセルだけを戻す（毎フレームの
 * 数MB単位のメモリ書込みを避ける）。
 */
export function clearGlbRasterBuffer(buffer: GlbRasterBuffer): void {
  const { data, depth, order, written } = buffer;
  for (let i = 0; i < buffer.writtenCount; i += 1) {
    const idx = written[i];
    depth[idx] = Number.POSITIVE_INFINITY;
    order[idx] = Number.MAX_SAFE_INTEGER;
    const p = idx * 4;
    data[p] = 0;
    data[p + 1] = 0;
    data[p + 2] = 0;
    data[p + 3] = 0;
  }
  buffer.writtenCount = 0;
  buffer.dirtyLeft = 0;
  buffer.dirtyTop = 0;
  buffer.dirtyRight = -1;
  buffer.dirtyBottom = -1;
}

const fillColorCache = new Map<string, readonly [number, number, number]>();

function parseFillColor(fill: string): readonly [number, number, number] {
  const cached = fillColorCache.get(fill);
  if (cached) {
    return cached;
  }
  const nums = fill.match(/\d+/g);
  const rgb: readonly [number, number, number] =
    nums && nums.length >= 3
      ? [
          Math.min(255, Number(nums[0])),
          Math.min(255, Number(nums[1])),
          Math.min(255, Number(nums[2])),
        ]
      : [128, 128, 128];
  if (fillColorCache.size > 4096) {
    fillColorCache.clear();
  }
  fillColorCache.set(fill, rgb);
  return rgb;
}

/**
 * 投影済み GLB 三角形群をラスタバッファへ深度解決して書き込む（純関数）。
 * `scaleX/scaleY` は CSS 座標からバッファピクセル座標への倍率。
 * 深度は頂点深度の 1/z 透視補間で求め、最も近い面だけが残る。
 * 共有辺上のピクセルは重心座標の許容範囲内で両面に含め、継ぎ目を残さない。
 */
export function rasterizeGlbTriangles(
  buffer: GlbRasterBuffer,
  triangles: readonly ProjectedGlbTriangle[],
  scaleX = 1,
  scaleY = scaleX,
): void {
  const { width, height, data, depth, order } = buffer;
  if (width <= 0 || height <= 0) {
    return;
  }
  const sx = Number.isFinite(scaleX) && scaleX > 0 ? scaleX : 1;
  const sy = Number.isFinite(scaleY) && scaleY > 0 ? scaleY : 1;
  for (const tri of triangles) {
    const [z0, z1, z2] = tri.depths ?? [tri.depth, tri.depth, tri.depth];
    if (!(z0 > 0) || !(z1 > 0) || !(z2 > 0)) {
      continue;
    }
    const x0 = tri.screen[0].x * sx;
    const y0 = tri.screen[0].y * sy;
    const x1 = tri.screen[1].x * sx;
    const y1 = tri.screen[1].y * sy;
    const x2 = tri.screen[2].x * sx;
    const y2 = tri.screen[2].y * sy;
    const area2 = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (!Number.isFinite(area2) || Math.abs(area2) < 1e-9) {
      continue;
    }
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)));
    if (minX > maxX || minY > maxY) {
      continue;
    }
    let triWrote = false;
    const iz0 = 1 / z0;
    const iz1 = 1 / z1;
    const iz2 = 1 / z2;
    // 重心座標の勾配（ピクセル単位）
    const dl0dx = (y1 - y2) / area2;
    const dl1dx = (y2 - y0) / area2;
    const dizdx = dl0dx * (iz0 - iz2) + dl1dx * (iz1 - iz2);
    const [r, g, b] = parseFillColor(tri.fill);
    for (let y = minY; y <= maxY; y += 1) {
      const py = y + 0.5;
      let l0 = ((y1 - y2) * (minX + 0.5 - x2) + (x2 - x1) * (py - y2)) / area2;
      let l1 = ((y2 - y0) * (minX + 0.5 - x2) + (x0 - x2) * (py - y2)) / area2;
      let invZ = l0 * iz0 + l1 * iz1 + (1 - l0 - l1) * iz2;
      const rowBase = y * width;
      for (let x = minX; x <= maxX; x += 1) {
        const l2 = 1 - l0 - l1;
        if (l0 >= -1e-9 && l1 >= -1e-9 && l2 >= -1e-9 && invZ > 0) {
          const z = 1 / invZ;
          const idx = rowBase + x;
          const stored = depth[idx];
          if (
            z < stored - GLB_DEPTH_TIE_EPSILON ||
            (Math.abs(z - stored) <= GLB_DEPTH_TIE_EPSILON && tri.order < order[idx])
          ) {
            if (stored === Number.POSITIVE_INFINITY && buffer.writtenCount < buffer.written.length) {
              buffer.written[buffer.writtenCount] = idx;
              buffer.writtenCount += 1;
            }
            depth[idx] = z;
            order[idx] = tri.order;
            const p = idx * 4;
            data[p] = r;
            data[p + 1] = g;
            data[p + 2] = b;
            data[p + 3] = 255;
            triWrote = true;
          }
        }
        l0 += dl0dx;
        l1 += dl1dx;
        invZ += dizdx;
      }
    }
    if (triWrote) {
      if (buffer.dirtyRight < buffer.dirtyLeft) {
        buffer.dirtyLeft = minX;
        buffer.dirtyTop = minY;
        buffer.dirtyRight = maxX;
        buffer.dirtyBottom = maxY;
      } else {
        if (minX < buffer.dirtyLeft) buffer.dirtyLeft = minX;
        if (minY < buffer.dirtyTop) buffer.dirtyTop = minY;
        if (maxX > buffer.dirtyRight) buffer.dirtyRight = maxX;
        if (maxY > buffer.dirtyBottom) buffer.dirtyBottom = maxY;
      }
    }
  }
}

interface GlbRenderTarget {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly image: ImageData;
  readonly buffer: GlbRasterBuffer;
}

const glbRenderTargets = new Map<string, GlbRenderTarget>();

function acquireGlbRenderTarget(width: number, height: number): GlbRenderTarget | null {
  const key = `${width}x${height}`;
  const cached = glbRenderTargets.get(key);
  if (cached) {
    return cached;
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return null;
    }
    const buffer = createGlbRasterBuffer(width, height);
    const image = new ImageData(buffer.data, width, height);
    const target: GlbRenderTarget = { canvas, ctx, image, buffer };
    if (glbRenderTargets.size >= 4) {
      glbRenderTargets.clear();
    }
    glbRenderTargets.set(key, target);
    return target;
  } catch {
    return null;
  }
}

/**
 * GLB 三角形群（同一 layer 前提）を深度バッファ経由で ctx へ描く。
 * `viewport` は CSS サイズ、`pixelRatio` は描画バッファ倍率（DPR）。
 * Canvas が使えない環境では false を返し、呼び出し側が Painter 描画へ
 * フォールバックできる。
 */
export function drawGlbTrianglesDepthBuffered(
  ctx: CanvasRenderingContext2D,
  triangles: readonly ProjectedGlbTriangle[],
  viewport: ViewportSize,
  pixelRatio = 1,
): boolean {
  if (triangles.length === 0) {
    return true;
  }
  const pr = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1;
  const backingW = Math.max(1, Math.round(viewport.width * pr));
  const backingH = Math.max(1, Math.round(viewport.height * pr));
  const target = acquireGlbRenderTarget(backingW, backingH);
  if (!target) {
    return false;
  }
  clearGlbRasterBuffer(target.buffer);
  rasterizeGlbTriangles(
    target.buffer,
    triangles,
    backingW / viewport.width,
    backingH / viewport.height,
  );
  const { buffer } = target;
  if (buffer.writtenCount === 0) {
    return true;
  }
  // 書き込んだ矩形だけを転送・合成する（全面 putImageData / drawImage を避ける）
  const dx = buffer.dirtyLeft;
  const dy = buffer.dirtyTop;
  const dw = buffer.dirtyRight - dx + 1;
  const dh = buffer.dirtyBottom - dy + 1;
  target.ctx.putImageData(target.image, 0, 0, dx, dy, dw, dh);
  const scaleX = backingW / viewport.width;
  const scaleY = backingH / viewport.height;
  ctx.drawImage(target.canvas, dx, dy, dw, dh, dx / scaleX, dy / scaleY, dw / scaleX, dh / scaleY);
  return true;
}

/** プロシージャル図形フォールバックが必要か（GLB 未ロード部品）の判定に使う */
export function hasRangeModel(
  assets: RangeAssetsSnapshot | null | undefined,
  modelKey: RangeModelKey,
): boolean {
  const model = assets?.models[modelKey];
  return !!model && model.totalTriangles > 0;
}
