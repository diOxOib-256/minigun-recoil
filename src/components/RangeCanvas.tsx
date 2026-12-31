import { useEffect, useMemo, useRef } from 'react';
import type { RefObject } from 'react';
import { TUNING } from '../config/tuning.ts';
import {
  circlePointsOnPlane,
  createCamera3D,
  defaultTargetGeometry,
  focalLengthPx,
  logicalToWorldOnTarget,
  projectPoint,
} from '../engine/camera3d.ts';
import type { Vec3 } from '../engine/camera3d.ts';
import { createWeaponRenderer } from '../engine/weaponRenderer.ts';
import type {
  WeaponRenderer,
  WeaponRenderState,
} from '../engine/weaponRenderer.ts';
import {
  createRangeAssetLoader,
} from '../engine/rangeAssets.ts';
import type {
  RangeAssetLoader,
  RangeAssetsSnapshot,
  RangeTextureImage,
  RangeTextureKey,
} from '../engine/rangeAssets.ts';
import { drawTexturedQuad } from '../engine/rangeTextureProjector.ts';
import type { UvPoint } from '../engine/rangeTextureProjector.ts';
import {
  clipPolygonNearPlane,
  clipSegmentNearPlane,
  projectCameraSpacePoint,
  SCENE_NEAR_DEPTH,
  sortByLayerDepthOrder,
  splitByLayerRuns,
  worldToCameraSpace,
} from '../engine/nearClip.ts';
import {
  collectRangeModelTriangles,
  drawGlbTrianglesDepthBuffered,
  hasRangeModel,
} from '../engine/rangeModelRenderer.ts';
import type { ProjectedGlbTriangle } from '../engine/rangeModelRenderer.ts';
import type { GameSimState } from '../hooks/useGameLoop.ts';

export interface RangeCanvasProps {
  /** ゲームシミュレーション状態への参照（RAF描画が毎フレーム参照する） */
  simRef: RefObject<GameSimState | null>;
  /** 垂直FOV（度）。省略時は sim / TUNING の既定値。変更は次フレームから即時反映される */
  verticalFovDeg?: number;
  /** 武器描画の差し替え口。省略時はプレースホルダーレンダラー。 */
  weaponRenderer?: WeaponRenderer;
  /**
   * 'background' はタイトル／リザルト用の非操作な静止画プレビュー。
   * RAFループ・レティクル・武器描画を行わず、初回・リサイズ・アセット読込完了時だけ描く。
   */
  variant?: 'game' | 'background';
}

/** 同心円の半径比率（外周→内側） */
const RING_RATIOS = [1, 0.8, 0.6, 0.4, 0.2] as const;
const CIRCLE_SEGMENTS = 48;

interface CanvasSize {
  cssWidth: number;
  cssHeight: number;
  dpr: number;
}

type Rgb = readonly [number, number, number];

interface PolyItem {
  pts: readonly Vec3[];
  fill?: Rgb;
  alpha: number;
  stroke?: Rgb;
  strokeAlpha: number;
  lineWidth: number;
  layer: number;
  /** 挿入順。同一 layer・同一深度付近での描画順をカメラ位置に依存させない固定順序 */
  order: number;
  /**
   * 面テクスチャ射影情報（layer 0 の部屋面のみ）。設定時は単色 fill の上から
   * サブクワッド分割したテクスチャを重ね、失敗時は fill がそのまま残る。
   */
  texture?: {
    image: RangeTextureImage;
    cols: number;
    rows: number;
    uvs: readonly [UvPoint, UvPoint, UvPoint, UvPoint];
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 距離に応じて暗く霞ませる（奥行き・照明表現） */
function shadedColor(rgb: Rgb, depth: number, alpha: number): string {
  const light = clamp(1.18 - depth * 0.075, 0.48, 1.08);
  const fog = clamp((depth - 3) / 11, 0, 0.4);
  const r = Math.round(rgb[0] * light * (1 - fog) + 13 * fog);
  const g = Math.round(rgb[1] * light * (1 - fog) + 18 * fog);
  const b = Math.round(rgb[2] * light * (1 - fog) + 27 * fog);
  return `rgba(${r},${g},${b},${clamp(alpha, 0, 1)})`;
}

function circlePoints(center: Vec3, radius: number, segments = CIRCLE_SEGMENTS): Vec3[] {
  const pts: Vec3[] = [];
  for (let i = 0; i < segments; i += 1) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({
      x: center.x + Math.cos(a) * radius,
      y: center.y + Math.sin(a) * radius,
      z: center.z,
    });
  }
  return pts;
}

function drawScene(
  ctx: CanvasRenderingContext2D,
  offscreen: HTMLCanvasElement | null,
  sim: GameSimState,
  renderer: WeaponRenderer,
  size: CanvasSize,
  verticalFovDeg?: number,
  rangeAssets?: RangeAssetsSnapshot | null,
  showReticle: boolean = true,
): void {
  const { cssWidth: width, cssHeight: height, dpr } = size;
  if (width <= 0 || height <= 0) {
    return;
  }

  const yawRad = sim.yawRad ?? 0;
  const pitchRad = sim.pitchRad ?? 0;
  const camera = createCamera3D({
    yawRad,
    pitchRad,
    // 優先順位: プロップ（設定UI）> sim 同期値 > TUNING 既定値
    verticalFovDeg:
      verticalFovDeg ?? sim.verticalFovDeg ?? TUNING.camera.verticalFovDeg,
  });
  const viewport = { width, height };
  const focal = focalLengthPx(camera, viewport);
  const target = defaultTargetGeometry();

  const halfW = TUNING.camera.roomWidth / 2;
  const ceilY = TUNING.camera.roomHeight;
  const backZ = TUNING.camera.roomDepth;
  const frontZ = 0.2;
  const floorY = 0;
  const targetZ = target.center.z;
  const targetR = target.radius;
  const overheat = sim.heatRatio >= TUNING.heat.overheatThreshold;

  // 暗色の背景（隙間の保険）
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, '#020617');
  gradient.addColorStop(0.6, '#0f172a');
  gradient.addColorStop(1, '#111827');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  const items: PolyItem[] = [];
  const surface = (pts: readonly Vec3[], fill: Rgb, alpha = 1, layer = 0): void => {
    items.push({ pts, fill, alpha, strokeAlpha: 0, lineWidth: 1, layer, order: items.length });
  };
  const line = (
    pts: readonly Vec3[],
    stroke: Rgb,
    alpha = 0.6,
    lineWidth = 1.2,
    // 既定は面デカール層（1）。物理 fixture や的は明示 layer で上に重ねる
    layer = 1,
  ): void => {
    items.push({ pts, alpha: 1, stroke, strokeAlpha: alpha, lineWidth, layer, order: items.length });
  };
  const quadOnWallX = (x: number, z0: number, z1: number, y0: number, y1: number): Vec3[] => [
    { x, y: y0, z: z0 },
    { x, y: y0, z: z1 },
    { x, y: y1, z: z1 },
    { x, y: y1, z: z0 },
  ];
  const quadOnCeiling = (x0: number, x1: number, z0: number, z1: number, y: number): Vec3[] => [
    { x: x0, y, z: z0 },
    { x: x1, y, z: z0 },
    { x: x1, y, z: z1 },
    { x: x0, y, z: z1 },
  ];

  // 部屋面はテクスチャ読込済みならテクスチャ射影面（layer 0）、
  // 未読込・失敗時は現行の単色＋ライン描画へシームレスにフォールバックする。
  const roomSurface = (
    pts: readonly [Vec3, Vec3, Vec3, Vec3],
    fill: Rgb,
    textureKey: RangeTextureKey,
    uvs: readonly [UvPoint, UvPoint, UvPoint, UvPoint],
    cols: number,
    rows: number,
  ): void => {
    const image = rangeAssets?.textures[textureKey];
    if (image) {
      items.push({
        pts,
        fill,
        alpha: 1,
        strokeAlpha: 0,
        lineWidth: 1,
        layer: 0,
        order: items.length,
        texture: { image, cols, rows, uvs },
      });
    } else {
      surface(pts, fill);
    }
  };

  // --- 射撃場の箱（床・天井・奥壁・左右壁） ---
  roomSurface(
    [
      { x: -halfW, y: floorY, z: frontZ },
      { x: halfW, y: floorY, z: frontZ },
      { x: halfW, y: floorY, z: backZ },
      { x: -halfW, y: floorY, z: backZ },
    ],
    [42, 47, 58],
    'floor',
    [
      { u: 0, v: 0 },
      { u: 1, v: 0 },
      { u: 1, v: 1 },
      { u: 0, v: 1 },
    ],
    6,
    6,
  );
  roomSurface(
    [
      { x: -halfW, y: ceilY, z: frontZ },
      { x: halfW, y: ceilY, z: frontZ },
      { x: halfW, y: ceilY, z: backZ },
      { x: -halfW, y: ceilY, z: backZ },
    ],
    [26, 30, 40],
    'ceiling',
    [
      { u: 0, v: 0 },
      { u: 1, v: 0 },
      { u: 1, v: 1 },
      { u: 0, v: 1 },
    ],
    6,
    6,
  );
  // 奥壁・左右壁は画像の上端がワールド上端に来るよう v を反転する
  roomSurface(
    [
      { x: -halfW, y: floorY, z: backZ },
      { x: halfW, y: floorY, z: backZ },
      { x: halfW, y: ceilY, z: backZ },
      { x: -halfW, y: ceilY, z: backZ },
    ],
    [52, 58, 74],
    'backwall',
    [
      { u: 0, v: 1 },
      { u: 1, v: 1 },
      { u: 1, v: 0 },
      { u: 0, v: 0 },
    ],
    6,
    4,
  );
  roomSurface(
    quadOnWallX(-halfW, frontZ, backZ, floorY, ceilY) as unknown as readonly [Vec3, Vec3, Vec3, Vec3],
    [44, 50, 64],
    'wall',
    [
      { u: 0, v: 1 },
      { u: 1, v: 1 },
      { u: 1, v: 0 },
      { u: 0, v: 0 },
    ],
    6,
    4,
  );
  roomSurface(
    quadOnWallX(halfW, frontZ, backZ, floorY, ceilY) as unknown as readonly [Vec3, Vec3, Vec3, Vec3],
    [38, 44, 58],
    'wall',
    [
      { u: 0, v: 1 },
      { u: 1, v: 1 },
      { u: 1, v: 0 },
      { u: 0, v: 0 },
    ],
    6,
    4,
  );

  // --- 床ライン（等間隔の横断線・縦線・レーン／距離マーク） ---
  for (let z = 1; z < backZ; z += 1) {
    line(
      [
        { x: -halfW, y: floorY + 0.03, z },
        { x: halfW, y: floorY + 0.03, z },
      ],
      [148, 163, 184],
      0.34,
      1,
    );
  }
  for (let x = -3; x <= 3; x += 1) {
    line(
      [
        { x, y: floorY + 0.03, z: frontZ },
        { x, y: floorY + 0.03, z: backZ },
      ],
      [148, 163, 184],
      x === 0 ? 0.4 : 0.2,
      1,
    );
  }
  // 射線レーン（的半径幅）とその横断ティック
  for (const laneX of [-targetR, targetR]) {
    line(
      [
        { x: laneX, y: floorY + 0.05, z: 0.4 },
        { x: laneX, y: floorY + 0.05, z: targetZ },
      ],
      [251, 191, 36],
      0.55,
      1.6,
      2,
    );
  }
  for (let z = 1; z < targetZ; z += 1) {
    line(
      [
        { x: -targetR, y: floorY + 0.05, z },
        { x: targetR, y: floorY + 0.05, z },
      ],
      [251, 191, 36],
      0.4,
      1.2,
      2,
    );
  }

  // --- 左右壁パネル・柱 ---
  for (const side of [-1, 1] as const) {
    const x = side * (halfW - 0.04);
    for (let z = 1.5; z < backZ; z += 1) {
      line(
        [
          { x, y: floorY, z },
          { x, y: ceilY, z },
        ],
        [148, 163, 184],
        0.34,
        1,
      );
    }
    line(
      [
        { x, y: 1.7, z: frontZ },
        { x, y: 1.7, z: backZ },
      ],
      [148, 163, 184],
      0.38,
      1,
    );
    line(
      [
        { x, y: 2.8, z: frontZ },
        { x, y: 2.8, z: backZ },
      ],
      [148, 163, 184],
      0.16,
      1,
    );
    // 防弾パネル GLB 読込済みなら現行の柱図形は描かず、GLB（layer 2）に委ねる
    if (!hasRangeModel(rangeAssets, 'ballisticPanel')) {
      for (const pillarZ of [2, 4, 6]) {
        surface(
          quadOnWallX(side * (halfW - 0.08), pillarZ - 0.28, pillarZ + 0.28, floorY, ceilY),
          [64, 72, 90],
          1,
          2,
        );
      }
    }
  }

  // --- 奥壁パネル ---
  for (const x of [-2, 0, 2]) {
    line(
      [
        { x, y: floorY, z: backZ - 0.04 },
        { x, y: ceilY, z: backZ - 0.04 },
      ],
      [148, 163, 184],
      0.25,
      1,
    );
  }
  for (const y of [1.7, 2.6]) {
    line(
      [
        { x: -halfW, y, z: backZ - 0.04 },
        { x: halfW, y, z: backZ - 0.04 },
      ],
      [148, 163, 184],
      0.25,
      1,
    );
  }

  // --- 天井照明パネル ---
  for (const x of [-1.8, 1.8]) {
    line(
      [
        { x, y: ceilY - 0.04, z: frontZ },
        { x, y: ceilY - 0.04, z: backZ },
      ],
      [148, 163, 184],
      0.2,
      1,
    );
  }
  // 天井照明の入れ子パネル: 外枠(2)と内枠(3)を別 layer にする。
  // 同一 layer だと平均深度が pitch 符号で反転し内枠が外枠に塗り潰される点滅が起きる。
  // 天井照明 GLB 読込済みなら図形は描かず GLB（layer 3）へ委ねる。
  if (!hasRangeModel(rangeAssets, 'ceilingLight')) {
    for (const zc of [2.7, 4.7, 6.5]) {
      surface(quadOnCeiling(-1.15, 1.15, zc - 0.55, zc + 0.55, ceilY - 0.07), [150, 172, 198], 0.95, 2);
      surface(quadOnCeiling(-0.9, 0.9, zc - 0.38, zc + 0.38, ceilY - 0.1), [196, 214, 230], 1, 3);
    }
  }

  // --- 的スタンド（台座・支柱・斜材・横桟） ---
  // 的スタンド GLB 読込済みなら現行図形は描かない（GLB も layer 4-5 相当で、
  // 的盤 layer 6 の直前。GLB は的背面・外周のみで的盤 z=4.0 を遮らない設計）。
  if (!hasRangeModel(rangeAssets, 'targetStand')) {
  surface(
    [
      { x: -0.7, y: floorY + 0.015, z: targetZ - 0.45 },
      { x: 0.7, y: floorY + 0.015, z: targetZ - 0.45 },
      { x: 0.7, y: floorY + 0.015, z: targetZ + 0.45 },
      { x: -0.7, y: floorY + 0.015, z: targetZ + 0.45 },
    ],
    [74, 82, 98],
    1,
    4,
  );
  // 横桟は支柱（layer 4）と別 layer 5。支柱前面の上端は横桟下端(0.62)に揃えて非重複とし、
  // 同一 z 平面での重なりによる pitch 符号依存の点滅を防ぐ。
  surface(
    [
      { x: -0.5, y: 0.62, z: targetZ + 0.08 },
      { x: 0.5, y: 0.62, z: targetZ + 0.08 },
      { x: 0.5, y: 0.78, z: targetZ + 0.08 },
      { x: -0.5, y: 0.78, z: targetZ + 0.08 },
    ],
    [70, 78, 94],
    1,
    5,
  );
  surface(
    [
      { x: -0.11, y: floorY, z: targetZ + 0.08 },
      { x: 0.11, y: floorY, z: targetZ + 0.08 },
      { x: 0.11, y: 0.62, z: targetZ + 0.08 },
      { x: -0.11, y: 0.62, z: targetZ + 0.08 },
    ],
    [88, 98, 116],
    1,
    4,
  );
  surface(
    [
      { x: 0.11, y: floorY, z: targetZ + 0.08 },
      { x: 0.11, y: floorY, z: targetZ + 0.2 },
      { x: 0.11, y: 0.62, z: targetZ + 0.2 },
      { x: 0.11, y: 0.62, z: targetZ + 0.08 },
    ],
    [56, 64, 80],
    1,
    4,
  );
  for (const side of [-1, 1] as const) {
    line(
      [
        { x: 0, y: 0.72, z: targetZ + 0.04 },
        { x: side * 0.62, y: floorY + 0.02, z: targetZ + 0.4 },
      ],
      [120, 132, 152],
      0.8,
      2,
      4,
    );
    line(
      [
        { x: 0, y: 0.72, z: targetZ + 0.04 },
        { x: side * 0.62, y: floorY + 0.02, z: targetZ - 0.35 },
      ],
      [120, 132, 152],
      0.6,
      1.6,
      4,
    );
  }
  }

  // --- 3D 的（同心円リング＋ブルズアイ） ---
  // 同心要素はカメラ側（-z）へ段階的にオフセットし、同一平面での深度競合を避ける。
  // 従来は全て同一面（中心十字は盤の裏側 +0.01）で、平均深度が浮動小数点誤差で
  // 反転して模様が点滅していた。layer 6 内は深度（オフセット分だけ手前が後描き）
  // と挿入順で常に固定される。
  const discCenter: Vec3 = { ...target.center, z: targetZ };
  const ringCenter: Vec3 = { ...target.center, z: targetZ - 0.008 };
  const bullseyeCenter: Vec3 = { ...target.center, z: targetZ - 0.016 };
  surface(circlePoints(discCenter, targetR), overheat ? [70, 22, 22] : [24, 33, 52], 0.97, 6);
  for (const ratio of RING_RATIOS) {
    const isOuter = ratio === 1;
    const isInner = ratio === 0.2;
    items.push({
      pts: circlePoints(ringCenter, targetR * ratio),
      alpha: 1,
      stroke: isInner ? [251, 191, 36] : [226, 232, 240],
      strokeAlpha: isInner ? 0.9 : 0.75,
      lineWidth: isOuter ? 2.2 : 1.4,
      layer: 6,
      order: items.length,
    });
  }
  surface(
    circlePoints(bullseyeCenter, targetR * TUNING.target.bullseyeRatio),
    [245, 158, 11],
    1,
    6,
  );
  const crossLen = targetR * 0.08;
  line(
    [
      { x: target.center.x - crossLen, y: target.center.y, z: targetZ - 0.024 },
      { x: target.center.x + crossLen, y: target.center.y, z: targetZ - 0.024 },
    ],
    [148, 163, 184],
    0.7,
    1,
    6,
  );
  line(
    [
      { x: target.center.x, y: target.center.y - crossLen, z: targetZ - 0.024 },
      { x: target.center.x, y: target.center.y + crossLen, z: targetZ - 0.024 },
    ],
    [148, 163, 184],
    0.7,
    1,
    6,
  );

  // --- 描画順を固定して描画 ---
  // 以前は平均深度のみでソートしており、同心要素（的のリング群・天井照明の入れ子）
  // や大きな面上のデカール線では平均深度がほぼ等しく、カメラ移動で順序が反転して
  // 点滅していた。layer（部屋面0／デカール1／fixture・レーン・天井外枠2／天井内枠3／
  // スタンド4／横桟5／的6）を第一キーにし、入れ子・同一面要素は別 layer に分離して
  // pitch 符号に依存する深度反転が起きないようにする。深度を第二キー、挿入順を最終キーにする。
  // 部品 GLB 三角形は同じ layer 体系（2〜5）へ混ぜてソートする。
  // 的盤・同心円・弾痕の layer 6 は不変で、GLB は必ずその直前に収まる。
  const glbTriangles: ProjectedGlbTriangle[] = collectRangeModelTriangles(
    rangeAssets,
    camera,
    viewport,
  );
  type RenderEntry =
    | {
        kind: 'poly';
        item: PolyItem;
        screen: { x: number; y: number }[];
        depth: number;
        /** near 平面で切断された（元の頂点数と画面頂点数が異なる）部分射影か */
        partial: boolean;
      }
    | { kind: 'glb'; tri: ProjectedGlbTriangle; depth: number };
  const entryLayer = (entry: RenderEntry): number =>
    entry.kind === 'poly' ? entry.item.layer : entry.tri.layer;
  const entryOrder = (entry: RenderEntry): number =>
    entry.kind === 'poly' ? entry.item.order : entry.tri.order;

  /**
   * ワールドポリゴン／線分をカメラ空間で near クリップしてから投影する。
   * 頂点が1つでも手前に入っても全体を捨てず、残った部分だけを描く
   * （床ライン・壁面・的リング等の丸ごと脱落＝点滅を防ぐ）。
   * 2点要素は線分クリップ、それ以外はポリゴンクリップ（扇形分割は描画時に可能）。
   */
  const clippedScreenOf = (
    pts: readonly Vec3[],
  ): { screen: { x: number; y: number }[]; depth: number } | null => {
    if (pts.length === 2) {
      const seg = clipSegmentNearPlane(
        worldToCameraSpace(camera, pts[0]),
        worldToCameraSpace(camera, pts[1]),
        SCENE_NEAR_DEPTH,
      );
      if (!seg) {
        return null;
      }
      const screen: { x: number; y: number }[] = [];
      let depthSum = 0;
      for (const v of seg) {
        const p = projectCameraSpacePoint(camera, v, viewport);
        if (!p) {
          return null;
        }
        screen.push(p);
        depthSum += p.depth;
      }
      return { screen, depth: depthSum / screen.length };
    }
    const camPoly = pts.map((pt) => worldToCameraSpace(camera, pt));
    const clipped = clipPolygonNearPlane(camPoly, SCENE_NEAR_DEPTH);
    if (clipped.length < 3) {
      return null;
    }
    const screen: { x: number; y: number }[] = [];
    let depthSum = 0;
    for (const v of clipped) {
      const p = projectCameraSpacePoint(camera, v, viewport);
      if (!p) {
        return null;
      }
      screen.push(p);
      depthSum += p.depth;
    }
    return { screen, depth: depthSum / screen.length };
  };

  const renderList: RenderEntry[] = [];
  for (const item of items) {
    const clippedResult = clippedScreenOf(item.pts);
    if (!clippedResult) {
      continue;
    }
    // テクスチャ面は部分射影でも drawTexturedQuad がクリップ済みサブクワッドだけを描く。
    // 非テクスチャ面・線分もクリップ後の画面点だけで描き、丸ごと脱落させない。
    const partial =
      item.pts.length !== 2 && clippedResult.screen.length !== item.pts.length;
    renderList.push({
      kind: 'poly',
      item,
      screen: clippedResult.screen,
      depth: clippedResult.depth,
      partial,
    });
  }
  for (const tri of glbTriangles) {
    renderList.push({ kind: 'glb', tri, depth: tri.depth });
  }
  // 厳格レイヤー順（面0→デカール1→fixture/GLB 2〜5→的・リング・弾痕6）→
  // 量子化深度降順 → 安定インデックス昇順。同値深度でも順序が反転しない。
  const sortedRenderList = sortByLayerDepthOrder(
    renderList,
    entryLayer,
    (entry) => entry.depth,
    entryOrder,
  );

  ctx.save();
  try {
    // GLB 三角形は同一 layer ごとに深度バッファ解決して描く。
    // Painter の平均深度順では大きさの違う重なり面で順序が反転し、
    // 的スタンドの黄色板・天井照明・柱がカメラの向きで出入りしていた。
    // 深度バッファが使えない環境では従来の Painter fill へフォールバックする。
    //
    // 同一 layer 内ではプロシージャル図形（床レーン・ティック等）を先に描き、
    // GLB 群は layer ラン全体を1バッチで深度解決する。図形の挿入位置で
    // GLB を複数バッチへ分割すると後続バッチが深度によらず上書きし、
    // 手前柱（layer 2）でレーン線の深度に挟まれた三角形の勝者が
    // カメラ角度で入れ替わって灰色面が黒い面へはみ出していた（v0.8.4）。
    const drawGlbPainter = (tri: ProjectedGlbTriangle): void => {
      const [s0, s1, s2] = tri.screen;
      ctx.beginPath();
      ctx.moveTo(s0.x, s0.y);
      ctx.lineTo(s1.x, s1.y);
      ctx.lineTo(s2.x, s2.y);
      ctx.closePath();
      ctx.fillStyle = tri.fill;
      ctx.fill();
    };
    const drawPolyEntry = (
      entry: Extract<RenderEntry, { kind: 'poly' }>,
    ): void => {
      const { item, screen, depth, partial } = entry;
      ctx.beginPath();
      ctx.moveTo(screen[0].x, screen[0].y);
      for (let i = 1; i < screen.length; i += 1) {
        ctx.lineTo(screen[i].x, screen[i].y);
      }
      // 部分射影のテクスチャ面（角がカメラ後方の面）は単色多角形 fill をせず、
      // near クリップ済みサブクワッドの射影だけを描く（背景グラデーションが透けるのは
      // カメラ後方の領域のみで、面全体は脱落しない）。
      // 非テクスチャ面はクリップ後の多角形をそのまま fill する。
      const isPartialTexture = !!item.texture && partial;
      if (item.fill && !isPartialTexture) {
        ctx.closePath();
        ctx.fillStyle = shadedColor(item.fill, depth, item.alpha);
        ctx.fill();
      }
      if (item.texture && item.pts.length === 4) {
        // 単色 fill（継ぎ目の隙間埋め）の上からサブクワッド射影を重ねる。
        // 射影に失敗したサブクワッドは fill がそのまま残る。
        drawTexturedQuad(
          ctx,
          item.texture.image,
          item.pts as readonly [Vec3, Vec3, Vec3, Vec3],
          camera,
          viewport,
          { cols: item.texture.cols, rows: item.texture.rows, uvs: item.texture.uvs },
        );
      }
      if (item.stroke) {
        ctx.closePath();
        ctx.strokeStyle = shadedColor(item.stroke, depth, item.strokeAlpha);
        ctx.lineWidth = item.lineWidth;
        ctx.stroke();
      }
    };
    for (const layerRun of splitByLayerRuns(sortedRenderList, entryLayer)) {
      const glbBatch: ProjectedGlbTriangle[] = [];
      for (const entry of layerRun) {
        if (entry.kind === 'glb') {
          glbBatch.push(entry.tri);
        } else {
          drawPolyEntry(entry);
        }
      }
      if (glbBatch.length > 0) {
        if (!drawGlbTrianglesDepthBuffered(ctx, glbBatch, viewport, dpr)) {
          for (const tri of glbBatch) {
            drawGlbPainter(tri);
          }
        }
      }
    }
  } finally {
    ctx.restore();
  }

  // --- 着弾痕（的平面上に固定され、カメラと一緒に動く） ---
  ctx.save();
  try {
    for (const impact of sim.impacts) {
      const dist = Math.hypot(impact.x, impact.y);
      const inside = dist <= TUNING.target.targetRadius;
      // 背景弾痕: 射撃時に固定した面上の円を投影する。面上の円をそのまま透視投影
      // するので、遠い面では小さく、斜めの面（床・側壁）では潰れて楕円になる。
      // 的の上の弾痕は従来の画面円のまま維持する。
      if (!inside && impact.surfacePoint && impact.surfaceNormal) {
        const baseR = TUNING.particles.backgroundImpactRadiusWorld;
        const drawProjectedCircle = (radius: number): boolean => {
          const pts = circlePointsOnPlane(impact.surfacePoint as Vec3, impact.surfaceNormal as Vec3, radius, 20);
          // 円周の一部がカメラ手前に入っても弾痕全体を消さず、near クリップ後の残部を描く
          const clippedCircle = clipPolygonNearPlane(
            pts.map((pt) => worldToCameraSpace(camera, pt)),
            SCENE_NEAR_DEPTH,
          );
          if (clippedCircle.length < 3) {
            return false;
          }
          ctx.beginPath();
          for (let i = 0; i < clippedCircle.length; i += 1) {
            const projectedPt = projectCameraSpacePoint(camera, clippedCircle[i], viewport);
            if (!projectedPt) {
              return false;
            }
            if (i === 0) {
              ctx.moveTo(projectedPt.x, projectedPt.y);
            } else {
              ctx.lineTo(projectedPt.x, projectedPt.y);
            }
          }
          ctx.closePath();
          return true;
        };
        if (drawProjectedCircle(baseR * 1.8)) {
          ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        if (drawProjectedCircle(baseR)) {
          ctx.fillStyle = 'rgba(100, 116, 139, 0.85)';
          ctx.fill();
        }
        continue;
      }
      const world = logicalToWorldOnTarget(impact.x, impact.y, target);
      const projected = projectPoint(camera, world, viewport);
      if (!projected) {
        continue;
      }
      const dotR = Math.max(1.8, (focal * 0.028) / projected.depth);
      ctx.beginPath();
      ctx.arc(projected.x, projected.y, dotR * 1.8, 0, Math.PI * 2);
      ctx.strokeStyle = impact.isBullseye
        ? 'rgba(251, 191, 36, 0.8)'
        : 'rgba(226, 232, 240, 0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(projected.x, projected.y, dotR, 0, Math.PI * 2);
      ctx.fillStyle = impact.isBullseye
        ? '#fbbf24'
        : inside
          ? 'rgba(248, 250, 252, 0.92)'
          : 'rgba(100, 116, 139, 0.85)';
      ctx.fill();
    }
  } finally {
    ctx.restore();
  }

  // マズルフラッシュ（着弾点の星形）
  if (sim.muzzleFlashRatio > 0 && sim.impacts.length > 0) {
    const last = sim.impacts[sim.impacts.length - 1];
    const world = last.surfacePoint ?? logicalToWorldOnTarget(last.x, last.y, target);
    const projected = projectPoint(camera, world, viewport);
    if (projected) {
      const r = Math.max(6, (focal * 0.09) / projected.depth) * sim.muzzleFlashRatio;
      ctx.save();
      try {
        ctx.globalAlpha = sim.muzzleFlashRatio;
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        for (let i = 0; i < 8; i += 1) {
          const angle = (i * Math.PI) / 4;
          const spike = i % 2 === 0 ? r : r * 0.4;
          const px = projected.x + Math.cos(angle) * spike;
          const py = projected.y + Math.sin(angle) * spike;
          if (i === 0) {
            ctx.moveTo(px, py);
          } else {
            ctx.lineTo(px, py);
          }
        }
        ctx.closePath();
        ctx.fill();
      } finally {
        ctx.restore();
      }
    }
  }

  // HUD 可読性のための上部スクリム（明るい天井照明が背後でも文字を保つ）
  const scrim = ctx.createLinearGradient(0, 0, 0, height * 0.18);
  scrim.addColorStop(0, 'rgba(2, 6, 23, 0.62)');
  scrim.addColorStop(1, 'rgba(2, 6, 23, 0)');
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, width, height * 0.18);

  // 薬莢パーティクル（手元の排出ポート付近を画面空間で描く）
  ctx.save();
  try {
    ctx.fillStyle = '#f59e0b';
    const shellScale = clamp(Math.min(width, height) / 500, 0.5, 1.2);
    const shellOriginX = width * 0.57;
    const shellOriginY = height * 0.8 + sim.recoilKickOffsetY;
    const shellW = Math.max(2, 3 * shellScale);
    const shellH = Math.max(1.5, 1.8 * shellScale);
    for (const shell of sim.shells) {
      const x = shellOriginX + shell.x * shellScale;
      const y = shellOriginY + (shell.y - TUNING.target.targetRadius * 1.3) * shellScale;
      ctx.fillRect(x - shellW / 2, y - shellH / 2, shellW, shellH);
    }
  } finally {
    ctx.restore();
  }

  // 武器モデル描画（手前レイヤー。カメラのスウェイを仮想照準へ写して追従させる）
  const weaponBaseX = width / 2;
  const weaponBaseY = height * 0.82 + sim.recoilKickOffsetY;
  const virtualAimX = clamp(width / 2 + yawRad * width * 0.7, width * 0.12, width * 0.88);
  const virtualAimY = clamp(height / 2 - pitchRad * height * 0.7, height * 0.1, height * 0.85);
  const barrelAngleRad =
    Math.atan2(virtualAimY - weaponBaseY, virtualAimX - weaponBaseX) + Math.PI / 2;
  const renderState: WeaponRenderState = {
    aimX: virtualAimX,
    aimY: virtualAimY,
    barrelAngleRad,
    spinRatio: sim.spinRatio,
    barrelSpinRad: sim.barrelSpinRad,
    heatRatio: sim.heatRatio,
    muzzleFlashRatio: sim.muzzleFlashRatio,
    recoilKickOffsetY: sim.recoilKickOffsetY,
    width,
    height,
  };

  if (offscreen) {
    const offCtx = offscreen.getContext('2d');
    if (offCtx) {
      offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      offCtx.clearRect(0, 0, width, height);
      renderer.render(offCtx, renderState);
      ctx.save();
      try {
        ctx.drawImage(offscreen, 0, 0, width, height);
      } finally {
        ctx.restore();
      }
    } else {
      renderer.render(ctx, renderState);
    }
  } else {
    renderer.render(ctx, renderState);
  }

  if (showReticle) {
    // 照準レティクルは画面中央に固定（カメラが動いて的を捉える）
      const centreX = width / 2;
    const centreY = height / 2;
    const reticleRadius =
      Math.max(10, Math.min(width, height) * 0.045) *
      (1 + sim.spinRatio * 0.35 + sim.heatRatio * 0.5);
    ctx.save();
    try {
      ctx.strokeStyle = overheat ? '#f87171' : '#fbbf24';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.arc(centreX, centreY, reticleRadius, 0, Math.PI * 2);
      ctx.stroke();
      const tick = reticleRadius * 0.45;
      const gap = reticleRadius * 0.35;
      ctx.beginPath();
      ctx.moveTo(centreX - reticleRadius - tick, centreY);
      ctx.lineTo(centreX - gap, centreY);
      ctx.moveTo(centreX + gap, centreY);
      ctx.lineTo(centreX + reticleRadius + tick, centreY);
      ctx.moveTo(centreX, centreY - reticleRadius - tick);
      ctx.lineTo(centreX, centreY - gap);
      ctx.moveTo(centreX, centreY + gap);
      ctx.lineTo(centreX, centreY + reticleRadius + tick);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(centreX, centreY, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = '#fef3c7';
      ctx.fill();
    } finally {
      ctx.restore();
    }
  }
}

/**
 * Canvas2D 射撃場。3D 透視カメラで射撃場を描き、devicePixelRatio を
 * ResizeObserver で追従する。
 */
export default function RangeCanvas({
  simRef,
  verticalFovDeg,
  weaponRenderer,
  variant = 'game',
}: RangeCanvasProps) {
  const verticalFovRef = useRef<number | undefined>(verticalFovDeg);
  verticalFovRef.current = verticalFovDeg;
  const variantRef = useRef(variant);
  variantRef.current = variant;
  const drawRef = useRef<(() => void) | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef<CanvasSize>({ cssWidth: 0, cssHeight: 0, dpr: 1 });

  const ownRenderer = useMemo(
    () => (weaponRenderer ? null : createWeaponRenderer()),
    [weaponRenderer],
  );
  const renderer = weaponRenderer ?? ownRenderer;

  // 射撃場アセットは非ブロッキングで読み込む。未読込・失敗時は空の
  // スナップショットとなり、現行プロシージャル描画へフォールバックする。
  const rangeAssetLoaderRef = useRef<RangeAssetLoader | null>(null);
  useEffect(() => {
    const loader = createRangeAssetLoader();
    rangeAssetLoaderRef.current = loader;
    void loader.load().then(() => {
      // 背景プレビューはRAFを持たないため、テクスチャ／GLB読込完了時に1回だけ再描画する
      if (variantRef.current === 'background') {
        drawRef.current?.();
      }
    });
    return () => {
      loader.dispose();
      if (rangeAssetLoaderRef.current === loader) {
        rangeAssetLoaderRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      ownRenderer?.dispose?.();
    };
  }, [ownRenderer]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return undefined;
    }

    const resize = (): void => {
      const cssWidth = canvas.clientWidth;
      const cssHeight = canvas.clientHeight;
      const dpr = Math.min(
        typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
        2,
      );
      sizeRef.current = { cssWidth, cssHeight, dpr };
      if (cssWidth > 0 && cssHeight > 0) {
        const targetW = Math.round(cssWidth * dpr);
        const targetH = Math.round(cssHeight * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        if (!offscreenRef.current) {
          offscreenRef.current = document.createElement('canvas');
        }
        const off = offscreenRef.current;
        if (off.width !== targetW || off.height !== targetH) {
          off.width = targetW;
          off.height = targetH;
        }
      }
    };

    resize();

    const redrawIfBackground = (): void => {
      if (variantRef.current === 'background') {
        drawRef.current?.();
      }
    };
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        resize();
        redrawIfBackground();
      });
      observer.observe(canvas);
    }
    const onWindowResize = (): void => {
      resize();
      redrawIfBackground();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onWindowResize);
    }

    let rafId = 0;
    const drawFrame = (): void => {
      const sim = simRef.current;
      if (!sim || !renderer) {
        return;
      }
      const cssWidth = canvas.clientWidth || sizeRef.current.cssWidth;
      const cssHeight = canvas.clientHeight || sizeRef.current.cssHeight;
      if (
        cssWidth !== sizeRef.current.cssWidth ||
        cssHeight !== sizeRef.current.cssHeight
      ) {
        resize();
      }
      let ctx: CanvasRenderingContext2D | null = null;
      try {
        ctx = canvas.getContext('2d');
      } catch {
        ctx = null;
      }
      if (!ctx) {
        return;
      }
      const { dpr } = sizeRef.current;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawScene(
        ctx,
        offscreenRef.current,
        sim,
        renderer,
        {
          cssWidth,
          cssHeight,
          dpr,
        },
        verticalFovRef.current,
        rangeAssetLoaderRef.current?.getSnapshot() ?? null,
        variantRef.current !== 'background',
      );
    };
    drawRef.current = drawFrame;
    if (variantRef.current === 'background') {
      // 静止画プレビュー: RAFループは回さず初回のみ描く（以降はリサイズ／読込完了／FOV変更時）
      drawFrame();
    } else {
      const loop = (): void => {
        rafId = requestAnimationFrame(loop);
        drawFrame();
      };
      rafId = requestAnimationFrame(loop);
    }

    return () => {
      if (drawRef.current === drawFrame) {
        drawRef.current = null;
      }
      cancelAnimationFrame(rafId);
      observer?.disconnect();
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onWindowResize);
      }
    };
  }, [renderer, simRef, variant]);

  // 背景プレビューのFOV変更時は静止画を描き直す（ゲーム中はRAFが毎フレーム参照する）
  useEffect(() => {
    if (variant === 'background') {
      drawRef.current?.();
    }
  }, [verticalFovDeg, variant]);

  return (
    <canvas
      ref={canvasRef}
      className="absolute inset-0 h-full w-full touch-none select-none"
      role="img"
      aria-label="射撃場"
    />
  );
}
