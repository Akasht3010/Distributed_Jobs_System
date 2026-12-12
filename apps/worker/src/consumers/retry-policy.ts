export function retryDelaySecondsForAttempt(attemptNumber: number): number {
  if (!Number.isInteger(attemptNumber) || attemptNumber < 1) {
    throw new RangeError('attemptNumber must be a positive integer');
  }
  return Math.min(5 * 2 ** (attemptNumber - 1), 900);
}

export function shouldRetryAttempt(attemptNumber: number, maxAttempts: number, permanent: boolean): boolean {
  return !permanent && attemptNumber < maxAttempts;
}

export function shouldSimulateFailure(enabled: boolean, runNumber: number, attemptNumber: number, failFirstAttempts: number): boolean {
  return enabled && runNumber === 1 && attemptNumber <= failFirstAttempts;
}
