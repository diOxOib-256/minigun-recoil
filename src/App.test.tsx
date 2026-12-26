import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import App, { APP_VERSION } from './App.tsx';
import {
  clearHighScores,
  HIGH_SCORE_STORAGE_KEY,
} from './lib/highScoreStore.ts';

describe('App (v0.2.0)', () => {
  beforeEach(() => {
    clearHighScores();
  });

  it('APP_VERSION は v0.2.0', () => {
    expect(APP_VERSION).toBe('v0.2.0');
  });

  it('タイトルとバージョン、モード/入力方式選択肢を表示する', () => {
    render(<App />);
    expect(screen.getByText('ミニガン反動制御')).toBeInTheDocument();
    expect(screen.getByText('v0.2.0')).toBeInTheDocument();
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
    expect(screen.getByLabelText('感度')).toBeInTheDocument();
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

  it('戻るボタンでタイトルへ戻る', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'スタート' }));
    fireEvent.click(screen.getByRole('button', { name: '戻る' }));
    expect(
      screen.getByRole('button', { name: 'スタート' }),
    ).toBeInTheDocument();
  });
});
