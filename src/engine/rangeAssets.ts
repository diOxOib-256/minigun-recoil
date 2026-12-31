import { loadGlbModel } from './glbLoader.ts';
import type { ParsedGlbModel } from './glbLoader.ts';
import type { Vec3 } from './camera3d.ts';

/**
 * 射撃場アセット（面テクスチャ＋部品 GLB）の非ブロッキングローダー。
 *
 * Track A が `public/textures/range/` と `public/models/range/` に配置する
 * 生成物を読む。アセット未配置・読込中・読込失敗・jsdom 環境でも例外を
 * 投げず、呼び出し側は空のスナップショットを見て現行のプロシージャル
 * 描画へフォールバックできる。
 */

export type RangeTextureKey = 'floor' | 'wall' | 'backwall' | 'ceiling';
export type RangeModelKey = 'targetStand' | 'ceilingLight' | 'ballisticPanel';

/** Canvas2D の drawImage に渡せるテクスチャ画像 */
export type RangeTextureImage = HTMLImageElement | ImageBitmap;

export const RANGE_TEXTURE_URLS: Readonly<Record<RangeTextureKey, string>> = {
  floor: '/textures/range/floor.webp',
  wall: '/textures/range/wall.webp',
  backwall: '/textures/range/backwall.webp',
  ceiling: '/textures/range/ceiling.webp',
};

export const RANGE_MODEL_URLS: Readonly<Record<RangeModelKey, string>> = {
  targetStand: '/models/range/target_stand.glb',
  ceilingLight: '/models/range/ceiling_light.glb',
  ballisticPanel: '/models/range/ballistic_panel.glb',
};

/** 天井照明 GLB の配置 z（ワールド座標） */
export const CEILING_LIGHT_ZS = [2.7, 4.7, 6.5] as const;
/** 防弾パネル GLB の配置 z（ワールド座標） */
export const BALLISTIC_PANEL_ZS = [2.0, 4.0, 6.0] as const;

export interface RangeModelPlacement {
  readonly modelKey: RangeModelKey;
  /** GLB ローカル座標原点に対応するワールド配置位置 */
  readonly position: Vec3;
  /**
   * 点滅防止レイヤー。2〜3 に天井照明・防弾パネル、4 に的スタンド。
   * 的盤（layer 6）の直前までに収め、layer 6 は現行平面のまま最前面に保つ。
   */
  readonly layer: number;
}

/**
 * 部品 GLB のワールド配置一覧（GLB ローカル座標へこの位置を加算する）。
 * - target_stand: (0, 0, 4.0) — 的盤 z=4.0 の背面・外周。前面を遮らない。
 * - ceiling_light: (0, 3.38, z) z ∈ [2.7, 4.7, 6.5]（現行の入れ子パネル layer 2/3 に対応）
 * - ballistic_panel: (±3.36, 0, z) z ∈ [2.0, 4.0, 6.0]（現行の柱 layer 2 に対応）
 *   パネル半幅 0.14 が壁面（±3.5）と面一になる配置。±3.38 では外側2cmが
 *   壁面より奥へ食い込み、壁テクスチャの上をはみ出す滲みになっていた。
 */
export const RANGE_MODEL_PLACEMENTS: readonly RangeModelPlacement[] = [
  { modelKey: 'targetStand', position: { x: 0, y: 0, z: 4.0 }, layer: 4 },
  ...CEILING_LIGHT_ZS.map(
    (z): RangeModelPlacement => ({
      modelKey: 'ceilingLight',
      position: { x: 0, y: 3.38, z },
      layer: 3,
    }),
  ),
  ...( [-3.36, 3.36] as const ).flatMap((x) =>
    BALLISTIC_PANEL_ZS.map(
      (z): RangeModelPlacement => ({
        modelKey: 'ballisticPanel',
        position: { x, y: 0, z },
        layer: 2,
      }),
    ),
  ),
];

/** 読み込み済みアセットのスナップショット。未読込・失敗したキーは欠落する。 */
export interface RangeAssetsSnapshot {
  readonly textures: Partial<Record<RangeTextureKey, RangeTextureImage>>;
  readonly models: Partial<Record<RangeModelKey, ParsedGlbModel>>;
}

export interface RangeAssetLoaderDeps {
  /** テクスチャ読み込み差し替え口（テスト用）。失敗時は null を返してよい */
  loadTexture?: (url: string) => Promise<RangeTextureImage | null>;
  /** GLB 読み込み差し替え口（テスト用）。既定は glbLoader の loadGlbModel */
  loadGlb?: (url: string) => Promise<ParsedGlbModel>;
  textureUrls?: Partial<Record<RangeTextureKey, string>>;
  modelUrls?: Partial<Record<RangeModelKey, string>>;
}

export interface RangeAssetLoader {
  /** 全アセットの読み込みを始める。失敗しても reject せず、スナップショットで解決する */
  load(): Promise<RangeAssetsSnapshot>;
  /** 現在の読み込み結果（RAF ループから毎フレーム参照する想定。成功した物から随時入る） */
  getSnapshot(): RangeAssetsSnapshot;
  /** 未完了の読み込み結果を破棄し、保持中の画像・モデルを解放する（二重呼び出し安全） */
  dispose(): void;
  readonly disposed: boolean;
}

function defaultLoadTexture(url: string): Promise<RangeTextureImage | null> {
  if (typeof Image === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise<RangeTextureImage | null>((resolve) => {
    let settled = false;
    const settle = (value: RangeTextureImage | null): void => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    try {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => settle(img);
      img.onerror = () => settle(null);
      img.src = url;
      // キャッシュ済み画像など、load イベント前に完了している場合
      if (img.complete) {
        settle(img.naturalWidth > 0 ? img : null);
      }
    } catch {
      settle(null);
    }
  });
}

function closeTextureImage(image: RangeTextureImage): void {
  try {
    if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) {
      image.close();
      return;
    }
  } catch {
    // jsdom 等で instanceof が投げる環境でも解放処理を止めない
  }
  try {
    (image as HTMLImageElement).src = '';
  } catch {
    // 読み取り専用プロパティ等の環境差異を無視する
  }
}

/**
 * アセットローダーを生成する。`load()` は非同期的で、各アセットは
 * 個別に成功／失敗し、成功した物からスナップショットへ入るため、
 * 描画ループは読込完了を待たずにフォールバック描画を続けられる。
 */
export function createRangeAssetLoader(
  deps: RangeAssetLoaderDeps = {},
): RangeAssetLoader {
  const loadTexture = deps.loadTexture ?? defaultLoadTexture;
  const loadGlb = deps.loadGlb ?? loadGlbModel;
  const textureUrls: Record<RangeTextureKey, string> = {
    ...RANGE_TEXTURE_URLS,
    ...deps.textureUrls,
  };
  const modelUrls: Record<RangeModelKey, string> = {
    ...RANGE_MODEL_URLS,
    ...deps.modelUrls,
  };

  const textures: Partial<Record<RangeTextureKey, RangeTextureImage>> = {};
  const models: Partial<Record<RangeModelKey, ParsedGlbModel>> = {};
  const snapshot: RangeAssetsSnapshot = { textures, models };

  let disposed = false;
  let loadPromise: Promise<RangeAssetsSnapshot> | null = null;

  const loader: RangeAssetLoader = {
    get disposed(): boolean {
      return disposed;
    },
    getSnapshot(): RangeAssetsSnapshot {
      return snapshot;
    },
    load(): Promise<RangeAssetsSnapshot> {
      if (loadPromise) {
        return loadPromise;
      }
      if (disposed) {
        loadPromise = Promise.resolve(snapshot);
        return loadPromise;
      }
      const jobs: Promise<void>[] = [];
      (Object.keys(textureUrls) as RangeTextureKey[]).forEach((key) => {
        jobs.push(
          (async () => {
            try {
              const image = await loadTexture(textureUrls[key]);
              if (disposed) {
                if (image) closeTextureImage(image);
                return;
              }
              if (image) {
                textures[key] = image;
              }
            } catch {
              // 失敗時はキー欠落のまま（プロシージャル描画へフォールバック）
            }
          })(),
        );
      });
      (Object.keys(modelUrls) as RangeModelKey[]).forEach((key) => {
        jobs.push(
          (async () => {
            try {
              const model = await loadGlb(modelUrls[key]);
              if (disposed) {
                return;
              }
              if (model && model.totalTriangles > 0) {
                models[key] = model;
              }
            } catch {
              // 失敗時はキー欠落のまま（現行図形へフォールバック）
            }
          })(),
        );
      });
      loadPromise = Promise.all(jobs).then(() => snapshot);
      return loadPromise;
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const key of Object.keys(textures) as RangeTextureKey[]) {
        const image = textures[key];
        if (image) {
          closeTextureImage(image);
        }
        delete textures[key];
      }
      for (const key of Object.keys(models) as RangeModelKey[]) {
        delete models[key];
      }
    },
  };
  return loader;
}
