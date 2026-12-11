import type { Pool } from 'pg';
import type {
  SystemConfigStatus,
  UpdateUserSettingsRequest,
  UserSettings,
} from '@ridgy/shared';
import type { ServerConfig } from '../../config/env.js';
import type { PushService } from '../todos/push.service.js';
import type { GoogleAuthService } from '../google/google-auth.service.js';

interface SettingsRow {
  user_id: string;
  gmail_send_enabled: boolean;
  default_timezone: string;
  updated_at: Date;
}

function toUserSettings(row: SettingsRow): UserSettings {
  return {
    gmailSendEnabled: row.gmail_send_enabled,
    defaultTimezone: row.default_timezone,
    updatedAt: row.updated_at.toISOString(),
  };
}

export class SettingsService {
  constructor(
    private readonly pool: Pool,
    private readonly config: ServerConfig,
    private readonly pushService: PushService,
    private readonly googleAuthService: GoogleAuthService
  ) {}

  async getSettings(userId: string): Promise<UserSettings> {
    const res = await this.pool.query<SettingsRow>(
      `INSERT INTO user_settings (user_id)
       VALUES ($1)
       ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
       RETURNING user_id, gmail_send_enabled, default_timezone, updated_at`,
      [userId]
    );
    return toUserSettings(res.rows[0]);
  }

  async updateSettings(userId: string, input: UpdateUserSettingsRequest): Promise<UserSettings> {
    const current = await this.getSettings(userId);
    const nextGmailSend =
      input.gmailSendEnabled !== undefined ? input.gmailSendEnabled : current.gmailSendEnabled;
    const nextTimezone =
      input.defaultTimezone !== undefined && input.defaultTimezone.trim()
        ? input.defaultTimezone.trim()
        : current.defaultTimezone;

    const res = await this.pool.query<SettingsRow>(
      `UPDATE user_settings
       SET gmail_send_enabled = $1,
           default_timezone = $2,
           updated_at = NOW()
       WHERE user_id = $3
       RETURNING user_id, gmail_send_enabled, default_timezone, updated_at`,
      [nextGmailSend, nextTimezone, userId]
    );
    return toUserSettings(res.rows[0]);
  }

  async getSystemStatus(userId: string): Promise<SystemConfigStatus> {
    const [settings, pushCfg, accounts] = await Promise.all([
      this.getSettings(userId),
      this.pushService.getConfig(userId),
      this.googleAuthService.listAccounts(userId),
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
    };
  }
}
