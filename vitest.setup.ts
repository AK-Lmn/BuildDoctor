import '@testing-library/jest-dom';

import { beforeEach } from 'vitest';
import { resetAiCache } from './lib/ai-cache';
import { resetPolicyState } from './lib/policy';

// Caches are process-wide; isolate every test from the previous one.
beforeEach(() => {
  resetAiCache();
  resetPolicyState();
});
