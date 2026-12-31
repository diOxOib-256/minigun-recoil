# X（Twitter）紹介動画

ミニガン反動制御の X 用紹介動画 `minigun-x-intro.mp4` と、その再現用スクリプト一式です。
ゲーム本体・UI・バージョンは変更していません（撮影用コードはこの `promo/` 配下のみ）。

## 動画仕様

- 1280x720 / 30fps / H.264 / yuv420p / `+faststart`、約20秒（タイトル2秒＋ゲームプレイ15秒＋リザルト3秒）
- 構成: 実ゲームのタイトル画面 → 実ゲームプレイ（15秒モードを自動操作で撮影） → 実リザルト画面＋URL
- 字幕（大文字・2枚のみ）:
  - 「暴れるミニガンの反動を抑え込め！」（序盤、反動で照準が暴れる場面）
  - 「感度は普段のFPSから換算できる」（補正してスコアが入る場面）
- 終端に `https://minigun-recoil.kuma6box.com/` を大きく表示
- 音声: なし（無音）。ゲーム音は WebAudio シンセ生成のため、ヘッドレス撮影の
  スクリーンキャストでは音声トラックを録音できず、外部音源も使わない方針のため無音とした。

## 再現手順

```sh
npm install
npm run build   # dist/ が無い場合はスクリプトが自動でビルドする
node promo/generate-x-video.mjs
```

- 出力: `promo/minigun-x-intro.mp4`
- 代表フレーム: `/tmp/minigun-x-video-016-frames/` に出力される（変更する場合は `--frames-dir`）
- 必要なツール: node / npm / ffmpeg / ffprobe。Chromium は
  `~/.cache/ms-playwright` 配下のフルChromium（または環境変数 `PROMO_CHROMIUM_PATH`）を使う。
  フルChromiumが無い場合はエラーになる（headless shell は `PROMO_ALLOW_HEADLESS_SHELL=1` 指定時のみ警告付きで使用）。

## 撮影方式

`generate-x-video.mjs` の冒頭コメントに詳細を記載しています。要点:

- 本番ビルド（`vite preview`）を headless Chromium で自動操作して撮影する。
  開発サーバーでは StrictMode の二重マウントで武器描画が消えるため本番ビルドを使う。
- headless 環境の実描画は約12fpsしか出ずゲーム内時計が遅れるため、
  `requestAnimationFrame` を差し替えて仮想時間を 1/30 秒刻みで進め、
  CDP スクリーンキャストで結果を1フレームずつ取得する（ゲーム本体への変更なし）。
- 反動補正は `src/config/tuning.ts` の定数を写したオフラインシミュレーションの
  マウス軌跡を再生する。序盤3秒は無補正（照準が暴れる）、以降は補正して的中央へ戻す。
- 撮影用にブラウザ内 localStorage へ感度（cm/360=5・DPI=200）とミュートを設定する
  （本番サイト・既定設定には影響しない）。
