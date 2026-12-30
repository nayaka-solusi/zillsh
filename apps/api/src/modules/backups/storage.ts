// Talking to an S3-compatible storage from the control plane: checking
// access, signing download links, and (T-031) deleting expired backups. The
// backups themselves go straight from the server to the storage (T-028).
// SFTP storages and server folders go through rclone instead (stores.ts).
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomBytes } from 'node:crypto';

export interface StorageAccess {
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
}

export const BACKUP_FILES = ['database.dump', 'filestore.tar.gz'] as const;
export type BackupFile = (typeof BACKUP_FILES)[number];
const LINK_SECONDS = 15 * 60;

const client = (s: StorageAccess) =>
  new S3Client({
    endpoint: s.endpoint,
    region: s.region,
    forcePathStyle: true, // works with every S3-compatible server
    credentials: { accessKeyId: s.accessKey, secretAccessKey: s.secretKey },
  });

/** Writes and deletes a small object under `prefix`. Throws with the storage's message. */
export async function checkAccess(
  s: StorageAccess,
  prefix: string,
): Promise<void> {
  const s3 = client(s);
  const key = [prefix, `.zill-check-${randomBytes(6).toString('hex')}`]
    .filter(Boolean)
    .join('/');
  try {
    await s3.send(
      new PutObjectCommand({ Bucket: s.bucket, Key: key, Body: 'zill' }),
    );
    await s3.send(new DeleteObjectCommand({ Bucket: s.bucket, Key: key }));
  } finally {
    s3.destroy();
  }
}

/** Pre-signed links to a backup's two files, valid 15 minutes. */
export async function downloadLinks(s: StorageAccess, key: string) {
  const s3 = client(s);
  try {
    const [database, filestore] = await Promise.all(
      BACKUP_FILES.map((file) =>
        getSignedUrl(
          s3,
          new GetObjectCommand({ Bucket: s.bucket, Key: `${key}/${file}` }),
          {
            expiresIn: LINK_SECONDS,
          },
        ),
      ),
    );
    return { database, filestore, expiresInSeconds: LINK_SECONDS };
  } finally {
    s3.destroy();
  }
}

/**
 * Deletes backups' files from the storage, 1000 objects a request, S3's
 * limit. Every object under a backup's key goes, not only its two files: an
 * instance with extra databases (Nayaka fork) stores one dump and one filestore
 * per database there. Throws when the storage refused any of them.
 */
export async function deleteBackups(
  s: StorageAccess,
  keys: string[],
): Promise<void> {
  if (!keys.length) return;
  const s3 = client(s);
  try {
    const found = new Set(
      keys.flatMap((key) => BACKUP_FILES.map((file) => `${key}/${file}`)),
    );
    for (const key of keys) {
      let token: string | undefined;
      do {
        const page = await s3.send(
          new ListObjectsV2Command({
            Bucket: s.bucket,
            Prefix: `${key}/`,
            ContinuationToken: token,
          }),
        );
        for (const { Key } of page.Contents ?? []) if (Key) found.add(Key);
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
    }
    const objects = [...found];
    for (let i = 0; i < objects.length; i += 1000) {
      const { Errors } = await s3.send(
        new DeleteObjectsCommand({
          Bucket: s.bucket,
          Delete: {
            Objects: objects.slice(i, i + 1000).map((Key) => ({ Key })),
          },
        }),
      );
      if (Errors?.length)
        throw new Error(
          `The storage did not delete ${Errors.length} file(s): ${Errors[0].Code ?? 'error'} on ${Errors[0].Key ?? '?'}`,
        );
    }
  } finally {
    s3.destroy();
  }
}

/** The object prefix of a new backup: <prefix>/<team>/<instance id>/<UTC time>. */
export function backupKey(
  prefix: string,
  teamId: string,
  instanceId: string,
  at = new Date(),
) {
  const stamp = at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  return [prefix, teamId, instanceId, stamp].filter(Boolean).join('/');
}
