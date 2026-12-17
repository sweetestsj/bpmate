export interface GenerationGuard {
  next(): number;
  isCurrent(gen: number): boolean;
  current(): number;
  invalidate(): number;
}

export function createGenerationGuard(initial = 0): GenerationGuard {
  let gen =
    Number.isInteger(initial) && initial >= 0 && Number.isSafeInteger(initial)
      ? initial
      : 0;

  return {
    next(): number {
      gen += 1;
      return gen;
    },
    isCurrent(candidate: number): boolean {
      return Number.isInteger(candidate) && candidate >= 0 && candidate === gen;
    },
    current(): number {
      return gen;
    },
    invalidate(): number {
      gen += 1;
      return gen;
    },
  };
}
