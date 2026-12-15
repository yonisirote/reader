export interface TileRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface SlideState {
  isActive: boolean;
  startX: number;
  startY: number;
  startTileIndex: number | null;
  currentTileIndex: number | null;
  visitedOrder: number[];
  pullDownTileIndex: number | null;
  pullDownDeltaY: number;
  hasMovedBeyondTap: boolean;
}

export const DEFAULT_HYSTERESIS_PX = 12;
export const DEFAULT_REMOVE_PULL_DOWN_PX = 44;
export const DEFAULT_TAP_THRESHOLD_PX = 10;

export function createSlideState(): SlideState {
  return {
    isActive: false,
    startX: 0,
    startY: 0,
    startTileIndex: null,
    currentTileIndex: null,
    visitedOrder: [],
    pullDownTileIndex: null,
    pullDownDeltaY: 0,
    hasMovedBeyondTap: false,
  };
}

export function startSlide(tileIndex: number | null, x: number, y: number): SlideState {
  return {
    isActive: true,
    startX: x,
    startY: y,
    startTileIndex: tileIndex,
    currentTileIndex: tileIndex,
    visitedOrder: tileIndex !== null ? [tileIndex] : [],
    pullDownTileIndex: null,
    pullDownDeltaY: 0,
    hasMovedBeyondTap: false,
  };
}

function findTileIndexAtX(tileRects: TileRect[], x: number): number | null {
  for (let i = 0; i < tileRects.length; i++) {
    const rect = tileRects[i];
    if (x >= rect.left && x <= rect.right) {
      return i;
    }
  }
  return null;
}

export function updateSlide(
  state: SlideState,
  params: {
    x: number;
    y: number;
    tileRects: TileRect[];
    hysteresisPx?: number;
    removePullDownPx?: number;
    tapThresholdPx?: number;
  },
): { nextState: SlideState; triggerTileIndex: number | null; isPullingDown: boolean } {
  const {
    x,
    y,
    tileRects,
    hysteresisPx = DEFAULT_HYSTERESIS_PX,
    removePullDownPx = DEFAULT_REMOVE_PULL_DOWN_PX,
    tapThresholdPx = DEFAULT_TAP_THRESHOLD_PX,
  } = params;

  if (!state.isActive) {
    return { nextState: state, triggerTileIndex: null, isPullingDown: false };
  }

  const dx = x - state.startX;
  const dy = y - state.startY;
  const hasMovedBeyondTap =
    state.hasMovedBeyondTap || Math.hypot(dx, dy) > tapThresholdPx;

  // Downward pull on the starting tile stages it for removal from the tray,
  // unless the user already started sliding horizontally across multiple tiles.
  const isPullingDown =
    state.pullDownTileIndex !== null ||
    (state.startTileIndex !== null &&
      state.visitedOrder.length <= 1 &&
      dy > removePullDownPx &&
      dy > Math.abs(dx) * 1.2);

  if (isPullingDown) {
    const nextState: SlideState = {
      ...state,
      hasMovedBeyondTap,
      pullDownTileIndex: state.startTileIndex,
      pullDownDeltaY: dy,
    };
    return { nextState, triggerTileIndex: null, isPullingDown: true };
  }

  let nextTileIndex: number | null;
  let triggerTileIndex: number | null = null;
  const visitedOrder = [...state.visitedOrder];

  if (state.currentTileIndex !== null && tileRects[state.currentTileIndex]) {
    const currentRect = tileRects[state.currentTileIndex];
    const withinHysteresis =
      x >= currentRect.left - hysteresisPx && x <= currentRect.right + hysteresisPx;
    if (withinHysteresis) {
      nextTileIndex = state.currentTileIndex;
    } else {
      nextTileIndex = findTileIndexAtX(tileRects, x);
    }
  } else {
    nextTileIndex = findTileIndexAtX(tileRects, x);
  }

  if (nextTileIndex !== null && nextTileIndex !== state.currentTileIndex) {
    triggerTileIndex = nextTileIndex;
    visitedOrder.push(nextTileIndex);
  }

  const nextState: SlideState = {
    ...state,
    currentTileIndex: nextTileIndex,
    visitedOrder,
    pullDownTileIndex: null,
    pullDownDeltaY: 0,
    hasMovedBeyondTap,
  };
  return { nextState, triggerTileIndex, isPullingDown: false };
}

export function didCompleteLeftToRightBlend(
  visitedOrder: number[],
  totalTiles: number,
): boolean {
  if (totalTiles < 2) return false;
  if (visitedOrder.length === 0) return false;
  if (visitedOrder[visitedOrder.length - 1] !== totalTiles - 1) return false;

  let nextExpected = 0;
  for (const index of visitedOrder) {
    if (index === nextExpected) {
      nextExpected++;
      if (nextExpected === totalTiles) {
        return true;
      }
    }
  }
  return false;
}

export function finishSlide(
  state: SlideState,
  totalTiles: number,
): {
  completedFullBlend: boolean;
  shouldRemoveTileIndex: number | null;
  wasTap: boolean;
} {
  if (!state.isActive) {
    return { completedFullBlend: false, shouldRemoveTileIndex: null, wasTap: false };
  }

  const shouldRemoveTileIndex = state.pullDownTileIndex;
  const wasTap = !state.hasMovedBeyondTap && state.pullDownTileIndex === null;
  const completedFullBlend =
    state.pullDownTileIndex === null &&
    didCompleteLeftToRightBlend(state.visitedOrder, totalTiles);

  return { completedFullBlend, shouldRemoveTileIndex, wasTap };
}
