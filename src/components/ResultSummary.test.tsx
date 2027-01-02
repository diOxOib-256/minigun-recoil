import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ResultSummary from './ResultSummary.tsx';
import { createShotRecord, summarizeRun } from '../engine/scoringEngine.ts';
import type { RunSummary } from '../types/scoreAttack.ts';

function makeSummary(): RunSummary {
  const shots = [
    createShotRecord(0, 0, 0, 0),
    createShotRecord(1, 100, 50, 0),
    createShotRecord(2, 200, 500, 0),
  ];
  return summarizeRun({
    mode: 'BURST_100',
    inputMethod: 'MOUSE_FREE',
    shots,
  });
}

describe('ResultSummary', () => {
  it('背景は実際の訓練場Canvasを使い金属パネルに収める', () => {
    const { container } = render(
      <ResultSummary
        summary={makeSummary()}
        isNewBest={false}
        onRetry={vi.fn()}
        onTitle={vi.fn()}
      />,
    );
    expect(container.querySelectorAll('canvas[aria-label="射撃場"]')).toHaveLength(1);
    expect(container.querySelector('.metal-panel')).not.toBeNull();
    const main = container.querySelector('main');
    expect(main).toHaveClass('h-full', 'overflow-y-auto');
  });

  it('累計スコアを小数第3位で表示し、統計とSVG着弾点を表示する', () => {
    const summary = makeSummary();
    const { container } = render(
      <ResultSummary
        summary={summary}
        isNewBest={false}
        onRetry={vi.fn()}
        onTitle={vi.fn()}
      />,
    );

    expect(
      screen.getByText(summary.totalScore.toFixed(3)),
    ).toBeInTheDocument();
    expect(screen.queryByText('NEW BEST')).not.toBeInTheDocument();
    // 精度 66.7% / 平均誤差 / ブルズアイ 1
    expect(screen.getByText('66.7%')).toBeInTheDocument();
    expect(screen.getByText(/px/)).toBeInTheDocument();
    expect(screen.getByLabelText('着弾散らばり')).toBeInTheDocument();

    const dots = container.querySelectorAll('[data-shot-index]');
    expect(dots).toHaveLength(summary.shots.length);
  });

  it('自己ベスト更新時はNEW BESTバッジを表示する', () => {
    render(
      <ResultSummary
        summary={makeSummary()}
        isNewBest
        onRetry={vi.fn()}
        onTitle={vi.fn()}
      />,
    );
    expect(screen.getByText('NEW BEST')).toBeInTheDocument();
  });

  it('ボタンはリトライとタイトルのみでX共有はリンクで残る', () => {
    render(
      <ResultSummary
        summary={makeSummary()}
        isNewBest={false}
        onRetry={vi.fn()}
        onTitle={vi.fn()}
      />,
    );
    expect(
      screen.getAllByRole('button').map((button) => button.textContent),
    ).toEqual(['リトライ', 'タイトル']);
    expect(screen.getByRole('link', { name: 'Xで共有' })).toBeInTheDocument();
  });

  it('Xで共有リンクがスコア・モード入りの投稿URLを新タブで開く', () => {
    const summary = makeSummary();
    render(
      <ResultSummary
        summary={summary}
        isNewBest={false}
        onRetry={vi.fn()}
        onTitle={vi.fn()}
      />,
    );
    const link = screen.getByRole('link', { name: 'Xで共有' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    const href = new URL(link.getAttribute('href') ?? '');
    expect(href.origin + href.pathname).toBe('https://x.com/intent/post');
    const text = href.searchParams.get('text') ?? '';
    // 段落構成: スコア帯の見出し（100発は <3000 で low）／モードとスコア／正URL／ハッシュタグ（空行区切り）
    expect(text.split('\n\n')).toEqual([
      '暴れるミニガンに完全敗北！！天井を蜂の巣にして終わったんだが、誰か敵をとってくれ！！',
      `【100発モード】スコア ${summary.totalScore.toFixed(3)}`,
      `https://minigun-recoil.kuma6box.com/?s=${summary.totalScore.toFixed(3)}&m=burst100`,
      '#ミニガン反動制御 #スコアアタック #ブラウザゲーム',
    ]);
    // 共有先は workers.dev や表示中の origin ではなく正サブドメインに統一する
    expect(text).not.toContain('workers.dev');
    expect(text).not.toContain(window.location.origin);
  });

  it('リトライとタイトルのボタンを押下できる', () => {
    const onRetry = vi.fn();
    const onTitle = vi.fn();
    render(
      <ResultSummary
        summary={makeSummary()}
        isNewBest={false}
        onRetry={onRetry}
        onTitle={onTitle}
      />,
    );
    expect(screen.getByText('リトライ')).toHaveClass('metal-btn--primary');
    fireEvent.click(screen.getByText('リトライ'));
    fireEvent.click(screen.getByText('タイトル'));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onTitle).toHaveBeenCalledOnce();
  });
});

describe('ResultSummary ベスト差分表示', () => {
  it('ベスト未満なら負の差分とBESTを表示する', () => {
    const summary = makeSummary();
    render(
      <ResultSummary
        summary={summary}
        isNewBest={false}
        previousBest={summary.totalScore + 100}
        onRetry={vi.fn()}
        onTitle={vi.fn()}
      />,
    );
    expect(screen.getByText('-100.000')).toBeInTheDocument();
    expect(
      screen.getByLabelText(
        `ベスト ${(summary.totalScore + 100).toFixed(3)}`,
      ),
    ).toBeInTheDocument();
  });

  it('新ベストならNEW BESTと正の差分、BESTは新スコアを表示する', () => {
    const summary = makeSummary();
    render(
      <ResultSummary
        summary={summary}
        isNewBest
        previousBest={Math.max(0, summary.totalScore - 50)}
        onRetry={vi.fn()}
        onTitle={vi.fn()}
      />,
    );
    expect(screen.getByText('NEW BEST')).toBeInTheDocument();
    expect(screen.getByText('+50.000')).toBeInTheDocument();
  });

  it('previousBest省略時は差分を表示しない', () => {
    render(
      <ResultSummary
        summary={makeSummary()}
        isNewBest={false}
        onRetry={vi.fn()}
        onTitle={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText(/^ベストとの差/)).not.toBeInTheDocument();
  });
});
