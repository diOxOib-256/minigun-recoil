import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import HudOverlay from './HudOverlay.tsx';

function renderHud(
  overrides: Partial<Parameters<typeof HudOverlay>[0]> = {},
) {
  const onBack = vi.fn();
  const onRetry = vi.fn();
  render(
    <HudOverlay
      mode="BURST_100"
      inputMethod="MOUSE_LOCK"
      totalScore={123.456}
      lastScore={1.234}
      remainingShots={73}
      remainingSeconds={15}
      heatRatio={0.42}
      hasTriggered
      pointerLocked
      onBack={onBack}
      onRetry={onRetry}
      {...overrides}
    />,
  );
  return { onBack, onRetry };
}

describe('HudOverlay', () => {
  it('100発モード: スコア・+スコア・戻る/リトライ・残弾ゲージ・ヒートゲージがあり感度表示はない', () => {
    renderHud();
    expect(screen.getByLabelText('スコア 123.456')).toBeInTheDocument();
    expect(screen.getByText('+1.234')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '戻る' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'リトライ' })).toBeInTheDocument();
    expect(screen.getByLabelText('残弾 73')).toBeInTheDocument();
    expect(screen.getByLabelText('残弾ゲージ')).toHaveAttribute(
      'aria-valuenow',
      '73',
    );
    expect(screen.getByLabelText('ヒート')).toHaveAttribute(
      'role',
      'progressbar',
    );
    expect(screen.getByLabelText('ヒート')).toHaveAttribute(
      'aria-valuenow',
      '42',
    );
    // 感度は HUD に出さない（PC cm/360 もスマホスライダーもなし）
    expect(screen.queryByText(/cm\/360/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('スマホ感度')).not.toBeInTheDocument();
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
  });

  it('15秒・タッチでも感度スライダーはなく残時間ゲージと 15.00s を出す', () => {
    renderHud({
      mode: 'TIME_15S',
      inputMethod: 'TOUCH_DRAG',
      remainingSeconds: 15,
    });
    expect(screen.getByText('15.00s')).toBeInTheDocument();
    expect(screen.getByLabelText('残時間ゲージ')).toHaveAttribute(
      'aria-valuenow',
      '100',
    );
    expect(screen.queryByLabelText('スマホ感度')).not.toBeInTheDocument();
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    expect(screen.queryByText(/cm\/360/)).not.toBeInTheDocument();
  });

  it('戻る/リトライは onPointerDown で背後へ伝播させない', () => {
    const onBack = vi.fn();
    const onRetry = vi.fn();
    const parentDown = vi.fn();
    render(
      <div onPointerDown={parentDown}>
        <HudOverlay
          mode="BURST_100"
          inputMethod="MOUSE_LOCK"
          totalScore={0}
          lastScore={null}
          remainingShots={100}
          remainingSeconds={15}
          heatRatio={0}
          hasTriggered
          onBack={onBack}
          onRetry={onRetry}
        />
      </div>,
    );
    const back = screen.getByRole('button', { name: '戻る' });
    fireEvent.pointerDown(back);
    expect(parentDown).not.toHaveBeenCalled();
    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'リトライ' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('発射中は Escでリトライ案内を出し、未発射時は発射案内を出す', () => {
    const { unmount } = render(
      <HudOverlay
        mode="BURST_100"
        inputMethod="MOUSE_FREE"
        totalScore={0}
        lastScore={null}
        remainingShots={100}
        remainingSeconds={15}
        heatRatio={0}
        hasTriggered
        shootingLocked
        onBack={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByText('Escでリトライ')).toBeInTheDocument();
    unmount();

    renderHud({ hasTriggered: false, inputMethod: 'MOUSE_FREE' });
    expect(screen.getByText('クリックで発射')).toBeInTheDocument();
  });

  it('タッチ入力の発射中は Escでリトライ を表示せず、中断無効時はリトライ案内ラベルを持つ', () => {
    const { unmount } = render(
      <HudOverlay
        mode="BURST_100"
        inputMethod="TOUCH_DRAG"
        totalScore={0}
        lastScore={null}
        remainingShots={80}
        remainingSeconds={15}
        heatRatio={0.2}
        hasTriggered
        shootingLocked
        onBack={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.queryByText('Escでリトライ')).not.toBeInTheDocument();
    unmount();

    renderHud({ invalidated: true });
    expect(
      screen.getByLabelText('中断のため無効。リトライで最初から'),
    ).toBeInTheDocument();
  });
});
