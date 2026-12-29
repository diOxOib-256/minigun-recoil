import { RANGE_TEXTURE_URLS } from '../engine/rangeAssets.ts';

/**
 * 訓練場の生成テクスチャ（壁・天井・床・奥壁）をそのまま背景に使う装飾レイヤー。
 * ゲーム画面の Canvas2D 射影と同じアセットを CSS 背景として重ね、
 * イラスト風の別背景にはしない。読み込めない場合は暗色の地色が残る。
 */
export default function RangeBackground() {
  return (
    <div aria-hidden="true" className="range-bg pointer-events-none fixed inset-0 overflow-hidden">
      <div
        data-texture-key="backwall"
        className="range-bg__backwall"
        style={{ backgroundImage: `url(${RANGE_TEXTURE_URLS.backwall})` }}
      />
      <div
        data-texture-key="wall-left"
        className="range-bg__side range-bg__side--left"
        style={{ backgroundImage: `url(${RANGE_TEXTURE_URLS.wall})` }}
      />
      <div
        data-texture-key="wall-right"
        className="range-bg__side range-bg__side--right"
        style={{ backgroundImage: `url(${RANGE_TEXTURE_URLS.wall})` }}
      />
      <div
        data-texture-key="ceiling"
        className="range-bg__ceiling"
        style={{ backgroundImage: `url(${RANGE_TEXTURE_URLS.ceiling})` }}
      />
      <div
        data-texture-key="floor"
        className="range-bg__floor"
        style={{ backgroundImage: `url(${RANGE_TEXTURE_URLS.floor})` }}
      />
      <div className="range-bg__scrim" />
    </div>
  );
}
