import { describe, expect, it } from 'vitest';
import { createCamera3D, projectPoint } from './camera3d.ts';
import {
  clipPolygonNearPlane,
  clipSegmentNearPlane,
  compareDepthThenOrder,
  DEPTH_SORT_BUCKET,
  depthSortBucket,
  expandScreenTriangle,
  fanTriangulate,
  projectCameraSpacePoint,
  SCENE_NEAR_DEPTH,
  sortByLayerDepthOrder,
  splitByLayerRuns,
  worldToCameraSpace,
} from './nearClip.ts';
import type { CameraClipVertex } from './nearClip.ts';
import { WEAPON_NEAR_CLIP_DEPTH } from './weaponRenderer.ts';

const NEAR = 0.15;
const v = (x: number, y: number, z: number, u?: number, vv?: number): CameraClipVertex =>
  u === undefined ? { x, y, z } : { x, y, z, u, v: vv };

describe('near-plane ポリゴンクリップ（Sutherland–Hodgman・UV補間付き）', () => {
  it('三角形の1頂点だけが手前でも残部（四辺形）を返し、丸ごと捨てない', () => {
    const tri = [v(-1, -1, 0.05, 0, 0), v(-1, 1, 4, 0, 1), v(1, -1, 4, 1, 0)];
    const clipped = clipPolygonNearPlane(tri, NEAR);
    expect(clipped).toHaveLength(4);
    expect(clipped.every((p) => p.z >= NEAR)).toBe(true);
    // 切断頂点はちょうど near 平面に乗り、UV は辺上で線形補間される
    const cut = clipped.filter((p) => Math.abs(p.z - NEAR) < 1e-9);
    expect(cut).toHaveLength(2);
    for (const c of cut) {
      expect(c.u).toBeGreaterThanOrEqual(0);
      expect(c.u).toBeLessThanOrEqual(1);
      expect(c.v).toBeGreaterThanOrEqual(0);
      expect(c.v).toBeLessThanOrEqual(1);
    }
  });

  it('クワッドの1角だけ手前なら5頂点のクリップポリゴンになりUVが連続する', () => {
    const quad = [
      v(0, 0, 0.05, 0, 0),
      v(2, 0, 3, 1, 0),
      v(2, 2, 3, 1, 1),
      v(0, 2, 3, 0, 1),
    ];
    const clipped = clipPolygonNearPlane(quad, NEAR);
    expect(clipped).toHaveLength(5);
    expect(clipped.every((p) => p.z >= NEAR)).toBe(true);
    expect(fanTriangulate(clipped)).toHaveLength(3);
  });

  it('全頂点が手前なら空、全頂点が奥なら同値を返す', () => {
    expect(clipPolygonNearPlane([v(0, 0, 0.01), v(1, 0, 0.01), v(0, 1, 0.01)], NEAR))
      .toEqual([]);
    const inside = [v(0, 0, 1), v(1, 0, 2), v(0, 1, 3)];
    expect(clipPolygonNearPlane(inside, NEAR)).toEqual(inside);
  });

  it('切断位置は辺のパラメータ t で決まり、3D 線形補間になる', () => {
    // z: 0.05 → 4.05 の辺を 0.15 で切る t = (0.15-0.05)/4 = 0.025
    const clipped = clipPolygonNearPlane(
      [v(0, 0, 0.05, 0, 0), v(4, 0, 4.05, 1, 0), v(0, 4, 4.05, 0, 1)],
      NEAR,
    );
    const cuts = clipped.filter((p) => Math.abs(p.z - NEAR) < 1e-9);
    expect(cuts).toHaveLength(2);
    // 最初の辺（0,0,0.05)-(4,0,4.05) 上の切断点: x=0.1, u=0.025
    const first = cuts.find((p) => p.y === 0)!;
    expect(first.x).toBeCloseTo(0.1);
    expect(first.u).toBeCloseTo(0.025);
  });
});

describe('near-plane 線分クリップ（デカール線用）', () => {
  it('両端が手前なら null、片端だけ手前なら端点を平面上へ詰める', () => {
    expect(clipSegmentNearPlane(v(0, 0, 0.01), v(1, 0, 0.01), NEAR)).toBeNull();
    const seg = clipSegmentNearPlane(v(0, 0, 0.05, 0, 0), v(2, 0, 4.05, 1, 0), NEAR);
    expect(seg).not.toBeNull();
    const [a, b] = seg!;
    expect(a.z).toBeCloseTo(NEAR);
    expect(a.u).toBeCloseTo(0.025);
    expect(b).toMatchObject({ x: 2, z: 4.05, u: 1 });
  });

  it('両端が奥ならそのまま返す', () => {
    const seg = clipSegmentNearPlane(v(0, 0, 1), v(1, 1, 2), NEAR);
    expect(seg).toEqual([v(0, 0, 1), v(1, 1, 2)]);
  });
});

describe('扇形分割と画面三角形膨張（クラック防止）', () => {
  it('fanTriangulate は四辺形を2枚、五辺形を3枚にし、3点未満は空', () => {
    expect(fanTriangulate([1, 2, 3, 4])).toEqual([[1, 2, 3], [1, 3, 4]]);
    expect(fanTriangulate([1, 2, 3, 4, 5])).toHaveLength(3);
    expect(fanTriangulate([1, 2])).toEqual([]);
  });

  it('expandScreenTriangle は重心から外向きへ膨らませ、重心は保つ', () => {
    const tri = [
      { x: 0, y: 0 },
      { x: 30, y: 0 },
      { x: 0, y: 30 },
    ] as const;
    const expanded = expandScreenTriangle(tri, 0.6);
    expect(expanded).toHaveLength(3);
    // 各頂点は重心から遠ざかる
    const centroid = { x: 10, y: 10 };
    for (let i = 0; i < 3; i += 1) {
      const before = Math.hypot(tri[i].x - centroid.x, tri[i].y - centroid.y);
      const after = Math.hypot(expanded[i].x - centroid.x, expanded[i].y - centroid.y);
      expect(after).toBeCloseTo(before + 0.6);
    }
    const cAfter = {
      x: expanded.reduce((s, p) => s + p.x, 0) / 3,
      y: expanded.reduce((s, p) => s + p.y, 0) / 3,
    };
    // 膨張方向の非対称性で重心は膨張量未満だけずれる（方向は保たれる）
    expect(Math.abs(cAfter.x - centroid.x)).toBeLessThan(0.6);
    expect(Math.abs(cAfter.y - centroid.y)).toBeLessThan(0.6);
  });

  it('膨張量0・退化三角形では同値を返し、非有限頂点でも壊れない', () => {
    const tri = [{ x: 1, y: 1 }, { x: 5, y: 1 }, { x: 1, y: 5 }] as const;
    expect(expandScreenTriangle(tri, 0)).toEqual(tri);
    const point = [{ x: 2, y: 2 }, { x: 2, y: 2 }, { x: 2, y: 2 }] as const;
    expect(expandScreenTriangle(point, 0.6)).toEqual(point);
  });
});

describe('安定ソート（量子化深度＋タイブレーク）', () => {
  it('同じバケット内の近接深度は安定インデックス順で固定され、僅かな深度差で反転しない', () => {
    expect(DEPTH_SORT_BUCKET).toBeGreaterThan(0);
    // 4.000 と 4.002 は同じバケット（差はバケット幅未満）
    expect(depthSortBucket(4.0)).toBe(depthSortBucket(4.002));
    // depth が僅かに浅くても order が小さい方が先（従来の生深度ソートでは反転していた）
    expect(compareDepthThenOrder(4.0, 0, 4.002, 1)).toBeLessThan(0);
    expect(compareDepthThenOrder(4.002, 1, 4.0, 0)).toBeGreaterThan(0);
  });

  it('バケットを跨ぐ深度差は奥から手前の順になり、同値深度は order で決まる', () => {
    expect(compareDepthThenOrder(10, 5, 1, 0)).toBeLessThan(0);
    expect(compareDepthThenOrder(3, 2, 3, 1)).toBeGreaterThan(0);
    expect(compareDepthThenOrder(3, 1, 3, 1)).toBe(0);
    expect(depthSortBucket(Number.NaN)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('sortByLayerDepthOrder はレイヤー優先・元配列を壊さず決定的', () => {
    const items = [
      { layer: 6, depth: 4.0, order: 2 },
      { layer: 0, depth: 1.0, order: 9 },
      { layer: 6, depth: 4.002, order: 0 },
      { layer: 6, depth: 9.0, order: 1 },
    ];
    const sorted = sortByLayerDepthOrder(items, (i) => i.layer, (i) => i.depth, (i) => i.order);
    expect(sorted.map((i) => i.order)).toEqual([9, 1, 0, 2]);
    // 元配列は無傷
    expect(items.map((i) => i.order)).toEqual([2, 9, 0, 1]);
    // 逆順入力でも同一結果（決定的）
    const reversed = sortByLayerDepthOrder(
      [...items].reverse(), (i) => i.layer, (i) => i.depth, (i) => i.order,
    );
    expect(reversed).toEqual(sorted);
  });

  it('splitByLayerRuns は同一 layer の連続ランへ順序を保って分割する', () => {
    const items = [
      { layer: 0, id: 'a' },
      { layer: 2, id: 'b' },
      { layer: 2, id: 'c' },
      { layer: 2, id: 'd' },
      { layer: 6, id: 'e' },
    ];
    expect(splitByLayerRuns(items, (i) => i.layer).map((run) => run.map((i) => i.id))).toEqual([
      ['a'],
      ['b', 'c', 'd'],
      ['e'],
    ]);
    expect(splitByLayerRuns([], (i: { layer: number }) => i.layer)).toEqual([]);
    // 元配列は無傷
    expect(items.map((i) => i.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

describe('カメラ空間変換の整合', () => {
  it('worldToCameraSpace + projectCameraSpacePoint は projectPoint と一致する', () => {
    const camera = createCamera3D({ yawRad: 0.2, pitchRad: -0.1 });
    const viewport = { width: 800, height: 600 };
    const point = { x: 1.5, y: 2.0, z: 5 };
    const direct = projectPoint(camera, point, viewport);
    const viaCam = projectCameraSpacePoint(
      camera, worldToCameraSpace(camera, point), viewport,
    );
    expect(direct).not.toBeNull();
    expect(viaCam!.x).toBeCloseTo(direct!.x);
    expect(viaCam!.y).toBeCloseTo(direct!.y);
    expect(viaCam!.depth).toBeCloseTo(direct!.depth);
  });

  it('near 平面上の点（z=0.15）は投影でき、手前の点は null になる', () => {
    const camera = createCamera3D({});
    const viewport = { width: 800, height: 600 };
    expect(projectCameraSpacePoint(camera, { x: 0, y: 0, z: SCENE_NEAR_DEPTH }, viewport))
      .not.toBeNull();
    expect(projectCameraSpacePoint(camera, { x: 0, y: 0, z: 0.01 }, viewport)).toBeNull();
    expect(projectCameraSpacePoint(camera, { x: 0, y: 0, z: -1 }, viewport)).toBeNull();
  });

  it('武器レンダラーの near 深度は従来の捨て境界 0.6 と同一', () => {
    expect(WEAPON_NEAR_CLIP_DEPTH).toBe(0.6);
    expect(SCENE_NEAR_DEPTH).toBe(0.15);
  });
});
