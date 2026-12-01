/**
 * Call screen geometry: how many columns the grid gets, and how a camera
 * picture sits in its tile — so faces aren't cut off on phones, where the
 * space is tall and the cameras of people on computers are wide.
 */

/** Camera pictures are mostly 4:3 (browsers' default capture size). */
const CAMERA_ASPECT = 4 / 3;

/**
 * Columns for `count` equal tiles in a `width`×`height` area (`gap` between
 * them): the choice that shows a 4:3 camera picture largest — e.g. side by
 * side on a computer, stacked on a phone held upright. Ties go to fewer
 * columns.
 */
export const bestColumns = (count: number, width: number, height: number, gap: number): number => {
  if (count <= 1 || width <= 0 || height <= 0) return 1;
  let best = 1;
  let bestScale = -1;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const cellWidth = (width - gap * (cols - 1)) / cols;
    const cellHeight = (height - gap * (rows - 1)) / rows;
    if (cellWidth <= 0 || cellHeight <= 0) continue;
    const scale = Math.min(cellWidth / CAMERA_ASPECT, cellHeight);
    if (scale > bestScale + 0.5) {
      best = cols;
      bestScale = scale;
    }
  }
  return best;
};

/** A camera fills its whole tile (cropping the rest) while at least this share of the picture stays visible… */
export const FILL_MIN_VISIBLE = 0.6;
/** …otherwise it is shown in the largest centred box that keeps at least this share visible. */
export const BOX_MIN_VISIBLE = 0.7;

/** The share of a `source`-aspect picture visible when it covers a `tile`-aspect box. */
export const visibleShare = (tileAspect: number, sourceAspect: number) => Math.min(tileAspect, sourceAspect) / Math.max(tileAspect, sourceAspect);

/**
 * Where a camera picture goes in its tile: null = fill the tile (object-fit
 * cover); otherwise the size of a centred box to cover instead, for tiles
 * whose shape differs too much from the picture's (a wide camera in a tall
 * phone tile, a portrait phone camera in a wide tile). Shared screens are
 * always shown whole instead (object-fit contain), not through this.
 */
export const cameraBox = (tileWidth: number, tileHeight: number, videoWidth: number, videoHeight: number): { width: number; height: number } | null => {
  if (tileWidth <= 0 || tileHeight <= 0 || videoWidth <= 0 || videoHeight <= 0) return null;
  const tile = tileWidth / tileHeight;
  const source = videoWidth / videoHeight;
  if (visibleShare(tile, source) >= FILL_MIN_VISIBLE) return null;
  // As close to the tile's shape as allowed while cropping at most 1 - BOX_MIN_VISIBLE of the picture.
  const aspect = tile > source ? source / BOX_MIN_VISIBLE : source * BOX_MIN_VISIBLE;
  return tile > aspect
    ? { width: Math.round(tileHeight * aspect), height: Math.round(tileHeight) }
    : { width: Math.round(tileWidth), height: Math.round(tileWidth / aspect) };
};
