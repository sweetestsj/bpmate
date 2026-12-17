import { useEffect } from 'react';
import {
  CATEGORIES,
  type CategoryId,
  type PathologyCase,
  type ProgressState,
} from '../core';
import { getOutcomeLabel } from './slideUtils';

export interface ReviewQueueModalProps {
  isOpen: boolean;
  queuedCases: readonly PathologyCase[];
  progressState: ProgressState;
  activeCategory: CategoryId;
  onClose: () => void;
  onSelectCase: (category: CategoryId, caseId: string) => void;
}

const CATEGORY_LABEL_MAP = new Map(CATEGORIES.map((c) => [c.id, c.shortLabel]));

export function ReviewQueueModal({
  isOpen,
  queuedCases,
  progressState,
  activeCategory,
  onClose,
  onSelectCase,
}: ReviewQueueModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-xs sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Review Queue"
        data-testid="review-queue-modal"
        className="flex max-h-[85dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[#2A2D34] bg-[#1A1C20] text-[#E5E7EB] shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[#2A2D34] px-4 py-3">
          <div>
            <h2 className="text-base font-semibold tracking-tight">
              Manual Review Queue
            </h2>
            <p className="text-xs text-[#9CA3AF]">
              Cases flagged Review Again or Needed IHC/Hints — never interrupts normal
              progression.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Review Queue"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[#2A2D34] bg-[#121316] text-sm font-semibold text-[#9CA3AF] hover:border-[#4B5563] hover:text-[#E5E7EB]"
          >
            ×
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {queuedCases.length === 0 ? (
            <div
              data-testid="review-queue-empty"
              className="rounded-lg border border-[#2A2D34] bg-[#121316] p-5 text-center"
            >
              <p className="text-sm font-medium text-[#E5E7EB]">Review Queue is clear</p>
              <p className="mt-1 text-xs text-[#9CA3AF]">
                Tap &ldquo;Review Again&rdquo; or &ldquo;Needed IHC/Hints&rdquo; on any
                case to bookmark it here for focused review.
              </p>
            </div>
          ) : (
            <ul className="space-y-2">
              {queuedCases.map((item) => {
                const status = progressState.cases[item.id]?.status ?? 'unseen';
                const catLabel = CATEGORY_LABEL_MAP.get(item.category) ?? item.category;
                const isOtherCategory = item.category !== activeCategory;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => onSelectCase(item.category, item.id)}
                      className="flex w-full flex-col gap-1 rounded-lg border border-[#2A2D34] bg-[#121316] p-3 text-left transition-colors hover:border-[#4B5563] hover:bg-[#16181D] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded border border-[#3B404A] bg-[#22252B] px-1.5 py-0.5 text-[11px] font-semibold text-[#E5E7EB]">
                            {getOutcomeLabel(status)}
                          </span>
                          <span className="rounded border border-[#2A2D34] bg-[#1A1C20] px-1.5 py-0.5 text-[11px] text-[#9CA3AF]">
                            {item.difficulty === 'core' ? 'Core' : 'Consult'}
                          </span>
                          {isOtherCategory && (
                            <span className="text-[11px] text-[#9CA3AF]">
                              {catLabel}
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] font-medium text-[#9CA3AF]">
                          Jump to case →
                        </span>
                      </div>
                      <p className="line-clamp-2 text-xs font-medium text-[#E5E7EB] sm:text-sm">
                        {item.clinicalStem}
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
