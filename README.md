# ミニガン反動制御 (`v0.8.1`)

精密スコアアタックゲーム。ミニガンの反動（上方向リフト＋左右スウェイ＋ヒート増幅）を
ドラッグ／マウス移動で打ち消しながら、的中央を狙い続けて累計スコアを競います。

- モード: `100発`（BURST_100）/ `15秒`（TIME_15S）
- 入力方式: `マウスロック` / `マウスフリー` / `タッチ`
- スコアは小数第3位まで。ベストスコアはモード×入力方式別に localStorage へ保存されます。
- 本番URL（正）: https://minigun-recoil.kuma6box.com/
  - `wrangler.jsonc` の `routes`（`custom_domain: true`）で Cloudflare に割り当てます。`workers_dev: true` のため `*.workers.dev` 側も残りますが、OGP・canonical・SNS共有URLの正はサブドメイン側に統一しています。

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
| `TUNING.audio` | マスター音量の既定値・範囲・刻み（音設定は `src/lib/audioStore.ts` が localStorage `minigun-recoil:audio-settings` へ保存） |

純粋エンジン（スコア計算・反動パターン・合成音）は `src/engine/` にあり、
ゲームループ（`src/hooks/useGameLoop.ts`）はこれらを組み合わせて使います。

## 感度・FOV 設定（Phase 2）

- PC 感度は `cm/360`（360° 回転に必要なマウス移動距離 cm）を基準にします
  （純粋ロジック: `src/engine/sensitivity.ts`）。
  `DPI`（既定 `800`、`100〜16000`）と `cm/360`（既定 `30 cm`、`5〜150 cm`）から
  マウス 1 カウントあたりの回転角を求めます:
  `radPerCount = (2 * Math.PI * 2.54) / (cm360 * dpi)`。
  `MOUSE_LOCK` / `MOUSE_FREE` の視点移動（`yawRad` / `pitchRad`）へそのまま反映されます。
- 入力方法は 2 通りです:
  - (a) `cm/360` 直接入力 (+ DPI)
  - (b) ゲーム名＋感度値から換算 (+ DPI)。対応ゲームの yaw（感度 1.0 時の deg/count）は
    `VALORANT: 0.07` / `Apex Legends: 0.022` / `CS2: 0.022` / `Overwatch: 0.0066`。
    換算式は `cm360 = (360 / (gameSensitivity * yaw * dpi)) * 2.54` です
    （出典・式は `src/engine/sensitivity.ts` のコメントにも明記）。
- 垂直FOV は設定可能（`40°〜100°`、既定 `60°`。ラベルは「垂直FOV (°)」と明示）で、
  `camera3d.ts` / `RangeCanvas.tsx` の `verticalFovDeg` へ即時反映されます。
- スマホ（タッチドラッグ）感度は PC 設定とは完全に分離した倍率スライダー
  （`0.3〜2.5`、既定 `1.0`）で管理します。設定ダイアログ / HUD ともに入力方式に応じて
  PC 設定かスマホ倍率かを表示し、混同しないようにしています。
- 入力方式・感度・FOV・音量はタイトル画面に直置きせず、「設定」ボタンから開くモーダル
  （`role="dialog"`、Escape／閉じるボタン／背景クリックで閉じる）にまとめています。
- 設定は `src/lib/sensitivityStore.ts` が localStorage
  （キー `minigun-recoil:sensitivity-settings`）へ保存し、次回起動時に復元します
  （破損 JSON 時は既定値へフォールバック）。

## v0.8.1 の主な変更

- 入力方式の選択（マウスロック／マウスフリー／タッチ）をタイトル画面から「設定」ダイアログへ移動しました。タイトル画面はタイトル・モード選択（100発／15秒）・スタート・設定ボタンだけの構成です（感度項目は選択中の入力方式に応じて設定ダイアログ内で切り替わります）。初期値の自動判定（タッチ端末はタッチ、それ以外はマウスロック）、ベストスコアの入力方式別保存、Pointer Lock 取得失敗時のマウスフリーフォールバックは従来どおり維持しています。
- X共有投稿文を元気な文面に刷新しました。スコア帯（100発: 7000以上 high／3000以上 mid、それ以外 low。15秒: 18000以上 high／8000以上 mid、それ以外 low）ごとに異なる見出し、モードとスコア、共有URL、ハッシュタグ（`#ミニガン反動制御 #スコアアタック #ブラウザゲーム`）の4段落構成です（自動投稿なし、動的OGPは維持）。

## v0.8.0 の主な変更

- 正URL（canonical）を `https://minigun-recoil.kuma6box.com/` に変更。`index.html` の canonical / OGP / Twitter メタ、`worker/index.ts` の動的OGP書き換え（`og:url` / `og:image` / canonical）、X共有URLはすべてこのサブドメインに統一し、`wrangler.jsonc` に `custom_domain` ルートと `workers_dev: true` を設定しました（workers.dev 側も残ります）。
- X投稿文面を空行区切りの段落構成（タイトル／スコアとモード／URL／ハッシュタグ）に変更しました。自動投稿はせず、従来どおり intent URL を開くだけです。
- 感度・FOV・音量をタイトル画面から「設定」ボタン（モーダル）へ移動しました。タイトルはタイトル・モード/入力方式・スタート・設定ボタンのシンプルな構成です（保存・復元は従来どおり localStorage）。

## v0.7.1 の主な変更

- リザルト画面の「共有コピー」ボタンを削除（Xで共有は維持）。

## v0.7.0 の主な変更

- リザルト画面に「Xで共有」ボタンを追加。押すとXの投稿画面が新タブで開くだけで、自動投稿はしません。文面はスコア・モード入りの短文（ハッシュタグ2個）です。
- 共有URL（`/?s=<スコア>&m=<モード>`）の動的OGPに対応。`og:title` / `og:description` / `og:image` `twitter:card`（`summary_large_image`）等がスコア・モード入りになり、OGP画像は `/api/ogp.png` がスコア・モード入りの 1200×630 PNG を返します。スコアはURL上にだけ載り、サーバーには保存しません。
- 不正なパラメータ（範囲外・NaN・桁数違い等）は固定OGP（`/ogp.png` と既定のタイトル・説明文）にフォールバックします。パラメータなしの `/` も固定OGPで正常表示されます。
- 配信は Cloudflare Workers の静的アセット配信に Worker エントリ（`worker/index.ts`）を前面追加する構成に変更しました（`wrangler.jsonc` の `main` とアセットの `ASSETS` バインディング）。通常の静的アセット配信はそのまま使われます。

## v0.6.2 の主な変更

- タイトル／設定／リザルト／プレイ中HUDのボタン・パネル・スライダー・数値入力・セレクトを、訓練場の壁パネル／防弾鋼板に合わせた暗い金属質感で統一（`src/index.css` の `metal-*` クラスと `metal-slider`）。押せるものは浮いて見え、押下で沈む立体感にしました。
- 状態表現を分離しました: 通常（浮いた金属）／ホバー（明るく浮く）／押下（沈む）／選択中（溝に沈んだ琥珀色。モード・入力方式・感度入力方法・音ON/OFFで一目で分かる）／フォーカス（琥珀の輪郭）／無効（減光）。従来選択中と混同しうる明るい琥珀は、スタートボタンとリザルトのリトライだけの主要ボタン（`metal-btn--primary`）に限定し、スタートを最大に強調しました。
- プレイ中HUD（スコア表示・戻る／リトライ・ヒートバー・発射案内）も同じ金属質感に揃え、390px幅でも横はみ出しなく読めることを確認しています。

## v0.6.1 の主な変更

- タイトル／リザルト画面の背景を、実際の訓練場描画そのまま（`RangeCanvas` の非操作な静止画プレビュー。生成テクスチャの壁・天井・床・奥壁、防弾パネル・天井照明GLB、的を同じ透視投影で描画）に統一（`src/components/RangeBackground.tsx`）。装飾用の照準モチーフは削除しました。
- パネル・ボタン・入力欄を壁パネル／金属の質感に寄せた暗い金属調（半透明グラデーション＋影＋内側ハイライト）で統一し、文字の読みやすさを維持しました。リザルトの等幅大型スコアとベスト差分表示は維持しています。

## v0.6.0 の主な変更

- 訓練場を実写寄りにモデリング（`public/textures/range/` の床・壁・奥壁・天井テクスチャと、`public/models/range/` の的スタンド・天井照明・防弾パネル GLB。生成スクリプトは `scripts/generate_range_assets.py`、配置・寸法の契約は `public/models/range/manifest.json`）。
- テクスチャは Canvas2D のサブクワッド分割アフィン射影で貼付し（`src/engine/rangeTextureProjector.ts`）、部品 GLB は透視投影・背面カリング・near クリップ・法線ライティングで描画します（`src/engine/rangeModelRenderer.ts`）。アセットが無い／読込中の環境では従来のプロシージャル描画へ自動フォールバックします（`src/engine/rangeAssets.ts`）。
- 描画レイヤー順序（点滅防止の layer 0〜6）は維持し、的盤・同心円・弾痕は従来平面のまま最前面に描画します。

## v0.5.0 の主な変更

- タイトル／リザルト画面を射撃場風に刷新（照準モチーフ、大きく等幅表示のスコア、ベストとの差分表示）。
- Esc は確認なしで直リトライ（Pointer Lock 解除が先行するケースも含む。途中スコアは保存されません）。
- 音量・ミュートはタイトル画面で設定し、localStorage に保存されます（プレイ中HUDには置きません）。
- スタート時に Pointer Lock へ入り、撃ち始める前から視点移動できます（自動取得に失敗した場合は「クリックでロック」と表示し、API非対応またはクリックからの取得失敗時のみマウスフリーへフォールバック）。

## v0.4.1 の主な変更

- 視点移動時の模様の点滅を修正（的・天井照明などの同心／同一面要素の描画順を固定し、面オフセットを拡大）。
- 撃ち始めたら終局まで射撃を止められなくなりました（途中でやめる場合は「リセットで最初から」）。
  Pointer Lock解除・タブ非表示など意図しない中断時はそのランを無効化し、スコアは記録されません。
- 背景（壁・床など）への弾痕を、面の距離と向きに応じて縮小・楕円変形して透視に合わせました（的の上の弾痕は従来表示のまま）。

## v0.4.0 の主な変更

- 3D 射撃場: 透視カメラでミニガン越しに的を狙う視点（Phase 1、`src/engine/camera3d.ts`）。
- 感度合わせ: PC は `cm/360`（DPI＋ゲーム換算）基準、スマホは分離した倍率スライダー、
  垂直FOV（`40°〜100°`）を設定できます（Phase 2）。
- 距離連動の命中音（Phase 3）: 的の中心に近いほど音程が高く澄んだ音になり、中央付近では
  ベルのような倍音（2.0倍 / 2.76倍）を含む音、外縁ほど低く鈍い音になります
  （`computeHitSoundParams` が距離から基音・カットオフ・ベル倍音強度・減衰時間を算出）。
  連射中（18発/秒）でも濁らないよう短いアタックと減衰にしています。

## 武器モデル（Colab CLI 生成 GLB）と差し替え

既定のミニガンモデルは Google Colab CLI 上で `scripts/build_minigun_glb.py` から生成した
軽量 glTF 2.0 バイナリ（`public/models/minigun.glb`、約 44 KB・892 ポリゴン、`body` / `barrels` の 2 ノード構成）です。
`src/engine/glbLoader.ts` がゼロ依存でパースし、`src/engine/weaponRenderer.ts` の
`GlbMinigunRenderer` が 6 連バレル回転・反動キックバック・ヒート発光・マズルフラッシュを描画します。

別モデルへ差し替える場合は `WeaponRenderer` インターフェースを実装するか、
`WeaponAssetManifest`（`assetUrl`）を差し替えて `createWeaponRenderer(manifest)` または
`RangeCanvas` / `App` の `weaponRenderer` プロップへ渡してください。
