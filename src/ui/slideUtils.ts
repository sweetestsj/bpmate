import {
  MAX_SCALE,
  MIN_SCALE,
  type CaseOutcome,
  type DifficultyFilter,
  type HeSlide,
  type PathologyCase,
  type SlidePower,
  type ViewportPoint,
  type ViewportTransform,
} from '../core';

export const DIFFICULTY_OPTIONS: ReadonlyArray<{
  value: DifficultyFilter;
  label: string;
  shortLabel: string;
}> = [
  { value: 'core', label: 'Core Sign-Out', shortLabel: 'Core' },
  { value: 'consult', label: 'Consult & Rare', shortLabel: 'Consult' },
  { value: 'all', label: 'All', shortLabel: 'All' },
];

const POWER_RANK: Readonly<Record<SlidePower, number>> = {
  low: 0,
  medium: 1,
  high: 2,
};

export function sortHeSlidesByPower(heSlides: readonly HeSlide[]): HeSlide[] {
  return heSlides
    .map((slide, index) => ({ slide, index }))
    .sort((a, b) => {
      const rankDiff = POWER_RANK[a.slide.power] - POWER_RANK[b.slide.power];
      return rankDiff !== 0 ? rankDiff : a.index - b.index;
    })
    .map((entry) => entry.slide);
}

export function getHePowerLabel(slide: HeSlide): string {
  const custom = slide.magnificationLabel?.trim();
  switch (slide.power) {
    case 'low':
      return custom ? `Low ${custom}` : 'Low 2×–4×';
    case 'medium':
      return custom ? `Medium ${custom}` : 'Medium 10×';
    case 'high':
      return custom ? `High ${custom}` : 'High 20×–40×';
  }
}

export function getHeShortPowerLabel(slide: HeSlide): string {
  const custom = slide.magnificationLabel?.trim();
  if (custom) {
    return custom;
  }
  switch (slide.power) {
    case 'low':
      return '2×–4×';
    case 'medium':
      return '10×';
    case 'high':
      return '20×–40×';
  }
}

export function formatCaseCounter(index: number, total: number): string {
  if (
    !Number.isInteger(total) ||
    total <= 0 ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= total
  ) {
    return '00/00';
  }
  const padWidth = Math.max(2, String(total).length);
  const currentText = String(index + 1).padStart(padWidth, '0');
  const totalText = String(total).padStart(padWidth, '0');
  return `${currentText}/${totalText}`;
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

export function formatScaleBadge(scale: number): string {
  const clamped = Number.isFinite(scale)
    ? Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale))
    : MIN_SCALE;
  return `${normalizeZero(Number(clamped.toFixed(1))).toFixed(1)}×`;
}

export function formatCssTransform(transform: ViewportTransform): string {
  const safeScale = Number.isFinite(transform.scale)
    ? Math.max(MIN_SCALE, Math.min(MAX_SCALE, transform.scale))
    : MIN_SCALE;
  const safeX = Number.isFinite(transform.x) ? transform.x : 0;
  const safeY = Number.isFinite(transform.y) ? transform.y : 0;

  const s = normalizeZero(Number(safeScale.toFixed(4)));
  const x = normalizeZero(Number(safeX.toFixed(2)));
  const y = normalizeZero(Number(safeY.toFixed(2)));

  return `translate3d(${x}px, ${y}px, 0) scale(${s})`;
}

export interface PinchGeometry {
  distance: number;
  midpoint: ViewportPoint;
}

export function getPinchGeometry(
  p1: ViewportPoint,
  p2: ViewportPoint,
): PinchGeometry | null {
  if (
    !Number.isFinite(p1.x) ||
    !Number.isFinite(p1.y) ||
    !Number.isFinite(p2.x) ||
    !Number.isFinite(p2.y)
  ) {
    return null;
  }
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  return {
    distance: Math.hypot(dx, dy),
    midpoint: {
      x: (p1.x + p2.x) / 2,
      y: (p1.y + p2.y) / 2,
    },
  };
}

export function isSafeExternalHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function resolveCaseIdForSelection(
  filteredCases: readonly PathologyCase[],
  currentCaseId: string | null,
): string | null {
  if (filteredCases.length === 0) {
    return null;
  }
  if (currentCaseId && filteredCases.some((item) => item.id === currentCaseId)) {
    return currentCaseId;
  }
  return filteredCases[0]?.id ?? null;
}

export function getOutcomeLabel(status: CaseOutcome): string {
  switch (status) {
    case 'nailed-it':
      return 'Nailed It';
    case 'needed-hints':
      return 'Needed IHC/Hints';
    case 'review-again':
      return 'Review Again';
    case 'unseen':
    default:
      return 'Unseen';
  }
}

export function getCaseStatusBadgeLabel(status: CaseOutcome): string | null {
  switch (status) {
    case 'review-again':
    case 'needed-hints':
      return 'Flagged';
    case 'nailed-it':
      return 'Reviewed';
    case 'unseen':
    default:
      return null;
  }
}
