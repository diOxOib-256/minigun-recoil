import { useEffect, useMemo, useRef } from 'react';
import type { RefObject } from 'react';
import { TUNING } from '../config/tuning.ts';
import { createWeaponRenderer } from '../engine/weaponRenderer.ts';
import type {
  WeaponRenderer,
  WeaponRenderState,
} from '../engine/weaponRenderer.ts';
import type { GameSimState } from '../hooks/useGameLoop.ts';

export interface RangeCanvasProps {
  /** ゲームシミュレーション状態への参照（RAF描画が毎フレーム参照する） */
  simRef: RefObject<GameSimState | null>;
  /** 武器描画の差し替え口。省略時はプレースホルダーレンダラー。 */
  weaponRenderer?: WeaponRenderer;
}

/** 的を収める論理半径（照準クランプ範囲） */
const VIEW_RADIUS = TUNING.target.aimClampRadius;
/** 画面に対するマージン率（論理半径に対する余白） */
const VIEW_MARGIN_RATIO = 0.06;
/** ターゲット中心の縦位置（画面高さに対する比率） */
const CENTER_Y_RATIO = 0.42;
/** 同心円の半径比率（外周→内側） */
const RING_RATIOS = [1, 0.8, 0.6, 0.4, 0.2] as const;

interface CanvasSize {
  cssWidth: number;
  cssHeight: number;
  dpr: number;
}

function drawScene(
  ctx: CanvasRenderingContext2D,
  offscreen: HTMLCanvasElement | null,
  sim: GameSimState,
  renderer: WeaponRenderer,
  size: CanvasSize,
): void {
  const { cssWidth: width, cssHeight: height, dpr } = size;
  if (width <= 0 || height <= 0) {
    return;
  }

  const targetRadius = TUNING.target.targetRadius;
  const scale =
    (Math.min(width, height) * (1 - VIEW_MARGIN_RATIO)) / (VIEW_RADIUS * 2);
  const centerX = width / 2;
  // 照準域（論理半径 VIEW_RADIUS）が縦方向でも見切れないよう中心をクランプする
  const halfViewHeight = VIEW_RADIUS * scale;
  const minCenterY = halfViewHeight;
  const maxCenterY = height - halfViewHeight;
  const centerY =
    maxCenterY >= minCenterY
      ? Math.min(maxCenterY, Math.max(minCenterY, height * CENTER_Y_RATIO))
      : height / 2;
  const toScreenX = (x: number): number => centerX + x * scale;
  const toScreenY = (y: number): number => centerY + y * scale;
  const aimScreenX = toScreenX(sim.aimX);
  const aimScreenY = toScreenY(sim.aimY);

  // 暗色の射撃場背景
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, '#020617');
  gradient.addColorStop(0.6, '#0f172a');
  gradient.addColorStop(1, '#111827');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  // 床の補助ライン
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  const floorStartY = centerY + targetRadius * scale * 1.15;
  ctx.beginPath();
  ctx.moveTo(0, floorStartY);
  ctx.lineTo(width, floorStartY);
  ctx.stroke();

  // 同心円ターゲット（半透明の面 + 輪）
  ctx.save();
  try {
    ctx.beginPath();
    ctx.arc(centerX, centerY, targetRadius * scale, 0, Math.PI * 2);
    ctx.fillStyle =
      sim.heatRatio >= TUNING.heat.overheatThreshold
        ? 'rgba(69, 10, 10, 0.72)'
        : 'rgba(15, 23, 42, 0.78)';
    ctx.fill();

    for (const ratio of RING_RATIOS) {
      ctx.beginPath();
      ctx.arc(centerX, centerY, targetRadius * ratio * scale, 0, Math.PI * 2);
      ctx.strokeStyle =
        ratio === 0.2
          ? 'rgba(251, 191, 36, 0.85)'
          : 'rgba(226, 232, 240, 0.55)';
      ctx.lineWidth = ratio === 1 ? 2 : 1.25;
      ctx.stroke();
    }

    // ブルズアイ強調
    ctx.beginPath();
    ctx.arc(
      centerX,
      centerY,
      targetRadius * TUNING.target.bullseyeRatio * scale,
      0,
      Math.PI * 2,
    );
    ctx.fillStyle = '#f59e0b';
    ctx.fill();
    ctx.strokeStyle = '#fde68a';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // 中心クロス
    const crossLen = targetRadius * scale * 0.08;
    ctx.beginPath();
    ctx.moveTo(centerX - crossLen, centerY);
    ctx.lineTo(centerX + crossLen, centerY);
    ctx.moveTo(centerX, centerY - crossLen);
    ctx.lineTo(centerX, centerY + crossLen);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.7)';
    ctx.lineWidth = 1;
    ctx.stroke();
  } finally {
    ctx.restore();
  }

  // 着弾痕（リングバッファ）
  ctx.save();
  try {
    for (const impact of sim.impacts) {
      const x = toScreenX(impact.x);
      const y = toScreenY(impact.y);
      const dist = Math.hypot(impact.x, impact.y);
      const inside = dist <= targetRadius;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(2, scale * 2.2), 0, Math.PI * 2);
      ctx.fillStyle = impact.isBullseye
        ? '#fbbf24'
        : inside
          ? 'rgba(248, 250, 252, 0.9)'
          : 'rgba(100, 116, 139, 0.8)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, Math.max(3.5, scale * 4.5), 0, Math.PI * 2);
      ctx.strokeStyle = impact.isBullseye
        ? 'rgba(251, 191, 36, 0.8)'
        : 'rgba(226, 232, 240, 0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  } finally {
    ctx.restore();
  }

  // 薬莢パーティクル（リングバッファ）
  ctx.save();
  try {
    ctx.fillStyle = '#f59e0b';
    const shellW = Math.max(2, scale * 3);
    const shellH = Math.max(1.5, scale * 1.8);
    for (const shell of sim.shells) {
      const x = toScreenX(shell.x);
      const y = toScreenY(shell.y);
      ctx.fillRect(x - shellW / 2, y - shellH / 2, shellW, shellH);
    }
  } finally {
    ctx.restore();
  }

  // マズルフラッシュ（着弾点の星形）
  if (sim.muzzleFlashRatio > 0 && sim.impacts.length > 0) {
    const last = sim.impacts[sim.impacts.length - 1];
    const x = toScreenX(last.x);
    const y = toScreenY(last.y);
    const r = Math.max(6, scale * 10) * sim.muzzleFlashRatio;
    ctx.save();
    try {
      ctx.globalAlpha = sim.muzzleFlashRatio;
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      for (let i = 0; i < 8; i += 1) {
        const angle = (i * Math.PI) / 4;
        const spike = i % 2 === 0 ? r : r * 0.4;
        const px = x + Math.cos(angle) * spike;
        const py = y + Math.sin(angle) * spike;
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

  // 武器モデル描画（手前レイヤー。オフスクリーン経由で合成）
  const weaponBaseX = width / 2;
  const weaponBaseY = height * 0.82 + sim.recoilKickOffsetY;
  const barrelAngleRad =
    Math.atan2(aimScreenY - weaponBaseY, aimScreenX - weaponBaseX) +
    Math.PI / 2;
  const renderState: WeaponRenderState = {
    aimX: aimScreenX,
    aimY: aimScreenY,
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

  // 動的照準レティクル（スピン/ヒートで拡張）
  const reticleRadius =
    Math.max(8, targetRadius * scale * 0.07) *
    (1 + sim.spinRatio * 0.35 + sim.heatRatio * 0.5);
  const overheat = sim.heatRatio >= TUNING.heat.overheatThreshold;
  ctx.save();
  try {
    ctx.strokeStyle = overheat ? '#f87171' : '#fbbf24';
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.arc(aimScreenX, aimScreenY, reticleRadius, 0, Math.PI * 2);
    ctx.stroke();
    const tick = reticleRadius * 0.45;
    const gap = reticleRadius * 0.35;
    ctx.beginPath();
    ctx.moveTo(aimScreenX - reticleRadius - tick, aimScreenY);
    ctx.lineTo(aimScreenX - gap, aimScreenY);
    ctx.moveTo(aimScreenX + gap, aimScreenY);
    ctx.lineTo(aimScreenX + reticleRadius + tick, aimScreenY);
    ctx.moveTo(aimScreenX, aimScreenY - reticleRadius - tick);
    ctx.lineTo(aimScreenX, aimScreenY - gap);
    ctx.moveTo(aimScreenX, aimScreenY + gap);
    ctx.lineTo(aimScreenX, aimScreenY + reticleRadius + tick);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(aimScreenX, aimScreenY, 1.8, 0, Math.PI * 2);
    ctx.fillStyle = '#fef3c7';
    ctx.fill();
  } finally {
    ctx.restore();
  }
}

/**
 * Canvas2D 射撃場。論理座標（中心 (0,0) / 的半径・照準範囲）と
 * devicePixelRatio を分離し、ResizeObserver で追従する。
 */
export default function RangeCanvas({
  simRef,
  weaponRenderer,
}: RangeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef<CanvasSize>({ cssWidth: 0, cssHeight: 0, dpr: 1 });

  const ownRenderer = useMemo(
    () => (weaponRenderer ? null : createWeaponRenderer()),
    [weaponRenderer],
  );
  const renderer = weaponRenderer ?? ownRenderer;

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

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        resize();
      });
      observer.observe(canvas);
    }
    const onWindowResize = (): void => {
      resize();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onWindowResize);
    }

    let rafId = 0;
    const draw = (): void => {
      rafId = requestAnimationFrame(draw);
      const sim = simRef.current;
      if (!sim || !renderer) {
        return;
      }
      // ResizeObserver が無い環境向けフォールバック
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
      drawScene(ctx, offscreenRef.current, sim, renderer, {
        cssWidth,
        cssHeight,
        dpr,
      });
    };
    rafId = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(rafId);
      observer?.disconnect();
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onWindowResize);
      }
    };
  }, [renderer, simRef]);

  return (
    <canvas
      ref={canvasRef}
      className="absolute inset-0 h-full w-full touch-none select-none"
      role="img"
      aria-label="射撃場"
    />
  );
}
