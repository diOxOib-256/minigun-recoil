import { TUNING } from '../config/tuning.ts';

/**
 * ゼロ依存の純粋 3D 透視投影カメラ（Canvas2D 向け）。
 *
 * 世界座標系: +X 右 / +Y 上 / +Z 奥（カメラ前方）。
 * カメラ位置は既定で (0, cameraHeight, 0)、的平面は z = targetDistance 上で
 * 中心 (0, cameraHeight, targetDistance)、半径 targetWorldRadius。
 * 論理座標 (offsetX/offsetY, targetRadius=200 スケール) へは的平面との交点から変換する。
 * `verticalFovDeg` は Phase 2 の FOV 設定を差し込めるよう生成時に受け取る。
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface Camera3D {
  yawRad: number;
  pitchRad: number;
  verticalFovDeg: number;
  position: Vec3;
}

export interface CameraBasis {
  forward: Vec3;
  right: Vec3;
  up: Vec3;
}

export interface ProjectedPoint {
  x: number;
  y: number;
  /** カメラ前方方向の深さ（forward 方向成分） */
  depth: number;
}

export interface TargetGeometry {
  /** 的中心（ワールド座標） */
  center: Vec3;
  /** 的半径（ワールド単位） */
  radius: number;
  /** 的平面の法線（カメラ側を向く向きでなくても交点計算は両向き対応） */
  normal: Vec3;
  /** 論理座標の的半径（TUNING.target.targetRadius = 200） */
  logicalRadius: number;
  /** 論理座標の照準クランプ半径 */
  aimClampRadius: number;
}

export const DEFAULT_VERTICAL_FOV_DEG = TUNING.camera.verticalFovDeg;
export const MIN_VERTICAL_FOV_DEG = 20;
export const MAX_VERTICAL_FOV_DEG = 140;
/** 軸ごとの視点角クランプ上限（中心光線が的平面上で aimClampRadius 内に収まる角度） */
export const MAX_YAW_RAD = TUNING.camera.maxYawRad;
export const MAX_PITCH_RAD = TUNING.camera.maxPitchRad;

export function sanitizeVerticalFovDeg(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_VERTICAL_FOV_DEG;
  }
  return Math.min(MAX_VERTICAL_FOV_DEG, Math.max(MIN_VERTICAL_FOV_DEG, value));
}

export function degToRad(deg: number): number {
  return (Number.isFinite(deg) ? deg : 0) * (Math.PI / 180);
}

export function radToDeg(rad: number): number {
  return (Number.isFinite(rad) ? rad : 0) * (180 / Math.PI);
}

export function createCamera3D(
  partial: Partial<Camera3D> = {},
): Camera3D {
  const cameraHeight = TUNING.camera.cameraHeight;
  return {
    yawRad: Number.isFinite(partial.yawRad) ? (partial.yawRad as number) : 0,
    pitchRad: Number.isFinite(partial.pitchRad)
      ? (partial.pitchRad as number)
      : 0,
    verticalFovDeg: sanitizeVerticalFovDeg(partial.verticalFovDeg),
    position: partial.position ?? { x: 0, y: cameraHeight, z: 0 },
  };
}

/** 既定の的ジオメトリ（中心・半径・平面法線・論理スケール） */
export function defaultTargetGeometry(): TargetGeometry {
  return {
    center: {
      x: 0,
      y: TUNING.camera.targetCenterY,
      z: TUNING.camera.targetDistance,
    },
    radius: TUNING.camera.targetWorldRadius,
    normal: { x: 0, y: 0, z: 1 },
    logicalRadius: TUNING.target.targetRadius,
    aimClampRadius: TUNING.target.aimClampRadius,
  };
}

/** 縦 FOV から焦点距離（px）を求める。横方向も同じ焦点距離を使いアスペクトを保つ。 */
export function focalLengthPx(
  camera: Pick<Camera3D, 'verticalFovDeg'>,
  viewport: ViewportSize,
): number {
  const height = Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 0;
  const fovDeg = sanitizeVerticalFovDeg(camera.verticalFovDeg);
  return height / 2 / Math.tan(degToRad(fovDeg) / 2);
}

/** yaw（右回り正）/ pitch（上向き正）の直交基底を返す。 */
export function getCameraBasis(camera: Pick<Camera3D, 'yawRad' | 'pitchRad'>): CameraBasis {
  const yaw = Number.isFinite(camera.yawRad) ? camera.yawRad : 0;
  const pitch = Number.isFinite(camera.pitchRad) ? camera.pitchRad : 0;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  return {
    forward: { x: sy * cp, y: sp, z: cy * cp },
    right: { x: cy, y: 0, z: -sy },
    up: { x: -sy * sp, y: cp, z: -cy * sp },
  };
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len <= 0) {
    return { x: 0, y: 0, z: 1 };
  }
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/**
 * ワールド点をカメラ空間（右 x / 上 y / 前方深度 z）へ変換する。
 * near-plane クリッピング（`nearClip.ts`）の入力座標として使う。
 */
export function worldToCameraSpace(
  camera: Camera3D,
  point: Vec3,
): { x: number; y: number; z: number } {
  const basis = getCameraBasis(camera);
  const rel = sub(point, camera.position);
  return {
    x: dot(rel, basis.right),
    y: dot(rel, basis.up),
    z: dot(rel, basis.forward),
  };
}

/**
 * カメラ空間点を画面へ投影する。深度が 0.05 以下の点は null
 * （near クリップ済み頂点は常にこれより奥なので通過する）。
 */
export function projectCameraSpacePoint(
  camera: Camera3D,
  cam: { x: number; y: number; z: number },
  viewport: ViewportSize,
): ProjectedPoint | null {
  if (
    !Number.isFinite(cam.x) ||
    !Number.isFinite(cam.y) ||
    !Number.isFinite(cam.z) ||
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return null;
  }
  if (cam.z <= 0.05) {
    return null;
  }
  const focal = focalLengthPx(camera, viewport);
  return {
    x: viewport.width / 2 + (focal * cam.x) / cam.z,
    y: viewport.height / 2 - (focal * cam.y) / cam.z,
    depth: cam.z,
  };
}

/**
 * ワールド点を画面へ透視投影する。カメラ後方（depth <= 0.05）の点は null。
 */
export function projectPoint(
  camera: Camera3D,
  point: Vec3,
  viewport: ViewportSize,
): ProjectedPoint | null {
  if (
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    !Number.isFinite(point.z)
  ) {
    return null;
  }
  return projectCameraSpacePoint(camera, worldToCameraSpace(camera, point), viewport);
}

/** 画面点をカメラ原点から伸びるレイ方向（正規化）へ変換する。 */
export function screenPointToRay(
  camera: Camera3D,
  screenX: number,
  screenY: number,
  viewport: ViewportSize,
): Vec3 {
  const basis = getCameraBasis(camera);
  const focal = focalLengthPx(camera, viewport);
  const safeFocal = focal > 0 && Number.isFinite(focal) ? focal : 1;
  const nx = (screenX - viewport.width / 2) / safeFocal;
  const ny = (viewport.height / 2 - screenY) / safeFocal;
  return normalize({
    x: basis.forward.x + basis.right.x * nx + basis.up.x * ny,
    y: basis.forward.y + basis.right.y * nx + basis.up.y * ny,
    z: basis.forward.z + basis.right.z * nx + basis.up.z * ny,
  });
}

/**
 * レイと平面の交点を求める。平行・後方交点・非有限値の場合は null。
 */
export function rayPlaneIntersection(
  origin: Vec3,
  direction: Vec3,
  planePoint: Vec3,
  planeNormal: Vec3,
): Vec3 | null {
  const denom = dot(direction, planeNormal);
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-9) {
    return null;
  }
  const t = dot(sub(planePoint, origin), planeNormal) / denom;
  if (!Number.isFinite(t) || t <= 0) {
    return null;
  }
  return {
    x: origin.x + direction.x * t,
    y: origin.y + direction.y * t,
    z: origin.z + direction.z * t,
  };
}

/**
 * カメラ中心光線（画面中央）と的平面の交点を論理座標へ変換する。
 * 返り値は円形クランプ（aimClampRadius）済み。交点が得られない場合は (0,0)。
 */
export function centerRayToTargetOffset(
  camera: Camera3D,
  target: TargetGeometry = defaultTargetGeometry(),
): { offsetX: number; offsetY: number } {
  const basis = getCameraBasis(camera);
  const hit = rayPlaneIntersection(
    camera.position,
    basis.forward,
    target.center,
    target.normal,
  );
  if (!hit) {
    return { offsetX: 0, offsetY: 0 };
  }
  return worldPointOnTargetToLogical(hit, target);
}

/**
 * 的平面上のワールド点を論理座標へ変換する（X 右正 / Y 下正、aimClampRadius で円形クランプ）。
 */
export function worldPointOnTargetToLogical(
  point: Vec3,
  target: TargetGeometry = defaultTargetGeometry(),
): { offsetX: number; offsetY: number } {
  const scale = target.logicalRadius / target.radius;
  let offsetX = (point.x - target.center.x) * scale;
  let offsetY = -(point.y - target.center.y) * scale;
  if (!Number.isFinite(offsetX)) offsetX = 0;
  if (!Number.isFinite(offsetY)) offsetY = 0;
  const dist = Math.hypot(offsetX, offsetY);
  if (dist > target.aimClampRadius && dist > 0) {
    const s = target.aimClampRadius / dist;
    offsetX *= s;
    offsetY *= s;
  }
  return { offsetX: offsetX === 0 ? 0 : offsetX, offsetY: offsetY === 0 ? 0 : offsetY };
}

/**
 * 論理座標を的平面上のワールド点へ変換する（着弾痕の 3D 固定表示用）。
 */
export function logicalToWorldOnTarget(
  offsetX: number,
  offsetY: number,
  target: TargetGeometry = defaultTargetGeometry(),
): Vec3 {
  const worldPerLogical = target.radius / target.logicalRadius;
  return {
    x: target.center.x + offsetX * worldPerLogical,
    y: target.center.y - offsetY * worldPerLogical,
    z: target.center.z,
  };
}

/**
 * 画面点（通常は中央）から的平面交点の論理座標を求める。
 */
export function screenPointToTargetOffset(
  camera: Camera3D,
  screenX: number,
  screenY: number,
  viewport: ViewportSize,
  target: TargetGeometry = defaultTargetGeometry(),
): { offsetX: number; offsetY: number } {
  const dir = screenPointToRay(camera, screenX, screenY, viewport);
  const hit = rayPlaneIntersection(camera.position, dir, target.center, target.normal);
  if (!hit) {
    return { offsetX: 0, offsetY: 0 };
  }
  return worldPointOnTargetToLogical(hit, target);
}

/**
 * yaw/pitch を軸上限でクランプし、さらに中心光線の論理座標が
 * aimClampRadius の円内に収まるよう角度を比例縮小する。
 * 縮小は決定的（上限反復つき）で、反動後退の暴走を防ぐ。
 */
export function clampCameraAngles(
  yawRad: number,
  pitchRad: number,
  target: TargetGeometry = defaultTargetGeometry(),
  cameraTemplate?: Partial<Camera3D>,
): { yawRad: number; pitchRad: number } {
  let yaw = Number.isFinite(yawRad) ? yawRad : 0;
  let pitch = Number.isFinite(pitchRad) ? pitchRad : 0;
  yaw = Math.min(MAX_YAW_RAD, Math.max(-MAX_YAW_RAD, yaw));
  pitch = Math.min(MAX_PITCH_RAD, Math.max(-MAX_PITCH_RAD, pitch));

  for (let i = 0; i < 24; i += 1) {
    const cam = createCamera3D({ yawRad: yaw, pitchRad: pitch, ...cameraTemplate });
    // クランプ前の生交点を測るため、論理座標変換から aimClamp より大きい側も検出できるよう
    // worldPointOnTargetToLogical のクランプに頼らず距離を直接計算する。
    const basis = getCameraBasis(cam);
    const hit = rayPlaneIntersection(cam.position, basis.forward, target.center, target.normal);
    if (!hit) {
      break;
    }
    const scale = target.logicalRadius / target.radius;
    const ox = (hit.x - target.center.x) * scale;
    const oy = -(hit.y - target.center.y) * scale;
    const dist = Math.hypot(ox, oy);
    if (dist <= target.aimClampRadius || dist <= 0) {
      break;
    }
    const shrink = target.aimClampRadius / dist;
    yaw *= shrink;
    pitch *= shrink;
  }
  return { yawRad: yaw, pitchRad: pitch };
}

/** 論理座標 1 単位あたりの角度（rad）。反動キック・入力ドラッグの角度換算に使う。 */
export const RAD_PER_LOGICAL_UNIT = TUNING.camera.radPerLogicalUnit;

/** 背景面へのレイキャスト結果（交点・面法線・レイ媒介変数 t） */
export interface RoomHit {
  point: Vec3;
  normal: Vec3;
  distance: number;
}

/**
 * レイと射撃場の箱内面（床・天井・奥壁・左右壁）の最初の交点を返す。
 * 的の外側へ外れた弾痕を「背景のどの面に当たったか」として固定するために使う。
 * 交点が無い／平行のみの場合は null。
 */
export function raycastRoom(origin: Vec3, direction: Vec3): RoomHit | null {
  const dirLen = Math.hypot(direction.x, direction.y, direction.z);
  if (!Number.isFinite(dirLen) || dirLen <= 0) {
    return null;
  }
  const d = { x: direction.x / dirLen, y: direction.y / dirLen, z: direction.z / dirLen };
  const halfW = TUNING.camera.roomWidth / 2;
  const planes: Array<{ normal: Vec3; point: Vec3 }> = [
    { normal: { x: 0, y: 1, z: 0 }, point: { x: 0, y: 0, z: 0 } },
    { normal: { x: 0, y: -1, z: 0 }, point: { x: 0, y: TUNING.camera.roomHeight, z: 0 } },
    { normal: { x: 0, y: 0, z: -1 }, point: { x: 0, y: 0, z: TUNING.camera.roomDepth } },
    { normal: { x: 1, y: 0, z: 0 }, point: { x: -halfW, y: 0, z: 0 } },
    { normal: { x: -1, y: 0, z: 0 }, point: { x: halfW, y: 0, z: 0 } },
  ];
  let best: RoomHit | null = null;
  for (const plane of planes) {
    const denom = dot(d, plane.normal);
    if (Math.abs(denom) < 1e-9) {
      continue;
    }
    const t = dot(sub(plane.point, origin), plane.normal) / denom;
    if (!Number.isFinite(t) || t <= 0.05) {
      continue;
    }
    // 交点がその面の矩形範囲内に収まるものだけを採用する
    const p = {
      x: origin.x + d.x * t,
      y: origin.y + d.y * t,
      z: origin.z + d.z * t,
    };
    const eps = 1e-6;
    if (
      p.x < -halfW - eps || p.x > halfW + eps ||
      p.y < -eps || p.y > TUNING.camera.roomHeight + eps ||
      p.z < -eps || p.z > TUNING.camera.roomDepth + eps
    ) {
      continue;
    }
    if (!best || t < best.distance) {
      best = { point: p, normal: plane.normal, distance: t };
    }
  }
  return best;
}

/**
 * 法線 normal の平面上に中心 center・半径 radius の円周点を並べる。
 * これを透視投影すると、距離で縮小し斜め面では潰れて楕円になる（背景弾痕用）。
 */
export function circlePointsOnPlane(
  center: Vec3,
  normal: Vec3,
  radius: number,
  segments = 20,
): Vec3[] {
  const n = normalize(normal);
  // 法線と平行でない軸を1本選んで接線基底を作る
  const helper: Vec3 = Math.abs(n.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const tangent = normalize({
    x: helper.x - n.x * dot(helper, n),
    y: helper.y - n.y * dot(helper, n),
    z: helper.z - n.z * dot(helper, n),
  });
  const bitangent = {
    x: n.y * tangent.z - n.z * tangent.y,
    y: n.z * tangent.x - n.x * tangent.z,
    z: n.x * tangent.y - n.y * tangent.x,
  };
  const pts: Vec3[] = [];
  for (let i = 0; i < segments; i += 1) {
    const a = (i / segments) * Math.PI * 2;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    pts.push({
      x: center.x + radius * (cos * tangent.x + sin * bitangent.x),
      y: center.y + radius * (cos * tangent.y + sin * bitangent.y),
      z: center.z + radius * (cos * tangent.z + sin * bitangent.z),
    });
  }
  return pts;
}
