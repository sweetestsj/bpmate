export const MIN_SCALE = 1;
export const MAX_SCALE = 6;
export const DEFAULT_DOUBLE_TAP_SCALE = 2.5;
export const ZOOMED_EPSILON = 0.01;

export function isViewportZoomed(scale: number): boolean {
  return Number.isFinite(scale) && scale > MIN_SCALE + ZOOMED_EPSILON;
}

export interface ViewportTransform {
  scale: number;
  x: number;
  y: number;
}

export interface ViewportPoint {
  x: number;
  y: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export const IDENTITY_TRANSFORM: Readonly<ViewportTransform> = {
  scale: MIN_SCALE,
  x: 0,
  y: 0,
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function isValidViewport(viewport: ViewportSize): boolean {
  return (
    Number.isFinite(viewport.width) &&
    Number.isFinite(viewport.height) &&
    viewport.width > 0 &&
    viewport.height > 0
  );
}

function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) {
    return MIN_SCALE;
  }
  if (scale <= MIN_SCALE) {
    return MIN_SCALE;
  }
  if (scale >= MAX_SCALE) {
    return MAX_SCALE;
  }
  return scale;
}

function clampAxis(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (value <= min) {
    return normalizeZero(min);
  }
  if (value >= max) {
    return normalizeZero(max);
  }
  return normalizeZero(value);
}

export function createViewportTransform(): ViewportTransform {
  return { scale: MIN_SCALE, x: 0, y: 0 };
}

export function clampTransform(
  transform: ViewportTransform,
  viewport: ViewportSize,
): ViewportTransform {
  if (!isValidViewport(viewport)) {
    return createViewportTransform();
  }

  const scale = clampScale(transform.scale);
  const minX = viewport.width * (1 - scale);
  const minY = viewport.height * (1 - scale);

  return {
    scale,
    x: clampAxis(transform.x, minX, 0),
    y: clampAxis(transform.y, minY, 0),
  };
}

export function zoomAtPoint(
  transform: ViewportTransform,
  targetScale: number,
  focalPoint: ViewportPoint,
  viewport: ViewportSize,
): ViewportTransform {
  if (!isValidViewport(viewport)) {
    return createViewportTransform();
  }

  const current = clampTransform(transform, viewport);
  if (!Number.isFinite(targetScale)) {
    return current;
  }

  const nextScale = clampScale(targetScale);
  const px = Number.isFinite(focalPoint.x) ? focalPoint.x : viewport.width / 2;
  const py = Number.isFinite(focalPoint.y) ? focalPoint.y : viewport.height / 2;

  const ratio = nextScale / current.scale;
  const nextX = px - (px - current.x) * ratio;
  const nextY = py - (py - current.y) * ratio;

  return clampTransform(
    {
      scale: nextScale,
      x: nextX,
      y: nextY,
    },
    viewport,
  );
}

export function panBy(
  transform: ViewportTransform,
  deltaX: number,
  deltaY: number,
  viewport: ViewportSize,
): ViewportTransform {
  if (!isValidViewport(viewport)) {
    return createViewportTransform();
  }

  const current = clampTransform(transform, viewport);
  const dx = Number.isFinite(deltaX) ? deltaX : 0;
  const dy = Number.isFinite(deltaY) ? deltaY : 0;

  return clampTransform(
    {
      scale: current.scale,
      x: current.x + dx,
      y: current.y + dy,
    },
    viewport,
  );
}

export function doubleTapToggle(
  transform: ViewportTransform,
  focalPoint: ViewportPoint,
  viewport: ViewportSize,
  zoomScale: number = DEFAULT_DOUBLE_TAP_SCALE,
): ViewportTransform {
  if (!isValidViewport(viewport)) {
    return createViewportTransform();
  }

  const current = clampTransform(transform, viewport);
  if (isViewportZoomed(current.scale)) {
    return createViewportTransform();
  }

  const safeZoomScale = Number.isFinite(zoomScale)
    ? Math.max(MIN_SCALE, Math.min(MAX_SCALE, zoomScale))
    : DEFAULT_DOUBLE_TAP_SCALE;

  return zoomAtPoint(current, safeZoomScale, focalPoint, viewport);
}

export function transformSignature(transform: ViewportTransform): string {
  const scale = Number.isFinite(transform.scale) ? clampScale(transform.scale) : MIN_SCALE;
  const x = Number.isFinite(transform.x) ? transform.x : 0;
  const y = Number.isFinite(transform.y) ? transform.y : 0;

  const sFmt = normalizeZero(Number(scale.toFixed(4))).toFixed(4);
  const xFmt = normalizeZero(Number(x.toFixed(2))).toFixed(2);
  const yFmt = normalizeZero(Number(y.toFixed(2))).toFixed(2);

  return `${sFmt}:${xFmt}:${yFmt}`;
}
