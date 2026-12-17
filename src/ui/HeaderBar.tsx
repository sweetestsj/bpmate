import type { CategoryMeta, DifficultyFilter } from '../core';
import { DIFFICULTY_OPTIONS, formatCaseCounter } from './slideUtils';

export interface HeaderBarProps {
  categoryMeta: CategoryMeta;
  activeCaseIndex: number;
  totalFilteredCases: number;
  difficultyFilter: DifficultyFilter;
  reviewQueueCount: number;
  onSelectDifficulty: (filter: DifficultyFilter) => void;
  onPrevCase: () => void;
  onNextCase: () => void;
  onOpenCategoryMap: () => void;
  onOpenReviewQueue: () => void;
}

export function HeaderBar({
  categoryMeta,
  activeCaseIndex,
  totalFilteredCases,
  difficultyFilter,
  reviewQueueCount,
  onSelectDifficulty,
  onPrevCase,
  onNextCase,
  onOpenCategoryMap,
  onOpenReviewQueue,
}: HeaderBarProps) {
  const counter = formatCaseCounter(activeCaseIndex, totalFilteredCases);
  const canNavigate = totalFilteredCases > 1;

  return (
    <header className="shrink-0 border-b border-[#2A2D34] bg-[#1A1C20] px-3 py-2 sm:px-4">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#9CA3AF]"
            aria-hidden="true"
          >
            BPMate
          </span>
          <span className="text-[#2A2D34]" aria-hidden="true">
            /
          </span>
          <h1
            className="truncate text-sm font-semibold tracking-tight text-[#E5E7EB]"
            title={categoryMeta.label}
            data-testid="header-category-counter"
          >
            {categoryMeta.shortLabel} · {counter}
          </h1>
          <div className="flex items-center gap-1" role="group" aria-label="Case navigation">
            <button
              type="button"
              onClick={onPrevCase}
              disabled={!canNavigate}
              aria-label="Previous case"
              className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#2A2D34] bg-[#121316] text-xs font-medium text-[#E5E7EB] transition-colors hover:border-[#4B5563] hover:bg-[#22252B] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
            >
              ‹
            </button>
            <button
              type="button"
              onClick={onNextCase}
              disabled={!canNavigate}
              aria-label="Next case"
              className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#2A2D34] bg-[#121316] text-xs font-medium text-[#E5E7EB] transition-colors hover:border-[#4B5563] hover:bg-[#22252B] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
            >
              ›
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:order-3">
          <button
            type="button"
            onClick={onOpenReviewQueue}
            aria-label={`Review Queue (${reviewQueueCount})`}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#2A2D34] bg-[#121316] px-2.5 text-xs font-medium text-[#E5E7EB] transition-colors hover:border-[#4B5563] hover:bg-[#22252B] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
          >
            <span>Review Queue</span>
            <span
              data-testid="review-queue-badge"
              className={`inline-flex min-w-5 items-center justify-center rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                reviewQueueCount > 0
                  ? 'bg-[#2A2D34] text-[#E5E7EB]'
                  : 'bg-[#1A1C20] text-[#9CA3AF]'
              }`}
            >
              {reviewQueueCount}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenCategoryMap}
            className="inline-flex h-8 items-center rounded-md border border-[#3B404A] bg-[#22252B] px-2.5 text-xs font-medium text-[#E5E7EB] transition-colors hover:border-[#6B7280] hover:bg-[#2C3038] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
          >
            Category Map
          </button>
        </div>

        <div
          role="group"
          aria-label="Difficulty filter"
          className="flex w-full items-center gap-1 rounded-md border border-[#2A2D34] bg-[#121316] p-0.5 sm:order-2 sm:w-auto"
        >
          {DIFFICULTY_OPTIONS.map((option) => {
            const active = difficultyFilter === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectDifficulty(option.value)}
                className={`flex-1 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors sm:flex-initial focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB] ${
                  active
                    ? 'bg-[#E5E7EB] text-[#121316]'
                    : 'text-[#9CA3AF] hover:bg-[#1A1C20] hover:text-[#E5E7EB]'
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>
    </header>
  );
}
