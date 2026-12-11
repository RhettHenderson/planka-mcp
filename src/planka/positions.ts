/** Planka spaces sibling positions by this gap (server/constants.js POSITION_GAP). */
export const POSITION_GAP = 65536;

export type Placement = 'top' | 'bottom';

/**
 * Position for a new item placed at the top or bottom of its siblings.
 * Planka re-spaces siblings itself when positions get too close, so halving
 * the smallest position is safe for "top".
 */
export function positionFor(placement: Placement, siblingPositions: Array<number | null>): number {
  const positions = siblingPositions.filter((p): p is number => typeof p === 'number');
  if (positions.length === 0) return POSITION_GAP;

  if (placement === 'top') {
    return Math.min(...positions) / 2;
  }
  return Math.max(...positions) + POSITION_GAP;
}

/** Positions for `count` items appended after existing siblings, in order. */
export function appendPositions(count: number, siblingPositions: Array<number | null>): number[] {
  const start = positionFor('bottom', siblingPositions);
  return Array.from({ length: count }, (_, i) => start + i * POSITION_GAP);
}
