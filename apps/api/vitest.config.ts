import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://peopleos:peopleos_dev@127.0.0.1:5432/peopleos_test',
      LOGIN_RATE_LIMIT_PER_MINUTE: '1000',
      DATA_ENCRYPTION_KEY: 'dGVzdC1vbmx5LWtleS1kby1ub3QtdXNlLWluLXByb2Q=',
      APP_BASE_URL: 'http://localhost:5173',
    },
  },
});
