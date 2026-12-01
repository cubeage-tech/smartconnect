import { describe, expect, it } from 'vitest';
import { bestColumns, BOX_MIN_VISIBLE, cameraBox, visibleShare } from './callLayout';

describe('bestColumns', () => {
  it('keeps the computer layouts: side by side for two, 2×2 for three or four, three columns for five or six', () => {
    expect(bestColumns(2, 1408, 740, 12)).toBe(2);
    expect(bestColumns(3, 1408, 740, 12)).toBe(2);
    expect(bestColumns(4, 1408, 740, 12)).toBe(2);
    expect(bestColumns(5, 1408, 740, 12)).toBe(3);
    expect(bestColumns(6, 1408, 740, 12)).toBe(3);
  });

  it('stacks tiles on a phone held upright, instead of tall narrow columns', () => {
    expect(bestColumns(2, 358, 610, 12)).toBe(1);
    expect(bestColumns(3, 358, 610, 12)).toBe(1);
    expect(bestColumns(4, 358, 610, 12)).toBe(1);
  });

  it('puts tiles side by side on a phone held sideways', () => {
    expect(bestColumns(2, 820, 250, 12)).toBe(2);
    expect(bestColumns(4, 820, 250, 12)).toBe(4);
  });

  it('one tile, or nothing measured yet: one column', () => {
    expect(bestColumns(1, 1000, 500, 12)).toBe(1);
    expect(bestColumns(3, 0, 0, 12)).toBe(1);
  });
});

describe('cameraBox', () => {
  it('fills the tile when most of the picture stays visible (computer tiles: unchanged)', () => {
    expect(cameraBox(698, 735, 640, 480)).toBeNull(); // two people side by side
    expect(cameraBox(698, 362, 640, 480)).toBeNull(); // 2×2
    expect(cameraBox(358, 299, 640, 480)).toBeNull(); // two stacked on a phone
  });

  it('a wide camera in a tall tile: a centred box that keeps at least 70% of the picture', () => {
    const box = cameraBox(358, 531, 640, 480)!;
    expect(box.width).toBe(358);
    expect(box.height).toBeLessThan(531);
    expect(visibleShare(box.width / box.height, 640 / 480)).toBeGreaterThanOrEqual(BOX_MIN_VISIBLE - 0.01);
  });

  it('a portrait phone camera in a wide tile: a centred box that keeps at least 70% of the picture', () => {
    const box = cameraBox(358, 144, 480, 640)!;
    expect(box.height).toBe(144);
    expect(box.width).toBeLessThan(358);
    expect(visibleShare(box.width / box.height, 480 / 640)).toBeGreaterThanOrEqual(BOX_MIN_VISIBLE - 0.01);
  });

  it('before the picture size is known: fill the tile', () => {
    expect(cameraBox(358, 531, 0, 0)).toBeNull();
  });
});
