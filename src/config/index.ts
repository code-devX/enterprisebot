import { config as loadEnv } from 'dotenv';
import { z } from 'zod';

loadEnv();

const schema = z.object({
  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),
  MONGODB_DB: z.string().default('enterprisebot'),
  PORT: z.coerce.number().int().positive().default(4000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  JWT_TTL: z.string().default('12h'),
  ADMIN_EMAIL: z.string().email().default('admin@enterprisebot.dev'),
  ADMIN_PASSWORD: z.string().min(8).default('Admin@12345'),
  SHARD_COUNT: z.coerce.number().int().positive().default(1),
  SHARD_INDEX: z.coerce.number().int().nonnegative().default(0),
  SOCKET_BUFFER_CAPACITY: z.coerce.number().int().positive().default(256),
  SOCKET_RATE_BURST: z.coerce.number().int().positive().default(60),
  SOCKET_RATE_REFILL: z.coerce.number().positive().default(20),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`);
  throw new Error(`Invalid environment configuration:\n${details.join('\n')}`);
}

if (parsed.data.SHARD_INDEX >= parsed.data.SHARD_COUNT) {
  throw new Error('SHARD_INDEX must be less than SHARD_COUNT');
}

export const config = Object.freeze(parsed.data);
export type AppConfig = typeof config;
