/**
 * 固定OGP画像（public/ogp.png、1200x630）を再生成するスクリプト。
 *
 * 方式: Vite 開発サーバーを起動し、実際のゲーム描画コード
 * （RangeCanvas + ミニガンGLB + 訓練場テクスチャ/部品GLB）を
 * `scripts/ogp-capture.html` 上で静止フレーム描画して
 * headless Chromium で 1200x630 スクリーンショットを撮る。
 * HUD・ボタン・レティクルは撮影ページ側で描かない。
 *
 * 使い方:
 *   npm install
 *   node scripts/generate-ogp.mjs [出力先PNGパス]
 *
 * Chromium 実行ファイルの解決順:
 *   1. 環境変数 OGP_CHROMIUM_PATH
 *   2. ~/.cache/ms-playwright 配下の chromium の chrome 実行ファイル（最新版）
 *   3. playwright-core の既定探索（`npx playwright-core install chromium` 等で導入済みの場合）
 *
 * 構図の微調整用クエリ（yaw / pitch / fov / spin / heat / flash / zoom / ox / oy）は
 * 環境変数 OGP_YAW / OGP_PITCH / OGP_FOV / OGP_SPIN / OGP_HEAT / OGP_FLASH / OGP_ZOOM / OGP_OX / OGP_OY で渡せる。
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outPath = path.resolve(
  process.argv[2] ?? process.env.OGP_OUT ?? path.join(rootDir, 'public/ogp.png'),
);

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
  if (process.env.OGP_CHROMIUM_PATH) return process.env.OGP_CHROMIUM_PATH;
  const cacheDir = path.join(process.env.HOME ?? '', '.cache/ms-playwright');
  const candidates = [];
  if (existsSync(cacheDir)) {
    for (const entry of readdirSync(cacheDir)) {
      if (!/^chromium-\d+$/.test(entry)) continue;
      const base = path.join(cacheDir, entry);
      for (const sub of ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-linux-arm64/chrome']) {
        const full = path.join(base, sub);
        if (existsSync(full)) candidates.push({ full, mtime: statSync(full).mtimeMs });
      }
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  return candidates[0]?.full;
}

async function waitForServer(url, child, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`vite dev server exited early (code ${child.exitCode})`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`vite dev server did not become ready: ${lastError}`);
}

function pngSize(file) {
  const buf = readFileSync(file);
  // PNG IHDR: 幅(16..20)・高さ(20..24) のビッグエンディアン
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
}

async function main() {
  const { chromium } = await import('playwright-core');
  const port = Number(process.env.OGP_PORT ?? (await findFreePort()));
  const viteBin = path.join(rootDir, 'node_modules/vite/bin/vite.js');
  const child = spawn(process.execPath, [viteBin, '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: rootDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  child.stdout.on('data', (d) => { serverLog += d; });
  child.stderr.on('data', (d) => { serverLog += d; });

  const captureParams = new URLSearchParams();
  for (const [envKey, param] of [
    ['OGP_YAW', 'yaw'], ['OGP_PITCH', 'pitch'], ['OGP_FOV', 'fov'],
    ['OGP_SPIN', 'spin'], ['OGP_HEAT', 'heat'], ['OGP_FLASH', 'flash'],
    ['OGP_ZOOM', 'zoom'], ['OGP_OX', 'ox'], ['OGP_OY', 'oy'],
  ]) {
    if (process.env[envKey]) captureParams.set(param, process.env[envKey]);
  }
  const query = captureParams.toString();
  const captureUrl = `http://127.0.0.1:${port}/scripts/ogp-capture.html${query ? `?${query}` : ''}`;

  let browser;
  try {
    await waitForServer(`http://127.0.0.1:${port}/scripts/ogp-capture.html`, child);
    const executablePath = findChromiumExecutable();
    browser = await chromium.launch({
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=swiftshader'],
    });
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
    page.on('pageerror', (err) => errors.push(String(err)));
    await page.goto(captureUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => window.__OGP_READY__ === true, null, { timeout: 30000 });
    await page.waitForTimeout(400);
    const captureError = await page.evaluate(() => window.__OGP_ERROR__ ?? null);
    if (captureError) throw new Error(`capture page error: ${captureError}`);
    if (errors.length > 0) throw new Error(`capture page console errors: ${errors.join(' | ')}`);
    await page.screenshot({ path: outPath, type: 'png' });
  } catch (error) {
    if (serverLog.trim()) process.stderr.write(`[vite]\n${serverLog}\n`);
    throw error;
  } finally {
    await browser?.close().catch(() => {});
    child.kill('SIGTERM');
    setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 2000).unref();
  }

  const size = pngSize(outPath);
  if (size.width !== 1200 || size.height !== 630) {
    throw new Error(`unexpected OGP size: ${size.width}x${size.height}`);
  }
  console.log(`generated ${outPath} (${size.width}x${size.height}, ${size.bytes} bytes)`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
