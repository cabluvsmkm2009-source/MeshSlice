import { describe, expect, test } from 'bun:test';
import { defaultSupportDensity, SUPPORT_DENSITY_LARGE, SUPPORT_DENSITY_SMALL, SUPPORT_LARGE_OBJECT_MM } from '../src/shared/support';

describe('default support density from the object', () => {
  test('small parts get 50%, parts 80 mm or larger get 60%', () => {
    expect(SUPPORT_DENSITY_SMALL).toBe(50);
    expect(SUPPORT_DENSITY_LARGE).toBe(60);
    expect(SUPPORT_LARGE_OBJECT_MM).toBe(80);
    expect(defaultSupportDensity(null)).toBe(50);
    expect(defaultSupportDensity([20, 20, 20])).toBe(50);
    expect(defaultSupportDensity([79.9, 10, 10])).toBe(50);
    expect(defaultSupportDensity([80, 10, 10])).toBe(60);
    expect(defaultSupportDensity([10, 120, 10])).toBe(60);
    expect(defaultSupportDensity([10, 10, 200])).toBe(60);
  });
});
