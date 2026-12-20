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
    <header className="shrink-0 border-b border-[#2A2D34] bg-[#1A1C20] px-2.5 py-1.5 sm:px-4 sm:py-2">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-1.5 sm:gap-2">
        <div className="flex w-full min-w-0 items-center justify-between gap-1.5 sm:contents">
          <div className="flex min-w-0 items-center gap-1.5 sm:order-1 sm:gap-2">
            <span
              className="hidden text-[11px] font-semibold uppercase tracking-[0.12em] text-[#9CA3AF] sm:inline"
              aria-hidden="true"
            >
              BPMate
            </span>
            <span className="hidden text-[#2A2D34] sm:inline" aria-hidden="true">
              /
            </span>
            <h1
              className="flex min-w-0 items-center text-xs font-semibold tracking-tight text-[#E5E7EB] sm:text-sm"
              title={categoryMeta.label}
              data-testid="header-category-counter"
            >
              <span className="truncate">{categoryMeta.shortLabel}</span>
              <span className="shrink-0 whitespace-pre tabular-nums">{` · ${counter}`}</span>
            </h1>
            <div
              className="flex shrink-0 items-center gap-1"
              role="group"
              aria-label="Case navigation"
            >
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

          <div className="flex shrink-0 items-center gap-1 sm:order-3 sm:gap-1.5">
            <button
              type="button"
              onClick={onOpenReviewQueue}
              aria-label={`Review Queue (${reviewQueueCount})`}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[#2A2D34] bg-[#121316] px-2 text-xs font-medium whitespace-nowrap text-[#E5E7EB] transition-colors hover:border-[#4B5563] hover:bg-[#22252B] sm:h-8 sm:gap-1.5 sm:px-2.5 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
            >
              <span className="sm:hidden">Queue</span>
              <span className="hidden sm:inline">Review Queue</span>
              <span
                data-testid="review-queue-badge"
                className={`inline-flex min-w-4.5 items-center justify-center rounded px-1 py-0.5 text-[11px] leading-none font-semibold tabular-nums sm:min-w-5 sm:px-1.5 ${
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
              aria-label="Category Map"
              className="inline-flex h-7 items-center rounded-md border border-[#3B404A] bg-[#22252B] px-2 text-xs font-medium whitespace-nowrap text-[#E5E7EB] transition-colors hover:border-[#6B7280] hover:bg-[#2C3038] sm:h-8 sm:px-2.5 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
            >
              <span className="sm:hidden">Map</span>
              <span className="hidden sm:inline">Category Map</span>
            </button>
          </div>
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
                aria-label={option.label}
                aria-pressed={active}
                onClick={() => onSelectDifficulty(option.value)}
                className={`flex-1 rounded px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-colors sm:flex-initial sm:px-2.5 sm:py-1 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB] ${
                  active
                    ? 'bg-[#E5E7EB] text-[#121316]'
                    : 'text-[#9CA3AF] hover:bg-[#1A1C20] hover:text-[#E5E7EB]'
                }`}
              >
                <span className="sm:hidden">{option.shortLabel}</span>
                <span className="hidden sm:inline">{option.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </header>
  );
}
