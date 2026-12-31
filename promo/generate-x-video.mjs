/**
 * X（Twitter）紹介動画 `promo/minigun-x-intro.mp4` を再現可能に生成するスクリプト。
 *
 * 方式:
 *   1. `npm run build` 済みの本番ビルド（dist/）を `vite preview` で配信する
 *      （開発サーバーでは StrictMode の二重マウントで武器描画が消えるため本番ビルドを使う）。
 *   2. headless Chromium で実ゲームを自動操作する:
 *      - 入力方式は既定のマウスロック。設定は撮影用に localStorage へ
 *        cm/360=5cm・DPI=200（感度高め＝必要マウス移動量を画面内に収めるため）。
 *        撮影開始位置は画面中央（640,360）: ポインタロック開始時にブラウザが
 *        カーソルを中央へワープするため、開始位置を中央に固定しないと
 *        ロック直後の移動が余分な照準デルタとして効いてしまう。
 *        ゲーム本体・UI・既定設定は一切変更しない（撮影ブラウザの localStorage のみ）。
 *      - 音声はミュート設定で撮影する（下記「音声について」参照）。
 *   3. フレーム刻み描画: headless 環境の実描画は約12fpsしか出ず、ゲーム内時計が
 *      dt クランプ（50ms/frame）の影響で実時間より遅れるため、撮影ページに
 *      requestAnimationFrame を差し替える init script を注入し、1/30秒ずつ
 *      仮想時間を進めながら CDP スクリーンキャストで1フレームずつ取得する。
 *      ゲーム本体コードには影響しない（撮影セッション内のみの差し替え）。
 *   4. 反動補正はオフラインシミュレーション（src/config/tuning.ts の反動・ヒート・
 *      発射定数を撮影スクリプト内に複写した決定的モデル）で算出したマウス軌跡を
 *      再生する。序盤は無補正で照準が暴れ、途中から補正して的中央へ戻す。
 *   5. 字幕（「暴れるミニガンの反動を抑え込め！」「感度は普段のFPSから換算できる」）
 *      と終端URLは撮影ページへ注入したプロモーション用オーバーレイDOMで表示する。
 *   6. タイトル画像（実タイトル画面）2秒 ＋ ゲームプレイ450フレーム（15秒） ＋
 *      リザルト画像（実リザルト画面＋URL）3秒 を ffmpeg で連結し、
 *      1280x720 / 30fps / H.264 / yuv420p / +faststart の MP4 にする。
 *
 * 音声について:
 *   ゲームの発射音・命中音は WebAudio シンセで生成されるが、CDP スクリーン
 *   キャストには音声トラックが含まれないため録音できない。外部音源は使わず、
 *   動画は無音。スクリーンキャストに音声を含める手段（OS仮想オーディオ等）は
 *   この環境に無いため、無音で生成・報告する。
 *
 * 使い方:
 *   npm install
 *   node promo/generate-x-video.mjs [--out <出力MP4>] [--frames-dir <代表フレーム出力先>]
 *
 *   --out         既定: promo/minigun-x-intro.mp4
 *   --frames-dir  既定: /tmp/minigun-x-video-016-frames
 *
 *   なお dist/ が無い場合は自動で `npm run build` を実行する。
 *   Chromium 実行ファイルは環境変数 PROMO_CHROMIUM_PATH、なければ
 *   ~/.cache/ms-playwright の最新フルChromium（chromium-<version>/chrome）を使う。
 *   フルChromiumが無い場合はエラー（headless shell へ無言フォールバックしない）。
 *   headless shell を使う場合のみ PROMO_ALLOW_HEADLESS_SHELL=1 を明示する。
 *
 * 前提ツール: node / npm / ffmpeg / ffprobe（PATH 上にあること）
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argValue(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const outPath = path.resolve(argValue('--out', path.join(rootDir, 'promo/minigun-x-intro.mp4')));
const framesDir = path.resolve(argValue('--frames-dir', '/tmp/minigun-x-video-016-frames'));
const URL_TEXT = 'https://minigun-recoil.kuma6box.com/';
const CAPTION_1 = '暴れるミニガンの反動を抑え込め！';
const CAPTION_2 = '感度は普段のFPSから換算できる';

// --- 撮影パラメータ -------------------------------------------------------
const WIDTH = 1280;
const HEIGHT = 720;
const FPS = 30;
const DT = 1 / FPS;
const TITLE_SECONDS = 2;
const GAME_SECONDS = 15;
const RESULT_SECONDS = 3;
const GAME_FRAMES = GAME_SECONDS * FPS; // 450
/** 序盤に無補正で暴れさせる時間（秒、トリガー時点から） */
const WILD_SECONDS = 3.0;
/** 補正の追従時定数（秒）。小さいほど早く中央へ戻る */
const RECOVER_TAU = 0.45;
/** 撮影用感度設定（localStorage シード値） */
const CAP_DPI = 200;
const CAP_CM360 = 5;
/** 撮影開始時のマウス位置（ポインタロックのクリック位置） */
const MOUSE_START = { x: WIDTH / 2, y: HEIGHT / 2 };

// --- 反動モデル（tuning.ts の定数の複写。変更時は tuning.ts に追随すること） ---
const M = {
  spinUpSeconds: 0.45,
  fireRatePerSecond: 18,
  baseLiftY: -7,
  swayAmpX: 3.5,
  swayFreqSin: 0.85,
  swayFreqCos: 0.31,
  swaySecondaryAmpX: 1.6,
  heatRecoilGain: 0.65,
  heatPerShot: 0.014,
  heatCoolPerSecond: 0.1,
  radPerLogicalUnit: (0.9 / 200) / 4,
  maxYawRad: 0.42,
  maxPitchRad: 0.38,
};
const RAD_PER_COUNT = (2 * Math.PI * 2.54) / (CAP_CM360 * CAP_DPI);

/**
 * 無補正→補正のマウス軌跡をフレームごとに事前計算する。
 * 戻り値: 各フレーム開始時点のマウス絶対座標（配列）。
 * 補正は「指数追従（フィードバック）＋当該フレームの反動の打ち消し（フィードフォワード）」。
 * フィードフォワードが無いと、連続リフトに対する定常偏差で照準が中央から浮く。
 */
export function buildMouseTrajectories() {
  let yaw = 0;
  let pitch = 0;
  let spinRatio = 0;
  let heat = 0;
  let fireAcc = 0;
  let cumX = 0;
  let cumY = 0;
  let shotIndex = 0;
  const positions = [];
  const clampAim = () => {
    yaw = Math.min(M.maxYawRad, Math.max(-M.maxYawRad, yaw));
    pitch = Math.min(M.maxPitchRad, Math.max(-M.maxPitchRad, pitch));
  };
  for (let frame = 0; frame < GAME_FRAMES; frame++) {
    const t = frame * DT;
    // 当該フレームで起きる発射と反動キックを先に求める（ゲームの stepSimulation の写し。
    // ジッターは省略＝期待値モデル。ヒート・スピンは照準に依存しないため先に進めてよい）
    heat = Math.max(0, heat - M.heatCoolPerSecond * DT);
    let sumKickYaw = 0;
    let sumKickPitch = 0;
    const kicks = [];
    if (spinRatio < 1) {
      spinRatio = Math.min(1, spinRatio + DT / M.spinUpSeconds);
      if (spinRatio >= 1) fireAcc = 0;
    } else {
      fireAcc += DT * M.fireRatePerSecond;
      while (fireAcc >= 1) {
        fireAcc -= 1;
        const heatMult = 1 + heat * M.heatRecoilGain;
        const sway =
          Math.sin(shotIndex * M.swayFreqSin) * M.swayAmpX +
          Math.cos(shotIndex * M.swayFreqCos) * M.swaySecondaryAmpX;
        const kickYaw = sway * heatMult * M.radPerLogicalUnit;
        const kickPitch = -M.baseLiftY * heatMult * M.radPerLogicalUnit;
        kicks.push([kickYaw, kickPitch]);
        sumKickYaw += kickYaw;
        sumKickPitch += kickPitch;
        heat = Math.min(1, heat + M.heatPerShot);
        shotIndex++;
      }
    }
    // 補正（抑制フェーズのみ）: フィードバック＋フィードフォワードを累積マウス位置に加える
    if (t >= WILD_SECONDS) {
      const decay = Math.exp(-DT / RECOVER_TAU);
      const wanderYaw = 0.028 * Math.sin((2 * Math.PI * t) / 3.7);
      const wanderPitch = -0.022 * Math.sin((2 * Math.PI * t) / 2.9 + 1.0);
      const targetYaw = wanderYaw + (yaw - wanderYaw) * decay;
      const targetPitch = wanderPitch + (pitch - wanderPitch) * decay;
      // yaw は dx 正で増加、pitch は dy 正で減少する
      cumX += (targetYaw - yaw - sumKickYaw) / RAD_PER_COUNT;
      cumY += (pitch - targetPitch + sumKickPitch) / RAD_PER_COUNT;
      // フィードフォワード分も照準へ適用する（この後の反動キックで相殺される）
      yaw = targetYaw - sumKickYaw;
      pitch = targetPitch - sumKickPitch;
    }
    positions.push({ x: MOUSE_START.x + cumX, y: MOUSE_START.y + cumY });
    // 当該フレームの反動を照準へ適用する
    for (const [kickYaw, kickPitch] of kicks) {
      yaw += kickYaw;
      pitch += kickPitch;
      clampAim();
    }
  }
  return positions;
}

// --- ユーティリティ -------------------------------------------------------
function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function findChromiumExecutable() {
  if (process.env.PROMO_CHROMIUM_PATH) return process.env.PROMO_CHROMIUM_PATH;
  const cacheDir = path.join(process.env.HOME ?? '', '.cache/ms-playwright');
  // フルChromium（chrome）のみを正式サポートする。
  // headless shell ではポインタロック時のマウス移動（movementX/Y）の挙動が異なり、
  // 照準が暴走して撮影が成立しないことを確認済み（2026-12-31 検証）。
  // フルChromiumが見つからない場合は明示的にエラーにする（無言フォールバックしない）。
  // やむを得ない場合は PROMO_ALLOW_HEADLESS_SHELL=1 で警告付きフォールバックを許可する。
  const tier1 = [];
  const tier2 = [];
  if (existsSync(cacheDir)) {
    for (const entry of readdirSync(cacheDir)) {
      const fullMatch = /^chromium-(\d+)$/.exec(entry);
      const shellMatch = /^chromium_headless_shell-(\d+)$/.exec(entry);
      if (!fullMatch && !shellMatch) continue;
      const base = path.join(cacheDir, entry);
      const subs = fullMatch
        ? ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-linux-arm64/chrome']
        : [
            'chrome-headless-shell-linux/chrome-headless-shell',
            'chrome-headless-shell-linux64/chrome-headless-shell',
            'chrome-headless-shell-linux-arm64/chrome-headless-shell',
          ];
      for (const sub of subs) {
        const full = path.join(base, sub);
        if (existsSync(full)) {
          (fullMatch ? tier1 : tier2).push({
            full,
            version: Number((fullMatch ?? shellMatch)[1]),
            mtime: statSync(full).mtimeMs,
          });
        }
      }
    }
  }
  const byVersion = (a, b) => b.version - a.version || b.mtime - a.mtime;
  tier1.sort(byVersion);
  tier2.sort(byVersion);
  if (tier1[0]) return tier1[0].full;
  if (tier2[0] && process.env.PROMO_ALLOW_HEADLESS_SHELL === '1') {
    console.warn(
      `[promo] WARNING: full Chromium not found; falling back to headless shell ${tier2[0].full} ` +
        '(PROMO_ALLOW_HEADLESS_SHELL=1). Pointer-lock mouse movement may differ and the capture may fail.',
    );
    return tier2[0].full;
  }
  throw new Error(
    'full Chromium not found under ~/.cache/ms-playwright (chromium-*/chrome). ' +
      'Install it (e.g. `npx playwright-core install chromium`) or set PROMO_CHROMIUM_PATH. ' +
      'Headless-shell fallback requires PROMO_ALLOW_HEADLESS_SHELL=1.',
  );
}

async function waitForServer(url, child, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`vite preview exited early (code ${child.exitCode})`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`vite preview did not become ready: ${lastError}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function runCommand(cmd, cmdArgs, label) {
  const result = spawnSync(cmd, cmdArgs, { cwd: rootDir, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${label} failed (exit ${result.status})\n${result.stdout ?? ''}\n${result.stderr ?? ''}`);
  }
  return result.stdout ?? '';
}

// --- 撮影初期化スクリプト（仮想RAF＋撮影用設定シード） ---------------------
function initScript() {
  // localStorage シード: 撮影用感度（cm/360=5, DPI=200）とミュート（無音撮影のため）
  // 注意: この関数はブラウザ側で文字列化されて実行されるため外部定数を参照できない
  try {
    localStorage.setItem(
      'minigun-recoil:sensitivity-settings',
      JSON.stringify({
        pcMode: 'CM360',
        dpi: 200,
        cm360: 5,
        gameId: 'VALORANT',
        gameSensitivities: {},
        touchMultiplier: 1,
        verticalFovDeg: 60,
      }),
    );
    localStorage.setItem(
      'minigun-recoil:audio-settings',
      JSON.stringify({ volume: 0.35, muted: true }),
    );
  } catch {
    // localStorage 不可環境でも撮影は継続する
  }
  // 仮想RAF: キューに積まれたコールバックを __promoStep で1/30秒刻み実行する
  let queue = new Map();
  let seq = 0;
  let now = 0;
  window.requestAnimationFrame = (cb) => {
    const id = ++seq;
    queue.set(id, cb);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    queue.delete(id);
  };
  window.__promoStep = (count = 1, dtMs = 1000 / 30) => {
    for (let s = 0; s < count; s++) {
      now += dtMs;
      const cbs = [...queue.values()];
      queue.clear();
      for (const cb of cbs) {
        try {
          cb(now);
        } catch (e) {
          console.error(e);
        }
      }
    }
    return now;
  };
  window.__promoTime = () => now;
}

// --- メイン ---------------------------------------------------------------
async function main() {
  if (!existsSync(path.join(rootDir, 'dist/index.html'))) {
    console.log('[promo] dist/ not found, running `npm run build` ...');
    const build = spawnSync('npm', ['run', 'build'], { cwd: rootDir, encoding: 'utf8' });
    process.stdout.write(build.stdout ?? '');
    process.stderr.write(build.stderr ?? '');
    if (build.status !== 0) throw new Error('npm run build failed');
  }

  const trajectories = buildMouseTrajectories();
  const maxY = Math.max(...trajectories.map((p) => p.y));
  const minY = Math.min(...trajectories.map((p) => p.y));
  console.log(`[promo] trajectory mouse Y range: ${minY.toFixed(0)}..${maxY.toFixed(0)} (viewport ${HEIGHT})`);
  if (maxY > HEIGHT - 10 || minY < 10) {
    throw new Error(`mouse trajectory out of viewport (Y ${minY}..${maxY}); adjust CAP_DPI/CAP_CM360`);
  }

  const tmpDir = mkdtempSync(path.join(tmpdir(), 'minigun-x-video-'));
  console.log(`[promo] temp dir: ${tmpDir}`);
  const port = await findFreePort();
  const viteBin = path.join(rootDir, 'node_modules/vite/bin/vite.js');
  const server = spawn(
    process.execPath,
    [viteBin, 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
    { cwd: rootDir, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });

  let browser;
  try {
    const { chromium } = await import('playwright-core');
    await waitForServer(`http://127.0.0.1:${port}/`, server);
    const executablePath = findChromiumExecutable();
    console.log(`[promo] chromium: ${executablePath ?? '(playwright default)'}`);
    browser = await chromium.launch({
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
    });
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    await page.addInitScript(initScript);

    // CDP スクリーンキャスト（フレーム取得用）
    const session = await page.context().newCDPSession(page);
    await session.send('Page.enable');
    let capturing = false;
    let pending = [];
    session.on('Page.screencastFrame', async (ev) => {
      try {
        await session.send('Page.screencastFrameAck', { sessionId: ev.sessionId });
      } catch {
        // セッション終了時は無視する
      }
      if (capturing) pending.push(Buffer.from(ev.data, 'base64'));
    });
    await session.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 90,
      everyNthFrame: 1,
      maxWidth: WIDTH,
      maxHeight: HEIGHT,
    });

    const baseUrl = `http://127.0.0.1:${port}/`;
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(3000); // 背景アセット読込＋再描画待ち
    const titleText = await page.locator('body').innerText();
    if (!titleText.includes('ミニガン反動制御')) throw new Error('title screen did not render');
    const titlePng = path.join(tmpDir, 'title.png');
    await page.screenshot({ path: titlePng, type: 'png' });
    console.log('[promo] title frame captured');

    // プロモーション用オーバーレイ（字幕・URL）を注入する（初期は非表示）
    await page.evaluate(
      ({ urlText }) => {
        const style = document.createElement('style');
        style.id = 'promo-style';
        style.textContent = `
          #promo-caption, #promo-url {
            position: fixed; left: 50%; transform: translateX(-50%); z-index: 9999;
            pointer-events: none; white-space: nowrap; text-align: center;
            font-family: "Noto Sans JP", "Noto Sans CJK JP", sans-serif; font-weight: 700;
            color: #ffffff; background: rgba(2, 6, 23, 0.80); border: 3px solid #fbbf24;
            border-radius: 16px; text-shadow: 0 2px 8px rgba(0,0,0,0.9);
          }
          #promo-caption { bottom: 92px; font-size: 46px; padding: 14px 28px; letter-spacing: 0.02em; }
          #promo-url { bottom: 16px; font-size: 35px; padding: 10px 24px; color: #fde68a;
            font-family: "DejaVu Sans Mono", monospace; font-weight: 700; }
        `;
        document.head.appendChild(style);
        const caption = document.createElement('div');
        caption.id = 'promo-caption';
        caption.style.display = 'none';
        document.body.appendChild(caption);
        const url = document.createElement('div');
        url.id = 'promo-url';
        url.textContent = urlText;
        url.style.display = 'none';
        document.body.appendChild(url);
        window.__promoCaption = (text) => {
          if (text) {
            caption.textContent = text;
            caption.style.display = 'block';
          } else {
            caption.style.display = 'none';
          }
        };
        const hiddenActions = [];
        window.__promoUrl = (show) => {
          url.style.display = show ? 'block' : 'none';
          // URLバナーがリザルトのアクションボタン（リトライ/Xで共有/タイトル）に
          // 重なって文字が切れるのを防ぐため、バナー表示中はボタンを隠す（撮影用注入のみ）。
          const labels = ['リトライ', 'Xで共有', 'タイトル'];
          if (show) {
            for (const el of document.querySelectorAll('button, a')) {
              if (labels.includes(el.textContent.trim()) && el.style.display !== 'none') {
                hiddenActions.push(el);
                el.style.display = 'none';
              }
            }
          } else {
            for (const el of hiddenActions.splice(0)) el.style.display = '';
          }
        };
      },
      { urlText: URL_TEXT },
    );

    // モード選択（15秒）とスタート（この間の画面は動画では使わない）。
    // マウスを撮影開始位置へ先に置き、ボタンはJSクリックで押す:
    // 実クリックでスタートするとマウント時の自動ポインタロックが成功し、
    // その後のマウス移動（開始位置への移動）が照準デルタとして効いてしまうため。
    // JSクリックでは自動ロックが失敗し、下記の明示クリックでロックする（感度オフセットなし）。
    await page.mouse.move(MOUSE_START.x, MOUSE_START.y);
    await page.evaluate(() => {
      const byText = (text) =>
        [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
      byText('15秒')?.click();
    });
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      const byText = (text) =>
        [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
      byText('スタート')?.click();
    });
    await page.waitForTimeout(1200);
    await page.evaluate(() => window.__promoStep(20)); // 武器・射撃場アセットの描画を安定化
    await page.waitForTimeout(400);

    // ポインタロック取得用クリック（発射はしない）→ 発射クリック
    await page.mouse.move(MOUSE_START.x, MOUSE_START.y);
    await page.mouse.down();
    await page.waitForTimeout(300);
    await page.mouse.up();
    const locked = await page.evaluate(() => !!document.pointerLockElement);
    if (!locked) throw new Error('pointer lock was not acquired in headless Chromium');
    console.log('[promo] pointer lock acquired');
    await page.mouse.down(); // トリガー（以降15秒間ロックされ続ける＝撃ちっぱなし）

    // --- ゲームプレイ撮影: 450フレームを1フレームずつ刻む ---
    capturing = true;
    const framesPath = path.join(tmpDir, 'frames');
    mkdirSync(framesPath, { recursive: true });
    let prevPos = { ...MOUSE_START };
    let lastFrameFile = null;
    let captionState = '';
    for (let i = 0; i < GAME_FRAMES; i++) {
      const t = i * DT;
      // 字幕切替（最小限のテキスト2枚のみ）
      let want = '';
      if (t >= 0.3 && t < 3.4) want = CAPTION_1;
      else if (t >= 4.2 && t < 9.0) want = CAPTION_2;
      if (want !== captionState) {
        captionState = want;
        await page.evaluate((text) => window.__promoCaption(text || null), want);
      }
      // マウス軌跡を再生（無補正フェーズでは位置が変わらないので移動しない）
      const pos = trajectories[i];
      if (Math.abs(pos.x - prevPos.x) > 0.4 || Math.abs(pos.y - prevPos.y) > 0.4) {
        await page.mouse.move(pos.x, pos.y);
        prevPos = pos;
      }
      pending = [];
      await page.evaluate(() => window.__promoStep(1));
      // React の HUD コミットを待ち、スクリーンキャストの最新フレームを採用する
      const deadline = Date.now() + 3000;
      while (pending.length === 0 && Date.now() < deadline) await sleep(5);
      await sleep(25);
      const file = path.join(framesPath, `f${String(i).padStart(4, '0')}.jpg`);
      if (pending.length > 0) {
        writeFileSync(file, pending[pending.length - 1]);
      } else if (lastFrameFile) {
        writeFileSync(file, Buffer.from(lastFrameFile));
      } else {
        throw new Error(`no screencast frame at frame ${i}`);
      }
      lastFrameFile = readFileSync(file);
      if (i % 90 === 0) {
        const hud = (await page.locator('body').innerText()).split('\n').slice(0, 2).join(' ');
        console.log(`[promo] gameplay frame ${i}/${GAME_FRAMES} HUD: ${hud}`);
      }
    }
    capturing = false;
    await page.evaluate(() => window.__promoCaption(null));
    console.log('[promo] gameplay frames captured');
    await page.mouse.up();

    // リザルト表示まで仮想時間を進める（通常は最終フレーム付近で遷移済み）
    let resultReady = false;
    for (let k = 0; k < 30 && !resultReady; k++) {
      await page.evaluate(() => window.__promoStep(10));
      await page.waitForTimeout(300);
      const text = await page.locator('body').innerText();
      resultReady = text.includes('Xで共有');
    }
    if (!resultReady) throw new Error('result screen did not appear after TIME_15S');
    const resultText = (await page.locator('body').innerText()).replace(/\n+/g, ' | ');
    console.log(`[promo] result text: ${resultText.slice(0, 200)}`);
    await page.waitForTimeout(1800); // リザルト背景アセットの再描画待ち
    await page.evaluate(() => window.__promoUrl(true));
    await page.waitForTimeout(300);
    const resultPng = path.join(tmpDir, 'result.png');
    await page.screenshot({ path: resultPng, type: 'png' });
    console.log('[promo] result frame captured');
    if (pageErrors.length > 0) throw new Error(`page errors during capture: ${pageErrors.join(' | ')}`);
    await session.send('Page.stopScreencast').catch(() => {});
    await browser.close();
    browser = undefined;

    // --- 動画化（ffmpeg） ---
    const seg = (name) => path.join(tmpDir, name);
    const encodeArgs = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-crf', '17', '-preset', 'medium'];
    runCommand('ffmpeg', ['-y', '-v', 'error', '-loop', '1', '-framerate', String(FPS), '-i', titlePng,
      '-t', String(TITLE_SECONDS), '-vf', `scale=${WIDTH}:${HEIGHT}`, ...encodeArgs, seg('seg-title.mp4')], 'ffmpeg title segment');
    runCommand('ffmpeg', ['-y', '-v', 'error', '-framerate', String(FPS), '-i', path.join(framesPath, 'f%04d.jpg'),
      '-vf', `scale=${WIDTH}:${HEIGHT}`, ...encodeArgs, seg('seg-game.mp4')], 'ffmpeg gameplay segment');
    runCommand('ffmpeg', ['-y', '-v', 'error', '-loop', '1', '-framerate', String(FPS), '-i', resultPng,
      '-t', String(RESULT_SECONDS), '-vf', `scale=${WIDTH}:${HEIGHT}`, ...encodeArgs, seg('seg-result.mp4')], 'ffmpeg result segment');
    const listPath = seg('concat.txt');
    writeFileSync(listPath, `file '${seg('seg-title.mp4')}'\nfile '${seg('seg-game.mp4')}'\nfile '${seg('seg-result.mp4')}'\n`);
    mkdirSync(path.dirname(outPath), { recursive: true });
    runCommand('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', listPath,
      '-filter_complex', '[0:v]setsar=1[v]', '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-r', String(FPS), '-crf', '17', '-preset', 'medium', '-movflags', '+faststart', outPath], 'ffmpeg concat');
    console.log(`[promo] wrote ${outPath}`);

    // --- ffprobe で仕様を確認して表示 ---
    const probe = runCommand('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', outPath], 'ffprobe');
    console.log('[promo] ffprobe:\n' + probe);

    // --- 代表フレームを抽出 ---
    mkdirSync(framesDir, { recursive: true });
    const specs = [
      ['01-title.png', 1.0],
      ['02-wild-caption1.png', TITLE_SECONDS + 1.5],
      ['03-suppress-caption2.png', TITLE_SECONDS + 6.0],
      ['04-suppress-score.png', TITLE_SECONDS + 13.0],
      ['05-result-url.png', TITLE_SECONDS + GAME_SECONDS + 1.5],
    ];
    for (const [name, at] of specs) {
      runCommand('ffmpeg', ['-y', '-v', 'error', '-ss', String(at), '-i', outPath, '-frames:v', '1', '-q:v', '2',
        path.join(framesDir, name)], `extract ${name}`);
    }
    console.log(`[promo] representative frames in ${framesDir}:`);
    for (const [name] of specs) console.log(`  ${path.join(framesDir, name)}`);
  } catch (error) {
    if (serverLog.trim()) process.stderr.write(`[vite preview]\n${serverLog}\n`);
    throw error;
  } finally {
    await browser?.close().catch(() => {});
    server.kill('SIGTERM');
    setTimeout(() => { if (server.exitCode === null) server.kill('SIGKILL'); }, 2000).unref();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
