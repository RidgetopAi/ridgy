import * as webpush from 'web-push';
import type { Pool } from 'pg';
import type { PushConfigResponse, PushSubscriptionPayload } from '@ridgy/shared';

interface PushSubRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushMessagePayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export class PushService {
  public readonly enabled: boolean;

  constructor(
    private readonly pool: Pool,
    private readonly publicKey: string,
    private readonly privateKey: string,
    private readonly subject: string
  ) {
    this.enabled = Boolean(publicKey && privateKey);
    if (this.enabled) {
      webpush.setVapidDetails(this.subject, this.publicKey, this.privateKey);
    }
  }

  async getConfig(userId: string): Promise<PushConfigResponse> {
    const res = await this.pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM push_subscriptions WHERE user_id = $1',
      [userId]
    );
    return {
      enabled: this.enabled,
      publicKey: this.enabled ? this.publicKey : null,
      subscriptionCount: Number(res.rows[0]?.count ?? 0),
    };
  }

  async subscribe(userId: string, sub: PushSubscriptionPayload): Promise<void> {
    await this.pool.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (endpoint) DO UPDATE
         SET user_id = EXCLUDED.user_id,
             p256dh = EXCLUDED.p256dh,
             auth = EXCLUDED.auth,
             user_agent = EXCLUDED.user_agent,
             last_used_at = NOW()`,
      [userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, sub.userAgent ?? null]
    );
  }

  async unsubscribe(userId: string, endpoint: string): Promise<void> {
    await this.pool.query(
      'DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2',
      [userId, endpoint]
    );
  }

  async sendToUser(
    userId: string,
    payload: PushMessagePayload
  ): Promise<{ sent: number; failed: number; errors: string[] }> {
    if (!this.enabled) return { sent: 0, failed: 0, errors: [] };

    const res = await this.pool.query<PushSubRow>(
      'SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1',
      [userId]
    );
    if (res.rows.length === 0) return { sent: 0, failed: 0, errors: [] };

    let sent = 0;
    let failed = 0;
    const errors: string[] = [];
    const body = JSON.stringify(payload);

    for (const row of res.rows) {
      try {
        await webpush.sendNotification(
          {
            endpoint: row.endpoint,
            keys: { p256dh: row.p256dh, auth: row.auth },
          },
          body
        );
        sent++;
        void this.pool
          .query('UPDATE push_subscriptions SET last_used_at = NOW() WHERE id = $1', [row.id])
          .catch(() => {});
      } catch (err: unknown) {
        failed++;
        const e = err as { statusCode?: number; body?: string; message?: string };
        const msg = `${e.statusCode ?? 'err'}: ${e.body || e.message || 'push failed'}`;
        errors.push(msg);
        console.warn('[push] delivery failed:', msg);
        const statusCode = e.statusCode;
        // 404/410 = subscription expired or revoked; clean up automatically
        if (statusCode === 404 || statusCode === 410) {
          void this.pool
            .query('DELETE FROM push_subscriptions WHERE id = $1', [row.id])
            .catch(() => {});
        }
      }
    }

    return { sent, failed, errors };
  }
}
