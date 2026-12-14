import { describe, expect, it } from 'vitest';

import { DEFAULT_BASE_URL, getBeConfig, isBeConfigured } from './config';

describe('getBeConfig', () => {
  it('is off without a key, so the integration stays hidden', () => {
    expect(getBeConfig({})).toBeNull();
    expect(getBeConfig({ BRICKECONOMY_API_KEY: '  ' })).toBeNull();
    expect(isBeConfigured({})).toBe(false);
  });

  it('uses the real API unless pointed elsewhere, and names Brick Bin in the user agent', () => {
    const cfg = getBeConfig({ BRICKECONOMY_API_KEY: ' k ', APP_VERSION: '1.4.0' })!;
    expect(cfg).toMatchObject({
      apiKey: 'k',
      baseUrl: DEFAULT_BASE_URL,
      userAgent: 'BrickBin/1.4.0 (+https://brick-bin.app)',
    });
    expect(isBeConfigured({ BRICKECONOMY_API_KEY: 'k' })).toBe(true);
  });

  it('accepts a loopback mock over http and nothing else over http', () => {
    expect(
      getBeConfig({ BRICKECONOMY_API_KEY: 'k', BRICKECONOMY_BASE_URL: 'http://127.0.0.1:4010/be' })
        ?.baseUrl,
    ).toBe('http://127.0.0.1:4010/be');
    expect(() =>
      getBeConfig({ BRICKECONOMY_API_KEY: 'k', BRICKECONOMY_BASE_URL: 'http://example.com/api' }),
    ).toThrow(/https/);
  });
});
