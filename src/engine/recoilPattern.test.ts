import { describe, expect, it } from 'vitest';
import { TUNING } from '../config/tuning.ts';
import { sampleRecoil } from './recoilPattern.ts';

describe('sampleRecoil', () => {
  it('同一入力で完全決定的である', () => {
    const a = sampleRecoil(42, 0.5, 12345);
    const b = sampleRecoil(42, 0.5, 12345);
    expect(a).toEqual(b);
  });

  it('kickY は常に上方向（負）である', () => {
    for (let i = 0; i <= 200; i += 1) {
      for (const heat of [0, 0.5, 1]) {
        const sample = sampleRecoil(i, heat, 999);
        expect(sample.kickY).toBeLessThan(0);
      }
    }
  });

  it('heatMultiplier は 1 + clampedHeat * heatRecoilGain である', () => {
    expect(sampleRecoil(0, 0, 1).heatMultiplier).toBe(1);
    expect(sampleRecoil(0, 0.5, 1).heatMultiplier).toBeCloseTo(
      1 + 0.5 * TUNING.recoil.heatRecoilGain,
    );
    expect(sampleRecoil(0, 1, 1).heatMultiplier).toBeCloseTo(
      1 + TUNING.recoil.heatRecoilGain,
    );
  });

  it('heatRatio は [0, 1] にクランプされる', () => {
    expect(sampleRecoil(5, -3, 7).heatMultiplier).toBe(
      sampleRecoil(5, 0, 7).heatMultiplier,
    );
    expect(sampleRecoil(5, 99, 7).heatMultiplier).toBe(
      sampleRecoil(5, 1, 7).heatMultiplier,
    );
    expect(sampleRecoil(5, Number.NaN, 7).heatMultiplier).toBe(1);
  });

  it('負の shotIndex は 0 扱いである', () => {
    expect(sampleRecoil(-10, 0.3, 42)).toEqual(sampleRecoil(0, 0.3, 42));
    expect(sampleRecoil(Number.NaN, 0.3, 42)).toEqual(sampleRecoil(0, 0.3, 42));
  });

  it('ジッターは最大 ±jitterMaxRatio の範囲内に収まる', () => {
    const ratio = TUNING.recoil.jitterMaxRatio;
    for (let seed = 0; seed < 20; seed += 1) {
      for (let i = 0; i < 50; i += 1) {
        const heat = 0.4;
        const sample = sampleRecoil(i, heat, seed);
        const heatMultiplier = 1 + heat * TUNING.recoil.heatRecoilGain;

        const baseY = TUNING.recoil.baseLiftY * heatMultiplier;
        const jitterYRatio = sample.kickY / baseY - 1;
        expect(Math.abs(jitterYRatio)).toBeLessThanOrEqual(ratio + 1e-12);

        const sway =
          Math.sin(i * TUNING.recoil.swayFreqSin) * TUNING.recoil.swayAmpX +
          Math.cos(i * TUNING.recoil.swayFreqCos) * TUNING.recoil.swaySecondaryAmpX;
        const baseX = sway * heatMultiplier;
        if (Math.abs(baseX) > 1e-9) {
          const jitterXRatio = sample.kickX / baseX - 1;
          expect(Math.abs(jitterXRatio)).toBeLessThanOrEqual(ratio + 1e-12);
        } else {
          expect(sample.kickX).toBeCloseTo(0);
        }
      }
    }
  });

  it('シードが違うとジッター結果が変わりうる', () => {
    const results = new Set<number>();
    for (let seed = 1; seed <= 10; seed += 1) {
      results.add(sampleRecoil(7, 0.2, seed).kickX);
    }
    expect(results.size).toBeGreaterThan(1);
  });

  it('ヒートが高いほどリフトが強くなる', () => {
    const low = sampleRecoil(10, 0, 3);
    const high = sampleRecoil(10, 1, 3);
    expect(Math.abs(high.kickY)).toBeGreaterThan(Math.abs(low.kickY));
  });
});
