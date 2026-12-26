import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import App, { APP_VERSION } from './App.tsx';

describe('App (placeholder)', () => {
  it('APP_VERSION は v0.1.0', () => {
    expect(APP_VERSION).toBe('v0.1.0');
  });

  it('タイトルとバージョンを表示する', () => {
    render(<App />);
    expect(screen.getByText('ミニガン反動制御 — 精密スコアアタック')).toBeInTheDocument();
    expect(screen.getByText('v0.1.0')).toBeInTheDocument();
  });
});
