import {
  projectCameraSpacePoint as projectCameraSpacePointImpl,
  worldToCameraSpace as worldToCameraSpaceImpl,
} from './camera3d.ts';
import type { Camera3D, Vec3, ViewportSize } from './camera3d.ts';

export { projectCameraSpacePointImpl as projectCameraSpacePoint };
export { worldToCameraSpaceImpl as worldToCameraSpace };

/**
 * near-plane クリッピング・安定ソート・画面三角形の微小膨張（クラック防止）の純関数群。
 *
 * 従来は「1頂点でもカメラ手前に入ったら三角形／線分／サブクワッドを丸ごと捨てる」
 * 実装が各レンダラーに分散しており、カメラを大きく振ると壁・床・天井・床ラインが
 * 丸ごと脱落して点滅（パカパカ消失）していた。本モジュールはカメラ空間で
 * Sutherland–Hodgman ポリゴンクリップを行い（UV も辺上で線形補間）、
 * 残ったポリゴンを扇形分割して投影する共通基盤を提供する。
 */

/** 射撃場シーンの near クリップ深度（GLB と共通）。これより手前の部分だけを切断する */
export const SCENE_NEAR_DEPTH = 0.15;

/** 深度ソートの量子化幅（ワールド単位）。幅内は同値とみなし安定インデックスで固定する */
export const DEPTH_SORT_BUCKET = 0.005;

/** 隣接三角形の継ぎ目クラックを埋める画面空間膨張量（px） */
export const SCREEN_TRI_EXPANSION_PX = 0.6;

/** 頂点1つ分のカメラ空間座標。`z` が前方深度。`u`/`v` は任意で補間される */
export interface CameraClipVertex {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly u?: number;
  readonly v?: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpVertex(a: CameraClipVertex, b: CameraClipVertex, t: number): CameraClipVertex {
  const out: { x: number; y: number; z: number; u?: number; v?: number } = {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
  };
  if (a.u !== undefined && b.u !== undefined) out.u = lerp(a.u, b.u, t);
  if (a.v !== undefined && b.v !== undefined) out.v = lerp(a.v, b.v, t);
  return out;
}

/** ワールド点のカメラ空間変換は `camera3d.worldToCameraSpace` を再エクスポートする */
export type { Camera3D as NearClipCamera3D, Vec3 as NearClipVec3, ViewportSize as NearClipViewportSize };

/**
 * ポリゴン（カメラ空間）を `z >= nearDepth` 半空間へ Sutherland–Hodgman クリップする。
 * 辺上で切断された頂点は x/y/z と（存在すれば）u/v を線形補間した位置になる。
 * 全頂点が手前なら空配列、全頂点が奥なら入力と同値（コピー）を返す。
 */
export function clipPolygonNearPlane(
  polygon: readonly CameraClipVertex[],
  nearDepth: number,
): CameraClipVertex[] {
  if (polygon.length === 0 || !Number.isFinite(nearDepth)) {
    return [];
  }
  let output: CameraClipVertex[] = polygon.map((v) => ({ ...v }));
  const inside = (v: CameraClipVertex): boolean =>
    Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z) && v.z >= nearDepth;

  for (let i = 0; i < output.length; i += 1) {
    const input = output;
    const result: CameraClipVertex[] = [];
    if (input.length === 0) {
      output = result;
      break;
    }
    // 1パスだけ（near 平面1枚）なので通常は一度だけ回る
    let prev = input[input.length - 1];
    let prevInside = inside(prev);
    for (const curr of input) {
      const currInside = inside(curr);
      if (currInside !== prevInside) {
        const denom = curr.z - prev.z;
        const t = denom === 0 ? 0 : (nearDepth - prev.z) / denom;
        const clamped = Math.min(1, Math.max(0, t));
        // 切断頂点の深度は丸め誤差で平面より僅かに手前側へ落ちないよう平面値へ寄せる
        result.push({ ...lerpVertex(prev, curr, clamped), z: nearDepth });
      }
      if (currInside) {
        result.push({ ...curr });
      }
      prev = curr;
      prevInside = currInside;
    }
    output = result;
    break;
  }
  return output;
}

/**
 * 3D 線分（カメラ空間）を near 平面でクリップする。
 * 両端が手前なら null、片端だけ手前なら手前端を平面上へ詰めた線分を返す。
 */
export function clipSegmentNearPlane(
  a: CameraClipVertex,
  b: CameraClipVertex,
  nearDepth: number,
): readonly [CameraClipVertex, CameraClipVertex] | null {
  if (!Number.isFinite(nearDepth)) {
    return null;
  }
  const aIn = Number.isFinite(a.z) && a.z >= nearDepth;
  const bIn = Number.isFinite(b.z) && b.z >= nearDepth;
  if (!aIn && !bIn) {
    return null;
  }
  if (aIn && bIn) {
    return [{ ...a }, { ...b }];
  }
  const denom = b.z - a.z;
  const t = denom === 0 ? 0 : (nearDepth - a.z) / denom;
  const clamped = Math.min(1, Math.max(0, t));
  const cut = { ...lerpVertex(a, b, clamped), z: nearDepth };
  return aIn ? [{ ...a }, cut] : [cut, { ...b }];
}

/** クリップ後ポリゴンを頂点0基準の扇形三角形へ分割する（3点未満は空） */
export function fanTriangulate<T>(
  polygon: readonly T[],
): Array<readonly [T, T, T]> {
  const tris: Array<readonly [T, T, T]> = [];
  if (polygon.length < 3) {
    return tris;
  }
  for (let i = 1; i + 1 < polygon.length; i += 1) {
    tris.push([polygon[0], polygon[i], polygon[i + 1]]);
  }
  return tris;
}

/**
 * 画面三角形を重心から各頂点方向へ `expansionPx` だけ膨張させる。
 * アフィン射影の隣接三角形境界に残る 0.5px 程度の透け（クラック）を埋める。
 * 退化三角形（重心と頂点が一致）はそのまま返す。
 */
export function expandScreenTriangle(
  tri: readonly [
    { readonly x: number; readonly y: number },
    { readonly x: number; readonly y: number },
    { readonly x: number; readonly y: number },
  ],
  expansionPx: number = SCREEN_TRI_EXPANSION_PX,
): Array<{ x: number; y: number }> {
  const px = Number.isFinite(expansionPx) && expansionPx > 0 ? expansionPx : 0;
  const cx = (tri[0].x + tri[1].x + tri[2].x) / 3;
  const cy = (tri[0].y + tri[1].y + tri[2].y) / 3;
  return tri.map((p) => {
    if (px === 0 || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      return { x: p.x, y: p.y };
    }
    const dx = p.x - cx;
    const dy = p.y - cy;
    const len = Math.hypot(dx, dy);
    if (!Number.isFinite(len) || len <= 1e-9) {
      return { x: p.x, y: p.y };
    }
    return { x: p.x + (dx / len) * px, y: p.y + (dy / len) * px };
  });
}

/** 深度を量子化バケットへ丸める（バケット内は同値扱いで安定順を優先する） */
export function depthSortBucket(depth: number): number {
  if (!Number.isFinite(depth)) {
    return Number.MAX_SAFE_INTEGER;
  }
  return Math.round(depth / DEPTH_SORT_BUCKET);
}

/**
 * 決定的な深度タイブレーク比較子: 量子化深度（降順）→ 安定インデックス（昇順）→
 * 生深度（降順）。極近接／同値深度の三角形が微小なカメラ移動で入れ替わらない。
 */
export function compareDepthThenOrder(
  aDepth: number,
  aOrder: number,
  bDepth: number,
  bOrder: number,
): number {
  const bucketDiff = depthSortBucket(bDepth) - depthSortBucket(aDepth);
  if (bucketDiff !== 0) {
    return bucketDiff;
  }
  const orderDiff = aOrder - bOrder;
  if (orderDiff !== 0) {
    return orderDiff;
  }
  return bDepth - aDepth;
}

/**
 * レイヤー → 量子化深度降順 → 安定インデックス昇順 の厳格ソート。
 * `items` は破壊せず、新しい配列を返す。
 */
export function sortByLayerDepthOrder<T>(
  items: readonly T[],
  getLayer: (item: T) => number,
  getDepth: (item: T) => number,
  getOrder: (item: T) => number,
): T[] {
  return [...items].sort((a, b) => {
    const layerDiff = getLayer(a) - getLayer(b);
    if (layerDiff !== 0) {
      return layerDiff;
    }
    return compareDepthThenOrder(getDepth(a), getOrder(a), getDepth(b), getOrder(b));
  });
}

/**
 * layer 昇順にソート済みの列を、同一 layer の連続ランへ分割する（元の順序は保持）。
 *
 * RangeCanvas の描画で使う: 同一 layer 内にプロシージャル図形（床のレーン線等）と
 * GLB 三角形が混ざる場合、図形の挿入で GLB 群を複数回に分けて深度バッファへ
 * 流すと、後続バッチが深度に関係なく前バッチを上書きし、重なる面の勝者が
 * カメラ角度で入れ替わる（手前柱で灰色面が黒い面にはみ出す点滅の原因だった）。
 * ラン単位で「図形を先に描き、GLB 群は1バッチで深度解決」することで、
 * 同一 layer 内の GLB 同士の前後関係をピクセル単位で一貫させる。
 */
export function splitByLayerRuns<T>(
  sortedItems: readonly T[],
  getLayer: (item: T) => number,
): T[][] {
  const runs: T[][] = [];
  for (const item of sortedItems) {
    const last = runs[runs.length - 1];
    if (last && getLayer(last[0]) === getLayer(item)) {
      last.push(item);
    } else {
      runs.push([item]);
    }
  }
  return runs;
}
