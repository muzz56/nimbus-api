// Runs in every integration worker before any app module is imported.
const url = process.env.TEST_DATABASE_URL || 'postgresql://nimbus:nimbus@localhost:5544/nimbus_test';
process.env.DATABASE_URL = url;
process.env.TEST_DATABASE_URL = url;
process.env.JWT_SECRET = 'test-secret-for-integration-tests-only';
process.env.DEMO_MODE = 'true';
process.env.LOG_LEVEL = 'silent';
process.env.TIMELINE_SCALE = '0.01'; // a 10 s eSIM download takes 100 ms
process.env.SERVICE_LATENCY_MS = '0';
process.env.SUBSCRIPTION_POLL_MS = '40';
process.env.SUBSCRIPTION_MAX_SECONDS = '8';
