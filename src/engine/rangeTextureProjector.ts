import {
  clipPolygonNearPlane,
  expandScreenTriangle,
  fanTriangulate,
  projectCameraSpacePoint,
  SCENE_NEAR_DEPTH,
  SCREEN_TRI_EXPANSION_PX,
  worldToCameraSpace,
} from './nearClip.ts';
import type { CameraClipVertex } from './nearClip.ts';
import type { Camera3D, Vec3, ViewportSize } from './camera3d.ts';
import type { RangeTextureImage } from './rangeAssets.ts';

/**
 * Canvas2D 上の面テクスチャ射影（WebGL 不要）。
 *
 * 3D 面をサブクワッドへ分割し、各サブ三角形を `ctx.setTransform` の
 * アフィン変換でテクスチャ画像から描く。分割により透視投影の
 * ホモグラフィとアフィン近似の差（パース歪み）が極小になる。
 */

export interface UvPoint {
  readonly u: number;
  readonly v: number;
}

export interface SubQuad {
  /** ワールド座標の4角（時計回り: (u0,v0) → (u1,v0) → (u1,v1) → (u0,v1)） */
  readonly corners: readonly [Vec3, Vec3, Vec3, Vec3];
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
  /** 4角それぞれの正確な UV（corners と同順）。クリップ後の補間に使う */
  readonly uvCorners: readonly [UvPoint, UvPoint, UvPoint, UvPoint];
}

export interface ScreenTri {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly cx: number;
  readonly cy: number;
}

/** Canvas2D affine（setTransform の a,b,c,d,e,f） */
export interface AffineMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

/** 退化三角形とみなす行列式・面積の閾値 */
export const DEGENERATE_EPSILON = 1e-9;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) };
}

/** 分割数の安全な丸め（1..32、非有限時は既定 4） */
export function sanitizeSubdivisions(value: number, fallback = 4): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(32, Math.max(1, Math.round(value)));
}

/**
 * 4角のワールドクワッド（＋対応 UV）を cols×rows のサブクワッドへ分割する。
 * `uvs` 省略時は既定の (0,0)(1,0)(1,1)(0,1)。
 * 双線形補間により、面内側の格子点も UV と整合する。
 */
export function divideQuad(
  corners: readonly [Vec3, Vec3, Vec3, Vec3],
  cols: number,
  rows: number,
  uvs: readonly [UvPoint, UvPoint, UvPoint, UvPoint] = [
    { u: 0, v: 0 },
    { u: 1, v: 0 },
    { u: 1, v: 1 },
    { u: 0, v: 1 },
  ],
): SubQuad[] {
  const colCount = sanitizeSubdivisions(cols);
  const rowCount = sanitizeSubdivisions(rows);
  const bilinear = (su: number, sv: number): { point: Vec3; uv: UvPoint } => {
    const top = lerpVec3(corners[0], corners[1], su);
    const bottom = lerpVec3(corners[3], corners[2], su);
    const point = lerpVec3(top, bottom, sv);
    const uvTop = {
      u: lerp(uvs[0].u, uvs[1].u, su),
      v: lerp(uvs[0].v, uvs[1].v, su),
    };
    const uvBottom = {
      u: lerp(uvs[3].u, uvs[2].u, su),
      v: lerp(uvs[3].v, uvs[2].v, su),
    };
    return {
      point,
      uv: { u: lerp(uvTop.u, uvBottom.u, sv), v: lerp(uvTop.v, uvBottom.v, sv) },
    };
  };

  // 格子点を共有して継ぎ目をなくす
  const grid: { point: Vec3; uv: UvPoint }[][] = [];
  for (let r = 0; r <= rowCount; r += 1) {
    const row: { point: Vec3; uv: UvPoint }[] = [];
    for (let c = 0; c <= colCount; c += 1) {
      row.push(bilinear(c / colCount, r / rowCount));
    }
    grid.push(row);
  }

  const result: SubQuad[] = [];
  for (let r = 0; r < rowCount; r += 1) {
    for (let c = 0; c < colCount; c += 1) {
      const tl = grid[r][c];
      const tr = grid[r][c + 1];
      const br = grid[r + 1][c + 1];
      const bl = grid[r + 1][c];
      result.push({
        corners: [tl.point, tr.point, br.point, bl.point],
        u0: tl.uv.u,
        v0: tl.uv.v,
        u1: br.uv.u,
        v1: br.uv.v,
        uvCorners: [tl.uv, tr.uv, br.uv, bl.uv],
      });
    }
  }
  return result;
}

/** 画面三角形の符号付き面積（2倍）。退化判定に使う。 */
export function screenTriangleArea2(tri: ScreenTri): number {
  return (
    (tri.bx - tri.ax) * (tri.cy - tri.ay) -
    (tri.cx - tri.ax) * (tri.by - tri.ay)
  );
}

/**
 * テクスチャ三角形 (src) → 画面三角形 (dst) のアフィン行列を求める。
 * 退化三角形（行列式≈0・非有限値）の場合は null（ガード）。
 */
export function affineTriangleTransform(
  src: readonly [UvPoint, UvPoint, UvPoint],
  dst: ScreenTri,
): AffineMatrix | null {
  const [p0, p1, p2] = src;
  const values = [
    p0.u, p0.v, p1.u, p1.v, p2.u, p2.v,
    dst.ax, dst.ay, dst.bx, dst.by, dst.cx, dst.cy,
  ];
  if (values.some((v) => !Number.isFinite(v))) {
    return null;
  }
  // dst = M * src + t を解く（クラメル法）
  const x0 = p1.u - p0.u;
  const x1 = p2.u - p0.u;
  const y0 = p1.v - p0.v;
  const y1 = p2.v - p0.v;
  const det = x0 * y1 - x1 * y0;
  if (!Number.isFinite(det) || Math.abs(det) < DEGENERATE_EPSILON) {
    return null;
  }
  const dx0 = dst.bx - dst.ax;
  const dx1 = dst.cx - dst.ax;
  const dy0 = dst.by - dst.ay;
  const dy1 = dst.cy - dst.ay;
  const a = (dx0 * y1 - dx1 * y0) / det;
  const c = (x0 * dx1 - x1 * dx0) / det;
  const b = (dy0 * y1 - dy1 * y0) / det;
  const d = (x0 * dy1 - x1 * dy0) / det;
  const e = dst.ax - a * p0.u - c * p0.v;
  const f = dst.ay - b * p0.u - d * p0.v;
  const matrix = { a, b, c, d, e, f };
  if (Object.values(matrix).some((v) => !Number.isFinite(v))) {
    return null;
  }
  return matrix;
}

/**
 * 1つの画面三角形へテクスチャの一部をアフィン射影して描く。
 * クリップしてから transform を掛けるので、三角形外へはみ出さない。
 * `fogAlpha`（0..1）指定時は距離フォグを三角形上に薄く重ねる。
 * 退化三角形・無効な画像サイズの場合は何も描かず false を返す。
 */
export function drawTexturedTriangle(
  ctx: CanvasRenderingContext2D,
  image: RangeTextureImage,
  src: readonly [UvPoint, UvPoint, UvPoint],
  dst: ScreenTri,
  fogAlpha = 0,
): boolean {
  const width = image.width;
  const height = image.height;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return false;
  }
  if (Math.abs(screenTriangleArea2(dst)) < DEGENERATE_EPSILON) {
    return false;
  }
  const srcPx: readonly [UvPoint, UvPoint, UvPoint] = [
    { u: src[0].u * width, v: src[0].v * height },
    { u: src[1].u * width, v: src[1].v * height },
    { u: src[2].u * width, v: src[2].v * height },
  ];
  const matrix = affineTriangleTransform(srcPx, dst);
  if (!matrix) {
    return false;
  }
  // 呼び出し側の変換（DPR 等）を控え、クリップ確定後にアフィンを合成する。
  // クリップはその時点の変換で焼き込まれるため、後の setTransform に影響されない。
  let base: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  try {
    const current = ctx.getTransform();
    if (current) {
      base = {
        a: current.a, b: current.b, c: current.c,
        d: current.d, e: current.e, f: current.f,
      };
    }
  } catch {
    // getTransform 非対応のモック等では恒等変換として続行する
  }
  ctx.save();
  try {
    ctx.beginPath();
    ctx.moveTo(dst.ax, dst.ay);
    ctx.lineTo(dst.bx, dst.by);
    ctx.lineTo(dst.cx, dst.cy);
    ctx.closePath();
    ctx.clip();
    ctx.setTransform(base.a, base.b, base.c, base.d, base.e, base.f);
    ctx.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
    ctx.drawImage(image, 0, 0);
    const fog = clamp(fogAlpha, 0, 1);
    if (fog > 0) {
      ctx.setTransform(base.a, base.b, base.c, base.d, base.e, base.f);
      ctx.fillStyle = `rgba(13,18,27,${fog})`;
      ctx.beginPath();
      ctx.moveTo(dst.ax, dst.ay);
      ctx.lineTo(dst.bx, dst.by);
      ctx.lineTo(dst.cx, dst.cy);
      ctx.closePath();
      ctx.fill();
    }
  } finally {
    ctx.restore();
  }
  return true;
}

/** 距離（カメラ前方深度）に応じたフォグの強さ（0..0.4） */
export function depthFogAlpha(depth: number): number {
  if (!Number.isFinite(depth)) {
    return 0;
  }
  return clamp((depth - 3) / 11, 0, 0.4);
}

/**
 * ワールドクワッド1面をサブクワッド分割してテクスチャ射影描画する。
 *
 * 各サブクワッドはカメラ空間へ変換してから near 平面でポリゴンクリップし
 * （頂点が1つでも手前なら丸ごと捨てない）、UV を辺上で補間して扇形分割する。
 * これによりカメラを大きく振っても手前の壁・床・天井がサブクワッド単位で
 * 脱落・点滅しない。各三角形は重心基準で微小膨張させ継ぎ目クラックを防ぐ。
 * 呼び出し側は事前にフォールバック色で全面を塗っておくこと
 * （継ぎ目の隙間を背景色でなく単色が埋める）。
 */
export function drawTexturedQuad(
  ctx: CanvasRenderingContext2D,
  image: RangeTextureImage,
  corners: readonly [Vec3, Vec3, Vec3, Vec3],
  camera: Camera3D,
  viewport: ViewportSize,
  options: {
    cols?: number;
    rows?: number;
    uvs?: readonly [UvPoint, UvPoint, UvPoint, UvPoint];
    nearDepth?: number;
  } = {},
): number {
  const cols = sanitizeSubdivisions(options.cols ?? 6);
  const rows = sanitizeSubdivisions(options.rows ?? 4);
  const nearDepth = options.nearDepth ?? SCENE_NEAR_DEPTH;
  const subQuads = divideQuad(corners, cols, rows, options.uvs);
  let drawn = 0;
  for (const quad of subQuads) {
    const camPoly: CameraClipVertex[] = quad.corners.map((corner, i) => {
      const cam = worldToCameraSpace(camera, corner);
      const uv = quad.uvCorners[i];
      return { ...cam, u: uv.u, v: uv.v };
    });
    const clipped = clipPolygonNearPlane(camPoly, nearDepth);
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
    const fog = depthFogAlpha(depth);
    const indexed = clipped.map((v, i) => ({ v, s: screenPoly[i] }));
    for (const [a, b, c] of fanTriangulate(indexed)) {
      const expanded = expandScreenTriangle(
        [
          { x: a.s.x, y: a.s.y },
          { x: b.s.x, y: b.s.y },
          { x: c.s.x, y: c.s.y },
        ],
        SCREEN_TRI_EXPANSION_PX,
      );
      if (
        drawTexturedTriangle(
          ctx,
          image,
          [
            { u: a.v.u ?? 0, v: a.v.v ?? 0 },
            { u: b.v.u ?? 0, v: b.v.v ?? 0 },
            { u: c.v.u ?? 0, v: c.v.v ?? 0 },
          ],
          {
            ax: expanded[0].x, ay: expanded[0].y,
            bx: expanded[1].x, by: expanded[1].y,
            cx: expanded[2].x, cy: expanded[2].y,
          },
          fog,
        )
      ) {
        drawn += 1;
      }
    }
  }
  return drawn;
}
