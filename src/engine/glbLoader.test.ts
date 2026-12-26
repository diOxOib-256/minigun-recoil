import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseGlb } from './glbLoader.ts';

describe('glbLoader', () => {
  it('Colab CLI で生成した public/models/minigun.glb を正常にパースできる', () => {
    const filePath = resolve(process.cwd(), 'public/models/minigun.glb');
    const fileBytes = readFileSync(filePath);
    const buffer = fileBytes.buffer.slice(
      fileBytes.byteOffset,
      fileBytes.byteOffset + fileBytes.byteLength,
    );

    const model = parseGlb(buffer);
    const nodeNames = model.nodes.map((node) => node.name);

    expect(nodeNames).toContain('body');
    expect(nodeNames).toContain('barrels');
    expect(model.totalTriangles).toBe(892);

    for (const node of model.nodes) {
      expect(node.triangles.length).toBeGreaterThan(0);
      for (const tri of node.triangles) {
        expect(Number.isFinite(tri.ax)).toBe(true);
        expect(Number.isFinite(tri.ny)).toBe(true);
        expect(tri.r).toBeGreaterThanOrEqual(0);
        expect(tri.r).toBeLessThanOrEqual(255);
      }
    }
  });

  it('不正ヘッダーや短すぎるバッファを拒否する', () => {
    expect(() => parseGlb(new ArrayBuffer(8))).toThrow();
    const bad = new ArrayBuffer(32);
    new DataView(bad).setUint32(0, 0xdeadbeef, true);
    expect(() => parseGlb(bad)).toThrow();
  });
});
