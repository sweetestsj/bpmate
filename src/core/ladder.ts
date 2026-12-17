export type LadderStep = 0 | 1 | 2 | 3 | 4;

export const MIN_LADDER_STEP: LadderStep = 0;
export const MAX_LADDER_STEP: LadderStep = 4;

export interface LadderStepInfo {
  step: LadderStep;
  label: string;
  shortLabel: string;
  description: string;
}

export const LADDER_STEPS: readonly LadderStepInfo[] = [
  {
    step: 0,
    label: 'Slide Only',
    shortLabel: 'Slide',
    description: 'Assess H&E morphology across available magnifications without hints.',
  },
  {
    step: 1,
    label: 'Architecture Clue',
    shortLabel: 'Architecture',
    description: 'Reveal low-power architectural and structural pattern guidance.',
  },
  {
    step: 2,
    label: 'Cytology Clue',
    shortLabel: 'Cytology',
    description: 'Reveal nuclear, cytoplasmic, mitotic, and myoepithelial clue.',
  },
  {
    step: 3,
    label: 'Order IHC',
    shortLabel: 'Order IHC',
    description: 'Unlock immunohistochemical stain panels and stain interpretations.',
  },
  {
    step: 4,
    label: 'Sign-Out Diagnosis & Pearls',
    shortLabel: 'Sign-Out',
    description: 'Reveal final diagnosis, differentials, diagnostic criteria, and sign-out pearl.',
  },
] as const;

export interface LadderState {
  step: LadderStep;
  maxStepReached: LadderStep;
}

function clampLadderStep(value: number): LadderStep {
  if (!Number.isFinite(value)) {
    return MIN_LADDER_STEP;
  }
  const truncated = Math.trunc(value);
  if (truncated <= MIN_LADDER_STEP) {
    return MIN_LADDER_STEP;
  }
  if (truncated >= MAX_LADDER_STEP) {
    return MAX_LADDER_STEP;
  }
  return truncated as LadderStep;
}

export function createLadderState(initialStep: number = MIN_LADDER_STEP): LadderState {
  const step = clampLadderStep(initialStep);
  return {
    step,
    maxStepReached: step,
  };
}

export function advanceLadder(state: LadderState): LadderState {
  const current = clampLadderStep(state.step);
  if (current >= MAX_LADDER_STEP) {
    if (state.step === MAX_LADDER_STEP && state.maxStepReached === MAX_LADDER_STEP) {
      return state;
    }
    return {
      step: MAX_LADDER_STEP,
      maxStepReached: MAX_LADDER_STEP,
    };
  }
  const nextStep = (current + 1) as LadderStep;
  const currentMax = clampLadderStep(state.maxStepReached);
  return {
    step: nextStep,
    maxStepReached: nextStep > currentMax ? nextStep : currentMax,
  };
}

export function unlockToStep(state: LadderState, targetStep: number): LadderState {
  if (!Number.isFinite(targetStep)) {
    return state;
  }
  const current = clampLadderStep(state.step);
  const currentMax = clampLadderStep(state.maxStepReached);
  const clampedTarget = clampLadderStep(targetStep);
  const nextStep = clampedTarget > current ? clampedTarget : current;
  const nextMax = nextStep > currentMax ? nextStep : currentMax;
  if (nextStep === state.step && nextMax === state.maxStepReached) {
    return state;
  }
  return {
    step: nextStep,
    maxStepReached: nextMax,
  };
}

export function isIhcVisible(state: LadderState): boolean {
  return Number.isInteger(state.step) && state.step >= 3 && state.step <= MAX_LADDER_STEP;
}

export function isDiagnosisVisible(state: LadderState): boolean {
  return state.step === MAX_LADDER_STEP;
}

export function resetLadder(): LadderState {
  return {
    step: MIN_LADDER_STEP,
    maxStepReached: MIN_LADDER_STEP,
  };
}
