import path from 'node:path';

export const APP_PORT = 3100;
export const MOCK_PORT = 4010;
export const BE_MOCK_PORT = 4020;
export const BASE_URL = `http://127.0.0.1:${APP_PORT}`;
export const MOCK_URL = `http://127.0.0.1:${MOCK_PORT}`;
export const BE_MOCK_URL = `http://127.0.0.1:${BE_MOCK_PORT}`;

/** Dedicated database; the start script drops and recreates it on every run. */
export const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgres://bricks:bricks@localhost:5432/bricks_e2e';

export const DATA_DIR = path.resolve(process.cwd(), 'e2e/.tmp/data');
