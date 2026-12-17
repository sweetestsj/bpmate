import type { CaseProgress, DifficultyFilter, PathologyCase } from './types';

export interface CategoryProgressSummary {
  total: number;
  seen: number;
  unseen: number;
  nailedIt: number;
  neededHints: number;
  reviewAgain: number;
  completedCount: number;
  percentComplete: number;
}

function compareStringsDeterministic(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareOrdersDeterministic(aOrder: number, bOrder: number): number {
  const aFinite = Number.isFinite(aOrder);
  const bFinite = Number.isFinite(bOrder);
  if (aFinite && bFinite) {
    if (aOrder === bOrder) return 0;
    return aOrder < bOrder ? -1 : 1;
  }
  if (aFinite !== bFinite) {
    return aFinite ? -1 : 1;
  }
  return 0;
}

export function sortCasesDeterministic(
  cases: readonly PathologyCase[],
): PathologyCase[] {
  return [...cases].sort((a, b) => {
    const orderDiff = compareOrdersDeterministic(a.order, b.order);
    if (orderDiff !== 0) {
      return orderDiff;
    }
    return compareStringsDeterministic(a.id, b.id);
  });
}

export function filterCasesByDifficulty(
  cases: readonly PathologyCase[],
  filter: DifficultyFilter,
): PathologyCase[] {
  if (filter === 'all') {
    return sortCasesDeterministic(cases);
  }
  if (filter === 'core' || filter === 'consult') {
    return sortCasesDeterministic(cases.filter((c) => c.difficulty === filter));
  }
  return [];
}

function getSafeProgress(
  progressMap: Readonly<Record<string, CaseProgress>>,
  caseId: string,
): CaseProgress | undefined {
  if (!Object.prototype.hasOwnProperty.call(progressMap, caseId)) {
    return undefined;
  }
  return progressMap[caseId];
}

export function getCategoryProgressSummary(
  cases: readonly PathologyCase[],
  progressMap: Readonly<Record<string, CaseProgress>>,
): CategoryProgressSummary {
  const total = cases.length;
  let unseen = 0;
  let nailedIt = 0;
  let neededHints = 0;
  let reviewAgain = 0;

  for (const item of cases) {
    const entry = getSafeProgress(progressMap, item.id);
    const status = entry?.status ?? 'unseen';
    switch (status) {
      case 'nailed-it':
        nailedIt += 1;
        break;
      case 'needed-hints':
        neededHints += 1;
        break;
      case 'review-again':
        reviewAgain += 1;
        break;
      case 'unseen':
      default:
        unseen += 1;
        break;
    }
  }

  const seen = nailedIt + neededHints + reviewAgain;
  const percentComplete = total === 0 ? 0 : Math.round((seen / total) * 100);

  return {
    total,
    seen,
    unseen,
    nailedIt,
    neededHints,
    reviewAgain,
    completedCount: seen,
    percentComplete,
  };
}

export function getNextCaseIndex(
  currentIndex: number,
  totalCases: number,
  direction: 'next' | 'prev' = 'next',
): number {
  if (!Number.isFinite(totalCases) || totalCases <= 0) {
    return -1;
  }
  const len = Math.floor(totalCases);
  if (len <= 0) {
    return -1;
  }
  if (!Number.isFinite(currentIndex)) {
    return direction === 'next' ? 0 : len - 1;
  }
  const normalized = ((Math.trunc(currentIndex) % len) + len) % len;
  if (direction === 'prev') {
    return (normalized - 1 + len) % len;
  }
  return (normalized + 1) % len;
}

export function buildReviewQueue(
  cases: readonly PathologyCase[],
  progressMap: Readonly<Record<string, CaseProgress>>,
): PathologyCase[] {
  const reviewable: Array<{ item: PathologyCase; priority: number }> = [];

  for (const item of cases) {
    const progress = getSafeProgress(progressMap, item.id);
    if (!progress) {
      continue;
    }
    if (progress.status === 'review-again') {
      reviewable.push({ item, priority: 0 });
    } else if (progress.status === 'needed-hints') {
      reviewable.push({ item, priority: 1 });
    }
  }

  reviewable.sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    const orderDiff = compareOrdersDeterministic(a.item.order, b.item.order);
    if (orderDiff !== 0) {
      return orderDiff;
    }
    return compareStringsDeterministic(a.item.id, b.item.id);
  });

  return reviewable.map((entry) => entry.item);
}
