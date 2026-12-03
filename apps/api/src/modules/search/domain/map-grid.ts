import type { GeoBox } from './geo';

/**
 * The map's clustering grid. SEA-014, SEA-015.
 *
 * Cells are fixed and global: a cell's edges depend only on the zoom, never
 * on the viewport or on what is in it, so moving or resizing the view
 * changes which cells are shown and nothing else. Every cell is a whole
 * number of the display grid's 0.01° cells, aligned with it, so a listing's
 * display point always falls in exactly one cell at every zoom.
 *
 * Three properties make the clusters irreversible:
 *
 * 1. The inputs are display points. A listing that is not shown at its full
 *    address is located by the centre of its 0.01° display cell, which every
 *    listing in that cell shares. No arithmetic over clusters can recover a
 *    position the inputs do not contain.
 * 2. A cluster is placed at its cell's centre, not at its members' mean, so
 *    its position says nothing about where in the cell they are.
 * 3. A cell is counted whole: every member, whether or not the viewport
 *    covers all of the cell. Shifting the viewport edge across a cell in
 *    small steps cannot make a count change at the moment a listing is
 *    crossed.
 */

/** The display grid: one cell is 0.01° of latitude and of longitude. */
export const DISPLAY_CELLS_PER_DEGREE = 100;

/** From this zoom, a viewport may show listings singly, at their display points. */
export const POINT_ZOOM = 15;
export const MAX_ZOOM = 20;

/** How many display cells wide a cluster cell is at `zoom`: a power of two. */
export function clusterSpan(zoom: number): number {
  return 2 ** Math.max(0, POINT_ZOOM - 1 - zoom);
}

export function clusterDegrees(zoom: number): number {
  return clusterSpan(zoom) / DISPLAY_CELLS_PER_DEGREE;
}

/** The cluster cell index of a coordinate, along one axis. */
export function cellIndex(value: number, span: number): number {
  return Math.floor(Math.floor(value * DISPLAY_CELLS_PER_DEGREE + 1e-9) / span);
}

/** The cell's centre, along one axis. */
export function cellCentre(index: number, span: number): number {
  return Math.round((index + 0.5) * span * 1e6) / DISPLAY_CELLS_PER_DEGREE / 1e6;
}

export interface CellRange {
  readonly minLatitudeCell: number;
  readonly maxLatitudeCell: number;
  readonly minLongitudeCell: number;
  readonly maxLongitudeCell: number;
  readonly cells: number;
  /** The box covering every cell the viewport touches, whole. */
  readonly covered: GeoBox;
}

/** Every cell the viewport touches, and the box they cover together. */
export function cellsTouching(box: GeoBox, span: number): CellRange {
  const minLatitudeCell = cellIndex(box.minLatitude, span);
  const maxLatitudeCell = cellIndex(box.maxLatitude, span);
  const minLongitudeCell = cellIndex(box.minLongitude, span);
  const maxLongitudeCell = cellIndex(box.maxLongitude, span);
  const edge = (index: number): number => (index * span) / DISPLAY_CELLS_PER_DEGREE;
  return {
    minLatitudeCell,
    maxLatitudeCell,
    minLongitudeCell,
    maxLongitudeCell,
    cells: (maxLatitudeCell - minLatitudeCell + 1) * (maxLongitudeCell - minLongitudeCell + 1),
    covered: {
      minLatitude: Math.max(-90, edge(minLatitudeCell)),
      minLongitude: Math.max(-180, edge(minLongitudeCell)),
      maxLatitude: Math.min(90, edge(maxLatitudeCell + 1)),
      maxLongitude: Math.min(180, edge(maxLongitudeCell + 1)),
    },
  };
}
