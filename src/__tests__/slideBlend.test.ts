import { describe, expect, it } from 'vitest';
import {
  createSlideState,
  didCompleteLeftToRightBlend,
  finishSlide,
  startSlide,
  updateSlide,
  type SlideState,
  type TileRect,
} from '../engine/slideBlend';

const RECTS: TileRect[] = [
  { left: 0, right: 100, top: 0, bottom: 80 },
  { left: 110, right: 210, top: 0, bottom: 80 },
  { left: 220, right: 320, top: 0, bottom: 80 },
];

describe('slideBlend state machine', () => {
  it('creates an inactive initial state', () => {
    const state = createSlideState();
    expect(state.isActive).toBe(false);
    expect(state.currentTileIndex).toBeNull();
    expect(state.visitedOrder).toEqual([]);
    expect(state.pullDownTileIndex).toBeNull();
    expect(state.hasMovedBeyondTap).toBe(false);
  });

  it('starts a slide on a tile or on empty space', () => {
    const onTile = startSlide(1, 150, 20);
    expect(onTile.isActive).toBe(true);
    expect(onTile.startTileIndex).toBe(1);
    expect(onTile.currentTileIndex).toBe(1);
    expect(onTile.visitedOrder).toEqual([1]);
    expect(onTile.startX).toBe(150);
    expect(onTile.startY).toBe(20);

    const empty = startSlide(null, 105, 20);
    expect(empty.isActive).toBe(true);
    expect(empty.startTileIndex).toBeNull();
    expect(empty.currentTileIndex).toBeNull();
    expect(empty.visitedOrder).toEqual([]);
  });

  it('does nothing when inactive', () => {
    const state = createSlideState();
    const result = updateSlide(state, { x: 150, y: 20, tileRects: RECTS });
    expect(result.nextState).toBe(state);
    expect(result.triggerTileIndex).toBeNull();
    expect(result.isPullingDown).toBe(false);
  });

  it('triggers entering a new tile and collects visited order', () => {
    let state = startSlide(0, 50, 20);
    expect(state.visitedOrder).toEqual([0]);

    let result = updateSlide(state, { x: 150, y: 20, tileRects: RECTS });
    expect(result.triggerTileIndex).toBe(1);
    expect(result.isPullingDown).toBe(false);
    state = result.nextState;
    expect(state.currentTileIndex).toBe(1);
    expect(state.visitedOrder).toEqual([0, 1]);

    result = updateSlide(state, { x: 260, y: 20, tileRects: RECTS });
    expect(result.triggerTileIndex).toBe(2);
    state = result.nextState;
    expect(state.visitedOrder).toEqual([0, 1, 2]);
    expect(state.hasMovedBeyondTap).toBe(true);
  });

  it('does not re-trigger while staying inside the current tile', () => {
    let state = startSlide(0, 50, 20);
    const result = updateSlide(state, { x: 80, y: 22, tileRects: RECTS });
    expect(result.triggerTileIndex).toBeNull();
    state = result.nextState;
    expect(state.visitedOrder).toEqual([0]);
    expect(state.currentTileIndex).toBe(0);
  });

  it('applies horizontal hysteresis before switching tiles', () => {
    // Start on tile 0 (0..100), hysteresis 12px means up to x=112 stays on tile 0.
    let state = startSlide(0, 50, 20);
    let result = updateSlide(state, { x: 106, y: 20, tileRects: RECTS });
    expect(result.triggerTileIndex).toBeNull();
    expect(result.nextState.currentTileIndex).toBe(0);
    state = result.nextState;

    result = updateSlide(state, { x: 112, y: 20, tileRects: RECTS });
    expect(result.triggerTileIndex).toBeNull();
    expect(result.nextState.currentTileIndex).toBe(0);
    state = result.nextState;

    result = updateSlide(state, { x: 113, y: 20, tileRects: RECTS });
    expect(result.triggerTileIndex).toBe(1);
    expect(result.nextState.currentTileIndex).toBe(1);
    state = result.nextState;

    // Now on tile 1 (110..210): up to x=222 stays on tile 1, even though tile 2 starts at 220.
    result = updateSlide(state, { x: 222, y: 20, tileRects: RECTS });
    expect(result.triggerTileIndex).toBeNull();
    expect(result.nextState.currentTileIndex).toBe(1);
    state = result.nextState;

    result = updateSlide(state, { x: 223, y: 20, tileRects: RECTS });
    expect(result.triggerTileIndex).toBe(2);
    expect(result.nextState.currentTileIndex).toBe(2);
    expect(result.nextState.visitedOrder).toEqual([0, 1, 2]);
  });

  it('supports custom hysteresis', () => {
    const state = startSlide(0, 50, 20);
    const result = updateSlide(state, {
      x: 113,
      y: 20,
      tileRects: RECTS,
      hysteresisPx: 2,
    });
    expect(result.triggerTileIndex).toBe(1);
  });

  it('allows moving into a gap and records the next tile again', () => {
    // Move from tile 0, into the gap, then back onto tile 0.
    let state = startSlide(0, 50, 20);
    let result = updateSlide(state, { x: 105, y: 20, tileRects: RECTS, hysteresisPx: 0 });
    expect(result.triggerTileIndex).toBeNull();
    expect(result.nextState.currentTileIndex).toBeNull();
    state = result.nextState;

    result = updateSlide(state, { x: 60, y: 20, tileRects: RECTS });
    expect(result.triggerTileIndex).toBe(0);
    expect(result.nextState.currentTileIndex).toBe(0);
    expect(result.nextState.visitedOrder).toEqual([0, 0]);
  });

  it('detects a downward pull beyond 44px on the starting tile', () => {
    let state = startSlide(1, 150, 20);
    let result = updateSlide(state, { x: 150, y: 64, tileRects: RECTS });
    expect(result.isPullingDown).toBe(false);
    expect(result.nextState.pullDownTileIndex).toBeNull();
    state = result.nextState;

    result = updateSlide(state, { x: 150, y: 65, tileRects: RECTS });
    expect(result.isPullingDown).toBe(true);
    expect(result.triggerTileIndex).toBeNull();
    expect(result.nextState.pullDownTileIndex).toBe(1);
    expect(result.nextState.pullDownDeltaY).toBe(45);
  });

  it('does not pull down when the slide did not start on a tile', () => {
    const state = startSlide(null, 105, 20);
    const result = updateSlide(state, { x: 105, y: 120, tileRects: RECTS });
    expect(result.isPullingDown).toBe(false);
    expect(result.nextState.pullDownTileIndex).toBeNull();
  });

  it('suppresses triggers while pulling down to remove', () => {
    let state = startSlide(0, 50, 20);
    let result = updateSlide(state, { x: 50, y: 80, tileRects: RECTS });
    expect(result.isPullingDown).toBe(true);
    state = result.nextState;

    result = updateSlide(state, { x: 150, y: 80, tileRects: RECTS });
    expect(result.triggerTileIndex).toBeNull();
    expect(result.nextState.currentTileIndex).toBe(0);
    expect(result.nextState.visitedOrder).toEqual([0]);
    expect(result.nextState.pullDownTileIndex).toBe(0);
  });
});

describe('didCompleteLeftToRightBlend', () => {
  it('requires at least two tiles', () => {
    expect(didCompleteLeftToRightBlend([0], 1)).toBe(false);
    expect(didCompleteLeftToRightBlend([], 3)).toBe(false);
  });

  it('accepts valid left-to-right completion orders', () => {
    expect(didCompleteLeftToRightBlend([0, 1], 2)).toBe(true);
    expect(didCompleteLeftToRightBlend([0, 1, 2], 3)).toBe(true);
    expect(didCompleteLeftToRightBlend([0, 1, 0, 1, 2], 3)).toBe(true);
    expect(didCompleteLeftToRightBlend([2, 1, 0, 1, 2], 3)).toBe(true);
    expect(didCompleteLeftToRightBlend([1, 0, 1], 2)).toBe(true);
  });

  it('rejects incomplete or out-of-order completion orders', () => {
    expect(didCompleteLeftToRightBlend([2, 1, 0], 3)).toBe(false);
    expect(didCompleteLeftToRightBlend([0, 2], 3)).toBe(false);
    expect(didCompleteLeftToRightBlend([0, 1], 3)).toBe(false);
    expect(didCompleteLeftToRightBlend([0, 1, 2, 1], 3)).toBe(false);
    expect(didCompleteLeftToRightBlend([1, 2], 3)).toBe(false);
  });
});

describe('finishSlide', () => {
  function slideThroughAll(): SlideState {
    let state = startSlide(0, 50, 20);
    state = updateSlide(state, { x: 150, y: 20, tileRects: RECTS }).nextState;
    state = updateSlide(state, { x: 260, y: 20, tileRects: RECTS }).nextState;
    return state;
  }

  it('completes a full left-to-right blend', () => {
    const result = finishSlide(slideThroughAll(), 3);
    expect(result.completedFullBlend).toBe(true);
    expect(result.shouldRemoveTileIndex).toBeNull();
    expect(result.wasTap).toBe(false);
  });

  it('does not complete a partial slide', () => {
    let state = startSlide(0, 50, 20);
    state = updateSlide(state, { x: 150, y: 20, tileRects: RECTS }).nextState;
    const result = finishSlide(state, 3);
    expect(result.completedFullBlend).toBe(false);
    expect(result.wasTap).toBe(false);
  });

  it('treats a small movement as a tap and not a blend', () => {
    let state = startSlide(1, 150, 20);
    const update = updateSlide(state, { x: 154, y: 23, tileRects: RECTS });
    expect(update.triggerTileIndex).toBeNull();
    state = update.nextState;
    expect(state.hasMovedBeyondTap).toBe(false);

    const result = finishSlide(state, 3);
    expect(result.wasTap).toBe(true);
    expect(result.completedFullBlend).toBe(false);
    expect(result.shouldRemoveTileIndex).toBeNull();
  });

  it('flags a tap beyond the threshold as moved', () => {
    const state = startSlide(1, 150, 20);
    const update = updateSlide(state, { x: 170, y: 20, tileRects: RECTS });
    expect(update.nextState.hasMovedBeyondTap).toBe(true);
    const result = finishSlide(update.nextState, 3);
    expect(result.wasTap).toBe(false);
  });

  it('returns removal index after a pull-down gesture', () => {
    let state = startSlide(1, 150, 20);
    state = updateSlide(state, { x: 150, y: 80, tileRects: RECTS }).nextState;
    const result = finishSlide(state, 3);
    expect(result.shouldRemoveTileIndex).toBe(1);
    expect(result.completedFullBlend).toBe(false);
    expect(result.wasTap).toBe(false);
  });

  it('handles inactive state safely', () => {
    const result = finishSlide(createSlideState(), 3);
    expect(result.completedFullBlend).toBe(false);
    expect(result.shouldRemoveTileIndex).toBeNull();
    expect(result.wasTap).toBe(false);
  });
});
