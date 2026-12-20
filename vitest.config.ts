import { defineConfig } from 'vitest/config';

/**
 * Separate from vite.config.ts, which roots itself at ./client for the dashboard
 * build. Tests cover the server-side logic under ./src.
 */
export default defineConfig({
  test: {
    root: '.',
    include: ['src/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15000,
    env: {
      DATABASE_URL: 'postgresql://postgres:password@localhost:5432/pulse_analytics',
      JWT_SECRET: 'test-jwt-secret-value-at-least-32-chars',
      JWT_REFRESH_SECRET: 'test-refresh-secret-value-at-least-32',
      IDENTITY_PEPPER: 'test-identity-pepper-value-at-least-32',
      NODE_ENV: 'test',
    },
  },
});
