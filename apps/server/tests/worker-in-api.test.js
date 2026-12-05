import { describe, it, expect } from 'vitest';
import { shouldRunWorkerInApi } from '../workers/emailWorker.js';

describe('shouldRunWorkerInApi', () => {
  it('is off unless RUN_EMAIL_WORKER is "true"', () => {
    expect(shouldRunWorkerInApi({})).toBe(false);
    expect(shouldRunWorkerInApi({ RUN_EMAIL_WORKER: 'false' })).toBe(false);
    expect(shouldRunWorkerInApi({ RUN_EMAIL_WORKER: 'true' })).toBe(true);
    expect(shouldRunWorkerInApi({ RUN_EMAIL_WORKER: 'TRUE' })).toBe(true);
  });
});
