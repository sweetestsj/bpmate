import { describe, expect, it } from 'vitest';
import {
  LADDER_STEPS,
  MAX_LADDER_STEP,
  MIN_LADDER_STEP,
  advanceLadder,
  createLadderState,
  isDiagnosisVisible,
  isIhcVisible,
  resetLadder,
  unlockToStep,
  type LadderState,
} from '../../src/core';

describe('Sign-Out Ladder state machine', () => {
  it('defines all 5 ladder steps from 0 through 4', () => {
    expect(MIN_LADDER_STEP).toBe(0);
    expect(MAX_LADDER_STEP).toBe(4);
    expect(LADDER_STEPS.map((s) => s.step)).toEqual([0, 1, 2, 3, 4]);
  });

  it('starts at step 0 and advances monotonically to step 4', () => {
    let state = createLadderState();
    expect(state).toEqual({ step: 0, maxStepReached: 0 });
    expect(isIhcVisible(state)).toBe(false);
    expect(isDiagnosisVisible(state)).toBe(false);

    state = advanceLadder(state);
    expect(state).toEqual({ step: 1, maxStepReached: 1 });
    expect(isIhcVisible(state)).toBe(false);
    expect(isDiagnosisVisible(state)).toBe(false);

    state = advanceLadder(state);
    expect(state).toEqual({ step: 2, maxStepReached: 2 });
    expect(isIhcVisible(state)).toBe(false);
    expect(isDiagnosisVisible(state)).toBe(false);

    state = advanceLadder(state);
    expect(state).toEqual({ step: 3, maxStepReached: 3 });
    expect(isIhcVisible(state)).toBe(true);
    expect(isDiagnosisVisible(state)).toBe(false);

    state = advanceLadder(state);
    expect(state).toEqual({ step: 4, maxStepReached: 4 });
    expect(isIhcVisible(state)).toBe(true);
    expect(isDiagnosisVisible(state)).toBe(true);

    // Saturates idempotently at step 4
    const saturated = advanceLadder(state);
    expect(saturated).toBe(state);
  });

  it('enforces strict hidden-IHC invariant for steps 0, 1, 2 and visibility at 3, 4', () => {
    expect(isIhcVisible({ step: 0, maxStepReached: 4 })).toBe(false);
    expect(isIhcVisible({ step: 1, maxStepReached: 4 })).toBe(false);
    expect(isIhcVisible({ step: 2, maxStepReached: 4 })).toBe(false);
    expect(isIhcVisible({ step: 3, maxStepReached: 3 })).toBe(true);
    expect(isIhcVisible({ step: 4, maxStepReached: 4 })).toBe(true);

    // Fail closed on corrupted runtime step values
    expect(isIhcVisible({ step: -1, maxStepReached: 0 } as unknown as LadderState)).toBe(false);
    expect(isIhcVisible({ step: 5, maxStepReached: 4 } as unknown as LadderState)).toBe(false);
    expect(isIhcVisible({ step: Number.NaN, maxStepReached: 0 } as unknown as LadderState)).toBe(
      false,
    );
  });

  it('unlocks monotonically to target step and handles clamping / non-finite targets', () => {
    const start = createLadderState();
    const atThree = unlockToStep(start, 3);
    expect(atThree).toEqual({ step: 3, maxStepReached: 3 });
    expect(isIhcVisible(atThree)).toBe(true);
    expect(isDiagnosisVisible(atThree)).toBe(false);

    // Does not regress when unlocking a lower step
    expect(unlockToStep(atThree, 1)).toBe(atThree);
    expect(unlockToStep(atThree, Number.NaN)).toBe(atThree);
    expect(unlockToStep(atThree, Number.POSITIVE_INFINITY)).toBe(atThree);

    // Clamps out-of-bounds high step to 4
    const atFour = unlockToStep(atThree, 99);
    expect(atFour).toEqual({ step: 4, maxStepReached: 4 });
    expect(isDiagnosisVisible(atFour)).toBe(true);
  });

  it('clamps initial step safely and resets cleanly to step 0', () => {
    expect(createLadderState(-5)).toEqual({ step: 0, maxStepReached: 0 });
    expect(createLadderState(Number.NaN)).toEqual({ step: 0, maxStepReached: 0 });
    expect(createLadderState(10)).toEqual({ step: 4, maxStepReached: 4 });
    expect(resetLadder()).toEqual({ step: 0, maxStepReached: 0 });
  });
});
