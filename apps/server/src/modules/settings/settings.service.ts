import type { Pool } from 'pg';
import type {
  SystemConfigStatus,
  UpdateUserSettingsRequest,
  UserSettings,
} from '@ridgy/shared';
import type { ServerConfig } from '../../config/env.js';
import type { PushService } from '../todos/push.service.js';
import type { GoogleAuthService } from '../google/google-auth.service.js';
import type { DocsService } from '../docs/docs.service.js';
import type { MandrelBridgeService } from '../mandrel/mandrel.service.js';
import type { AttachmentsService } from '../attachments/attachments.service.js';

interface SettingsRow {
  user_id: string;
  gmail_send_enabled: boolean;
  mandrel_enabled: boolean;
  mandrel_default_project: string | null;
  default_timezone: string;
  updated_at: Date;
}

function toUserSettings(row: SettingsRow): UserSettings {
  return {
    gmailSendEnabled: row.gmail_send_enabled,
    mandrelEnabled: row.mandrel_enabled,
    mandrelDefaultProject: row.mandrel_default_project,
    defaultTimezone: row.default_timezone,
    updatedAt: row.updated_at.toISOString(),
  };
}

export class SettingsService {
  constructor(
    private readonly pool: Pool,
    private readonly config: ServerConfig,
    private readonly pushService: PushService,
    private readonly googleAuthService: GoogleAuthService,
    private readonly docsService: DocsService,
    private readonly mandrelService: MandrelBridgeService,
    private readonly attachmentsService: AttachmentsService
  ) {}

  async getSettings(userId: string): Promise<UserSettings> {
    const res = await this.pool.query<SettingsRow>(
      `INSERT INTO user_settings (user_id)
       VALUES ($1)
       ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
       RETURNING user_id, gmail_send_enabled, mandrel_enabled, mandrel_default_project, default_timezone, updated_at`,
      [userId]
    );
    return toUserSettings(res.rows[0]);
  }

  async updateSettings(userId: string, input: UpdateUserSettingsRequest): Promise<UserSettings> {
    const current = await this.getSettings(userId);
    const nextGmailSend =
      input.gmailSendEnabled !== undefined ? input.gmailSendEnabled : current.gmailSendEnabled;
    const nextMandrelEnabled =
      input.mandrelEnabled !== undefined ? input.mandrelEnabled : current.mandrelEnabled;
    const nextMandrelProject =
      input.mandrelDefaultProject !== undefined
        ? input.mandrelDefaultProject?.trim() || null
        : current.mandrelDefaultProject;
    const nextTimezone =
      input.defaultTimezone !== undefined && input.defaultTimezone.trim()
        ? input.defaultTimezone.trim()
        : current.defaultTimezone;

    const res = await this.pool.query<SettingsRow>(
      `UPDATE user_settings
       SET gmail_send_enabled = $1,
           mandrel_enabled = $2,
           mandrel_default_project = $3,
           default_timezone = $4,
           updated_at = NOW()
       WHERE user_id = $5
       RETURNING user_id, gmail_send_enabled, mandrel_enabled, mandrel_default_project, default_timezone, updated_at`,
      [nextGmailSend, nextMandrelEnabled, nextMandrelProject, nextTimezone, userId]
    );
    return toUserSettings(res.rows[0]);
  }

  async getSystemStatus(userId: string): Promise<SystemConfigStatus> {
    const [settings, pushCfg, accounts, documentCount] = await Promise.all([
      this.getSettings(userId),
      this.pushService.getConfig(userId),
      this.googleAuthService.listAccounts(userId),
      this.docsService.countDocuments(userId),
    ]);

    return {
      settings,
      models: {
        hydrogen: this.config.geminiModelHydrogen,
        neon: this.config.geminiModelNeon,
        stt: this.config.geminiModelStt,
        geminiConfigured: Boolean(this.config.geminiApiKey),
      },
      memory: {
        embeddingModel: this.config.embeddingModel,
        subqConfigured: Boolean(this.config.subqApiKey),
        consolidationInactivityMinutes: Math.round(
          this.config.consolidationInactivityMs / 60_000
        ),
      },
      push: {
        vapidConfigured: pushCfg.enabled,
        subscriptionCount: pushCfg.subscriptionCount,
      },
      google: {
        oauthConfigured: this.googleAuthService.isConfigured,
        redirectUri: this.config.googleRedirectUri,
        accounts,
      },
      docs: {
        documentCount,
      },
      mandrel: {
        configured: this.mandrelService.isConfigured,
        url: this.mandrelService.url,
        enabled: settings.mandrelEnabled,
        defaultProject: settings.mandrelDefaultProject,
      },
      storage: this.attachmentsService.storageInfo,
    };
  }
}
