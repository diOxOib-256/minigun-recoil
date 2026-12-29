import { useRef, useState } from 'react';
import RangeCanvas from './RangeCanvas.tsx';
import { TUNING } from '../config/tuning.ts';
import { createInitialSim } from '../hooks/useGameLoop.ts';
import type { GameSimState } from '../hooks/useGameLoop.ts';
import type { WeaponRenderer } from '../engine/weaponRenderer.ts';

/** 背景プレビュー用: 武器は描かない */
const NO_WEAPON_RENDERER: WeaponRenderer = {
  manifest: { id: 'range-background-preview', label: 'Range background preview', kind: 'placeholder' },
  render: () => {},
  dispose: () => {},
};

export interface RangeBackgroundProps {
  /** プレビューの垂直FOV。省略時は TUNING の既定値 */
  verticalFovDeg?: number;
}

/**
 * 実際の訓練場描画（RangeCanvas のテクスチャ射影・GLB部品・的）を
 * 非操作な静止画プレビューとしてそのまま背景に使う装飾レイヤー。
 * ゲーム画面とは別にRAFループやレティクルは動かさず、入力も受け付けない。
 * Canvas が使えない環境では空のまま暗色が残り、エラーにはならない。
 */
/** プレビューカメラの向き。中央のパネル背後に的・天井照明が隠れないよう僅かにずらす */
const BACKDROP_YAW_RAD = 0.18;
const BACKDROP_PITCH_RAD = 0.24;

export default function RangeBackground({ verticalFovDeg }: RangeBackgroundProps) {
  const [sim] = useState<GameSimState>(() => {
    const initial = createInitialSim({
      mode: 'BURST_100',
      inputMethod: 'MOUSE_FREE',
      pcRadPerCount: 0,
      touchMultiplier: 1,
      verticalFovDeg: verticalFovDeg ?? TUNING.camera.verticalFovDeg,
      muted: true,
      seed: 0,
      onFinish: () => {},
    });
    initial.yawRad = BACKDROP_YAW_RAD;
    initial.pitchRad = BACKDROP_PITCH_RAD;
    return initial;
  });
  const simRef = useRef<GameSimState | null>(sim);

  return (
    <div aria-hidden="true" className="range-bg pointer-events-none fixed inset-0 overflow-hidden">
      <RangeCanvas
        simRef={simRef}
        verticalFovDeg={verticalFovDeg}
        weaponRenderer={NO_WEAPON_RENDERER}
        variant="background"
      />
      <div className="range-bg__scrim" />
    </div>
  );
}
