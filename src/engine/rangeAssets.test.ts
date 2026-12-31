import { describe, expect, it, vi } from 'vitest';
import {
  createRangeAssetLoader,
  RANGE_MODEL_PLACEMENTS,
  RANGE_MODEL_URLS,
  RANGE_TEXTURE_URLS,
} from './rangeAssets.ts';
import type { RangeTextureImage } from './rangeAssets.ts';
import {
  clearGlbRasterBuffer,
  collectRangeModelTriangles,
  createGlbRasterBuffer,
  GLB_NEAR_CLIP_DEPTH,
  isFacingCamera,
  projectRangeModel,
  rasterizeGlbTriangles,
  shadeGlbTriangleColor,
  transformGlbTriangleToWorld,
} from './rangeModelRenderer.ts';
import {
  affineTriangleTransform,
  depthFogAlpha,
  divideQuad,
  drawTexturedQuad,
  drawTexturedTriangle,
  sanitizeSubdivisions,
  screenTriangleArea2,
} from './rangeTextureProjector.ts';
import { createCamera3D, projectPoint } from './camera3d.ts';
import { sortByLayerDepthOrder, splitByLayerRuns } from './nearClip.ts';
import type { Vec3 } from './camera3d.ts';
import type { GlbTriangle, ParsedGlbModel } from './glbLoader.ts';

const VIEWPORT = { width: 800, height: 600 };

function fakeImage(width = 512, height = 512): RangeTextureImage {
  return { width, height, src: 'blob:fake' } as unknown as RangeTextureImage;
}

function fakeCtx() {
  const matrix = { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 };
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    getTransform: vi.fn(() => matrix),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    clip: vi.fn(),
    setTransform: vi.fn(),
    transform: vi.fn(),
    drawImage: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
  };
  return ctx as unknown as CanvasRenderingContext2D & typeof ctx;
}

function tri(
  a: Vec3,
  b: Vec3,
  c: Vec3,
  color: [number, number, number] = [120, 130, 140],
  normalOverride?: Vec3,
): GlbTriangle {
  // 格納法線は巻き方向から導く（実 GLB と同じ整合）。食い違いケースは
  // normalOverride で明示する。
  const ux = b.x - a.x;
  const uy = b.y - a.y;
  const uz = b.z - a.z;
  const vx = c.x - a.x;
  const vy = c.y - a.y;
  const vz = c.z - a.z;
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;
  if (normalOverride) {
    nx = normalOverride.x;
    ny = normalOverride.y;
    nz = normalOverride.z;
  }
  return {
    ax: a.x, ay: a.y, az: a.z,
    bx: b.x, by: b.y, bz: b.z,
    cx: c.x, cy: c.y, cz: c.z,
    nx, ny, nz,
    r: color[0], g: color[1], b: color[2],
    centerY: (a.y + b.y + c.y) / 3,
  };
}

/** カメラへ正面を向く四角形（2三角形）をローカル座標で作る */
function frontQuad(
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z: number,
  color: [number, number, number],
): GlbTriangle[] {
  return [
    tri({ x: x0, y: y0, z }, { x: x0, y: y1, z }, { x: x1, y: y0, z }, color),
    tri({ x: x0, y: y1, z }, { x: x1, y: y1, z }, { x: x1, y: y0, z }, color),
  ];
}

function modelOf(...tris: GlbTriangle[]): ParsedGlbModel {
  return {
    nodes: [{ name: 'part', triangles: tris }],
    totalTriangles: tris.length,
  };
}

/** カメラ（原点 -z 側）へ正面を向く XY 面三角形（法線 -Z） */
function frontFacingTri(z = 0): GlbTriangle {
  return tri(
    { x: -0.5, y: -0.5, z },
    { x: -0.5, y: 0.5, z },
    { x: 0.5, y: -0.5, z },
  );
}

describe('rangeAssets ローダー', () => {
  it('モックで正常読込でき、URL とスナップショットが揃う', async () => {
    const textureUrlsSeen: string[] = [];
    const modelUrlsSeen: string[] = [];
    const loader = createRangeAssetLoader({
      loadTexture: vi.fn(async (url: string) => {
        textureUrlsSeen.push(url);
        return fakeImage();
      }),
      loadGlb: vi.fn(async (url: string) => {
        modelUrlsSeen.push(url);
        return modelOf(frontFacingTri());
      }),
    });

    const snapshot = await loader.load();

    expect(Object.keys(snapshot.textures).sort()).toEqual(
      Object.keys(RANGE_TEXTURE_URLS).sort(),
    );
    expect(Object.keys(snapshot.models).sort()).toEqual(
      Object.keys(RANGE_MODEL_URLS).sort(),
    );
    expect(textureUrlsSeen.sort()).toEqual(Object.values(RANGE_TEXTURE_URLS).sort());
    expect(modelUrlsSeen.sort()).toEqual(Object.values(RANGE_MODEL_URLS).sort());
    // 二重 load は同一 Promise を返し、再読込しない
    expect(loader.load()).toBe(loader.load());
    loader.dispose();
  });

  it('読込失敗・null・reject でも例外を投げず空スナップショットへフォールバックする', async () => {
    const loader = createRangeAssetLoader({
      loadTexture: vi.fn(async (url: string) =>
        url.includes('floor') ? null : Promise.reject(new Error('404')),
      ),
      loadGlb: vi.fn(async () => {
        throw new Error('network down');
      }),
    });

    const snapshot = await loader.load();

    expect(snapshot.textures).toEqual({});
    expect(snapshot.models).toEqual({});
    loader.dispose();
  });

  it('dispose で未完了の読み込み結果を破棄し、キャンセル後に反映しない', async () => {
    const textureResolvers: ((v: RangeTextureImage | null) => void)[] = [];
    const glbResolvers: ((v: ParsedGlbModel) => void)[] = [];
    const loader = createRangeAssetLoader({
      loadTexture: vi.fn(
        () =>
          new Promise<RangeTextureImage | null>((resolve) => {
            textureResolvers.push(resolve);
          }),
      ),
      loadGlb: vi.fn(
        () =>
          new Promise<ParsedGlbModel>((resolve) => {
            glbResolvers.push(resolve);
          }),
      ),
    });

    const loaded = loader.load();
    loader.dispose();
    expect(loader.disposed).toBe(true);

    for (const resolve of textureResolvers) resolve(fakeImage());
    for (const resolve of glbResolvers) resolve(modelOf(frontFacingTri()));
    const snapshot = await loaded;

    expect(snapshot.textures).toEqual({});
    expect(snapshot.models).toEqual({});
  });

  it('読込済み画像は dispose で解放（src クリア）されスナップショットが空になる', async () => {
    const image = fakeImage() as unknown as HTMLImageElement;
    const loader = createRangeAssetLoader({
      loadTexture: vi.fn(async () => image),
      loadGlb: vi.fn(async () => modelOf(frontFacingTri())),
    });
    await loader.load();
    expect(loader.getSnapshot().textures.floor).toBe(image);

    loader.dispose();
    loader.dispose(); // 二重 dispose も安全

    expect(loader.getSnapshot().textures).toEqual({});
    expect(loader.getSnapshot().models).toEqual({});
    expect(image.src).toBe('');
  });

  it('既定ローダー（実アセット未配置/jsdom）でも dispose まで例外なしで空を保つ', () => {
    const loader = createRangeAssetLoader();
    expect(() => loader.load()).not.toThrow();
    expect(loader.getSnapshot().textures).toEqual({});
    expect(loader.getSnapshot().models).toEqual({});
    expect(() => loader.dispose()).not.toThrow();
    expect(loader.disposed).toBe(true);
  });
});

describe('部品 GLB の配置契約', () => {
  it('配置位置と layer が契約通り（的盤 layer 6 の手前に収まる）', () => {
    const stand = RANGE_MODEL_PLACEMENTS.filter((p) => p.modelKey === 'targetStand');
    expect(stand).toHaveLength(1);
    expect(stand[0].position).toEqual({ x: 0, y: 0, z: 4.0 });
    expect(stand[0].layer).toBeGreaterThanOrEqual(4);
    expect(stand[0].layer).toBeLessThan(6);

    const lights = RANGE_MODEL_PLACEMENTS.filter((p) => p.modelKey === 'ceilingLight');
    expect(lights.map((p) => p.position.z)).toEqual([2.7, 4.7, 6.5]);
    expect(lights.every((p) => p.position.x === 0 && p.position.y === 3.38)).toBe(true);
    expect(lights.every((p) => p.layer >= 2 && p.layer <= 3)).toBe(true);

    const panels = RANGE_MODEL_PLACEMENTS.filter((p) => p.modelKey === 'ballisticPanel');
    expect(panels).toHaveLength(6);
    // 壁面（x=±3.5）と面一: パネル半幅 0.14 + 配置 3.36 = 3.5（壁への食い込み防止）
    expect(panels.map((p) => p.position.x).sort()).toEqual([-3.36, -3.36, -3.36, 3.36, 3.36, 3.36]);
    expect(panels.map((p) => p.position.z).sort((a, b) => a - b)).toEqual([2, 2, 4, 4, 6, 6]);
    expect(panels.every((p) => p.position.y === 0)).toBe(true);
    expect(panels.every((p) => p.layer >= 2 && p.layer <= 3)).toBe(true);

    // 全配置が layer 6（的盤）より手前＝最前面を壊さない
    expect(RANGE_MODEL_PLACEMENTS.every((p) => p.layer < 6)).toBe(true);
  });

  it('ワールド配置変換は平行移動のみで法線・色を保つ', () => {
    const world = transformGlbTriangleToWorld(frontFacingTri(0.25), { x: 1, y: 2, z: 3 });
    expect(world.a).toEqual({ x: 0.5, y: 1.5, z: 3.25 });
    expect(world.normal).toEqual({ x: 0, y: 0, z: -1 });
    expect([world.r, world.g, world.bChannel]).toEqual([120, 130, 140]);
  });
});

describe('部品 GLB 射影（カリング・near クリップ・ソート・ライティング）', () => {
  const camera = createCamera3D({ yawRad: 0, pitchRad: 0 });

  it('正面三角形を配置位置へ射影し layer を付ける', () => {
    const placement = RANGE_MODEL_PLACEMENTS.find((p) => p.modelKey === 'ceilingLight')!;
    const horizontal = tri(
      { x: -0.5, y: 0, z: -0.5 },
      { x: 0.5, y: 0, z: -0.5 },
      { x: -0.5, y: 0, z: 0.5 },
    );
    const projected = projectRangeModel(modelOf(horizontal), placement, camera, VIEWPORT);
    expect(projected).toHaveLength(1);
    expect(projected[0].layer).toBe(placement.layer);
    expect(projected[0].depth).toBeGreaterThan(GLB_NEAR_CLIP_DEPTH);
    expect(projected[0].screen.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });

  it('背面三角形をカリングする（巻き順反転）', () => {
    const placement = { modelKey: 'targetStand' as const, position: { x: 0, y: 0, z: 4 }, layer: 4 };
    const facing = frontFacingTri();
    const reversed = tri(
      { x: -0.5, y: -0.5, z: 0 },
      { x: 0.5, y: -0.5, z: 0 },
      { x: -0.5, y: 0.5, z: 0 },
    );
    expect(projectRangeModel(modelOf(facing), placement, camera, VIEWPORT)).toHaveLength(1);
    expect(projectRangeModel(modelOf(reversed), placement, camera, VIEWPORT)).toHaveLength(0);

    const world = transformGlbTriangleToWorld(facing, placement.position);
    expect(isFacingCamera(world, camera.position)).toBe(true);
    const worldBack = transformGlbTriangleToWorld(reversed, placement.position);
    expect(isFacingCamera(worldBack, camera.position)).toBe(false);
  });

  it('near クリップ: 全頂点が手前なら消え、1頂点だけ手前なら残部をポリゴンクリップで描く', () => {
    expect(GLB_NEAR_CLIP_DEPTH).toBe(0.15);
    const nearPlacement = { modelKey: 'targetStand' as const, position: { x: 0, y: 1.6, z: 0.1 }, layer: 4 };
    // 全頂点が深度 0.1（< 0.15）→ クリップ後ポリゴンが空になり消える
    expect(projectRangeModel(modelOf(frontFacingTri()), nearPlacement, camera, VIEWPORT)).toHaveLength(0);
    // 1頂点だけ手前（深度 0.1）、他は奥 → 三角形を丸ごと捨てず四辺形の残部（扇形2枚）を描く
    const oneNear = tri(
      { x: -0.5, y: -0.5, z: -3.9 },
      { x: -0.5, y: 0.5, z: 0 },
      { x: 0.5, y: -0.5, z: 0 },
    );
    const mixedPlacement = { modelKey: 'targetStand' as const, position: { x: 0, y: 0, z: 4 }, layer: 4 };
    const clipped = projectRangeModel(modelOf(oneNear), mixedPlacement, camera, VIEWPORT);
    expect(clipped.length).toBeGreaterThanOrEqual(1);
    expect(clipped.every((t) => t.depth >= GLB_NEAR_CLIP_DEPTH)).toBe(true);
    expect(clipped.every((t) => t.screen.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)))).toBe(true);
  });

  it('奥から手前へソートされ、挿入順で安定する', () => {
    const placement = { modelKey: 'targetStand' as const, position: { x: 0, y: 0, z: 4 }, layer: 4 };
    const near = frontFacingTri(0);
    const far = frontFacingTri(2);
    const projected = projectRangeModel(modelOf(near, far), placement, camera, VIEWPORT);
    expect(projected).toHaveLength(2);
    expect(projected[0].depth).toBeGreaterThan(projected[1].depth);
  });

  it('同値バケット深度の三角形は挿入順で固定され、僅かなカメラ移動で反転しない', () => {
    const placement = { modelKey: 'targetStand' as const, position: { x: 0, y: 0, z: 4 }, layer: 4 };
    // depth 差 0.001（量子化バケット幅未満）: 生深度だけでは後者が奥だが、
    // バケット内は挿入順（order）が優先され、前者が先に描かれる＝反転しない
    const first = tri(
      { x: -0.5, y: -0.5, z: 0 },
      { x: -0.5, y: 0.5, z: 0 },
      { x: 0.5, y: -0.5, z: 0 },
      [200, 30, 30],
    );
    const second = tri(
      { x: -0.5, y: -0.5, z: 0.001 },
      { x: -0.5, y: 0.5, z: 0.001 },
      { x: 0.5, y: -0.5, z: 0.001 },
      [30, 30, 200],
    );
    const projected = projectRangeModel(modelOf(first, second), placement, camera, VIEWPORT);
    expect(projected).toHaveLength(2);
    expect(projected[0].order).toBeLessThan(projected[1].order);
    expect(projected[0].fill).toContain('rgb(');
    // 赤基調（先に挿入した方）が先に描かれることを色で確認する
    const channels = (css: string): number[] => css.match(/\d+/g)!.map(Number);
    expect(channels(projected[0].fill)[0]).toBeGreaterThan(channels(projected[0].fill)[2]);
    expect(channels(projected[1].fill)[2]).toBeGreaterThan(channels(projected[1].fill)[0]);
  });

  it('キーライト方向の法線が逆向き法線より明るい', () => {
    const toward = { x: -0.45, y: 0.75, z: -0.5 };
    const away = { x: 0.45, y: -0.75, z: 0.5 };
    const parse = (css: string): number[] =>
      css.match(/\d+/g)!.map((n) => Number(n));
    const bright = parse(shadeGlbTriangleColor([100, 100, 100], toward, 0));
    const dark = parse(shadeGlbTriangleColor([100, 100, 100], away, 0));
    expect(bright[0]).toBeGreaterThan(dark[0]);
    // 距離フォグで遠いほど暗い（13,18,27 へ寄る）
    const fogged = parse(shadeGlbTriangleColor([200, 200, 200], toward, 20));
    const nearCol = parse(shadeGlbTriangleColor([200, 200, 200], toward, 0));
    expect(fogged[0]).toBeLessThan(nearCol[0]);
  });

  it('collectRangeModelTriangles は未ロード部品をスキップし配置数ぶん集める', () => {
    expect(collectRangeModelTriangles(null, camera, VIEWPORT)).toEqual([]);
    expect(collectRangeModelTriangles({ textures: {}, models: {} }, camera, VIEWPORT)).toEqual([]);

    const horizontal = tri(
      { x: -0.5, y: 0, z: -0.5 },
      { x: 0.5, y: 0, z: -0.5 },
      { x: -0.5, y: 0, z: 0.5 },
    );
    const snapshot = {
      textures: {},
      models: { ceilingLight: modelOf(horizontal) },
    };
    const all = collectRangeModelTriangles(snapshot, camera, VIEWPORT);
    // 天井照明配置 3 箇所ぶん（全て layer 3、的盤 layer 6 の手前）
    expect(all).toHaveLength(3);
    expect(all.every((t) => t.layer === 3 && t.layer < 6)).toBe(true);
    expect(all.every((t) => t.modelKey === 'ceilingLight')).toBe(true);
  });

  it('巻き方向と食い違う格納法線がある面は格納法線でカリングする（生成GLBの逆巻き面対策）', () => {
    const placement = { modelKey: 'targetStand' as const, position: { x: 0, y: 0, z: 4 }, layer: 4 };
    // 巻き順は背面（幾何法線 +Z）だが格納法線はカメラ側（-Z）を向く面
    const invertedWinding = tri(
      { x: -0.5, y: -0.5, z: 0 },
      { x: 0.5, y: -0.5, z: 0 },
      { x: -0.5, y: 0.5, z: 0 },
      [120, 130, 140],
      { x: 0, y: 0, z: -1 },
    );
    expect(projectRangeModel(modelOf(invertedWinding), placement, camera, VIEWPORT)).toHaveLength(1);
    const world = transformGlbTriangleToWorld(invertedWinding, placement.position);
    expect(isFacingCamera(world, camera.position)).toBe(true);
  });
});

describe('部品 GLB 深度バッファ描画（Painter 平均深度の反転対策）', () => {
  const placement = { modelKey: 'targetStand' as const, position: { x: 0, y: 0, z: 4 }, layer: 4 };
  const steel: [number, number, number] = [43, 48, 56];
  const amber: [number, number, number] = [214, 153, 31];
  // 的スタンド横桟の長い前面（steel, z=0.06）と、その手前5mmの黄色ハザード板
  // （amber, z=0.055、右上角）の再現モデル。平均深度ソートでは yaw で順序が反転した。
  function standCornerModel(amberZ: number): ParsedGlbModel {
    return modelOf(
      ...frontQuad(-0.78, 0.78, 2.5, 2.58, 0.06, steel),
      ...frontQuad(0.66, 0.78, 2.505, 2.575, amberZ, amber),
    );
  }
  function pixelAt(buffer: ReturnType<typeof createGlbRasterBuffer>, x: number, y: number): [number, number, number, number] {
    const p = (y * buffer.width + x) * 4;
    return [buffer.data[p], buffer.data[p + 1], buffer.data[p + 2], buffer.data[p + 3]];
  }

  it('手前の黄色板が細かい yaw 掃引でもずっと勝つ（v0.8.2以前は yaw≧2°で消えた）', () => {
    const model = standCornerModel(0.055);
    for (let yawDeg = -20; yawDeg <= 20; yawDeg += 1) {
      const cam = createCamera3D({ yawRad: (yawDeg * Math.PI) / 180, pitchRad: 0 });
      const tris = projectRangeModel(model, placement, cam, VIEWPORT);
      const buffer = createGlbRasterBuffer(VIEWPORT.width, VIEWPORT.height);
      rasterizeGlbTriangles(buffer, tris);
      const centre = projectPoint(cam, { x: 0.72, y: 2.54, z: 4.055 }, VIEWPORT)!;
      const [r, g] = pixelAt(buffer, Math.round(centre.x), Math.round(centre.y));
      expect(r, `yaw=${yawDeg}`).toBeGreaterThan(100);
      expect(g, `yaw=${yawDeg}`).toBeGreaterThan(60);
      expect(r - g, `yaw=${yawDeg}`).toBeGreaterThan(20);
    }
  });

  it('黄色板が奥にある場合は鋼板面が勝つ（描画順ではなく深度で決まる）', () => {
    const model = standCornerModel(0.065);
    for (const yawDeg of [-15, -5, 0, 5, 15]) {
      const cam = createCamera3D({ yawRad: (yawDeg * Math.PI) / 180, pitchRad: 0 });
      const tris = projectRangeModel(model, placement, cam, VIEWPORT);
      const buffer = createGlbRasterBuffer(VIEWPORT.width, VIEWPORT.height);
      rasterizeGlbTriangles(buffer, tris);
      const centre = projectPoint(cam, { x: 0.72, y: 2.54, z: 4.06 }, VIEWPORT)!;
      const [r, , b] = pixelAt(buffer, Math.round(centre.x), Math.round(centre.y));
      expect(r, `yaw=${yawDeg}`).toBeLessThan(80);
      expect(Math.abs(r - b), `yaw=${yawDeg}`).toBeLessThan(25);
    }
  });

  it('細かい pitch 掃引でも柱状の重なり面の勝者が入れ替わらない', () => {
    // 手前の黒い小面（rib 相当）と奥の灰色の大きい面（core 相当）の重なり再現
    const dark: [number, number, number] = [31, 33, 38];
    const grey: [number, number, number] = [69, 79, 92];
    const pillarPlacement = { modelKey: 'ballisticPanel' as const, position: { x: 3.36, y: 0, z: 2 }, layer: 2 };
    const pillarModel = modelOf(
      tri({ x: 0.02, y: 0.08, z: 0.02 }, { x: 0.02, y: 3.32, z: 0.02 }, { x: 0.02, y: 0.08, z: -0.2 }, grey, { x: -1, y: 0, z: 0 }),
      tri({ x: 0.0, y: 1.0, z: -0.05 }, { x: 0.0, y: 1.2, z: -0.05 }, { x: 0.0, y: 1.0, z: 0.05 }, dark, { x: -1, y: 0, z: 0 }),
    );
    for (let pitchDeg = -12; pitchDeg <= 12; pitchDeg += 2) {
      const cam = createCamera3D({ yawRad: 0, pitchRad: (pitchDeg * Math.PI) / 180 });
      const tris = projectRangeModel(pillarModel, pillarPlacement, cam, VIEWPORT);
      const buffer = createGlbRasterBuffer(VIEWPORT.width, VIEWPORT.height);
      rasterizeGlbTriangles(buffer, tris);
      const centre = projectPoint(cam, { x: 3.36, y: 1.08, z: 2 }, VIEWPORT)!;
      const [r, g, b] = pixelAt(buffer, Math.round(centre.x), Math.round(centre.y));
      // 手前の黒い面（rib）が勝ち続ける: 暗く、灰色(core 69,79,92相当)より十分暗い
      expect(r + g + b, `pitch=${pitchDeg}`).toBeLessThan(160);
    }
  });

  it('同一 layer の図形に GLB 群を挟まれても手前柱の黒い面が勝つ（v0.8.4）', () => {
    // 手前柱（layer 2）では床レーン／ティック（同 layer 2 のポリゴン）の
    // 平均深度が柱の三角形群の平均深度範囲に食い込み、旧実装では GLB を
    // 図形の挿入位置で複数バッチに分けて深度バッファへ流していた。
    // 後続バッチは深度によらず上書きするため、平均深度が小さい（＝後描きに
    // なる）奥の灰色面が手前の黒い面にはみ出す点滅が起きていた。
    // ここでは「平均深度が両三角形の間にある同 layer 図形」を挟んだ
    // 描画リストで、旧来の分割描画（再現）と layer ラン一括描画（現行）を比べる。
    const dark: [number, number, number] = [31, 33, 38];
    const grey: [number, number, number] = [69, 79, 92];
    const pillarPlacement = { modelKey: 'ballisticPanel' as const, position: { x: 3.36, y: 0, z: 2 }, layer: 2 };
    const wideViewport = { width: 1280, height: 720 };
    // 奥の灰色の大きな前面（z=-0.20）と、手前に傾いた黒い小面（重なり部では
    // z=-0.217 で灰色より手前だが、重心深度は灰色より奥になるよう傾ける）
    const pillarModel = modelOf(
      ...frontQuad(-0.12, 0.12, 0.08, 3.32, -0.2, grey),
      tri(
        { x: -0.03, y: 1.0, z: -0.28 },
        { x: -0.03, y: 1.2, z: -0.28 },
        { x: 0.03, y: 1.0, z: 0.1 },
        dark,
        { x: 0, y: 0, z: -1 },
      ),
    );
    const sample: Vec3 = { x: 3.36 - 0.02, y: 1.1, z: 2 - 0.217 };
    let onScreenFrames = 0;
    let oldBleedFrames = 0;
    for (let yawDeg = 16; yawDeg <= 24; yawDeg += 0.25) {
      for (const pitchDeg of [-10, 0, 10]) {
        const cam = createCamera3D({
          yawRad: (yawDeg * Math.PI) / 180,
          pitchRad: (pitchDeg * Math.PI) / 180,
        });
        const centre = projectPoint(cam, sample, wideViewport);
        if (!centre || centre.x < 0 || centre.x >= wideViewport.width || centre.y < 0 || centre.y >= wideViewport.height) {
          continue;
        }
        const tris = projectRangeModel(pillarModel, pillarPlacement, cam, wideViewport);
        // 両三角形の重心深度の間にある平均深度を持つ同 layer 図形（ティック相当）
        const greyDepth = projectPoint(cam, { x: 3.36, y: 1.7, z: 1.8 }, wideViewport)!.depth;
        const darkDepth = projectPoint(cam, { x: 3.36, y: 1.1, z: 2 - 0.153 }, wideViewport)!.depth;
        const dummyDepth = (greyDepth + darkDepth) / 2;
        type Entry =
          | { kind: 'glb'; tri: (typeof tris)[number]; depth: number; order: number }
          | { kind: 'poly'; depth: number; order: number };
        const entries: Entry[] = [
          ...tris.map((tri) => ({ kind: 'glb' as const, tri, depth: tri.depth, order: tri.order })),
          { kind: 'poly', depth: dummyDepth, order: 0 },
        ];
        const sorted = sortByLayerDepthOrder(entries, () => 2, (e) => e.depth, (e) => e.order);
        const pxX = Math.round(centre.x);
        const pxY = Math.round(centre.y);
        const sumAt = (data: Uint8ClampedArray): number => {
          const p = (pxY * wideViewport.width + pxX) * 4;
          return data[p] + data[p + 1] + data[p + 2];
        };
        // 現行方式: layer ラン単位で GLB 群を1バッチ深度解決（RangeCanvas と同じ分割）
        const groupedBuffer = createGlbRasterBuffer(wideViewport.width, wideViewport.height);
        for (const run of splitByLayerRuns(sorted, () => 2)) {
          rasterizeGlbTriangles(groupedBuffer, run.filter((e) => e.kind === 'glb').map((e) => e.tri));
        }
        expect(sumAt(groupedBuffer.data), `yaw=${yawDeg} pitch=${pitchDeg}`).toBeLessThan(160);
        // 旧方式の再現: 図形の位置で分割し各セグメントを順に上書きする
        const legacyOut = new Uint8ClampedArray(wideViewport.width * wideViewport.height * 4);
        const segBuffer = createGlbRasterBuffer(wideViewport.width, wideViewport.height);
        let segment: (typeof tris)[number][] = [];
        const flushSegment = (): void => {
          if (segment.length === 0) return;
          clearGlbRasterBuffer(segBuffer);
          rasterizeGlbTriangles(segBuffer, segment);
          for (let i = 0; i < segBuffer.writtenCount; i += 1) {
            const idx = segBuffer.written[i] * 4;
            legacyOut[idx] = segBuffer.data[idx];
            legacyOut[idx + 1] = segBuffer.data[idx + 1];
            legacyOut[idx + 2] = segBuffer.data[idx + 2];
            legacyOut[idx + 3] = 255;
          }
          segment = [];
        };
        for (const entry of sorted) {
          if (entry.kind === 'glb') segment.push(entry.tri);
          else flushSegment();
        }
        flushSegment();
        onScreenFrames += 1;
        if (sumAt(legacyOut) >= 160) oldBleedFrames += 1;
      }
    }
    // 検証範囲が実際に画面内へ入り、旧方式では滲みが再現する条件であること
    expect(onScreenFrames).toBeGreaterThan(0);
    expect(oldBleedFrames).toBeGreaterThan(0);
  });
});

describe('サブクワッド分割テクスチャ射影', () => {
  const square: readonly [Vec3, Vec3, Vec3, Vec3] = [
    { x: 0, y: 0, z: 0 },
    { x: 2, y: 0, z: 0 },
    { x: 2, y: 2, z: 0 },
    { x: 0, y: 2, z: 0 },
  ];

  it('分割数が cols×rows になり境界 UV が連続する', () => {
    const subs = divideQuad(square, 2, 2);
    expect(subs).toHaveLength(4);
    expect(subs[0].corners[0]).toEqual({ x: 0, y: 0, z: 0 });
    expect(subs[0].corners[2]).toEqual({ x: 1, y: 1, z: 0 });
    expect(subs[0]).toMatchObject({ u0: 0, v0: 0, u1: 0.5, v1: 0.5 });
    expect(subs[3]).toMatchObject({ u0: 0.5, v0: 0.5, u1: 1, v1: 1 });
    expect(subs[3].corners[2]).toEqual({ x: 2, y: 2, z: 0 });
    // 隣接サブクワッドの境界が共有される（継ぎ目なし）
    expect(subs[0].corners[1]).toEqual(subs[1].corners[0]);
    expect(subs[0].corners[3]).toEqual(subs[2].corners[0]);
  });

  it('反転 UV（壁の v 反転）を補間する', () => {
    const subs = divideQuad(square, 1, 2, [
      { u: 0, v: 1 },
      { u: 1, v: 1 },
      { u: 1, v: 0 },
      { u: 0, v: 0 },
    ]);
    expect(subs[0]).toMatchObject({ v0: 1, v1: 0.5 });
    expect(subs[1]).toMatchObject({ v0: 0.5, v1: 0 });
  });

  it('分割数のサニタイズ（0→1、NaN→既定、過大→上限）', () => {
    expect(sanitizeSubdivisions(0)).toBe(1);
    expect(sanitizeSubdivisions(Number.NaN)).toBe(4);
    expect(sanitizeSubdivisions(100)).toBe(32);
    expect(divideQuad(square, 0, 0)).toHaveLength(1);
  });

  it('アフィン行列を求め、退化・非有限三角形を弾く', () => {
    const identity = affineTriangleTransform(
      [{ u: 0, v: 0 }, { u: 10, v: 0 }, { u: 0, v: 10 }],
      { ax: 5, ay: 7, bx: 15, by: 7, cx: 5, cy: 17 },
    );
    expect(identity).toMatchObject({ a: 1, b: 0, c: 0, d: 1, e: 5, f: 7 });

    // 共線の src は行列式 0 → null
    expect(
      affineTriangleTransform(
        [{ u: 0, v: 0 }, { u: 5, v: 0 }, { u: 10, v: 0 }],
        { ax: 0, ay: 0, bx: 5, by: 0, cx: 10, cy: 0 },
      ),
    ).toBeNull();
    // 非有限な dst → null
    expect(
      affineTriangleTransform(
        [{ u: 0, v: 0 }, { u: 10, v: 0 }, { u: 0, v: 10 }],
        { ax: Number.NaN, ay: 0, bx: 5, by: 0, cx: 0, cy: 5 },
      ),
    ).toBeNull();
    // 退化した画面三角形の面積ガード
    expect(screenTriangleArea2({ ax: 0, ay: 0, bx: 1, by: 1, cx: 2, cy: 2 })).toBe(0);
  });

  it('drawTexturedTriangle はクリップ＋DPR 基底変換で描き、退化時は描かない', () => {
    const image = fakeImage();
    const okCtx = fakeCtx();
    const drawn = drawTexturedTriangle(
      okCtx,
      image,
      [{ u: 0, v: 0 }, { u: 1, v: 0 }, { u: 0, v: 1 }],
      { ax: 0, ay: 0, bx: 100, by: 0, cx: 0, cy: 100 },
      0.2,
    );
    expect(drawn).toBe(true);
    expect(okCtx.drawImage).toHaveBeenCalledTimes(1);
    expect(okCtx.clip).toHaveBeenCalled();
    // 呼び出し側の基底変換（DPR=2 のモック）を復元してから transform する
    expect(okCtx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
    expect(okCtx.transform).toHaveBeenCalledTimes(1);
    expect(okCtx.fill).toHaveBeenCalledTimes(1); // フォグ重ね

    const degenerateCtx = fakeCtx();
    expect(
      drawTexturedTriangle(
        degenerateCtx,
        image,
        [{ u: 0, v: 0 }, { u: 1, v: 0 }, { u: 0, v: 1 }],
        { ax: 10, ay: 10, bx: 10, by: 10, cx: 10, cy: 10 },
      ),
    ).toBe(false);
    expect(degenerateCtx.drawImage).not.toHaveBeenCalled();

    // 無効サイズの画像もガード
    const badCtx = fakeCtx();
    expect(
      drawTexturedTriangle(
        badCtx,
        fakeImage(0, 512),
        [{ u: 0, v: 0 }, { u: 1, v: 0 }, { u: 0, v: 1 }],
        { ax: 0, ay: 0, bx: 10, by: 0, cx: 0, cy: 10 },
      ),
    ).toBe(false);
  });

  it('drawTexturedQuad は全サブクワッド×2三角形を描き、カメラ後方では 0 になる', () => {
    const camera = createCamera3D({ yawRad: 0, pitchRad: 0 });
    const floor: readonly [Vec3, Vec3, Vec3, Vec3] = [
      { x: -3.5, y: 0, z: 0.2 },
      { x: 3.5, y: 0, z: 0.2 },
      { x: 3.5, y: 0, z: 7.5 },
      { x: -3.5, y: 0, z: 7.5 },
    ];
    const ctx = fakeCtx();
    const drawn = drawTexturedQuad(ctx, fakeImage(), floor, camera, VIEWPORT, { cols: 6, rows: 4 });
    expect(drawn).toBe(6 * 4 * 2);
    expect(ctx.drawImage).toHaveBeenCalledTimes(6 * 4 * 2);

    const behind: readonly [Vec3, Vec3, Vec3, Vec3] = [
      { x: -1, y: 0, z: -2 },
      { x: 1, y: 0, z: -2 },
      { x: 1, y: 1, z: -2 },
      { x: -1, y: 1, z: -2 },
    ];
    const behindCtx = fakeCtx();
    expect(drawTexturedQuad(behindCtx, fakeImage(), behind, camera, VIEWPORT)).toBe(0);
    expect(behindCtx.drawImage).not.toHaveBeenCalled();
  });

  it('drawTexturedQuad は面の一部がカメラ後方でも near クリップで残部を部分描画する', () => {
    // 強く見上げたとき下前角が後方に回る壁を模す（手前下角のみ後方）
    const pitchUpCamera = createCamera3D({ yawRad: 0, pitchRad: 0.5 });
    const wall: readonly [Vec3, Vec3, Vec3, Vec3] = [
      { x: -3.5, y: 0, z: 0.2 },
      { x: -3.5, y: 0, z: 7.5 },
      { x: -3.5, y: 3.4, z: 7.5 },
      { x: -3.5, y: 3.4, z: 0.2 },
    ];
    const ctx = fakeCtx();
    const drawn = drawTexturedQuad(ctx, fakeImage(), wall, pitchUpCamera, VIEWPORT, { cols: 6, rows: 4 });
    // クリップにより部分的に手前へ出るサブクワッドも残部（扇形分割）を描くため、
    // 従来の「完全に見えるサブクワッド×2」より多く描かれ得る
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeGreaterThan(6 * 4);
    expect(ctx.drawImage).toHaveBeenCalledTimes(drawn);
  });

  it('深度フォグは手前で 0、奥で上限 0.4', () => {
    expect(depthFogAlpha(0)).toBe(0);
    expect(depthFogAlpha(3)).toBe(0);
    expect(depthFogAlpha(14)).toBeCloseTo(0.4);
    expect(depthFogAlpha(100)).toBe(0.4);
    expect(depthFogAlpha(Number.NaN)).toBe(0);
  });
});
