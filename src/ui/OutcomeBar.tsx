import type { CaseOutcome } from '../core';

export interface OutcomeBarProps {
  disabled: boolean;
  currentOutcome: CaseOutcome;
  onSelectOutcome: (status: Exclude<CaseOutcome, 'unseen'>) => void;
}

export function OutcomeBar({
  disabled,
  currentOutcome,
  onSelectOutcome,
}: OutcomeBarProps) {
  const buttons: ReadonlyArray<{
    status: Exclude<CaseOutcome, 'unseen'>;
    label: string;
    activeClass: string;
  }> = [
    {
      status: 'review-again',
      label: 'Review Again',
      activeClass: 'border-[#9CA3AF] bg-[#262930] text-[#E5E7EB]',
    },
    {
      status: 'needed-hints',
      label: 'Needed IHC/Hints',
      activeClass: 'border-[#9CA3AF] bg-[#262930] text-[#E5E7EB]',
    },
    {
      status: 'nailed-it',
      label: 'Nailed It',
      activeClass: 'border-[#E5E7EB] bg-[#E5E7EB] text-[#121316]',
    },
  ];

  return (
    <footer
      aria-label="Case outcome actions"
      className="shrink-0 border-t border-[#2A2D34] bg-[#1A1C20] px-3 py-2 sm:px-4"
    >
      <div className="mx-auto grid max-w-7xl grid-cols-3 gap-2">
        {buttons.map((btn) => {
          const isCurrent = currentOutcome === btn.status;
          return (
            <button
              key={btn.status}
              type="button"
              disabled={disabled}
              aria-pressed={isCurrent}
              onClick={() => onSelectOutcome(btn.status)}
              className={`inline-flex h-10 items-center justify-center rounded-lg border px-2 text-xs font-semibold tracking-tight transition-colors sm:text-sm disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5E7EB] ${
                isCurrent
                  ? btn.activeClass
                  : btn.status === 'nailed-it'
                    ? 'border-[#3B404A] bg-[#22252B] text-[#E5E7EB] hover:border-[#6B7280] hover:bg-[#2C3038]'
                    : 'border-[#2A2D34] bg-[#121316] text-[#E5E7EB] hover:border-[#4B5563] hover:bg-[#22252B]'
              }`}
            >
              {btn.label}
            </button>
          );
        })}
      </div>
    </footer>
  );
}
