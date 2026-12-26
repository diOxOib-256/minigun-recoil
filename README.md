# ミニガン反動制御 (`v0.3.0`)

精密スコアアタックゲーム。ミニガンの反動（上方向リフト＋左右スウェイ＋ヒート増幅）を
ドラッグ／マウス移動で打ち消しながら、的中央を狙い続けて累計スコアを競います。

- モード: `100発`（BURST_100）/ `15秒`（TIME_15S）
- 入力方式: `マウスロック` / `マウスフリー` / `タッチ`
- スコアは小数第3位まで。ベストスコアはモード×入力方式別に localStorage へ保存されます。
- 本番URL: https://minigun-recoil.kumaroku.workers.dev/

## 開発

```sh
npm install
npm run dev      # 開発サーバー
npm run lint     # ESLint
npm run typecheck # 型チェック（strict）
npm run test     # Vitest
npm run build    # 型チェック + 本番ビルド（dist/）
npm run deploy   # ビルド + wrangler deploy（本番反映）
```

ローカル確認（ビルド後のプレビュー）:

```sh
npm run build
npx vite preview --port 4173
```

## 調整方法

ゲームバランスの調整定数はすべて `src/config/tuning.ts` の `TUNING` に集約されています。
コンポーネントやフック内に数値を散らさず、原則この1ファイルを変更してください。

| 区分 | 代表項目 |
| --- | --- |
| `TUNING.target` | 的半径、ブルズアイ比率、照準クランプ半径 |
| `TUNING.scoring` | 最大スコア、減衰指数、小数桁数 |
| `TUNING.firing` | スピンアップ時間、連射速度、総発数、制限時間、フレーム時間上限 |
| `TUNING.recoil` | 基本リフト、スウェイ成分、ヒートゲイン、ジッター |
| `TUNING.heat` | 1発の加熱量、冷却速度、オーバーヒート閾値 |
| `TUNING.input` | 感度範囲・刻み、マウス／タッチの基本スケール |
| `TUNING.particles` | 着弾痕・薬莢パーティクルの最大数、マズルフラッシュ表示時間 |
| `TUNING.audio` | マスター音量の既定値 |

純粋エンジン（スコア計算・反動パターン・合成音）は `src/engine/` にあり、
ゲームループ（`src/hooks/useGameLoop.ts`）はこれらを組み合わせて使います。

## 武器モデル（Colab CLI 生成 GLB）と差し替え

既定のミニガンモデルは Google Colab CLI 上で `scripts/build_minigun_glb.py` から生成した
軽量 glTF 2.0 バイナリ（`public/models/minigun.glb`、約 44 KB・892 ポリゴン、`body` / `barrels` の 2 ノード構成）です。
`src/engine/glbLoader.ts` がゼロ依存でパースし、`src/engine/weaponRenderer.ts` の
`GlbMinigunRenderer` が 6 連バレル回転・反動キックバック・ヒート発光・マズルフラッシュを描画します。

別モデルへ差し替える場合は `WeaponRenderer` インターフェースを実装するか、
`WeaponAssetManifest`（`assetUrl`）を差し替えて `createWeaponRenderer(manifest)` または
`RangeCanvas` / `App` の `weaponRenderer` プロップへ渡してください。
