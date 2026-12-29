import { describe, expect, it } from 'vitest';
import { TUNING } from '../config/tuning.ts';
import {
  centerRayToTargetOffset,
  clampCameraAngles,
  createCamera3D,
  defaultTargetGeometry,
  degToRad,
  focalLengthPx,
  getCameraBasis,
  logicalToWorldOnTarget,
  projectPoint,
  radToDeg,
  rayPlaneIntersection,
  sanitizeVerticalFovDeg,
  screenPointToRay,
  screenPointToTargetOffset,
  worldPointOnTargetToLogical,
} from './camera3d.ts';

const VP = { width: 800, height: 800 };

describe('camera3d: FOV・基底', () => {
  it('deg/rad 変換が往復する', () => {
    expect(degToRad(180)).toBeCloseTo(Math.PI);
    expect(radToDeg(Math.PI)).toBeCloseTo(180);
  });

  it('verticalFovDeg の既定値とクランプ', () => {
    expect(createCamera3D().verticalFovDeg).toBe(60);
    expect(sanitizeVerticalFovDeg(undefined)).toBe(60);
    expect(sanitizeVerticalFovDeg(Number.NaN)).toBe(60);
    expect(sanitizeVerticalFovDeg(10)).toBe(20);
    expect(sanitizeVerticalFovDeg(200)).toBe(140);
    expect(createCamera3D({ verticalFovDeg: 90 }).verticalFovDeg).toBe(90);
  });

  it('FOV 60 では焦点距離が height/2 / tan(30°)', () => {
    const expected = 400 / Math.tan(degToRad(30));
    expect(focalLengthPx(createCamera3D(), VP)).toBeCloseTo(expected);
    // FOV を広げる（Phase 2 差し込み口）と焦点距離が短くなる
    expect(
      focalLengthPx(createCamera3D({ verticalFovDeg: 90 }), VP),
    ).toBeLessThan(focalLengthPx(createCamera3D({ verticalFovDeg: 60 }), VP));
  });

  it('基底が直交している', () => {
    const basis = getCameraBasis({ yawRad: 0.3, pitchRad: -0.2 });
    const dot = (a: { x: number; y: number; z: number }, b: typeof a) =>
      a.x * b.x + a.y * b.y + a.z * b.z;
    expect(dot(basis.forward, basis.right)).toBeCloseTo(0, 10);
    expect(dot(basis.forward, basis.up)).toBeCloseTo(0, 10);
    expect(dot(basis.right, basis.up)).toBeCloseTo(0, 10);
    expect(Math.hypot(basis.forward.x, basis.forward.y, basis.forward.z)).toBeCloseTo(1, 10);
  });

  it('yaw 正で前方ベクトルが +X 側、pitch 正で +Y 側を向く', () => {
    expect(getCameraBasis({ yawRad: 0.2, pitchRad: 0 }).forward.x).toBeGreaterThan(0);
    expect(getCameraBasis({ yawRad: 0, pitchRad: 0.2 }).forward.y).toBeGreaterThan(0);
    expect(getCameraBasis({ yawRad: 0, pitchRad: 0 }).forward).toEqual({ x: 0, y: 0, z: 1 });
  });
});

describe('camera3d: 投影', () => {
  it('的中心を真っ直ぐ見ると画面中央へ投影される', () => {
    const cam = createCamera3D();
    const p = projectPoint(cam, { x: 0, y: 1.6, z: 4 }, VP);
    expect(p).not.toBeNull();
    expect(p!.x).toBeCloseTo(400);
    expect(p!.y).toBeCloseTo(400);
    expect(p!.depth).toBeCloseTo(4);
  });

  it('右の点は右へ、上の点は上へ投影される', () => {
    const cam = createCamera3D();
    const right = projectPoint(cam, { x: 1, y: 1.6, z: 4 }, VP)!;
    const left = projectPoint(cam, { x: -1, y: 1.6, z: 4 }, VP)!;
    const up = projectPoint(cam, { x: 0, y: 2.6, z: 4 }, VP)!;
    expect(right.x).toBeGreaterThan(400);
    expect(left.x).toBeLessThan(400);
    expect(right.x - 400).toBeCloseTo(400 - left.x);
    expect(up.y).toBeLessThan(400);
  });

  it('カメラを右へ向ける（yaw+）と固定点は左へ移動する', () => {
    const cam = createCamera3D({ yawRad: 0.2 });
    const p = projectPoint(cam, { x: 0, y: 1.6, z: 4 }, VP)!;
    expect(p.x).toBeLessThan(400);
  });

  it('カメラ後方の点・非有限値は null', () => {
    const cam = createCamera3D();
    expect(projectPoint(cam, { x: 0, y: 1.6, z: -1 }, VP)).toBeNull();
    expect(projectPoint(cam, { x: Number.NaN, y: 0, z: 4 }, VP)).toBeNull();
  });

  it('遠い点ほど画面中心に近づく（透視）', () => {
    const cam = createCamera3D();
    const near = projectPoint(cam, { x: 1, y: 1.6, z: 4 }, VP)!;
    const far = projectPoint(cam, { x: 1, y: 1.6, z: 8 }, VP)!;
    expect(Math.abs(far.x - 400)).toBeLessThan(Math.abs(near.x - 400));
  });
});

describe('camera3d: レイ⇔的平面交点', () => {
  it('中心光線が真っ直ぐなら論理座標 (0,0)', () => {
    expect(centerRayToTargetOffset(createCamera3D())).toEqual({ offsetX: 0, offsetY: 0 });
  });

  it('yaw+ で中心光線の交点は右（offsetX 正）、pitch+ で上（offsetY 負）', () => {
    const right = centerRayToTargetOffset(createCamera3D({ yawRad: 0.1 }));
    expect(right.offsetX).toBeGreaterThan(0);
    expect(right.offsetY).toBeCloseTo(0);
    const up = centerRayToTargetOffset(createCamera3D({ pitchRad: 0.1 }));
    expect(up.offsetY).toBeLessThan(0);
    expect(up.offsetX).toBeCloseTo(0);
    const down = centerRayToTargetOffset(createCamera3D({ pitchRad: -0.1 }));
    expect(down.offsetY).toBeGreaterThan(0);
  });

  it('論理座標⇔ワールド点の往復が一致する', () => {
    const target = defaultTargetGeometry();
    for (const [ox, oy] of [
      [0, 0],
      [100, -50],
      [-200, 120],
      [10, 10],
    ] as const) {
      const world = logicalToWorldOnTarget(ox, oy, target);
      const back = worldPointOnTargetToLogical(world, target);
      expect(back.offsetX).toBeCloseTo(ox);
      expect(back.offsetY).toBeCloseTo(oy);
    }
  });

  it('的の右端（論理 200）がワールド半径位置になる', () => {
    const world = logicalToWorldOnTarget(200, 0);
    expect(world.x).toBeCloseTo(TUNING.camera.targetWorldRadius);
    expect(world.z).toBeCloseTo(TUNING.camera.targetDistance);
  });

  it('画面中央レイは中心光線と一致し、四隅レイは的平面と交わる', () => {
    const cam = createCamera3D({ yawRad: 0.05, pitchRad: 0.03 });
    const centre = screenPointToTargetOffset(cam, VP.width / 2, VP.height / 2, VP);
    const viaCentre = centerRayToTargetOffset(cam);
    expect(centre.offsetX).toBeCloseTo(viaCentre.offsetX);
    expect(centre.offsetY).toBeCloseTo(viaCentre.offsetY);

    const dir = screenPointToRay(cam, 0, 0, VP);
    expect(Math.hypot(dir.x, dir.y, dir.z)).toBeCloseTo(1, 10);
    const target = defaultTargetGeometry();
    const hit = rayPlaneIntersection(cam.position, dir, target.center, target.normal);
    expect(hit).not.toBeNull();
    expect(hit!.z).toBeCloseTo(TUNING.camera.targetDistance);
  });

  it('平行レイ・後方交点は null', () => {
    expect(
      rayPlaneIntersection(
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        { x: 0, y: 0, z: 4 },
        { x: 0, y: 0, z: 1 },
      ),
    ).toBeNull();
    expect(
      rayPlaneIntersection(
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: -1 },
        { x: 0, y: 0, z: 4 },
        { x: 0, y: 0, z: 1 },
      ),
    ).toBeNull();
  });

  it('投影→画面レイの往復で的平面上の点が復元される', () => {
    const cam = createCamera3D({ yawRad: -0.08, pitchRad: 0.06 });
    const target = defaultTargetGeometry();
    const world = logicalToWorldOnTarget(80, -60, target);
    const p = projectPoint(cam, world, VP)!;
    const offset = screenPointToTargetOffset(cam, p.x, p.y, VP);
    expect(offset.offsetX).toBeCloseTo(80, 6);
    expect(offset.offsetY).toBeCloseTo(-60, 6);
  });
});

describe('camera3d: 視野角クランプ', () => {
  it('範囲内はそのまま', () => {
    const c = clampCameraAngles(0.1, -0.1);
    expect(c.yawRad).toBeCloseTo(0.1);
    expect(c.pitchRad).toBeCloseTo(-0.1);
  });

  it('NaN は 0 扱い', () => {
    expect(clampCameraAngles(Number.NaN, Number.NaN)).toEqual({ yawRad: 0, pitchRad: 0 });
  });

  it('軸上限を超えたらクランプされ、中心光線は aimClampRadius 内に収まる', () => {
    const c = clampCameraAngles(10, -10);
    expect(Math.abs(c.yawRad)).toBeLessThanOrEqual(TUNING.camera.maxYawRad + 1e-9);
    expect(Math.abs(c.pitchRad)).toBeLessThanOrEqual(TUNING.camera.maxPitchRad + 1e-9);
    const offset = centerRayToTargetOffset(createCamera3D(c));
    expect(Math.hypot(offset.offsetX, offset.offsetY)).toBeLessThanOrEqual(
      TUNING.target.aimClampRadius + 1e-6,
    );
  });

  it('斜め方向（角）の合計も aimClampRadius 円内に収まる', () => {
    const c = clampCameraAngles(TUNING.camera.maxYawRad, TUNING.camera.maxPitchRad);
    const offset = centerRayToTargetOffset(createCamera3D(c));
    expect(Math.hypot(offset.offsetX, offset.offsetY)).toBeLessThanOrEqual(
      TUNING.target.aimClampRadius + 1e-6,
    );
    expect(offset.offsetX).toBeGreaterThan(0);
    expect(offset.offsetY).toBeLessThan(0);
  });

  it('論理座標の円形クランプが aimClampRadius を超えない', () => {
    const far = worldPointOnTargetToLogical({ x: 100, y: 100, z: TUNING.camera.targetDistance });
    expect(Math.hypot(far.offsetX, far.offsetY)).toBeLessThanOrEqual(
      TUNING.target.aimClampRadius + 1e-9,
    );
  });

  it('TUNING の radPerLogicalUnit が小角近似と一致する', () => {
    const expected =
      TUNING.camera.targetWorldRadius /
      TUNING.target.targetRadius /
      TUNING.camera.targetDistance;
    expect(TUNING.camera.radPerLogicalUnit).toBeCloseTo(expected, 12);
  });
});

import { circlePointsOnPlane, raycastRoom } from './camera3d.ts';

describe('camera3d: 背景レイキャストと面上の円', () => {
  const origin = { x: 0, y: 1.6, z: 0 };

  it('正面レイは奥壁に当たる', () => {
    const hit = raycastRoom(origin, { x: 0, y: 0, z: 1 });
    expect(hit).not.toBeNull();
    expect(hit?.normal).toEqual({ x: 0, y: 0, z: -1 });
    expect(hit?.point.z).toBeCloseTo(TUNING.camera.roomDepth);
    expect(hit?.distance).toBeCloseTo(TUNING.camera.roomDepth);
  });

  it('下向きレイは床に当たる', () => {
    const hit = raycastRoom(origin, { x: 0, y: -1, z: 0.4 });
    expect(hit?.normal).toEqual({ x: 0, y: 1, z: 0 });
    expect(hit?.point.y).toBeCloseTo(0);
  });

  it('右向きレイは右壁に当たる', () => {
    const hit = raycastRoom(origin, { x: 1, y: 0.1, z: 0.5 });
    expect(hit?.normal).toEqual({ x: -1, y: 0, z: 0 });
    expect(hit?.point.x).toBeCloseTo(TUNING.camera.roomWidth / 2);
  });

  it('面上の円の点は全てその平面上・中心から等距離にある', () => {
    const center = { x: 0, y: 0, z: TUNING.camera.roomDepth };
    const pts = circlePointsOnPlane(center, { x: 0, y: 0, z: 1 }, 0.03, 20);
    expect(pts).toHaveLength(20);
    for (const p of pts) {
      expect(Math.hypot(p.x - center.x, p.y - center.y, p.z - center.z)).toBeCloseTo(0.03, 10);
      expect(p.z).toBeCloseTo(center.z, 10);
    }
  });

  it('斜め面（床）の円は投影すると縦に潰れて楕円になる', () => {
    const camera = createCamera3D();
    // 床上の点（斜め面）と奥壁上の点（正面に近い面）で同じ半径の円を投影する
    const floorPts = circlePointsOnPlane({ x: 0, y: 0, z: 4 }, { x: 0, y: 1, z: 0 }, 0.03, 32);
    const floorScreen = floorPts.map((p) => projectPoint(camera, p, VP));
    expect(floorScreen.every(Boolean)).toBe(true);
    const xs = floorScreen.map((p) => p?.x ?? 0);
    const ys = floorScreen.map((p) => p?.y ?? 0);
    const w = Math.max(...xs) - Math.min(...xs);
    const h = Math.max(...ys) - Math.min(...ys);
    expect(w).toBeGreaterThan(h * 1.5);
  });

  it('遠い面の円は投影サイズが小さくなる', () => {
    const camera = createCamera3D();
    const span = (z: number): number => {
      const pts = circlePointsOnPlane({ x: 0, y: 1.6, z }, { x: 0, y: 0, z: 1 }, 0.03, 32);
      const screen = pts.map((p) => projectPoint(camera, p, VP));
      const xs = screen.map((p) => p?.x ?? 0);
      return Math.max(...xs) - Math.min(...xs);
    };
    expect(span(7.5)).toBeLessThan(span(4) * 0.7);
  });
});
