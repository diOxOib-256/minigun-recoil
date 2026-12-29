/**
 * 調整用定数の完全集約モジュール。
 *
 * プレイ感の調整は原則このファイル1箇所で行う。
 * 論理座標・的/スコア/連射・反動/ヒート/入力感度/エフェクト/音声の
 * すべてのゲームバランス定数を `TUNING` に集約し、
 * コンポーネントやエンジン側に数値を散らさないこと。
 */
export const TUNING = {
  /** 論理座標系と的 */
  target: {
    /** 的の半径（論理座標） */
    targetRadius: 200,
    /** ブルズアイ判定半径の比率（targetRadius に対する比） */
    bullseyeRatio: 0.05,
    /** 照準をクランプする最大半径（論理座標） */
    aimClampRadius: 340,
  },

  /** スコア計算 */
  scoring: {
    /** 的中心を射抜いた際の最大スコア */
    maxShotScore: 100,
    /** 中心からの距離に対するスコア減衰の指数 */
    scoreExponent: 1.35,
    /** スコアの小数桁数（常にこの桁数で丸め・表示する） */
    scoreDecimals: 3,
  },

  /** 連射・スピンアップ・モード進行 */
  firing: {
    /** バレルが全速回転するまでのスピンアップ時間（秒） */
    spinUpSeconds: 0.45,
    /** 連射速度（発/秒） */
    fireRatePerSecond: 18,
    /** フル回転時のバレル角速度（rad/s） */
    barrelSpinRadPerSecond: 26,
    /** BURST_100 モードの総発数 */
    burstShotCount: 100,
    /** TIME_15S モードの制限時間（秒） */
    timeModeDurationSeconds: 15,
    /** フレーム時間の上限クランプ（秒）。タブ復帰時などの暴走防止 */
    maxDtSeconds: 0.05,
  },

  /** 反動パターン */
  recoil: {
    /** 基本リフト量。上方向 = 負のy（強リフト） */
    baseLiftY: -7,
    /** 左右スウェイの主成分の振幅（sin） */
    swayAmpX: 3.5,
    /** 左右スウェイ主成分の角周波数（sin の位相係数） */
    swayFreqSin: 0.85,
    /** 左右スウェイ副成分の角周波数（cos の位相係数） */
    swayFreqCos: 0.31,
    /** 左右スウェイ副成分の振幅（cos） */
    swaySecondaryAmpX: 1.6,
    /** ヒートが満タン時の反動倍率ゲイン: heatMultiplier = 1 + heat * heatRecoilGain */
    heatRecoilGain: 0.65,
    /** シード付きジッターの最大比率（±この比率で基本キックに乗算） */
    jitterMaxRatio: 0.08,
  },

  /** ヒート（発熱） */
  heat: {
    /** 1発あたりの加熱量（0〜1スケール） */
    heatPerShot: 0.014,
    /** 冷却速度（1秒あたりの低下量、射撃中も常時冷却） */
    heatCoolPerSecond: 0.1,
    /** オーバーヒート扱いとするヒート比率の閾値 */
    overheatThreshold: 0.85,
  },

  /** 入力・感度（Phase 2: PC は cm/360 基準、スマホは倍率で完全分離） */
  input: {
    /** PC DPI の入力範囲・既定値 */
    dpiMin: 100,
    dpiMax: 16000,
    dpiDefault: 800,
    /** PC cm/360 の入力範囲・既定値（360° 回転に必要なマウス移動距離 cm） */
    cm360Min: 5,
    cm360Max: 150,
    cm360Default: 30,
    /** ゲーム換算時のゲーム感度の入力範囲 */
    gameSensitivityMin: 0.01,
    gameSensitivityMax: 20,
    /** スマホ（タッチドラッグ）倍率スライダーの範囲・既定値・刻み（PC 設定とは独立） */
    touchMultiplierMin: 0.3,
    touchMultiplierMax: 2.5,
    touchMultiplierDefault: 1.0,
    touchMultiplierStep: 0.1,
    /** タッチドラッグ入力の基本スケール（移動量への乗数。倍率スライダーはこれに乗算される） */
    touchScale: 1.4,
  },

  /** パーティクル・エフェクト */
  particles: {
    /** 着弾パーティクルの最大数 */
    maxImpactParticles: 120,
    /** 薬莢パーティクルの最大数 */
    maxShellParticles: 120,
    /** マズルフラッシュ表示時間（秒） */
    muzzleFlashSeconds: 0.045,
    /** 背景面の弾痕を面上の円として描く半径（ワールド単位）。距離・角度で透視変形される */
    backgroundImpactRadiusWorld: 0.03,
  },

  /** 3D 射撃場・透視カメラ（Phase 1） */
  camera: {
    /** 既定の縦視野角（度）。Phase 2 の垂直FOV設定はこの値を範囲内で差し替える */
    verticalFovDeg: 60,
    /** 垂直FOV設定の範囲（度） */
    verticalFovMinDeg: 40,
    verticalFovMaxDeg: 100,
    /** カメラから的平面までの距離（ワールド単位 = m 相当） */
    targetDistance: 4,
    /** 的のワールド半径（論理座標 targetRadius=200 に対応） */
    targetWorldRadius: 0.9,
    /** 的中心の高さ（床からの距離） */
    targetCenterY: 1.6,
    /** カメラの高さ */
    cameraHeight: 1.6,
    /** 射撃場の幅（左右壁 x = ±roomWidth/2） */
    roomWidth: 7,
    /** 射撃場の高さ（天井 y） */
    roomHeight: 3.4,
    /** 射撃場の奥行き（奥壁 z） */
    roomDepth: 7.5,
    /** 視点角クランプ上限 yaw（rad）。中心光線が aimClampRadius 内に収まる範囲 */
    maxYawRad: 0.42,
    /** 視点角クランプ上限 pitch（rad） */
    maxPitchRad: 0.38,
    /**
     * 論理座標 1 単位あたりの角度（rad）。
     * (targetWorldRadius / targetRadius) / targetDistance の小角近似。
     * 反動キック・入力ドラッグを yaw/pitch へ換算する際の係数。
     */
    radPerLogicalUnit: (0.9 / 200) / 4,
  },

  /** 音声 */
  audio: {
    /** マスター音量のデフォルト値（0〜1） */
    defaultMasterVolume: 0.35,
    /** 音量設定の範囲・刻み（0〜1） */
    volumeMin: 0,
    volumeMax: 1,
    volumeStep: 0.05,
  },
} as const;

/** TUNING の型。値を変更する際はこの構造を保つこと。 */
export type Tuning = typeof TUNING;
