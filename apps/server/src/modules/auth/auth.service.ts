import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { AuthSessionResponse, UserProfile } from '@ridgy/shared';

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  created_at: Date;
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function toUserProfile(row: Pick<UserRow, 'id' | 'email' | 'display_name' | 'created_at'>): UserProfile {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    createdAt: row.created_at.toISOString(),
  };
}

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 401
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export class AuthService {
  constructor(
    private readonly pool: Pool,
    private readonly tokenTtlDays: number = 30
  ) {}

  async register(email: string, password: string, displayName: string): Promise<AuthSessionResponse> {
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail || !normalizedEmail.includes('@')) {
      throw new AuthError('Valid email is required', 400);
    }
    if (password.length < 8) {
      throw new AuthError('Password must be at least 8 characters', 400);
    }
    const cleanName = displayName.trim() || normalizedEmail.split('@')[0];

    const passwordHash = hashPassword(password);
    let userRow: UserRow;
    try {
      const res = await this.pool.query<UserRow>(
        `INSERT INTO users (email, display_name, password_hash)
         VALUES ($1, $2, $3)
         RETURNING id, email, display_name, password_hash, created_at`,
        [normalizedEmail, cleanName, passwordHash]
      );
      userRow = res.rows[0];
    } catch (err: unknown) {
      const pgErr = err as { code?: string };
      if (pgErr.code === '23505') {
        throw new AuthError('An account with that email already exists', 409);
      }
      throw err;
    }

    const session = await this.issueToken(userRow.id, 'register');
    return {
      user: toUserProfile(userRow),
      token: session.token,
      expiresAt: session.expiresAt,
    };
  }

  async login(email: string, password: string): Promise<AuthSessionResponse> {
    const normalizedEmail = email.trim().toLowerCase();
    const res = await this.pool.query<UserRow>(
      `SELECT id, email, display_name, password_hash, created_at
       FROM users
       WHERE email = $1`,
      [normalizedEmail]
    );
    const userRow = res.rows[0];
    if (!userRow || !verifyPassword(password, userRow.password_hash)) {
      throw new AuthError('Invalid email or password', 401);
    }

    const session = await this.issueToken(userRow.id, 'login');
    return {
      user: toUserProfile(userRow),
      token: session.token,
      expiresAt: session.expiresAt,
    };
  }

  async verifyToken(rawToken: string): Promise<UserProfile | null> {
    if (!rawToken) return null;
    const tokenHash = hashToken(rawToken);
    const res = await this.pool.query<{
      id: string;
      email: string;
      display_name: string;
      created_at: Date;
      token_id: string;
    }>(
      `SELECT u.id, u.email, u.display_name, u.created_at, t.id AS token_id
       FROM auth_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = $1 AND t.expires_at > NOW()`,
      [tokenHash]
    );

    const row = res.rows[0];
    if (!row) return null;

    // Best-effort touch last_used_at
    void this.pool
      .query('UPDATE auth_tokens SET last_used_at = NOW() WHERE id = $1', [row.token_id])
      .catch(() => {});

    return toUserProfile(row);
  }

  async revokeToken(rawToken: string): Promise<void> {
    if (!rawToken) return;
    const tokenHash = hashToken(rawToken);
    await this.pool.query('DELETE FROM auth_tokens WHERE token_hash = $1', [tokenHash]);
  }

  private async issueToken(
    userId: string,
    label: string
  ): Promise<{ token: string; expiresAt: string }> {
    const token = `rdg_${crypto.randomBytes(32).toString('base64url')}`;
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + this.tokenTtlDays * 24 * 60 * 60 * 1000);

    await this.pool.query(
      `INSERT INTO auth_tokens (user_id, token_hash, label, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [userId, tokenHash, label, expiresAt]
    );

    return { token, expiresAt: expiresAt.toISOString() };
  }
}
