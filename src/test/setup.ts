import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Node >= 25 の実験的 localStorage がグローバルを差し替え、
// jsdom の localStorage が undefined になる環境向けのフォールバック。
// 実際に localStorage が使える環境では何もしない。
function ensureLocalStorage(): void {
  try {
    const existing = (globalThis as { localStorage?: Storage }).localStorage;
    if (existing) {
      // アクセス自体で例外になる環境を弾く
      existing.getItem('__probe__');
      return;
    }
    throw new Error('localStorage unavailable');
  } catch {
    const store = new Map<string, string>();
    const memoryStorage: Storage = {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
      key: (index: number) => Array.from(store.keys())[index] ?? null,
      removeItem: (key: string) => {
        store.delete(key);
      },
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });
  }
}

ensureLocalStorage();

afterEach(() => {
  cleanup();
});
