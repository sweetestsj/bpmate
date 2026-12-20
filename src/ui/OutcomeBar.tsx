export interface OutcomeBarProps {
  disabled: boolean;
  canNavigate: boolean;
  isFlagged: boolean;
  onPrevCase: () => void;
  onToggleReviewFlag: () => void;
  onNextCaseAndTrack: () => void;
}

export function OutcomeBar({
  disabled,
  canNavigate,
  isFlagged,
  onPrevCase,
  onToggleReviewFlag,
  onNextCaseAndTrack,
}: OutcomeBarProps) {
  return (
    <footer
      aria-label="Case navigation and review"
      className="shrink-0 border-t border-[#2A2D34] bg-[#1A1C20] px-3 py-2 sm:px-4"
    >
      <div className="mx-auto grid max-w-7xl grid-cols-3 gap-2">
        <button
          type="button"
          disabled={disabled || !canNavigate}
          aria-label="Previous case"
          onClick={onPrevCase}
          className="inline-flex h-10 items-center justify-center rounded-lg border border-[#2A2D34] bg-[#121316] px-2 text-xs font-semibold tracking-tight text-[#E5E7EB] transition-colors hover:border-[#4B5563] hover:bg-[#22252B] sm:text-sm disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5E7EB]"
        >
          ‹ Prev
        </button>

        <button
          type="button"
          disabled={disabled}
          aria-label="Flag for review"
          aria-pressed={isFlagged}
          onClick={onToggleReviewFlag}
          className={`inline-flex h-10 items-center justify-center rounded-lg border px-2 text-xs font-semibold tracking-tight transition-colors sm:text-sm disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5E7EB] ${
            isFlagged
              ? 'border-[#9CA3AF] bg-[#2C3038] text-[#E5E7EB] hover:bg-[#363B45]'
              : 'border-[#2A2D34] bg-[#121316] text-[#E5E7EB] hover:border-[#4B5563] hover:bg-[#22252B]'
          }`}
        >
          {isFlagged ? 'Flagged' : 'Review'}
        </button>

        <button
          type="button"
          disabled={disabled || !canNavigate}
          aria-label="Next case"
          onClick={onNextCaseAndTrack}
          className="inline-flex h-10 items-center justify-center rounded-lg border border-[#E5E7EB] bg-[#E5E7EB] px-2 text-xs font-semibold tracking-tight text-[#121316] transition-colors hover:bg-white sm:text-sm disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5E7EB]"
        >
          Next ›
        </button>
      </div>
    </footer>
  );
}
