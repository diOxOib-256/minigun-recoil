import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import App, { APP_VERSION } from './App.tsx';
import {
  clearHighScores,
  HIGH_SCORE_STORAGE_KEY,
} from './lib/highScoreStore.ts';
import {
  clearSensitivitySettings,
  loadSensitivitySettings,
  SENSITIVITY_STORAGE_KEY,
} from './lib/sensitivityStore.ts';

describe('App (v0.4.0)', () => {
  beforeEach(() => {
    clearHighScores();
    clearSensitivitySettings();
  });

  it('APP_VERSION は v0.4.0', () => {
    expect(APP_VERSION).toBe('v0.4.0');
  });

  it('タイトルとバージョン、モード/入力方式選択肢を表示する', () => {
    render(<App />);
    expect(screen.getByText('ミニガン反動制御')).toBeInTheDocument();
    expect(screen.getByText('v0.4.0')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '100発' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '15秒' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'マウスロック' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'マウスフリー' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'タッチ' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'スタート' }),
    ).toBeInTheDocument();
    // PC 入力時は cm/360 直接入力＋DPI＋垂直FOVを表示する
    expect(screen.getByLabelText('DPI')).toBeInTheDocument();
    expect(screen.getByLabelText('cm/360')).toBeInTheDocument();
    expect(screen.getByLabelText('垂直FOV')).toBeInTheDocument();
    expect(screen.queryByLabelText('スマホ感度')).not.toBeInTheDocument();
  });

  it('ゲーム換算へ切り替えるとゲーム選択と換算 cm/360 を表示する', () => {
    render(<App />);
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
    fireEvent.click(screen.getByRole('button', { name: 'タッチ' }));
    expect(screen.getByLabelText('スマホ感度')).toBeInTheDocument();
    expect(screen.getByLabelText('垂直FOV')).toBeInTheDocument();
    expect(screen.queryByLabelText('DPI')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('ゲーム')).not.toBeInTheDocument();

    // PC へ戻すと保存されていた PC 設定がそのまま表示される
    fireEvent.click(screen.getByRole('button', { name: 'マウスロック' }));
    expect(screen.getByLabelText('cm/360')).toBeInTheDocument();
    expect(screen.queryByLabelText('スマホ感度')).not.toBeInTheDocument();
  });

  it('感度・FOV変更が localStorage へ保存される', () => {
    render(<App />);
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

  it('モードと入力方式の選択状態が切り替わる', () => {
    render(<App />);
    const timeButton = screen.getByRole('button', { name: '15秒' });
    const touchButton = screen.getByRole('button', { name: 'タッチ' });

    expect(timeButton).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(timeButton);
    expect(timeButton).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(touchButton);
    expect(touchButton).toHaveAttribute('aria-pressed', 'true');
  });

  it('選択中モード×入力方式のベストスコアを小数第3位で表示する', () => {
    localStorage.setItem(
      HIGH_SCORE_STORAGE_KEY,
      JSON.stringify({ 'BURST_100:MOUSE_LOCK': 1234.567 }),
    );
    render(<App />);
    expect(screen.getByText(/1234\.567/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '15秒' }));
    expect(screen.getByText(/ベスト 0\.000/)).toBeInTheDocument();
  });

  it('スタートでプレイ画面（HUD・Canvas）を表示する', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'スタート' }));

    expect(screen.getByLabelText('射撃場')).toBeInTheDocument();
    expect(screen.getByText('0.000')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '戻る' })).toBeInTheDocument();
    expect(screen.getByLabelText('ヒート')).toBeInTheDocument();
  });

  it('15秒モードでは残時間が 15.00s 表示になる', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '15秒' }));
    fireEvent.click(screen.getByRole('button', { name: 'マウスフリー' }));
    fireEvent.click(screen.getByRole('button', { name: 'スタート' }));
    expect(screen.getByText('15.00s')).toBeInTheDocument();
  });

  it('タッチで開始すると HUD にスマホ感度、PCでは cm/360 表示になる', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'タッチ' }));
    fireEvent.click(screen.getByRole('button', { name: 'スタート' }));
    expect(screen.getByLabelText('スマホ感度')).toBeInTheDocument();
  });

  it('戻るボタンでタイトルへ戻る', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'スタート' }));
    fireEvent.click(screen.getByRole('button', { name: '戻る' }));
    expect(
      screen.getByRole('button', { name: 'スタート' }),
    ).toBeInTheDocument();
  });
});
