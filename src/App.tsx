export const APP_VERSION = 'v0.1.0';

/**
 * プレースホルダー画面（Step 1）。
 * 本画面は Step 2 でゲーム画面に置き換える。
 */
export default function App() {
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-4 bg-slate-950 px-6 py-16 text-center text-slate-100">
      <p className="text-sm tracking-widest text-amber-400">{APP_VERSION}</p>
      <h1 className="text-3xl font-bold sm:text-4xl">
        ミニガン反動制御 — 精密スコアアタック
      </h1>
      <p className="max-w-md text-sm leading-relaxed text-slate-400">
        基盤・調整定数・純粋エンジンは実装済みです。ゲーム画面は次のステップで実装します。
      </p>
    </main>
  );
}
