import type { CaseOutcome, Difficulty } from '../core';
import { getOutcomeLabel } from './slideUtils';

export interface ClinicalStemBarProps {
  clinicalStem: string | null;
  difficulty: Difficulty | null;
  caseStatus?: CaseOutcome;
}

export function ClinicalStemBar({
  clinicalStem,
  difficulty,
  caseStatus = 'unseen',
}: ClinicalStemBarProps) {
  if (!clinicalStem) {
    return (
      <section
        aria-label="Clinical stem"
        className="shrink-0 border-b border-[#2A2D34] bg-[#121316] px-2.5 py-1.5 sm:px-4 sm:py-2"
      >
        <div className="mx-auto flex max-w-7xl items-center">
          <p className="line-clamp-2 text-xs leading-snug text-[#9CA3AF] sm:line-clamp-1">
            Select a category or retry loading to review cases.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Clinical stem"
      className="shrink-0 border-b border-[#2A2D34] bg-[#121316] px-2.5 py-1.5 sm:px-4 sm:py-2"
    >
      <div className="mx-auto flex max-w-7xl items-start justify-between gap-2 sm:items-center">
        <div className="flex min-w-0 items-start gap-2 sm:items-center">
          {difficulty && (
            <span className="mt-0.5 shrink-0 rounded border border-[#2A2D34] bg-[#1A1C20] px-1.5 py-0.5 text-[10px] leading-none font-medium uppercase tracking-wider text-[#9CA3AF] sm:mt-0 sm:text-[11px]">
              {difficulty === 'core' ? 'Core' : 'Consult'}
            </span>
          )}
          <p
            data-testid="clinical-stem-text"
            title={clinicalStem}
            className="line-clamp-2 text-xs leading-snug font-medium text-[#E5E7EB] sm:line-clamp-1 sm:text-sm"
          >
            {clinicalStem}
          </p>
        </div>
        {caseStatus !== 'unseen' && (
          <span
            data-testid="case-outcome-badge"
            className="shrink-0 rounded border border-[#2A2D34] bg-[#1A1C20] px-2 py-0.5 text-[11px] font-medium text-[#9CA3AF]"
          >
            {getOutcomeLabel(caseStatus)}
          </span>
        )}
      </div>
    </section>
  );
}
