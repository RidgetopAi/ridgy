import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { GoogleAccountSummary } from '@ridgy/shared';
import type { ServerConfig } from '../../config/env.js';
import { decryptToken, encryptToken } from './token-crypto.js';

export const GOOGLE_SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.compose',
];

export interface GoogleAccountRow {
  id: string;
  user_id: string;
  email: string;
  label: string | null;
  is_primary: boolean;
  access_token_enc: string;
  refresh_token_enc: string;
  token_expires_at: Date;
  scopes: string[];
  connected_at: Date;
  updated_at: Date;
  last_auth_error: string | null;
  last_auth_error_at: Date | null;
}

function toSummary(row: GoogleAccountRow): GoogleAccountSummary {
  return {
    id: row.id,
    email: row.email,
    label: row.label,
    isPrimary: row.is_primary,
    scopes: row.scopes ?? [],
    connectedAt: row.connected_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    authError: row.last_auth_error ?? null,
    authErrorAt: row.last_auth_error_at ? row.last_auth_error_at.toISOString() : null,
  };
}

export class GoogleAuthError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400
  ) {
    super(message);
    this.name = 'GoogleAuthError';
  }
}

export class GoogleAuthService {
  public readonly isConfigured: boolean;

  constructor(
    private readonly pool: Pool,
    private readonly config: ServerConfig
  ) {
    this.isConfigured = Boolean(config.googleClientId && config.googleClientSecret);
  }

  async createAuthUrl(
    userId: string,
    label?: string | null,
    loginHint?: string | null
  ): Promise<string> {
    if (!this.isConfigured) {
      throw new GoogleAuthError(
        'Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.',
        503
      );
    }

    const state = crypto.randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    await this.pool.query(
      `INSERT INTO google_oauth_states (state, user_id, label, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [state, userId, label?.trim() || null, expiresAt]
    );

    const trimmedHint = loginHint?.trim() || '';
    const params = new URLSearchParams({
      client_id: this.config.googleClientId,
      redirect_uri: this.config.googleRedirectUri,
      response_type: 'code',
      scope: GOOGLE_SCOPES.join(' '),
      access_type: 'offline',
      prompt: trimmedHint ? 'consent' : 'consent select_account',
      state,
    });
    if (trimmedHint) {
      params.set('login_hint', trimmedHint);
    }

    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  async handleCallback(code: string, state: string): Promise<GoogleAccountSummary> {
    if (!this.isConfigured) {
      throw new GoogleAuthError('Google OAuth is not configured', 503);
    }

    const stateRes = await this.pool.query<{ user_id: string; label: string | null }>(
      `DELETE FROM google_oauth_states
       WHERE state = $1 AND expires_at > NOW()
       RETURNING user_id, label`,
      [state]
    );
    const stateRow = stateRes.rows[0];
    if (!stateRow) {
      throw new GoogleAuthError('Invalid or expired OAuth state', 400);
    }

    // Exchange authorization code for tokens
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: this.config.googleClientId,
        client_secret: this.config.googleClientSecret,
        redirect_uri: this.config.googleRedirectUri,
        grant_type: 'authorization_code',
      }),
    });

    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      error?: string;
      error_description?: string;
    };

    if (!tokenRes.ok || !tokenData.access_token) {
      throw new GoogleAuthError(
        `Google token exchange failed: ${tokenData.error_description || tokenData.error || tokenRes.status}`,
        502
      );
    }

    // Fetch account email
    const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const profile = (await profileRes.json()) as { email?: string };
    if (!profileRes.ok || !profile.email) {
      throw new GoogleAuthError('Failed to fetch Google account email', 502);
    }

    const email = profile.email.toLowerCase();
    const expiresAt = new Date(Date.now() + (tokenData.expires_in ?? 3600) * 1000);
    const scopes = tokenData.scope ? tokenData.scope.split(/\s+/) : GOOGLE_SCOPES;

    // Check existing row so we don't wipe refresh_token if Google omitted it on reconnect
    const existingRes = await this.pool.query<GoogleAccountRow>(
      'SELECT * FROM google_accounts WHERE user_id = $1 AND email = $2',
      [stateRow.user_id, email]
    );
    const existing = existingRes.rows[0];

    const refreshToken =
      tokenData.refresh_token ??
      (existing ? decryptToken(existing.refresh_token_enc, this.config.tokenEncryptionKey) : '');

    if (!refreshToken) {
      throw new GoogleAuthError(
        'Google did not return a refresh_token. Revoke app access and reconnect.',
        400
      );
    }

    const accessEnc = encryptToken(tokenData.access_token, this.config.tokenEncryptionKey);
    const refreshEnc = encryptToken(refreshToken, this.config.tokenEncryptionKey);

    const countRes = await this.pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM google_accounts WHERE user_id = $1',
      [stateRow.user_id]
    );
    const isPrimary = existing ? existing.is_primary : Number(countRes.rows[0]?.count ?? 0) === 0;

    const upsertRes = await this.pool.query<GoogleAccountRow>(
      `INSERT INTO google_accounts (
         user_id, email, label, is_primary, access_token_enc, refresh_token_enc, token_expires_at, scopes
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (user_id, email) DO UPDATE SET
         label = COALESCE(EXCLUDED.label, google_accounts.label),
         access_token_enc = EXCLUDED.access_token_enc,
         refresh_token_enc = EXCLUDED.refresh_token_enc,
         token_expires_at = EXCLUDED.token_expires_at,
         scopes = EXCLUDED.scopes,
         last_auth_error = NULL,
         last_auth_error_at = NULL,
         updated_at = NOW()
       RETURNING *`,
      [
        stateRow.user_id,
        email,
        stateRow.label ?? existing?.label ?? null,
        isPrimary,
        accessEnc,
        refreshEnc,
        expiresAt,
        scopes,
      ]
    );

    return toSummary(upsertRes.rows[0]);
  }

  async listAccounts(userId: string): Promise<GoogleAccountSummary[]> {
    const res = await this.pool.query<GoogleAccountRow>(
      `SELECT * FROM google_accounts
       WHERE user_id = $1
       ORDER BY is_primary DESC, connected_at ASC`,
      [userId]
    );
    return res.rows.map(toSummary);
  }

  async updateAccount(
    userId: string,
    accountId: string,
    input: { label?: string | null; isPrimary?: boolean }
  ): Promise<GoogleAccountSummary> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      if (input.isPrimary) {
        await client.query('UPDATE google_accounts SET is_primary = FALSE WHERE user_id = $1', [
          userId,
        ]);
      }
      const res = await client.query<GoogleAccountRow>(
        `UPDATE google_accounts
         SET label = CASE WHEN $1::boolean THEN $2 ELSE label END,
             is_primary = CASE WHEN $3::boolean THEN TRUE ELSE is_primary END,
             updated_at = NOW()
         WHERE id = $4 AND user_id = $5
         RETURNING *`,
        [
          input.label !== undefined,
          input.label?.trim() || null,
          Boolean(input.isPrimary),
          accountId,
          userId,
        ]
      );
      if (res.rows.length === 0) {
        throw new GoogleAuthError('Google account not found', 404);
      }
      await client.query('COMMIT');
      return toSummary(res.rows[0]);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async disconnectAccount(userId: string, accountId: string): Promise<void> {
    const res = await this.pool.query(
      'DELETE FROM google_accounts WHERE id = $1 AND user_id = $2',
      [accountId, userId]
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new GoogleAuthError('Google account not found', 404);
    }
  }

  /**
   * Resolves connected Google accounts for a user.
   * - If `accountHint` is provided, matches by email (exact or substring) or label (case-insensitive).
   * - If omitted and `mode === 'all'`, returns all connected accounts (for unified Calendar/Gmail reads).
   * - If omitted and `mode === 'primary'`, returns [primaryAccount] (for writes like draft/event creation).
   */
  async resolveAccounts(
    userId: string,
    accountHint?: string,
    mode: 'all' | 'primary' = 'all'
  ): Promise<GoogleAccountRow[]> {
    const res = await this.pool.query<GoogleAccountRow>(
      `SELECT * FROM google_accounts
       WHERE user_id = $1
       ORDER BY is_primary DESC, connected_at ASC`,
      [userId]
    );
    const rows = res.rows;
    if (rows.length === 0) {
      throw new GoogleAuthError(
        'No Google account connected. Open Settings in Ridgy to connect your Google account.',
        400
      );
    }

    if (accountHint && accountHint.trim()) {
      const needle = accountHint.trim().toLowerCase();
      const matched = rows.filter(
        (r) =>
          r.email.toLowerCase() === needle ||
          r.email.toLowerCase().includes(needle) ||
          (r.label && r.label.toLowerCase() === needle)
      );
      if (matched.length === 0) {
        throw new GoogleAuthError(
          `No connected Google account matched "${accountHint}". Connected: ${rows.map((r) => r.email).join(', ')}`,
          404
        );
      }
      return matched;
    }

    return mode === 'primary' ? [rows[0]] : rows;
  }

  async getValidAccessToken(account: GoogleAccountRow): Promise<string> {
    const bufferMs = 60_000;
    if (account.token_expires_at.getTime() > Date.now() + bufferMs) {
      return decryptToken(account.access_token_enc, this.config.tokenEncryptionKey);
    }

    const refreshToken = decryptToken(account.refresh_token_enc, this.config.tokenEncryptionKey);
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.config.googleClientId,
        client_secret: this.config.googleClientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });

    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (!res.ok || !data.access_token) {
      const detail = data.error_description || data.error || String(res.status);
      const errMsg = `Token expired or revoked (${detail}) — reconnect in Settings`;
      await this.pool
        .query(
          `UPDATE google_accounts
           SET last_auth_error = $1, last_auth_error_at = NOW(), updated_at = NOW()
           WHERE id = $2`,
          [errMsg, account.id]
        )
        .catch(() => {});
      throw new GoogleAuthError(
        `Failed to refresh Google token for ${account.email}: ${detail}`,
        401
      );
    }

    const nextExpires = new Date(Date.now() + (data.expires_in ?? 3600) * 1000);
    const accessEnc = encryptToken(data.access_token, this.config.tokenEncryptionKey);
    await this.pool.query(
      `UPDATE google_accounts
       SET access_token_enc = $1, token_expires_at = $2, last_auth_error = NULL, last_auth_error_at = NULL, updated_at = NOW()
       WHERE id = $3`,
      [accessEnc, nextExpires, account.id]
    );

    return data.access_token;
  }
}
