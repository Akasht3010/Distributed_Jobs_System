import assert from 'node:assert/strict';
import test from 'node:test';
import { retryDelaySecondsForAttempt, shouldRetryAttempt, shouldSimulateFailure } from '../src/consumers/retry-policy.js';

test('retry delay grows exponentially and caps at fifteen minutes', () => {
  assert.deepEqual([1, 2, 3].map(retryDelaySecondsForAttempt), [5, 10, 20]);
  assert.equal(retryDelaySecondsForAttempt(10), 900);
});

test('exhausted and permanent failures are not retried', () => {
  assert.equal(shouldRetryAttempt(1, 3, false), true);
  assert.equal(shouldRetryAttempt(3, 3, false), false);
  assert.equal(shouldRetryAttempt(1, 3, true), false);
});

test('failure simulation only affects the first run and configured attempts', () => {
  assert.equal(shouldSimulateFailure(true, 1, 1, 2), true);
  assert.equal(shouldSimulateFailure(true, 1, 3, 2), false);
  assert.equal(shouldSimulateFailure(true, 2, 1, 2), false);
  assert.equal(shouldSimulateFailure(false, 1, 1, 2), false);
});
