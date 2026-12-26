import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_WEAPON_MANIFEST,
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
  heatRatio: 0.4,
  muzzleFlashRatio: 0.7,
  recoilKickOffsetY: 3,
  width: 800,
  height: 600,
};

describe('PlaceholderMinigunRenderer', () => {
  it('デフォルト manifest を持つ', () => {
    const renderer = new PlaceholderMinigunRenderer();
    expect(renderer.manifest).toEqual(DEFAULT_WEAPON_MANIFEST);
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

  it('ヒート0・マズルフラッシュ0でも描画できる', () => {
    const { ctx } = createMockContext();
    const renderer = new PlaceholderMinigunRenderer();
    expect(() =>
      renderer.render(ctx as unknown as CanvasRenderingContext2D, {
        ...baseState,
        heatRatio: 0,
        muzzleFlashRatio: 0,
        spinRatio: 0,
      }),
    ).not.toThrow();
  });

  it('不正な状態（幅ゼロ・NaN）でも例外を出さない', () => {
    const { ctx } = createMockContext();
    const renderer = new PlaceholderMinigunRenderer();
    const cast = ctx as unknown as CanvasRenderingContext2D;
    expect(() => renderer.render(cast, { ...baseState, width: 0, height: 0 })).not.toThrow();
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

describe('createWeaponRenderer（差し替えファクトリ）', () => {
  it('manifest 未指定で placeholder を返す', () => {
    const renderer = createWeaponRenderer();
    expect(renderer.manifest.kind).toBe('placeholder');
    expect(renderer).toBeInstanceOf(PlaceholderMinigunRenderer);
  });

  it('sprite / external manifest でも manifest を保持して返せる', () => {
    const sprite = createWeaponRenderer({
      id: 'minigun-sprite-v1',
      label: 'Sprite Minigun',
      kind: 'sprite',
      assetUrl: '/assets/minigun-sprite.png',
    });
    expect(sprite.manifest).toMatchObject({
      id: 'minigun-sprite-v1',
      kind: 'sprite',
      assetUrl: '/assets/minigun-sprite.png',
    });

    const external = createWeaponRenderer({
      id: 'minigun-3d-v1',
      label: 'External 3D Minigun',
      kind: 'external',
      assetUrl: 'https://example.com/minigun.glb',
    });
    expect(external.manifest.kind).toBe('external');

    // 差し替え後も同じインターフェースで描画できる
    const { ctx } = createMockContext();
    expect(() =>
      sprite.render(ctx as unknown as CanvasRenderingContext2D, baseState),
    ).not.toThrow();
  });
});
