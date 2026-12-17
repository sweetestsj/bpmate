import { describe, expect, it } from 'vitest';
import {
  buildReviewQueue,
  filterCasesByDifficulty,
  getCategoryProgressSummary,
  getNextCaseIndex,
  sortCasesDeterministic,
  type CaseProgress,
  type DifficultyFilter,
  type PathologyCase,
} from '../../src/core';

function makeStubCase(
  id: string,
  order: number,
  difficulty: 'core' | 'consult' = 'core',
): PathologyCase {
  return {
    id,
    category: 'mimics',
    difficulty,
    order,
    clinicalStem: `Stem for ${id}`,
    heSlides: [
      {
        power: 'low',
        url: `/slides/${id}.webp`,
        width: 1000,
        height: 800,
        attribution: 'Pathology Author',
        license: 'CC-BY 4.0',
        sourceUrl: 'https://commons.wikimedia.org/wiki/File:Test.jpg',
      },
    ],
    ihcSlides: [],
    clues: {
      architecture: 'Architecture clue',
      cytology: 'Cytology clue',
    },
    diagnosis: 'Test diagnosis',
    differentials: [],
    criteria: ['Criterion 1'],
    signOutPearl: 'Pearl',
    references: [],
  };
}

describe('navigation & filtering', () => {
  const unsorted = [
    makeStubCase('case-b', 2, 'consult'),
    makeStubCase('case-z', 1, 'core'),
    makeStubCase('case-a', 1, 'core'),
    makeStubCase('case-c', 3, 'consult'),
  ];

  it('sorts deterministically by order then ASCII id without mutating input', () => {
    const snapshot = unsorted.map((c) => c.id);
    const sorted = sortCasesDeterministic(unsorted);
    expect(sorted.map((c) => c.id)).toEqual(['case-a', 'case-z', 'case-b', 'case-c']);
    expect(unsorted.map((c) => c.id)).toEqual(snapshot);
  });

  it('filters by difficulty while preserving deterministic ordering and failing closed', () => {
    expect(filterCasesByDifficulty(unsorted, 'all').map((c) => c.id)).toEqual([
      'case-a',
      'case-z',
      'case-b',
      'case-c',
    ]);
    expect(filterCasesByDifficulty(unsorted, 'core').map((c) => c.id)).toEqual([
      'case-a',
      'case-z',
    ]);
    expect(filterCasesByDifficulty(unsorted, 'consult').map((c) => c.id)).toEqual([
      'case-b',
      'case-c',
    ]);
    expect(filterCasesByDifficulty(unsorted, 'unknown' as DifficultyFilter)).toEqual([]);
  });

  it('computes category progress summary accurately including empty lists', () => {
    expect(getCategoryProgressSummary([], {})).toEqual({
      total: 0,
      seen: 0,
      unseen: 0,
      nailedIt: 0,
      neededHints: 0,
      reviewAgain: 0,
      completedCount: 0,
      percentComplete: 0,
    });

    const cases = sortCasesDeterministic(unsorted);
    const progress: Record<string, CaseProgress> = {
      'case-a': {
        caseId: 'case-a',
        status: 'nailed-it',
        maxLadderStep: 1,
        usedIhc: false,
        updatedAt: 100,
      },
      'case-z': {
        caseId: 'case-z',
        status: 'needed-hints',
        maxLadderStep: 3,
        usedIhc: true,
        updatedAt: 200,
      },
      'case-b': {
        caseId: 'case-b',
        status: 'review-again',
        maxLadderStep: 4,
        usedIhc: true,
        updatedAt: 300,
      },
      'unrelated-other-category': {
        caseId: 'unrelated-other-category',
        status: 'nailed-it',
        maxLadderStep: 0,
        usedIhc: false,
        updatedAt: 400,
      },
    };

    expect(getCategoryProgressSummary(cases, progress)).toEqual({
      total: 4,
      seen: 3,
      unseen: 1,
      nailedIt: 1,
      neededHints: 1,
      reviewAgain: 1,
      completedCount: 3,
      percentComplete: 75,
    });
  });

  it('wraps next/prev case indices cleanly and handles empty or degenerate inputs', () => {
    expect(getNextCaseIndex(0, 0)).toBe(-1);
    expect(getNextCaseIndex(0, -3)).toBe(-1);
    expect(getNextCaseIndex(0, Number.NaN)).toBe(-1);

    expect(getNextCaseIndex(0, 1, 'next')).toBe(0);
    expect(getNextCaseIndex(0, 1, 'prev')).toBe(0);

    expect(getNextCaseIndex(0, 4, 'next')).toBe(1);
    expect(getNextCaseIndex(3, 4, 'next')).toBe(0);
    expect(getNextCaseIndex(0, 4, 'prev')).toBe(3);
    expect(getNextCaseIndex(2, 4, 'prev')).toBe(1);

    expect(getNextCaseIndex(-1, 4, 'next')).toBe(0);
    expect(getNextCaseIndex(Number.NaN, 4, 'next')).toBe(0);
    expect(getNextCaseIndex(Number.NaN, 4, 'prev')).toBe(3);
  });

  it('builds a non-intrusive deterministic review queue prioritizing review-again over needed-hints', () => {
    const cases = sortCasesDeterministic(unsorted);
    const progress: Record<string, CaseProgress> = {
      'case-a': {
        caseId: 'case-a',
        status: 'needed-hints',
        maxLadderStep: 3,
        usedIhc: true,
        updatedAt: 100,
      },
      'case-z': {
        caseId: 'case-z',
        status: 'nailed-it',
        maxLadderStep: 0,
        usedIhc: false,
        updatedAt: 150,
      },
      'case-b': {
        caseId: 'case-b',
        status: 'review-again',
        maxLadderStep: 4,
        usedIhc: true,
        updatedAt: 200,
      },
      'case-c': {
        caseId: 'case-c',
        status: 'review-again',
        maxLadderStep: 2,
        usedIhc: false,
        updatedAt: 50,
      },
    };

    const queue = buildReviewQueue(cases, progress);
    expect(queue.map((c) => c.id)).toEqual(['case-b', 'case-c', 'case-a']);
    // Original cases list remains untouched for normal forward progression
    expect(cases.map((c) => c.id)).toEqual(['case-a', 'case-z', 'case-b', 'case-c']);
  });

  it('handles NaN and Infinity case orders deterministically without comparator NaN', () => {
    const weirdOrders = [
      makeStubCase('order-2', 2),
      makeStubCase('order-nan', Number.NaN),
      makeStubCase('order-inf', Number.POSITIVE_INFINITY),
      makeStubCase('order-1', 1),
      makeStubCase('order-ninf', Number.NEGATIVE_INFINITY),
    ];

    const sorted = sortCasesDeterministic(weirdOrders);
    expect(sorted.map((c) => c.id)).toEqual([
      'order-1',
      'order-2',
      'order-inf',
      'order-nan',
      'order-ninf',
    ]);
  });
});

