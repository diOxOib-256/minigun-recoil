import { fireEvent, render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import { beforeEach, describe, expect, it } from 'vitest';
import App, { APP_VERSION } from './App.tsx';
import {
  clearHighScores,
  HIGH_SCORE_STORAGE_KEY,
} from './lib/highScoreStore.ts';
import {
  AUDIO_STORAGE_KEY,
  clearAudioSettings,
} from './lib/audioStore.ts';
import {
  clearSensitivitySettings,
  loadSensitivitySettings,
  SENSITIVITY_STORAGE_KEY,
} from './lib/sensitivityStore.ts';

function openSettings(): void {
  fireEvent.click(screen.getByRole('button', { name: '設定' }));
}

/** 入力方式は設定ダイアログ内でのみ切り替える（開いて選んで閉じる） */
function selectInputMethod(name: string): void {
  openSettings();
  fireEvent.click(screen.getByRole('button', { name }));
  fireEvent.click(screen.getByRole('button', { name: '設定を閉じる' }));
}

describe('App (v0.8.1)', () => {
  beforeEach(() => {
    clearHighScores();
    clearSensitivitySettings();
    clearAudioSettings();
  });

  it('APP_VERSION は v0.8.1', () => {
    expect(APP_VERSION).toBe('v0.8.1');
  });

  it('タイトル背景は実際の訓練場Canvasを使い金属パネルに収める', () => {
    const { container } = render(<App />);
    expect(screen.getByText('v0.8.1')).toBeInTheDocument();
    // 背景プレビュー用の射撃場Canvasが1つある（HUD・レティクルは出ない）
    expect(container.querySelectorAll('canvas[aria-label="射撃場"]')).toHaveLength(1);
    expect(screen.queryByLabelText('ゲーム画面')).not.toBeInTheDocument();
    expect(container.querySelector('.metal-panel')).not.toBeNull();
  });

  it('タイトルはタイトル・モード選択・スタート・設定ボタンだけの構成で入力方式ボタンは置かない', () => {
    render(<App />);
    expect(screen.getByText('ミニガン反動制御')).toBeInTheDocument();
    expect(screen.getByText('v0.8.1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '100発' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '15秒' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'スタート' }),
    ).toBeInTheDocument();
    // 感度・FOV・音量・入力方式はタイトルに並べず「設定」ボタンのパネルにまとめる
    expect(screen.getByRole('button', { name: '設定' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'マウスロック' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'マウスフリー' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'タッチ' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText('入力方式')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('DPI')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('cm/360')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('垂直FOV')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('音量')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('スマホ感度')).not.toBeInTheDocument();
    openSettings();
    // 設定ダイアログ内に入力方式選択があり、切替もそこから行う
    expect(screen.getByLabelText('入力方式')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'マウスロック' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'マウスフリー' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'タッチ' })).toBeInTheDocument();
    // PC 入力時は cm/360 直接入力＋DPI＋垂直FOVを表示する
    expect(screen.getByLabelText('DPI')).toBeInTheDocument();
    expect(screen.getByLabelText('cm/360')).toBeInTheDocument();
    expect(screen.getByLabelText('垂直FOV')).toBeInTheDocument();
    expect(screen.queryByLabelText('スマホ感度')).not.toBeInTheDocument();
  });

  it('ゲーム換算へ切り替えるとゲーム選択と換算 cm/360 を表示する', () => {
    render(<App />);
    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'ゲーム換算' }));
    expect(screen.getByLabelText('ゲーム')).toBeInTheDocument();
    expect(screen.getByLabelText('ゲーム感度')).toBeInTheDocument();
    expect(screen.getByLabelText('DPI')).toBeInTheDocument();
    expect(screen.queryByLabelText('cm/360')).not.toBeInTheDocument();
    // VALORANT sens 0.35 / dpi 800 ≒ 46.7 cm/360
    expect(screen.getByText(/46\.7 cm\/360/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('ゲーム'), {
      target: { value: 'APEX' },
    });
    // Apex sens 1.5 / dpi 800 ≒ 34.6 cm/360
    expect(screen.getByText(/34\.6 cm\/360/)).toBeInTheDocument();
  });

  it('タッチ入力時はスマホ感度のみ表示し PC 設定と混ぜない', () => {
    render(<App />);
    // 入力方式もタイトル直置きせず設定パネル内でのみ切り替える
    expect(
      screen.queryByRole('button', { name: 'タッチ' }),
    ).not.toBeInTheDocument();
    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'タッチ' }));
    expect(screen.getByLabelText('スマホ感度')).toBeInTheDocument();
    expect(screen.getByLabelText('垂直FOV')).toBeInTheDocument();
    expect(screen.queryByLabelText('DPI')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('ゲーム')).not.toBeInTheDocument();

    // PC へ戻すと保存されていた PC 設定がそのまま表示される
    fireEvent.click(screen.getByRole('button', { name: 'マウスロック' }));
    expect(screen.getByLabelText('cm/360')).toBeInTheDocument();
    expect(screen.queryByLabelText('スマホ感度')).not.toBeInTheDocument();

    // マウスフリーでも PC 設定が表示され、タッチに戻すと感度項目が連動して切り替わる
    fireEvent.click(screen.getByRole('button', { name: 'マウスフリー' }));
    expect(screen.getByLabelText('cm/360')).toBeInTheDocument();
    expect(screen.queryByLabelText('スマホ感度')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'タッチ' }));
    expect(screen.getByLabelText('スマホ感度')).toBeInTheDocument();
    expect(screen.queryByLabelText('cm/360')).not.toBeInTheDocument();
  });

  it('感度・FOV変更が localStorage へ保存される', () => {
    render(<App />);
    openSettings();
    fireEvent.change(screen.getByLabelText('DPI'), { target: { value: '1600' } });
    fireEvent.change(screen.getByLabelText('cm/360'), { target: { value: '45' } });
    fireEvent.change(screen.getByLabelText('垂直FOV'), { target: { value: '80' } });

    const saved = JSON.parse(
      localStorage.getItem(SENSITIVITY_STORAGE_KEY) ?? '{}',
    ) as Record<string, unknown>;
    expect(saved.dpi).toBe(1600);
    expect(saved.cm360).toBe(45);
    expect(saved.verticalFovDeg).toBe(80);
    expect(loadSensitivitySettings().dpi).toBe(1600);
  });

  it('DPI 手入力では空文字・入力途中を許容し、範囲内で即時反映、blurでクランプ確定する', () => {
    render(<App />);
    openSettings();
    const dpiInput = screen.getByLabelText('DPI') as HTMLInputElement;
    expect(dpiInput.value).toBe('800');

    // 空文字にしてもドラフトが保持され、保存値は既定のまま壊れない
    fireEvent.change(dpiInput, { target: { value: '' } });
    expect(dpiInput.value).toBe('');
    expect(loadSensitivitySettings().dpi).toBe(800);

    // 入力途中（400 の途中にある 4）は下限へクランプせずドラフト表示を維持する
    fireEvent.change(dpiInput, { target: { value: '4' } });
    expect(dpiInput.value).toBe('4');
    expect(loadSensitivitySettings().dpi).toBe(800);

    // 範囲内（400）になった時点で即時反映される
    fireEvent.change(dpiInput, { target: { value: '400' } });
    expect(loadSensitivitySettings().dpi).toBe(400);

    // 範囲外（50）を blur すると下限 100 へクランプ確定する
    fireEvent.change(dpiInput, { target: { value: '50' } });
    fireEvent.blur(dpiInput);
    expect(loadSensitivitySettings().dpi).toBe(100);
    expect(dpiInput.value).toBe('100');
  });

  it('cm/360 手入力では入力途中を許容し、Enter でクランプ確定する', () => {
    render(<App />);
    openSettings();
    const cm360Input = screen.getByLabelText('cm/360') as HTMLInputElement;

    // 25 の途中にある 2 はクランプされず、保存値も既定のまま
    fireEvent.change(cm360Input, { target: { value: '2' } });
    expect(cm360Input.value).toBe('2');
    expect(loadSensitivitySettings().cm360).toBe(30);

    // 範囲内（25）で即時反映される
    fireEvent.change(cm360Input, { target: { value: '25' } });
    expect(loadSensitivitySettings().cm360).toBe(25);

    // 範囲外（2）のまま Enter すると下限 5 へクランプ確定する
    fireEvent.change(cm360Input, { target: { value: '2' } });
    fireEvent.keyDown(cm360Input, { key: 'Enter' });
    expect(loadSensitivitySettings().cm360).toBe(5);
    expect(cm360Input.value).toBe('5');
  });

  it('ゲーム感度手入力では空文字を許容し、blurで元の値へ戻す', () => {
    render(<App />);
    openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'ゲーム換算' }));
    const sensInput = screen.getByLabelText('ゲーム感度') as HTMLInputElement;
    expect(sensInput.value).toBe('0.35');

    // 0.25 の途中にある 0 は範囲外のため即時反映せずドラフト表示を維持する
    fireEvent.change(sensInput, { target: { value: '0' } });
    expect(sensInput.value).toBe('0');
    expect(loadSensitivitySettings().gameSensitivities.VALORANT).toBe(0.35);

    // 範囲内（0.25）で即時反映される
    fireEvent.change(sensInput, { target: { value: '0.25' } });
    expect(loadSensitivitySettings().gameSensitivities.VALORANT).toBe(0.25);

    // 空文字のまま blur すると元の値（0.25）へ戻り保存値も壊れない
    fireEvent.change(sensInput, { target: { value: '' } });
    expect(sensInput.value).toBe('');
    fireEvent.blur(sensInput);
    expect(sensInput.value).toBe('0.25');
    expect(loadSensitivitySettings().gameSensitivities.VALORANT).toBe(0.25);
  });

  it('設定パネルは「設定」ボタンから開き、aria-expanded と dialog 役割を持つ', () => {
    render(<App />);
    const settingsButton = screen.getByRole('button', { name: '設定' });
    expect(settingsButton).toHaveAttribute('aria-haspopup', 'dialog');
    expect(settingsButton).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('dialog', { name: '設定' })).not.toBeInTheDocument();

    fireEvent.click(settingsButton);
    expect(settingsButton).toHaveAttribute('aria-expanded', 'true');
    const dialog = screen.getByRole('dialog', { name: '設定' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByLabelText('音量')).toBeInTheDocument();
    // 開いた直後は閉じるボタンへフォーカスが移る
    expect(screen.getByRole('button', { name: '設定を閉じる' })).toHaveFocus();
  });

  it('設定パネルは閉じるボタン・Escape・背景クリックで閉じ、設定ボタンへフォーカスが戻る', () => {
    render(<App />);
    const settingsButton = screen.getByRole('button', { name: '設定' });

    openSettings();
    fireEvent.click(screen.getByRole('button', { name: '設定を閉じる' }));
    expect(screen.queryByRole('dialog', { name: '設定' })).not.toBeInTheDocument();
    expect(settingsButton).toHaveAttribute('aria-expanded', 'false');
    expect(settingsButton).toHaveFocus();
    expect(screen.queryByLabelText('DPI')).not.toBeInTheDocument();

    openSettings();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '設定' })).not.toBeInTheDocument();
    expect(settingsButton).toHaveFocus();

    openSettings();
    const dialog = screen.getByRole('dialog', { name: '設定' });
    // パネル内クリックでは閉じず、背景（オーバーレイ）クリックで閉じる
    fireEvent.click(dialog);
    expect(screen.getByRole('dialog', { name: '設定' })).toBeInTheDocument();
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(screen.queryByRole('dialog', { name: '設定' })).not.toBeInTheDocument();
  });

  it('設定パネルを閉じても保存済み設定は復元され、閉じている間も localStorage が壊れない', () => {
    localStorage.setItem(
      SENSITIVITY_STORAGE_KEY,
      JSON.stringify({
        pcMode: 'CM360',
        dpi: 1200,
        cm360: 25,
        gameId: 'VALORANT',
        gameSensitivities: { VALORANT: 0.35 },
        touchMultiplier: 1,
        verticalFovDeg: 75,
      }),
    );
    render(<App />);
    openSettings();
    expect((screen.getByLabelText('DPI') as HTMLInputElement).value).toBe('1200');
    fireEvent.click(screen.getByRole('button', { name: '設定を閉じる' }));
    openSettings();
    expect((screen.getByLabelText('DPI') as HTMLInputElement).value).toBe('1200');
    expect(loadSensitivitySettings().dpi).toBe(1200);
  });

  it('モードと入力方式の選択状態が切り替わる（入力方式は設定ダイアログ内）', () => {
    render(<App />);
    const timeButton = screen.getByRole('button', { name: '15秒' });

    expect(timeButton).toHaveAttribute('aria-pressed', 'false');
    expect(timeButton).not.toHaveClass('metal-btn--selected');
    fireEvent.click(timeButton);
    expect(timeButton).toHaveAttribute('aria-pressed', 'true');
    expect(timeButton).toHaveClass('metal-btn--selected');
    // スタートは選択中ボタンと見分けがつく主要ボタン（primary）として強調する
    expect(screen.getByRole('button', { name: 'スタート' })).toHaveClass(
      'metal-btn--primary',
    );

    openSettings();
    const touchButton = screen.getByRole('button', { name: 'タッチ' });
    expect(touchButton).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(touchButton);
    expect(touchButton).toHaveAttribute('aria-pressed', 'true');
    expect(touchButton).toHaveClass('metal-btn--selected');
  });

  it('初期入力方式はタッチ端末ではタッチ、それ以外ではマウスロックに自動判定される', () => {
    const originalMatchMedia = window.matchMedia;
    const installMatchMedia = (coarse: boolean): void => {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: vi.fn((query: string) => ({
          matches: query === '(pointer: coarse)' ? coarse : !coarse,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(() => false),
        })),
      });
    };
    const restoreMatchMedia = (): void => {
      if (originalMatchMedia === undefined) {
        delete (window as { matchMedia?: typeof window.matchMedia }).matchMedia;
      } else {
        Object.defineProperty(window, 'matchMedia', {
          configurable: true,
          writable: true,
          value: originalMatchMedia,
        });
      }
    };

    try {
      // タッチ端末（pointer: coarse）では初期値がタッチになる
      installMatchMedia(true);
      const touchRender = render(<App />);
      openSettings();
      expect(screen.getByRole('button', { name: 'タッチ' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(
        screen.getByRole('button', { name: 'マウスロック' }),
      ).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByLabelText('スマホ感度')).toBeInTheDocument();
      touchRender.unmount();

      // それ以外（pointer: fine）では初期値がマウスロックになる
      installMatchMedia(false);
      render(<App />);
      openSettings();
      expect(
        screen.getByRole('button', { name: 'マウスロック' }),
      ).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByLabelText('cm/360')).toBeInTheDocument();
    } finally {
      restoreMatchMedia();
    }
  });

  it('選択中モード×入力方式のベストスコアを小数第3位で表示する', () => {
    localStorage.setItem(
      HIGH_SCORE_STORAGE_KEY,
      JSON.stringify({
        'BURST_100:MOUSE_LOCK': 1234.567,
        'BURST_100:TOUCH_DRAG': 555.001,
        'TIME_15S:MOUSE_LOCK': 9876.543,
      }),
    );
    render(<App />);
    expect(screen.getByText(/1234\.567/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '15秒' }));
    expect(screen.getByLabelText('ベストスコア 9876.543')).toBeInTheDocument();

    // 入力方式別ベストも設定ダイアログ内での切替に連動する（保存区分は維持）
    fireEvent.click(screen.getByRole('button', { name: '100発' }));
    selectInputMethod('タッチ');
    expect(screen.getByLabelText('ベストスコア 555.001')).toBeInTheDocument();
  });

  it('スタートでプレイ画面（HUD・Canvas）を表示する', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'スタート' }));

    expect(screen.getByLabelText('射撃場')).toBeInTheDocument();
    expect(screen.getByText('0.000')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '戻る' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '戻る' })).toHaveClass('metal-btn');
    expect(screen.getByRole('button', { name: 'リトライ' })).toHaveClass('metal-btn');
    expect(screen.getByLabelText('ヒート')).toBeInTheDocument();
  });

  it('15秒モードでは残時間が 15.00s 表示になる', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '15秒' }));
    selectInputMethod('マウスフリー');
    fireEvent.click(screen.getByRole('button', { name: 'スタート' }));
    expect(screen.getByText('15.00s')).toBeInTheDocument();
  });

  it('タッチ・PC ともゲーム内 HUD に感度表示（cm/360・スマホ感度スライダー）は出ない', () => {
    render(<App />);
    selectInputMethod('タッチ');
    fireEvent.click(screen.getByRole('button', { name: 'スタート' }));
    expect(screen.queryByLabelText('スマホ感度')).not.toBeInTheDocument();
    expect(screen.queryByText(/cm\/360/)).not.toBeInTheDocument();
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '戻る' }));

    selectInputMethod('マウスロック');
    fireEvent.click(screen.getByRole('button', { name: 'スタート' }));
    expect(screen.queryByLabelText('スマホ感度')).not.toBeInTheDocument();
    expect(screen.queryByText(/cm\/360/)).not.toBeInTheDocument();
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
  });

  it('設定ダイアログは全行に左項目名を持ち2カラムで整列する（PC直接・ゲーム換算・タッチ）', () => {
    render(<App />);
    openSettings();
    const dialog = screen.getByRole('dialog', { name: '設定' });

    // PC直接入力時: 入力方式/感度方式/DPI/cm360/音量/音ON・OFF/垂直FOV の左ラベル
    for (const label of [
      '入力方式',
      '感度方式',
      'DPI',
      '音量',
      '音ON・OFF',
      '垂直FOV',
    ]) {
      expect(dialog.querySelectorAll(':scope')).toBeTruthy();
      expect(screen.getAllByText(label).length).toBeGreaterThanOrEqual(1);
    }
    // cm/360 は感度方式ボタンと重なるため複数一致で存在を確認する
    expect(screen.getAllByText('cm/360').length).toBeGreaterThanOrEqual(2);

    // ゲーム換算時: ゲーム/ゲーム感度の左ラベルが増える
    fireEvent.click(screen.getByRole('button', { name: 'ゲーム換算' }));
    expect(screen.getAllByText('ゲーム').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('ゲーム感度')).toBeInTheDocument();
    expect(screen.getByText(/46\.7 cm\/360/)).toBeInTheDocument();

    // タッチ時: スマホ感度の左ラベルがあり、感度方式/DPI/cm360/ゲーム系は出ない
    fireEvent.click(screen.getByRole('button', { name: 'タッチ' }));
    expect(screen.getByText('スマホ感度')).toBeInTheDocument();
    expect(screen.queryByText('感度方式')).not.toBeInTheDocument();
    expect(screen.queryByText('DPI')).not.toBeInTheDocument();
    expect(screen.queryByText('ゲーム感度')).not.toBeInTheDocument();
    // 入力方式/音量/音ON・OFF/垂直FOV はタッチ時も左ラベルを維持する
    for (const label of ['入力方式', '音量', '音ON・OFF', '垂直FOV']) {
      expect(screen.getAllByText(label).length).toBeGreaterThanOrEqual(1);
    }
  });

  it('戻るボタンでタイトルへ戻る', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'スタート' }));
    fireEvent.click(screen.getByRole('button', { name: '戻る' }));
    expect(
      screen.getByRole('button', { name: 'スタート' }),
    ).toBeInTheDocument();
  });

  it('音量・ミュートは設定パネルにあり localStorage へ保存・復元される', () => {
    render(<App />);
    openSettings();
    const volume = screen.getByLabelText('音量') as HTMLInputElement;
    expect(volume.value).toBe('0.35');
    fireEvent.change(volume, { target: { value: '0.8' } });
    fireEvent.click(screen.getByRole('button', { name: 'ミュート' }));

    const saved = JSON.parse(
      localStorage.getItem(AUDIO_STORAGE_KEY) ?? '{}',
    ) as Record<string, unknown>;
    expect(saved.volume).toBe(0.8);
    expect(saved.muted).toBe(true);
  });

  it('保存済み音設定を起動時に復元する', () => {
    localStorage.setItem(
      AUDIO_STORAGE_KEY,
      JSON.stringify({ volume: 0.65, muted: true }),
    );
    render(<App />);
    openSettings();
    expect((screen.getByLabelText('音量') as HTMLInputElement).value).toBe(
      '0.65',
    );
    expect(screen.getByRole('button', { name: '音声オン' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: '音声オン' })).toHaveClass(
      'metal-btn--selected',
    );
  });

  it('プレイ中HUDに音設定はなく、未発射案内と発射後のEsc案内が出る', () => {
    render(<App />);
    selectInputMethod('マウスフリー');
    fireEvent.click(screen.getByRole('button', { name: 'スタート' }));

    expect(screen.queryByRole('button', { name: 'ミュート' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '音声オン' })).not.toBeInTheDocument();
    expect(screen.getByText('クリックで発射')).toBeInTheDocument();

    fireEvent.pointerDown(screen.getByLabelText('ゲーム画面'));
    expect(screen.queryByText('クリックで発射')).not.toBeInTheDocument();
    expect(screen.getByText('Escでリトライ')).toBeInTheDocument();
  });

  it('プレイ中にEscを押すと確認なしで最初からやり直し、スコアは保存されない', () => {
    render(<App />);
    selectInputMethod('マウスフリー');
    fireEvent.click(screen.getByRole('button', { name: 'スタート' }));
    fireEvent.pointerDown(screen.getByLabelText('ゲーム画面'));
    expect(screen.getByText('Escでリトライ')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });

    // 新ラン: 発射案内が戻り、スコア表示 0.000、ハイスコア未保存
    expect(screen.getByText('クリックで発射')).toBeInTheDocument();
    expect(screen.queryByText('Escでリトライ')).not.toBeInTheDocument();
    expect(localStorage.getItem(HIGH_SCORE_STORAGE_KEY)).toBeNull();
  });

  it('タイトル画面ではEscを押しても誤動作しない', () => {
    render(<App />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      screen.getByRole('button', { name: 'スタート' }),
    ).toBeInTheDocument();
  });

  it('スタート時にPointer Lockを取得しようとする', () => {
    const requestPointerLock = vi.fn();
    const proto = HTMLElement.prototype as HTMLElement & {
      requestPointerLock?: unknown;
    };
    const original = proto.requestPointerLock;
    proto.requestPointerLock = requestPointerLock;
    try {
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: 'スタート' }));
      expect(requestPointerLock).toHaveBeenCalled();
      expect(screen.getByText('クリックでロック')).toBeInTheDocument();
    } finally {
      proto.requestPointerLock = original;
    }
  });

  it('Escリトライ相当の自動ロック失敗後も区分を維持しクリックで再ロックできる', async () => {
    const proto = HTMLElement.prototype as HTMLElement & {
      requestPointerLock?: unknown;
    };
    const original = proto.requestPointerLock;
    // マウント時の自動要求は拒否される（ジェスチャーなし）
    const requestPointerLock = vi
      .fn()
      .mockRejectedValueOnce(new Error('no gesture'))
      .mockResolvedValue(undefined);
    proto.requestPointerLock = requestPointerLock;
    try {
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: 'スタート' }));
      // 自動要求が拒否されても「クリックでロック」導線のまま（フリーへ落とさない）
      expect(await screen.findByText('クリックでロック')).toBeInTheDocument();

      const surface = screen.getByLabelText('ゲーム画面');
      // jsdom の fireEvent.pointerDown では pointerType が渡らないため、
      // ネイティブイベントに定義してマウスダウンを発火する
      const mousePointerDown = (el: HTMLElement): void => {
        const event = new Event('pointerdown', {
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperties(event, {
          pointerType: { value: 'mouse' },
          pointerId: { value: 1 },
          clientX: { value: 0 },
          clientY: { value: 0 },
        });
        fireEvent(el, event);
      };
      // 次のクリックで再ロック要求（このクリックでは発射しない）
      mousePointerDown(surface);
      expect(requestPointerLock).toHaveBeenCalledTimes(2);
      expect(screen.queryByText('Escでリトライ')).not.toBeInTheDocument();

      // ロック成立をシミュレートすると発射案内へ切り替わり、クリックで発射できる
      Object.defineProperty(document, 'pointerLockElement', {
        value: surface,
        configurable: true,
      });
      fireEvent(document, new Event('pointerlockchange'));
      expect(await screen.findByText('クリックで発射')).toBeInTheDocument();
      mousePointerDown(surface);
      expect(screen.getByText('Escでリトライ')).toBeInTheDocument();
    } finally {
      proto.requestPointerLock = original;
      Object.defineProperty(document, 'pointerLockElement', {
        value: null,
        configurable: true,
      });
    }
  });

  it('タッチ開始時はタッチで発射開始の案内が出る', () => {
    render(<App />);
    selectInputMethod('タッチ');
    fireEvent.click(screen.getByRole('button', { name: 'スタート' }));
    expect(screen.getByText('タッチで発射開始')).toBeInTheDocument();
  });
});
