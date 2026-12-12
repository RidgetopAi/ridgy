import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { ServerConfig } from '../../config/env.js';

export interface ObjectStorage {
  readonly backend: 'local' | 's3';
  readonly bucket: string | null;
  readonly endpoint: string | null;
  putObject(key: string, body: Buffer, contentType: string): Promise<void>;
  getObject(key: string): Promise<{ body: Buffer; contentType?: string }>;
  deleteObject(key: string): Promise<void>;
}

export class LocalDiskObjectStorage implements ObjectStorage {
  readonly backend = 'local' as const;
  readonly bucket = null;
  readonly endpoint = null;

  constructor(private readonly rootDir: string) {}

  private resolvePath(key: string): string {
    const normalized = path.posix.normalize(key).replace(/^(\.\.(\/|\\|$))+/, '');
    const full = path.resolve(this.rootDir, normalized);
    const rootResolved = path.resolve(this.rootDir);
    if (!full.startsWith(rootResolved + path.sep) && full !== rootResolved) {
      throw new Error('Invalid storage key');
    }
    return full;
  }

  async putObject(key: string, body: Buffer): Promise<void> {
    const target = this.resolvePath(key);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, body);
  }

  async getObject(key: string): Promise<{ body: Buffer }> {
    const target = this.resolvePath(key);
    const body = await fs.readFile(target);
    return { body };
  }

  async deleteObject(key: string): Promise<void> {
    const target = this.resolvePath(key);
    try {
      await fs.unlink(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
  }
}

export class S3ObjectStorage implements ObjectStorage {
  readonly backend = 's3' as const;
  readonly bucket: string;
  readonly endpoint: string;
  private readonly client: S3Client;

  constructor(opts: {
    endpoint: string;
    bucket: string;
    region: string;
    accessKey: string;
    secretKey: string;
    forcePathStyle: boolean;
  }) {
    this.bucket = opts.bucket;
    this.endpoint = opts.endpoint;
    this.client = new S3Client({
      endpoint: opts.endpoint,
      region: opts.region || 'us-east-1',
      forcePathStyle: opts.forcePathStyle,
      credentials: {
        accessKeyId: opts.accessKey,
        secretAccessKey: opts.secretKey,
      },
    });
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      })
    );
  }

  async getObject(key: string): Promise<{ body: Buffer; contentType?: string }> {
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      })
    );
    if (!res.Body) {
      throw new Error('Empty S3 object body');
    }
    const bytes = await res.Body.transformToByteArray();
    return {
      body: Buffer.from(bytes),
      contentType: res.ContentType,
    };
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      })
    );
  }
}

export function createObjectStorage(config: ServerConfig): ObjectStorage {
  if (
    config.storageBackend === 's3' &&
    config.s3Endpoint &&
    config.s3Bucket &&
    config.s3AccessKey &&
    config.s3SecretKey
  ) {
    return new S3ObjectStorage({
      endpoint: config.s3Endpoint,
      bucket: config.s3Bucket,
      region: config.s3Region,
      accessKey: config.s3AccessKey,
      secretKey: config.s3SecretKey,
      forcePathStyle: config.s3ForcePathStyle,
    });
  }
  return new LocalDiskObjectStorage(config.localStorageDir);
}
