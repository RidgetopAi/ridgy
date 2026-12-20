import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import type { Pool } from 'pg';
import type { EmbedFn, ExtractorFn } from '@ridgy/memory';
import { loadServerConfig, type ServerConfig } from './config/env.js';
import { createDbPool } from './db/pool.js';
import { runAllMigrations } from './db/migrate.js';
import { AuthService } from './modules/auth/auth.service.js';
import { registerAuthRoutes } from './modules/auth/auth.routes.js';
import { MemoryService } from './modules/memory/memory.service.js';
import { registerMemoryRoutes } from './modules/memory/memory.routes.js';
import { GeminiAgentClient, type AgentClient } from './agent/gemini-client.js';
import { ChatService } from './modules/chat/chat.service.js';
import { registerChatRoutes } from './modules/chat/chat.routes.js';
import { VoiceService } from './modules/voice/voice.service.js';
import { registerVoiceRoutes } from './modules/voice/voice.routes.js';
import { PushService } from './modules/todos/push.service.js';
import { TodosService } from './modules/todos/todos.service.js';
import { registerTodosRoutes } from './modules/todos/todos.routes.js';
import { GoogleAuthService } from './modules/google/google-auth.service.js';
import { CalendarService } from './modules/google/calendar.service.js';
import { GmailService } from './modules/google/gmail.service.js';
import { registerGoogleRoutes } from './modules/google/google.routes.js';
import { SettingsService } from './modules/settings/settings.service.js';
import { registerSettingsRoutes } from './modules/settings/settings.routes.js';
import { DocsService } from './modules/docs/docs.service.js';
import { registerDocsRoutes } from './modules/docs/docs.routes.js';
import { MandrelBridgeService } from './modules/mandrel/mandrel.service.js';
import { registerMandrelRoutes } from './modules/mandrel/mandrel.routes.js';
import { createObjectStorage, type ObjectStorage } from './modules/attachments/storage.js';
import { AttachmentsService } from './modules/attachments/attachments.service.js';
import { registerAttachmentsRoutes } from './modules/attachments/attachments.routes.js';
import { PlannerService } from './modules/planner/planner.service.js';
import { registerPlannerRoutes } from './modules/planner/planner.routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface BuildAppOptions {
  config?: Partial<ServerConfig>;
  pool?: Pool;
  agentClient?: AgentClient;
  extractor?: ExtractorFn;
  embedder?: EmbedFn;
  objectStorage?: ObjectStorage;
  autoMigrate?: boolean;
  autoScheduleConsolidation?: boolean;
  autoScheduleReminders?: boolean;
  logger?: boolean;
}

export interface RidgyAppContext {
  app: FastifyInstance;
  config: ServerConfig;
  pool: Pool;
  authService: AuthService;
  memoryService: MemoryService;
  todosService: TodosService;
  pushService: PushService;
  googleAuthService: GoogleAuthService;
  calendarService: CalendarService;
  gmailService: GmailService;
  docsService: DocsService;
  mandrelService: MandrelBridgeService;
  attachmentsService: AttachmentsService;
  plannerService: PlannerService;
  settingsService: SettingsService;
  chatService: ChatService;
  voiceService: VoiceService;
  close: () => Promise<void>;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<RidgyAppContext> {
  const config = loadServerConfig(options.config);
  const ownsPool = !options.pool;
  const pool = options.pool ?? createDbPool(config.databaseUrl);

  if (options.autoMigrate !== false) {
    await runAllMigrations(pool);
  }

  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 25 * 1024 * 1024,
  });

  await app.register(cors, {
    origin: true,
    credentials: true,
  });

  await app.register(multipart, {
    limits: {
      fileSize: 20 * 1024 * 1024,
      files: 1,
    },
  });

  const authService = new AuthService(pool, config.tokenTtlDays);
  const memoryService = new MemoryService({
    pool,
    config,
    extractor: options.extractor,
    embedder: options.embedder,
    autoScheduleConsolidation: options.autoScheduleConsolidation ?? true,
  });
  const pushService = new PushService(
    pool,
    config.vapidPublicKey,
    config.vapidPrivateKey,
    config.vapidSubject
  );
  const todosService = new TodosService(pool, pushService);
  if (options.autoScheduleReminders !== false) {
    todosService.startReminderScheduler(config.reminderPollMs);
  }

  const googleAuthService = new GoogleAuthService(pool, config);
  const calendarService = new CalendarService(googleAuthService);
  const gmailService = new GmailService(googleAuthService);
  const objectStorage = options.objectStorage ?? createObjectStorage(config);
  const docsService = new DocsService(pool, config, options.embedder, objectStorage);
  const mandrelService = new MandrelBridgeService(config);
  const attachmentsService = new AttachmentsService(
    pool,
    objectStorage,
    config.tokenEncryptionKey
  );
  const settingsService = new SettingsService(
    pool,
    config,
    pushService,
    googleAuthService,
    docsService,
    mandrelService,
    attachmentsService
  );
  const plannerService = new PlannerService(
    pool,
    calendarService,
    pushService,
    settingsService
  );
  if (options.autoScheduleReminders !== false) {
    plannerService.startPopInReminderScheduler(Math.max(config.reminderPollMs, 60_000));
  }

  const agentClient =
    options.agentClient ??
    new GeminiAgentClient(
      config,
      {
        memoryService,
        todosService,
        calendarService,
        gmailService,
        docsService,
        mandrelService,
        plannerService,
      },
      settingsService
    );
  const chatService = new ChatService(
    pool,
    memoryService,
    agentClient,
    config.compactionWindowSize,
    attachmentsService
  );
  const voiceService = new VoiceService(agentClient);

  app.get('/api/health', async () => {
    await pool.query('SELECT 1');
    return {
      status: 'ok',
      service: 'ridgy-server',
      models: {
        hydrogen: config.geminiModelHydrogen,
        neon: config.geminiModelNeon,
        stt: config.geminiModelStt,
      },
      geminiConfigured: Boolean(config.geminiApiKey),
    };
  });

  registerAuthRoutes(app, authService);
  registerMemoryRoutes(app, authService, memoryService);
  registerTodosRoutes(app, authService, todosService, pushService);
  registerSettingsRoutes(app, authService, settingsService);
  registerGoogleRoutes(app, authService, googleAuthService, calendarService, gmailService);
  registerDocsRoutes(app, authService, docsService);
  registerMandrelRoutes(app, authService, mandrelService);
  registerAttachmentsRoutes(app, authService, attachmentsService);
  registerPlannerRoutes(app, authService, plannerService);
  registerChatRoutes(app, authService, chatService);
  registerVoiceRoutes(app, authService, voiceService);

  // Serve built PWA static assets in production if present
  const webDist = path.resolve(__dirname, '../..', 'web/dist');
  if (fs.existsSync(webDist)) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: '/',
      wildcard: false,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/assets/')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      return reply
        .header('Cache-Control', 'no-cache, no-store, must-revalidate')
        .sendFile('index.html');
    });
  }

  const close = async () => {
    todosService.stopReminderScheduler();
    plannerService.stopPopInReminderScheduler();
    await app.close();
    await memoryService.close();
    if (ownsPool) {
      await pool.end();
    }
  };

  return {
    app,
    config,
    pool,
    authService,
    memoryService,
    todosService,
    pushService,
    googleAuthService,
    calendarService,
    gmailService,
    docsService,
    mandrelService,
    attachmentsService,
    plannerService,
    settingsService,
    chatService,
    voiceService,
    close,
  };
}
