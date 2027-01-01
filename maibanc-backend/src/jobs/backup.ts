import { prisma } from "../db/client";
import { createBackup, restoreBackup } from "../services/backupService";

/** Saves a copy of the database to S3. The bucket deletes copies after 30 days. */
export async function backup(): Promise<{ key: string; rows: number }> {
  const Bucket = process.env.BACKUP_BUCKET;
  if (!Bucket) throw new Error("BACKUP_BUCKET is not set.");
  const { file, rows } = await createBackup(prisma);
  const Key = `${new Date().toISOString().replace(/[:.]/g, "-")}.json.gz`;
  const { PutObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
  await new S3Client({}).send(new PutObjectCommand({ Bucket, Key, Body: file, ContentType: "application/gzip" }));
  console.log(`Backup: ${rows} rows, ${file.length} bytes, ${Key}`);
  return { key: Key, rows };
}

/** Loads a copy from the same bucket into a new, migrated database; refuses if it already holds data. */
export async function restore(Key: string): Promise<{ rows: number }> {
  const { GetObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
  const copy = await new S3Client({}).send(new GetObjectCommand({ Bucket: process.env.BACKUP_BUCKET, Key }));
  const rows = await restoreBackup(prisma, Buffer.from(await copy.Body!.transformToByteArray()));
  console.log(`Restored ${rows} rows from ${Key}`);
  return { rows };
}
