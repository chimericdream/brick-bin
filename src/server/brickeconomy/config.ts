import { assertBaseUrl, type BeConfig } from './client';

export const DEFAULT_BASE_URL = 'https://www.brickeconomy.com/api/v1';

/**
 * BrickEconomy settings from the environment, or null when no API key is set (the integration is
 * then off, and the retail-price rules still work). The key is the household's own Premium key:
 * it is never stored in the database, never logged, and never sent to the browser.
 */
export function getBeConfig(
  env: Record<string, string | undefined> = process.env,
): BeConfig | null {
  const apiKey = env.BRICKECONOMY_API_KEY?.trim();
  if (!apiKey) return null;
  const baseUrl = env.BRICKECONOMY_BASE_URL?.trim() || DEFAULT_BASE_URL;
  assertBaseUrl(baseUrl);
  return {
    apiKey,
    baseUrl,
    userAgent: `BrickBin/${env.APP_VERSION ?? '0.1'} (+https://brick-bin.app)`,
  };
}

/** Whether a key is set, for pages that only need to know that. */
export const isBeConfigured = (env: Record<string, string | undefined> = process.env): boolean =>
  Boolean(env.BRICKECONOMY_API_KEY?.trim());
