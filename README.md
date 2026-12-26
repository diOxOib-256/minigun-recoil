# ミニガン反動制御 (`v0.2.0`)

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

## 武器モデルの差し替え

ミニガンの描画は `src/engine/weaponRenderer.ts` の `WeaponRenderer` インターフェース
（`manifest` と `render(ctx, state)`）経由でのみ行われます。将来 Colab CLI 等で生成した
スプライト／外部モデルへ差し替える手順は次のとおりです。

1. `WeaponAssetManifest`（`id` / `label` / `kind` / `assetUrl`）に合わせてアセットを用意する。
2. `WeaponRenderer` を実装するレンダラーを作る（`render` は `WeaponRenderState` の
   照準・回転率・ヒート率・マズルフラッシュ率・反動オフセットを参照する）。
3. `createWeaponRenderer(manifest)` のファクトリに `kind` ごとの分岐を追加する
   （現在は `sprite` / `external` もプレースホルダー描画へフォールバックします）。
4. または、差し替え用レンダラーを `RangeCanvas` の `weaponRenderer` プロップ
   （および `App` の `weaponRenderer` プロップ）へ直接渡す。

ゲーム側（ループ・スコア・入力）はレンダラー実装に依存しないため、描画差し替えで
ゲームロジックを変更する必要はありません。
