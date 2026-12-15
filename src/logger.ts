import pino from 'pino';
import { getConfig } from './config';

/** Structured JSON logs. Vercel collects stdout, so no transport is needed. */
export const logger = pino({
  level: getConfig().logLevel,
  base: { service: 'nimbus-api' },
  redact: {
    paths: ['*.authorization', '*.password', '*.pin', '*.cvc', '*.number', '*.code', '*.refreshToken', '*.accessToken'],
    censor: '[redacted]',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});

export type Logger = typeof logger;
