/**
 * F22 — the documented way of limiting Playwright works.
 */
import { describe, expect, it } from 'vitest';
import { resolveWorkers } from '../../playwright.config';

describe('F22 the number of the workers of Playwright', () => {
  it('F22 a positive whole number is converted into a number', () => {
    expect(resolveWorkers('4')).toBe(4);
    expect(resolveWorkers(' 8 ')).toBe(8);
  });

  it('F22 a percentage is kept as it is', () => {
    expect(resolveWorkers('50%')).toBe('50%');
    expect(resolveWorkers('100%')).toBe('100%');
  });

  it('F22 the default is all the logical cores', () => {
    expect(resolveWorkers(undefined)).toBe('100%');
    expect(resolveWorkers('')).toBe('100%');
  });

  it('F22 an invalid value is reported with a clear message', () => {
    expect(() => resolveWorkers('0')).toThrow(/E2E_WORKERS/);
    expect(() => resolveWorkers('-2')).toThrow(/E2E_WORKERS/);
    expect(() => resolveWorkers('много')).toThrow(/E2E_WORKERS/);
    expect(() => resolveWorkers('0%')).toThrow(/E2E_WORKERS/);
  });
});
