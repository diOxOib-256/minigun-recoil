import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseGlb } from './glbLoader.ts';
import {
  DEFAULT_WEAPON_MANIFEST,
  GlbMinigunRenderer,
  MINIGUN_GLB_MANIFEST,
  PLACEHOLDER_WEAPON_MANIFEST,
  PlaceholderMinigunRenderer,
  createWeaponRenderer,
  type WeaponRenderState,
} from './weaponRenderer.ts';

function createMockContext() {
  const calls: string[] = [];
  const record =
    (name: string) =>
    (..._args: unknown[]): void => {
      void _args;
      calls.push(name);
    };
  const ctx = {
    save: vi.fn(record('save')),
    restore: vi.fn(record('restore')),
    translate: vi.fn(record('translate')),
    rotate: vi.fn(record('rotate')),
    clearRect: vi.fn(record('clearRect')),
    beginPath: vi.fn(record('beginPath')),
    arc: vi.fn(record('arc')),
    fill: vi.fn(record('fill')),
    stroke: vi.fn(record('stroke')),
    fillRect: vi.fn(record('fillRect')),
    moveTo: vi.fn(record('moveTo')),
    lineTo: vi.fn(record('lineTo')),
    closePath: vi.fn(record('closePath')),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
  };
  return { ctx, calls };
}

const baseState: WeaponRenderState = {
  aimX: 400,
  aimY: 200,
  barrelAngleRad: -0.2,
  spinRatio: 0.8,
  barrelSpinRad: 3.14,
  heatRatio: 0.4,
  muzzleFlashRatio: 0.7,
  recoilKickOffsetY: 3,
  width: 800,
  height: 600,
};

function loadLocalGlb() {
  const filePath = resolve(process.cwd(), 'public/models/minigun.glb');
  const bytes = readFileSync(filePath);
  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  );
  return parseGlb(buffer);
}

describe('PlaceholderMinigunRenderer', () => {
  it('プレースホルダー manifest を持つ', () => {
    const renderer = new PlaceholderMinigunRenderer();
    expect(renderer.manifest).toEqual(PLACEHOLDER_WEAPON_MANIFEST);
    expect(renderer.manifest.kind).toBe('placeholder');
  });

  it('render が Canvas2D メソッドを呼び出し例外を出さない', () => {
    const { ctx } = createMockContext();
    const renderer = new PlaceholderMinigunRenderer();
    expect(() =>
      renderer.render(ctx as unknown as CanvasRenderingContext2D, baseState),
    ).not.toThrow();
    expect(ctx.save).toHaveBeenCalled();
    expect(ctx.restore).toHaveBeenCalled();
    expect(ctx.arc).toHaveBeenCalled();
    expect(ctx.fill).toHaveBeenCalled();
  });

  it('不正な状態（幅ゼロ・NaN）でも例外を出さない', () => {
    const { ctx } = createMockContext();
    const renderer = new PlaceholderMinigunRenderer();
    const cast = ctx as unknown as CanvasRenderingContext2D;
    expect(() =>
      renderer.render(cast, { ...baseState, width: 0, height: 0 }),
    ).not.toThrow();
    expect(() =>
      renderer.render(cast, {
        ...baseState,
        aimX: Number.NaN,
        barrelAngleRad: Number.NaN,
        spinRatio: Number.NaN,
        heatRatio: Number.NaN,
      }),
    ).not.toThrow();
  });

  it('dispose 後は描画しない', () => {
    const { ctx } = createMockContext();
    const renderer = new PlaceholderMinigunRenderer();
    renderer.dispose?.();
    renderer.render(ctx as unknown as CanvasRenderingContext2D, baseState);
    expect(ctx.fill).not.toHaveBeenCalled();
  });
});

describe('GlbMinigunRenderer（Colab 生成 3D モデル）', () => {
  it('実 GLB モデルをロード済み状態で 3D ポリゴン描画できる', () => {
    const { ctx } = createMockContext();
    const renderer = new GlbMinigunRenderer(MINIGUN_GLB_MANIFEST, loadLocalGlb());
    expect(renderer.manifest).toEqual(MINIGUN_GLB_MANIFEST);

    expect(() =>
      renderer.render(ctx as unknown as CanvasRenderingContext2D, baseState),
    ).not.toThrow();
    expect(ctx.save).toHaveBeenCalled();
    expect(ctx.restore).toHaveBeenCalled();
    expect(ctx.fill.mock.calls.length).toBeGreaterThan(100);
    expect(ctx.stroke).toHaveBeenCalled();
  });

  it('過熱状態・静止状態・NaN 入力でも例外を出さない', () => {
    const { ctx } = createMockContext();
    const renderer = new GlbMinigunRenderer(MINIGUN_GLB_MANIFEST, loadLocalGlb());
    const cast = ctx as unknown as CanvasRenderingContext2D;

    expect(() =>
      renderer.render(cast, {
        ...baseState,
        spinRatio: 1,
        heatRatio: 0.95,
        muzzleFlashRatio: 1,
        recoilKickOffsetY: 18,
      }),
    ).not.toThrow();

    expect(() =>
      renderer.render(cast, {
        ...baseState,
        spinRatio: 0,
        heatRatio: 0,
        muzzleFlashRatio: 0,
        recoilKickOffsetY: 0,
      }),
    ).not.toThrow();

    expect(() =>
      renderer.render(cast, {
        ...baseState,
        aimX: Number.NaN,
        heatRatio: Number.NaN,
        barrelSpinRad: Number.NaN,
      }),
    ).not.toThrow();
  });

  it('dispose 後は描画しない', () => {
    const { ctx } = createMockContext();
    const renderer = new GlbMinigunRenderer(MINIGUN_GLB_MANIFEST, loadLocalGlb());
    renderer.dispose();
    renderer.render(ctx as unknown as CanvasRenderingContext2D, baseState);
    expect(ctx.fill).not.toHaveBeenCalled();
  });
});

describe('createWeaponRenderer（差し替えファクトリ）', () => {
  it('manifest 未指定で Colab GLB レンダラーを返す', () => {
    const renderer = createWeaponRenderer();
    expect(renderer.manifest).toEqual(DEFAULT_WEAPON_MANIFEST);
    expect(renderer.manifest.kind).toBe('external');
    expect(renderer).toBeInstanceOf(GlbMinigunRenderer);
    renderer.dispose?.();
  });

  it('placeholder 指定時は PlaceholderMinigunRenderer を返す', () => {
    const renderer = createWeaponRenderer(PLACEHOLDER_WEAPON_MANIFEST);
    expect(renderer).toBeInstanceOf(PlaceholderMinigunRenderer);
  });
});
