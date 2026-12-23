import { describe, expect, it } from 'vitest';
import { isPhoneRuntime } from '../../src/platform/runtime';

describe('T01 runtime', () => {
  it('T01 shell defaults to desktop in browser', () => {
    expect(isPhoneRuntime()).toBe(false);
  });
});
