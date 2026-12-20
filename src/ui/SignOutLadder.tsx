import { useEffect, useRef, useState } from 'react';
import {
  isDiagnosisVisible,
  isIhcVisible,
  type LadderState,
  type LadderStep,
  type PathologyCase,
} from '../core';
import { isSafeExternalHttpUrl } from './slideUtils';

export interface SignOutLadderProps {
  activeCase: PathologyCase | null;
  ladder: LadderState;
  activeSlideMode: 'he' | 'ihc';
  activeIhcIndex: number;
  expanded: boolean;
  onToggleExpanded: () => void;
  onAdvanceStep: () => void;
  onUnlockStep: (targetStep: LadderStep) => void;
  onSelectIhcStain: (index: number) => void;
  onReturnToHe: () => void;
}

export function SignOutLadder({
  activeCase,
  ladder,
  activeSlideMode,
  activeIhcIndex,
  expanded,
  onToggleExpanded,
  onAdvanceStep,
  onUnlockStep,
  onSelectIhcStain,
  onReturnToHe,
}: SignOutLadderProps) {
  const [revealedInterpretationCaseId, setRevealedInterpretationCaseId] = useState<
    string | null
  >(null);

  const ihcVisible = activeCase !== null && isIhcVisible(ladder);
  const diagnosisVisible = activeCase !== null && isDiagnosisVisible(ladder);
  const prevIhcVisibleRef = useRef(ihcVisible);
  const prevDiagnosisVisibleRef = useRef(diagnosisVisible);
  const ihcSectionRef = useRef<HTMLDivElement | null>(null);
  const diagnosisSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const ihcBecameVisible = !prevIhcVisibleRef.current && ihcVisible;
    const diagnosisBecameVisible = !prevDiagnosisVisibleRef.current && diagnosisVisible;
    prevIhcVisibleRef.current = ihcVisible;
    prevDiagnosisVisibleRef.current = diagnosisVisible;

    if (diagnosisBecameVisible) {
      diagnosisSectionRef.current?.scrollIntoView?.({ block: 'nearest' });
    } else if (ihcBecameVisible && activeCase && activeCase.ihcSlides.length > 0) {
      ihcSectionRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [activeCase, ihcVisible, diagnosisVisible]);

  if (!activeCase) {
    return (
      <section
        aria-label="Sign-Out Ladder"
        className="min-h-0 flex-1 overflow-y-auto bg-[#121316] px-3 py-3 sm:px-4"
      >
        <div className="mx-auto max-w-7xl rounded-xl border border-[#2A2D34] bg-[#1A1C20] p-4 text-center text-xs text-[#9CA3AF]">
          Sign-Out Ladder is ready once a case pack is loaded.
        </div>
      </section>
    );
  }

  const showIhcInterpretation =
    diagnosisVisible || revealedInterpretationCaseId === activeCase.id;
  const activeIhcSlide = ihcVisible
    ? (activeCase.ihcSlides[activeIhcIndex] ?? activeCase.ihcSlides[0] ?? null)
    : null;

  return (
    <section
      aria-label="Sign-Out Ladder"
      data-testid="sign-out-ladder"
      className="min-h-0 flex-1 overflow-y-auto bg-[#121316] px-3 pb-3 pt-0 sm:px-4 sm:pb-4"
    >
      <div className="mx-auto max-w-7xl space-y-1.5 sm:space-y-2">
        {/* Sticky single-row ladder toolbar */}
        <div className="sticky top-0 z-10 -mx-3 flex items-center justify-between gap-1.5 border-b border-[#2A2D34]/80 bg-[#121316]/95 px-3 py-2 backdrop-blur-xs sm:-mx-4 sm:gap-2 sm:px-4">
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            <span className="truncate text-[11px] font-semibold uppercase tracking-wider text-[#9CA3AF] sm:text-xs">
              Sign-Out Ladder
            </span>
            <span
              data-testid="ladder-step-badge"
              className="shrink-0 rounded border border-[#2A2D34] bg-[#1A1C20] px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-[#E5E7EB] sm:px-2"
            >
              Step {ladder.step}/4
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {ladder.step < 4 && (
              <button
                type="button"
                onClick={onAdvanceStep}
                aria-label="Reveal Next Step"
                className="inline-flex h-8 items-center rounded-md bg-[#E5E7EB] px-2.5 text-xs font-semibold whitespace-nowrap text-[#121316] transition-colors hover:bg-white sm:h-7 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
              >
                <span className="sm:hidden">Reveal Next</span>
                <span className="hidden sm:inline">Reveal Next Step</span>
              </button>
            )}
            <button
              type="button"
              onClick={onToggleExpanded}
              aria-expanded={expanded}
              aria-label={expanded ? 'Collapse Panel' : 'Expand Panel'}
              className="inline-flex h-8 items-center rounded-md border border-[#2A2D34] bg-[#1A1C20] px-2.5 text-xs font-medium whitespace-nowrap text-[#9CA3AF] hover:border-[#4B5563] hover:text-[#E5E7EB] sm:h-7 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
            >
              <span className="sm:hidden">{expanded ? 'Collapse' : 'Expand'}</span>
              <span className="hidden sm:inline">
                {expanded ? 'Collapse Panel' : 'Expand Panel'}
              </span>
            </button>
          </div>
        </div>

        {/* Step 1: Architectural Clue */}
        <div className="rounded-lg border border-[#2A2D34] bg-[#1A1C20]">
          <button
            type="button"
            onClick={() => onUnlockStep(1)}
            aria-expanded={ladder.step >= 1}
            className="flex min-h-[40px] w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-[#E5E7EB] hover:bg-[#22252B] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden="true"
                className={`h-2 w-2 shrink-0 rounded-full ${
                  ladder.step >= 1 ? 'bg-[#E5E7EB]' : 'border border-[#6B7280]'
                }`}
              />
              <span className="min-w-0">Step 1 — Architectural Clue (Low Power)</span>
            </span>
            <span
              className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] leading-none font-medium ${
                ladder.step >= 1
                  ? 'border-[#3B404A] bg-[#22252B] text-[#E5E7EB]'
                  : 'border-[#2A2D34] bg-[#121316] text-[#9CA3AF]'
              }`}
            >
              {ladder.step >= 1 ? (
                'Unlocked'
              ) : (
                <>
                  <span className="sm:hidden">Locked</span>
                  <span className="hidden sm:inline">Tap to unlock</span>
                </>
              )}
            </span>
          </button>
          {ladder.step >= 1 && (
            <div
              data-testid="ladder-architecture-clue"
              className="border-t border-[#2A2D34] px-3 py-2 text-xs leading-relaxed text-[#E5E7EB] sm:text-sm"
            >
              {activeCase.clues.architecture}
            </div>
          )}
        </div>

        {/* Step 2: Cytologic Clue */}
        <div className="rounded-lg border border-[#2A2D34] bg-[#1A1C20]">
          <button
            type="button"
            onClick={() => onUnlockStep(2)}
            aria-expanded={ladder.step >= 2}
            className="flex min-h-[40px] w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-[#E5E7EB] hover:bg-[#22252B] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden="true"
                className={`h-2 w-2 shrink-0 rounded-full ${
                  ladder.step >= 2 ? 'bg-[#E5E7EB]' : 'border border-[#6B7280]'
                }`}
              />
              <span className="min-w-0">Step 2 — Cytologic Clue (High Power)</span>
            </span>
            <span
              className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] leading-none font-medium ${
                ladder.step >= 2
                  ? 'border-[#3B404A] bg-[#22252B] text-[#E5E7EB]'
                  : 'border-[#2A2D34] bg-[#121316] text-[#9CA3AF]'
              }`}
            >
              {ladder.step >= 2 ? (
                'Unlocked'
              ) : (
                <>
                  <span className="sm:hidden">Locked</span>
                  <span className="hidden sm:inline">Tap to unlock</span>
                </>
              )}
            </span>
          </button>
          {ladder.step >= 2 && (
            <div
              data-testid="ladder-cytology-clue"
              className="border-t border-[#2A2D34] px-3 py-2 text-xs leading-relaxed text-[#E5E7EB] sm:text-sm"
            >
              {activeCase.clues.cytology}
            </div>
          )}
        </div>

        {/* Step 3: Order IHC (STRICT INVARIANT: zero IHC details in DOM when !ihcVisible) */}
        <div
          ref={ihcSectionRef}
          className="scroll-mt-14 rounded-lg border border-[#2A2D34] bg-[#1A1C20]"
        >
          <button
            type="button"
            onClick={() => onUnlockStep(3)}
            aria-expanded={ihcVisible}
            className="flex min-h-[40px] w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-[#E5E7EB] hover:bg-[#22252B] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden="true"
                className={`h-2 w-2 shrink-0 rounded-full ${
                  ihcVisible ? 'bg-[#E5E7EB]' : 'border border-[#6B7280]'
                }`}
              />
              <span className="min-w-0">Step 3 — Order IHC</span>
            </span>
            <span
              className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] leading-none font-medium ${
                ihcVisible
                  ? 'border-[#3B404A] bg-[#22252B] text-[#E5E7EB]'
                  : 'border-[#2A2D34] bg-[#121316] text-[#9CA3AF]'
              }`}
            >
              {ihcVisible ? (
                'Unlocked'
              ) : (
                <>
                  <span className="sm:hidden">Locked</span>
                  <span className="hidden sm:inline">Tap to unlock</span>
                </>
              )}
            </span>
          </button>

          {ihcVisible && (
            <div
              data-testid="ladder-ihc-panel"
              className="space-y-2.5 border-t border-[#2A2D34] px-3 py-2.5"
            >
              {activeCase.ihcSlides.length === 0 ? (
                <p className="text-xs text-[#9CA3AF]">
                  Diagnosis on this case is established on H&amp;E morphology; no auxiliary IHC
                  stains are attached.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div
                      role="tablist"
                      aria-label="Ordered IHC stains"
                      className="flex flex-wrap items-center gap-1.5"
                    >
                      {activeCase.ihcSlides.map((slide, idx) => {
                        const isSelected =
                          activeSlideMode === 'ihc' && activeIhcIndex === idx;
                        return (
                          <button
                            key={`${slide.stain}-${idx}`}
                            type="button"
                            role="tab"
                            aria-selected={isSelected}
                            onClick={() => onSelectIhcStain(idx)}
                            className={`inline-flex min-h-[36px] items-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB] ${
                              isSelected
                                ? 'border-[#E5E7EB] bg-[#E5E7EB] text-[#121316]'
                                : 'border-[#2A2D34] bg-[#121316] text-[#E5E7EB] hover:border-[#4B5563]'
                            }`}
                          >
                            {slide.stain}
                          </button>
                        );
                      })}
                    </div>

                    {activeSlideMode === 'ihc' && (
                      <button
                        type="button"
                        onClick={onReturnToHe}
                        className="inline-flex min-h-[36px] items-center rounded-md border border-[#2A2D34] bg-[#121316] px-2.5 py-1 text-xs font-medium text-[#9CA3AF] hover:border-[#4B5563] hover:text-[#E5E7EB]"
                      >
                        Switch to H&amp;E
                      </button>
                    )}
                  </div>

                  {activeIhcSlide && (
                    <div className="space-y-1.5">
                      {!diagnosisVisible && (
                        <button
                          type="button"
                          onClick={() =>
                            setRevealedInterpretationCaseId((prev) =>
                              prev === activeCase.id ? null : activeCase.id,
                            )
                          }
                          aria-expanded={showIhcInterpretation}
                          className="text-xs font-medium text-[#9CA3AF] underline decoration-[#4B5563] underline-offset-2 hover:text-[#E5E7EB]"
                        >
                          {showIhcInterpretation
                            ? `Hide ${activeIhcSlide.stain} interpretation`
                            : `Reveal ${activeIhcSlide.stain} interpretation`}
                        </button>
                      )}

                      {showIhcInterpretation && (
                        <p
                          data-testid="ihc-interpretation-text"
                          className="rounded-md border border-[#2A2D34] bg-[#121316] px-2.5 py-2 text-xs leading-relaxed text-[#E5E7EB]"
                        >
                          <span className="font-semibold">{activeIhcSlide.stain}: </span>
                          {activeIhcSlide.interpretation}
                        </p>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Step 4: Sign-Out Diagnosis & Pearls (STRICT INVARIANT: absent before Step 4) */}
        <div
          ref={diagnosisSectionRef}
          className="scroll-mt-14 rounded-lg border border-[#2A2D34] bg-[#1A1C20]"
        >
          <button
            type="button"
            onClick={() => onUnlockStep(4)}
            aria-expanded={diagnosisVisible}
            className="flex min-h-[40px] w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-[#E5E7EB] hover:bg-[#22252B] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#E5E7EB]"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden="true"
                className={`h-2 w-2 shrink-0 rounded-full ${
                  diagnosisVisible ? 'bg-[#E5E7EB]' : 'border border-[#6B7280]'
                }`}
              />
              <span className="min-w-0">Step 4 — Sign-Out Diagnosis &amp; Pearls</span>
            </span>
            <span
              className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] leading-none font-medium ${
                diagnosisVisible
                  ? 'border-[#3B404A] bg-[#22252B] text-[#E5E7EB]'
                  : 'border-[#2A2D34] bg-[#121316] text-[#9CA3AF]'
              }`}
            >
              {diagnosisVisible ? (
                'Unlocked'
              ) : (
                <>
                  <span className="sm:hidden">Locked</span>
                  <span className="hidden sm:inline">Tap to unlock</span>
                </>
              )}
            </span>
          </button>

          {diagnosisVisible && (
            <div
              data-testid="ladder-diagnosis-panel"
              className="space-y-3 border-t border-[#2A2D34] px-3 py-3 text-xs sm:text-sm"
            >
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#9CA3AF]">
                  Final Sign-Out Diagnosis
                </p>
                <p
                  data-testid="final-diagnosis-text"
                  className="mt-0.5 text-sm font-semibold text-[#E5E7EB] sm:text-base"
                >
                  {activeCase.diagnosis}
                </p>
              </div>

              {activeCase.differentials.length > 0 && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[#9CA3AF]">
                    Key Differentials
                  </p>
                  <ul className="mt-1.5 space-y-1.5">
                    {activeCase.differentials.map((diff, idx) => (
                      <li
                        key={`${diff.entity}-${idx}`}
                        className="rounded-md border border-[#2A2D34] bg-[#121316] px-2.5 py-2"
                      >
                        <span className="font-semibold text-[#E5E7EB]">
                          {diff.entity}:{' '}
                        </span>
                        <span className="text-[#9CA3AF]">
                          {diff.distinguishingFeatures}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {activeCase.criteria.length > 0 && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[#9CA3AF]">
                    WHO 5th Ed. / ASCO-CAP Criteria &amp; Cutoffs
                  </p>
                  <ul className="mt-1 list-disc space-y-1 pl-4 text-[#E5E7EB]">
                    {activeCase.criteria.map((criterion, idx) => (
                      <li key={idx} className="leading-relaxed">
                        {criterion}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="rounded-md border border-[#2A2D34] bg-[#121316] px-3 py-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#9CA3AF]">
                  Core-Biopsy / Sign-Out Pearl
                </p>
                <p className="mt-1 leading-relaxed text-[#E5E7EB]">
                  {activeCase.signOutPearl}
                </p>
              </div>

              {activeCase.references.length > 0 && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[#9CA3AF]">
                    References
                  </p>
                  <ul className="mt-1 space-y-1 text-xs text-[#9CA3AF]">
                    {activeCase.references.map((ref, idx) => (
                      <li key={idx}>
                        {isSafeExternalHttpUrl(ref.url) ? (
                          <a
                            href={ref.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[#E5E7EB] underline decoration-[#4B5563] underline-offset-2 hover:decoration-[#E5E7EB]"
                          >
                            {ref.citation}
                          </a>
                        ) : (
                          <span>{ref.citation}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
