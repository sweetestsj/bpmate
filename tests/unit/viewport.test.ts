import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DOUBLE_TAP_SCALE,
  IDENTITY_TRANSFORM,
  MAX_SCALE,
  MIN_SCALE,
  ZOOMED_EPSILON,
  clampTransform,
  createViewportTransform,
  doubleTapToggle,
  isViewportZoomed,
  panBy,
  transformSignature,
  zoomAtPoint,
  type ViewportSize,
} from '../../src/core';

const VIEWPORT: ViewportSize = { width: 400, height: 300 };

describe('viewport pinch-zoom & pan math', () => {
  it('enforces scale bounds and identity defaults', () => {
    expect(MIN_SCALE).toBe(1);
    expect(MAX_SCALE).toBe(6);
    expect(createViewportTransform()).toEqual(IDENTITY_TRANSFORM);

    expect(clampTransform({ scale: 0.2, x: -50, y: -50 }, VIEWPORT)).toEqual({
      scale: 1,
      x: 0,
      y: 0,
    });
    expect(clampTransform({ scale: 20, x: 50, y: 50 }, VIEWPORT)).toEqual({
      scale: 6,
      x: 0,
      y: 0,
    });
    expect(clampTransform({ scale: 2, x: -1000, y: -1000 }, VIEWPORT)).toEqual({
      scale: 2,
      x: -400,
      y: -300,
    });
  });

  it('zooms around focal point accurately and clamps cleanly', () => {
    const start = createViewportTransform();
    const centerZoom = zoomAtPoint(start, 2, { x: 200, y: 150 }, VIEWPORT);
    expect(centerZoom).toEqual({ scale: 2, x: -200, y: -150 });

    const topLeftZoom = zoomAtPoint(start, 3, { x: 0, y: 0 }, VIEWPORT);
    expect(topLeftZoom).toEqual({ scale: 3, x: 0, y: 0 });

    const bottomRightZoom = zoomAtPoint(start, 2, { x: 400, y: 300 }, VIEWPORT);
    expect(bottomRightZoom).toEqual({ scale: 2, x: -400, y: -300 });
  });

  it('pans cleanly within bounds and stays locked at scale 1', () => {
    const base = createViewportTransform();
    expect(panBy(base, -50, -50, VIEWPORT)).toEqual({ scale: 1, x: 0, y: 0 });

    const zoomed = zoomAtPoint(base, 2, { x: 200, y: 150 }, VIEWPORT);
    expect(panBy(zoomed, 50, -40, VIEWPORT)).toEqual({ scale: 2, x: -150, y: -190 });
    expect(panBy(zoomed, 1000, 1000, VIEWPORT)).toEqual({ scale: 2, x: 0, y: 0 });
    expect(panBy(zoomed, -1000, -1000, VIEWPORT)).toEqual({ scale: 2, x: -400, y: -300 });
  });

  it('toggles zoom on double-tap and returns to identity when zoomed in', () => {
    const start = createViewportTransform();
    const zoomed = doubleTapToggle(start, { x: 200, y: 150 }, VIEWPORT);
    expect(zoomed.scale).toBe(DEFAULT_DOUBLE_TAP_SCALE);
    expect(zoomed.x).toBeCloseTo(200 - 200 * DEFAULT_DOUBLE_TAP_SCALE, 6);
    expect(zoomed.y).toBeCloseTo(150 - 150 * DEFAULT_DOUBLE_TAP_SCALE, 6);

    const reset = doubleTapToggle(zoomed, { x: 100, y: 100 }, VIEWPORT);
    expect(reset).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it('produces idempotent transform signatures and normalizes -0', () => {
    expect(transformSignature({ scale: 1, x: -0, y: -0 })).toBe('1.0000:0.00:0.00');
    expect(transformSignature({ scale: 2.5, x: -120.001, y: -45.499 })).toBe(
      transformSignature({ scale: 2.5, x: -120.002, y: -45.501 }),
    );
    expect(transformSignature({ scale: 2, x: -10, y: 0 })).not.toBe(
      transformSignature({ scale: 2, x: -11, y: 0 }),
    );
  });

  it('handles zero-size viewports and NaN/Infinity inputs fail-closed with zero NaN/Infinity', () => {
    const degenerateViewports: ViewportSize[] = [
      { width: 0, height: 0 },
      { width: 0, height: 300 },
      { width: -100, height: 300 },
      { width: Number.NaN, height: 300 },
      { width: Number.POSITIVE_INFINITY, height: 300 },
    ];

    for (const vp of degenerateViewports) {
      const clamped = clampTransform({ scale: 3, x: -100, y: -50 }, vp);
      const zoomed = zoomAtPoint(clamped, 3, { x: 50, y: 50 }, vp);
      const panned = panBy(clamped, 25, 25, vp);
      const toggled = doubleTapToggle(clamped, { x: 50, y: 50 }, vp);

      for (const t of [clamped, zoomed, panned, toggled]) {
        expect(Number.isFinite(t.scale)).toBe(true);
        expect(Number.isFinite(t.x)).toBe(true);
        expect(Number.isFinite(t.y)).toBe(true);
        expect(t).toEqual({ scale: 1, x: 0, y: 0 });
      }
    }

    const corrupted = clampTransform(
      { scale: Number.NaN, x: Number.POSITIVE_INFINITY, y: Number.NEGATIVE_INFINITY },
      VIEWPORT,
    );
    expect(corrupted).toEqual({ scale: 1, x: 0, y: 0 });

    const badZoom = zoomAtPoint(
      { scale: 2, x: -100, y: -50 },
      Number.NaN,
      { x: Number.NaN, y: Number.POSITIVE_INFINITY },
      VIEWPORT,
    );
    expect(badZoom).toEqual({ scale: 2, x: -100, y: -50 });

    const badPan = panBy(
      { scale: 2, x: -100, y: -50 },
      Number.NaN,
      Number.POSITIVE_INFINITY,
      VIEWPORT,
    );
    expect(badPan).toEqual({ scale: 2, x: -100, y: -50 });
  });

  it('shares ZOOMED_EPSILON via isViewportZoomed consistently with doubleTapToggle', () => {
    expect(ZOOMED_EPSILON).toBe(0.01);
    expect(isViewportZoomed(MIN_SCALE)).toBe(false);
    expect(isViewportZoomed(1.004)).toBe(false);
    expect(isViewportZoomed(1.008)).toBe(false);
    expect(isViewportZoomed(1.01)).toBe(false);
    expect(isViewportZoomed(1.0101)).toBe(true);
    expect(isViewportZoomed(2.5)).toBe(true);
    expect(isViewportZoomed(MAX_SCALE)).toBe(true);
    expect(isViewportZoomed(0.5)).toBe(false);
    expect(isViewportZoomed(Number.NaN)).toBe(false);
    expect(isViewportZoomed(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isViewportZoomed(Number.NEGATIVE_INFINITY)).toBe(false);

    // At 1.008 (not zoomed), doubleTapToggle zooms IN to DEFAULT_DOUBLE_TAP_SCALE
    const subThreshold = doubleTapToggle(
      { scale: 1.008, x: -1, y: -1 },
      { x: 200, y: 150 },
      VIEWPORT,
    );
    expect(subThreshold.scale).toBe(DEFAULT_DOUBLE_TAP_SCALE);

    // At 1.011 (zoomed), doubleTapToggle resets to identity
    const aboveThreshold = doubleTapToggle(
      { scale: 1.011, x: -1, y: -1 },
      { x: 200, y: 150 },
      VIEWPORT,
    );
    expect(aboveThreshold).toEqual(IDENTITY_TRANSFORM);
  });
});
