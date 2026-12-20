import { describe, expect, it } from 'vitest';
import type { HeSlide, PathologyCase } from '../../src/core';
import {
  formatCaseCounter,
  formatCssTransform,
  formatScaleBadge,
  getCaseStatusBadgeLabel,
  getHePowerLabel,
  getHeShortPowerLabel,
  getOutcomeLabel,
  getPinchGeometry,
  isSafeExternalHttpUrl,
  resolveCaseIdForSelection,
  sortHeSlidesByPower,
} from '../../src/ui/slideUtils';

function makeSlide(power: HeSlide['power'], magnificationLabel?: string): HeSlide {
  return {
    power,
    ...(magnificationLabel ? { magnificationLabel } : {}),
    url: `/slides/${power}.webp`,
    width: 1200,
    height: 900,
    attribution: 'Open Archive',
    license: 'CC-BY 4.0',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Example.jpg',
  };
}

function makeCase(id: string): PathologyCase {
  return {
    id,
    category: 'mimics',
    difficulty: 'core',
    order: 1,
    clinicalStem: `Clinical stem ${id}`,
    heSlides: [makeSlide('low')],
    ihcSlides: [],
    clues: {
      architecture: 'Arch clue',
      cytology: 'Cyto clue',
    },
    diagnosis: 'Benign entity',
    differentials: [],
    criteria: ['Criterion'],
    signOutPearl: 'Pearl',
    references: [],
  };
}

describe('Tier 1 unit: UI slide & formatting helpers', () => {
  it('sorts H&E slides deterministically in low -> medium -> high order without mutating input', () => {
    const high = makeSlide('high');
    const low = makeSlide('low');
    const medium = makeSlide('medium');
    const high2 = makeSlide('high', '40×');
    const input = [high, medium, low, high2];

    const sorted = sortHeSlidesByPower(input);
    expect(sorted.map((s) => `${s.power}:${s.magnificationLabel ?? ''}`)).toEqual([
      'low:',
      'medium:',
      'high:',
      'high:40×',
    ]);
    expect(input[0]).toBe(high);
  });

  it('formats power labels with default ranges or explicit magnificationLabel', () => {
    expect(getHePowerLabel(makeSlide('low'))).toBe('Low 2×–4×');
    expect(getHePowerLabel(makeSlide('medium'))).toBe('Medium 10×');
    expect(getHePowerLabel(makeSlide('high'))).toBe('High 20×–40×');
    expect(getHePowerLabel(makeSlide('high', '40×'))).toBe('High 40×');

    expect(getHeShortPowerLabel(makeSlide('low'))).toBe('2×–4×');
    expect(getHeShortPowerLabel(makeSlide('medium', '10×'))).toBe('10×');
  });

  it('formats zero-padded case counters and handles invalid bounds fail-closed', () => {
    expect(formatCaseCounter(3, 28)).toBe('04/28');
    expect(formatCaseCounter(0, 1)).toBe('01/01');
    expect(formatCaseCounter(99, 120)).toBe('100/120');

    expect(formatCaseCounter(-1, 5)).toBe('00/00');
    expect(formatCaseCounter(5, 5)).toBe('00/00');
    expect(formatCaseCounter(0, 0)).toBe('00/00');
    expect(formatCaseCounter(Number.NaN, 10)).toBe('00/00');
  });

  it('formats scale badges and CSS transforms deterministically with -0 and NaN safety', () => {
    expect(formatScaleBadge(1)).toBe('1.0×');
    expect(formatScaleBadge(2.54)).toBe('2.5×');
    expect(formatScaleBadge(10)).toBe('6.0×');
    expect(formatScaleBadge(0.2)).toBe('1.0×');
    expect(formatScaleBadge(Number.NaN)).toBe('1.0×');

    expect(formatCssTransform({ scale: 1, x: -0, y: -0 })).toBe(
      'translate3d(0px, 0px, 0) scale(1)',
    );
    expect(formatCssTransform({ scale: 2.5, x: -120.5, y: -40.25 })).toBe(
      'translate3d(-120.5px, -40.25px, 0) scale(2.5)',
    );
    expect(
      formatCssTransform({
        scale: Number.NaN,
        x: Number.POSITIVE_INFINITY,
        y: Number.NEGATIVE_INFINITY,
      }),
    ).toBe('translate3d(0px, 0px, 0) scale(1)');
  });

  it('computes pinch geometry accurately and rejects non-finite points', () => {
    const geom = getPinchGeometry({ x: 100, y: 100 }, { x: 130, y: 140 });
    expect(geom).toEqual({
      distance: 50,
      midpoint: { x: 115, y: 120 },
    });

    expect(
      getPinchGeometry({ x: Number.NaN, y: 0 }, { x: 10, y: 10 }),
    ).toBeNull();
    expect(
      getPinchGeometry({ x: 0, y: 0 }, { x: 10, y: Number.POSITIVE_INFINITY }),
    ).toBeNull();
  });

  it('enforces safe external http(s) URLs only', () => {
    expect(isSafeExternalHttpUrl('https://commons.wikimedia.org/wiki/File:A.jpg')).toBe(
      true,
    );
    expect(isSafeExternalHttpUrl('http://example.org/paper')).toBe(true);
    expect(isSafeExternalHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalHttpUrl('data:text/html,<script>')).toBe(false);
    expect(isSafeExternalHttpUrl('/relative/path')).toBe(false);
    expect(isSafeExternalHttpUrl('')).toBe(false);
    expect(isSafeExternalHttpUrl(null)).toBe(false);
  });

  it('resolves selected case IDs and maps outcome labels cleanly', () => {
    const list = [makeCase('c1'), makeCase('c2')];
    expect(resolveCaseIdForSelection(list, 'c2')).toBe('c2');
    expect(resolveCaseIdForSelection(list, 'missing')).toBe('c1');
    expect(resolveCaseIdForSelection(list, null)).toBe('c1');
    expect(resolveCaseIdForSelection([], 'c1')).toBeNull();

    expect(getOutcomeLabel('review-again')).toBe('Review Again');
    expect(getOutcomeLabel('needed-hints')).toBe('Needed IHC/Hints');
    expect(getOutcomeLabel('nailed-it')).toBe('Nailed It');
    expect(getOutcomeLabel('unseen')).toBe('Unseen');

    expect(getCaseStatusBadgeLabel('review-again')).toBe('Flagged');
    expect(getCaseStatusBadgeLabel('needed-hints')).toBe('Flagged');
    expect(getCaseStatusBadgeLabel('nailed-it')).toBe('Reviewed');
    expect(getCaseStatusBadgeLabel('unseen')).toBeNull();
  });
});
