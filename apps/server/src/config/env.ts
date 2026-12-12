import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from '@ridgy/memory';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../..');

export interface ServerConfig {
  databaseUrl: string;
  port: number;
  host: string;
  corsOrigin: string;
  geminiApiKey: string;
  geminiModelHydrogen: string;
  geminiModelNeon: string;
  geminiModelStt: string;
  compactionWindowSize: number;
  tokenTtlDays: number;
  embeddingUrl: string;
  embeddingModel: string;
  subqApiKey: string;
  consolidationInactivityMs: number;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
  reminderPollMs: number;
  googleClientId: string;
  googleClientSecret: string;
  googleRedirectUri: string;
  tokenEncryptionKey: string;
  mandrelUrl: string;
  mandrelApiKey: string;
  mandrelActorId: string;
  storageBackend: 'local' | 's3';
  localStorageDir: string;
  s3Endpoint: string;
  s3Bucket: string;
  s3Region: string;
  s3AccessKey: string;
  s3SecretKey: string;
  s3ForcePathStyle: boolean;
}

export function loadServerConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  loadDotEnv(path.join(REPO_ROOT, '.env'));
  loadDotEnv(path.resolve(process.cwd(), '.env'));

  return {
    databaseUrl:
      overrides.databaseUrl ??
      process.env.DATABASE_URL ??
      'postgresql://postgres@localhost:5432/ridgy',
    port: overrides.port ?? Number(process.env.PORT || 3400),
    host: overrides.host ?? process.env.HOST ?? '0.0.0.0',
    corsOrigin: overrides.corsOrigin ?? process.env.CORS_ORIGIN ?? 'http://localhost:5173',
    geminiApiKey: overrides.geminiApiKey ?? process.env.GEMINI_API_KEY ?? '',
    geminiModelHydrogen:
      overrides.geminiModelHydrogen ?? process.env.GEMINI_MODEL_HYDROGEN ?? 'gemini-4-hydrogen',
    geminiModelNeon:
      overrides.geminiModelNeon ?? process.env.GEMINI_MODEL_NEON ?? 'gemini-4-neon',
    geminiModelStt:
      overrides.geminiModelStt ?? process.env.GEMINI_MODEL_STT ?? 'gemini-4-hydrogen',
    compactionWindowSize:
      overrides.compactionWindowSize ?? Number(process.env.COMPACTION_WINDOW_SIZE || 12),
    tokenTtlDays: overrides.tokenTtlDays ?? Number(process.env.TOKEN_TTL_DAYS || 30),
    embeddingUrl:
      overrides.embeddingUrl ??
      process.env.EMBEDDING_URL ??
      'http://127.0.0.1:11434/api/embed',
    embeddingModel:
      overrides.embeddingModel ?? process.env.EMBEDDING_MODEL ?? 'embeddinggemma',
    subqApiKey: overrides.subqApiKey ?? process.env.SUBQ_API_KEY ?? '',
    consolidationInactivityMs:
      overrides.consolidationInactivityMs ??
      Number(process.env.CONSOLIDATION_INACTIVITY_MS || 15 * 60 * 1000),
    vapidPublicKey: overrides.vapidPublicKey ?? process.env.VAPID_PUBLIC_KEY ?? '',
    vapidPrivateKey: overrides.vapidPrivateKey ?? process.env.VAPID_PRIVATE_KEY ?? '',
    vapidSubject:
      overrides.vapidSubject ?? process.env.VAPID_SUBJECT ?? 'mailto:ridgy@ridgetopai.net',
    reminderPollMs:
      overrides.reminderPollMs ?? Number(process.env.REMINDER_POLL_MS || 30_000),
    googleClientId: overrides.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? '',
    googleClientSecret: overrides.googleClientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? '',
    googleRedirectUri:
      overrides.googleRedirectUri ??
      process.env.GOOGLE_REDIRECT_URI ??
      'http://localhost:3400/api/google/callback',
    tokenEncryptionKey:
      overrides.tokenEncryptionKey ??
      process.env.TOKEN_ENCRYPTION_KEY ??
      'ridgy-dev-local-encryption-key-change-in-prod',
    mandrelUrl: overrides.mandrelUrl ?? process.env.MANDREL_URL ?? '',
    mandrelApiKey: overrides.mandrelApiKey ?? process.env.MANDREL_API_KEY ?? '',
    mandrelActorId: overrides.mandrelActorId ?? process.env.MANDREL_ACTOR_ID ?? 'ridgy',
    storageBackend:
      overrides.storageBackend ??
      (process.env.STORAGE_BACKEND === 's3' ||
      (process.env.STORAGE_BACKEND !== 'local' &&
        Boolean(
          process.env.S3_ENDPOINT &&
            process.env.S3_BUCKET &&
            process.env.S3_ACCESS_KEY &&
            process.env.S3_SECRET_KEY
        ))
        ? 's3'
        : 'local'),
    localStorageDir:
      overrides.localStorageDir ??
      (process.env.LOCAL_STORAGE_DIR?.trim() || path.join(REPO_ROOT, 'data', 'uploads')),
    s3Endpoint: overrides.s3Endpoint ?? process.env.S3_ENDPOINT ?? '',
    s3Bucket: overrides.s3Bucket ?? process.env.S3_BUCKET ?? '',
    s3Region: overrides.s3Region ?? process.env.S3_REGION ?? 'us-east-1',
    s3AccessKey: overrides.s3AccessKey ?? process.env.S3_ACCESS_KEY ?? '',
    s3SecretKey: overrides.s3SecretKey ?? process.env.S3_SECRET_KEY ?? '',
    s3ForcePathStyle:
      overrides.s3ForcePathStyle ??
      (process.env.S3_FORCE_PATH_STYLE !== undefined
        ? process.env.S3_FORCE_PATH_STYLE === 'true'
        : true),
  };
}
