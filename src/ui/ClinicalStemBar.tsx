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
        className="shrink-0 border-b border-[#2A2D34] bg-[#121316] px-3 py-2 sm:px-4"
      >
        <div className="mx-auto flex max-w-7xl items-center">
          <p className="truncate text-xs text-[#9CA3AF]">
            Select a category or retry loading to review cases.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Clinical stem"
      className="shrink-0 border-b border-[#2A2D34] bg-[#121316] px-3 py-2 sm:px-4"
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {difficulty && (
            <span className="shrink-0 rounded border border-[#2A2D34] bg-[#1A1C20] px-1.5 py-0.5 text-[11px] font-medium uppercase tracking-wider text-[#9CA3AF]">
              {difficulty === 'core' ? 'Core' : 'Consult'}
            </span>
          )}
          <p
            data-testid="clinical-stem-text"
            title={clinicalStem}
            className="truncate text-sm font-medium text-[#E5E7EB]"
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
