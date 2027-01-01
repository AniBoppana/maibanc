import type { Prisma } from "@prisma/client";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Db } from "../db/client";

type Backup = { takenAt: string; tables: Record<string, string> };

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** App tables, parents before children, so a restore satisfies foreign keys. */
async function tablesInOrder(tx: Pick<Prisma.TransactionClient, "$queryRaw">): Promise<string[]> {
  const tables = await tx.$queryRaw<{ name: string }[]>`
    SELECT tablename::text AS name FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY 1`;
  const links = await tx.$queryRaw<{ child: string; parent: string }[]>`
    SELECT c.relname::text AS child, p.relname::text AS parent
    FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class p ON p.oid = k.confrelid
    WHERE k.contype = 'f' AND k.connamespace = 'public'::regnamespace AND k.conrelid <> k.confrelid`;
  const ordered: string[] = [];
  const waiting = tables.map((t) => t.name);
  while (waiting.length > 0) {
    const next = waiting.findIndex((t) => links.every((l) => l.child !== t || ordered.includes(l.parent)));
    if (next < 0) throw new Error(`Tables refer to each other in a loop: ${waiting.join(", ")}`);
    ordered.push(...waiting.splice(next, 1));
  }
  return ordered;
}

/** A consistent, compressed copy of every row. Bank tokens stay encrypted inside it. */
export async function createBackup(db: Db): Promise<{ file: Buffer; rows: number }> {
  return db.$transaction(
    async (tx) => {
      const tables: Record<string, string> = {};
      let rows = 0;
      for (const table of await tablesInOrder(tx)) {
        const [r] = await tx.$queryRawUnsafe<{ count: number; data: string }[]>(
          `SELECT count(*)::int AS count, coalesce(json_agg(t), '[]')::text AS data FROM ${quote(table)} t`
        );
        tables[table] = r.data;
        rows += r.count;
      }
      const backup: Backup = { takenAt: new Date().toISOString(), tables };
      return { file: gzipSync(JSON.stringify(backup)), rows };
    },
    { isolationLevel: "RepeatableRead", timeout: 120_000 }
  );
}

/** Loads a backup into an empty, already migrated database. Refuses if any table has rows. */
export async function restoreBackup(db: Db, file: Buffer): Promise<number> {
  const backup: Backup = JSON.parse(gunzipSync(file).toString("utf8"));
  return db.$transaction(
    async (tx) => {
      const order = await tablesInOrder(tx);
      const unknown = Object.keys(backup.tables).filter((t) => !order.includes(t));
      if (unknown.length > 0) throw new Error(`This database has no table for: ${unknown.join(", ")}`);
      let rows = 0;
      for (const table of order) {
        const [{ used }] = await tx.$queryRawUnsafe<{ used: boolean }[]>(`SELECT EXISTS (SELECT 1 FROM ${quote(table)}) AS used`);
        if (used) throw new Error(`${table} is not empty. Restore into a new database.`);
        if (!backup.tables[table]) continue;
        rows += await tx.$executeRawUnsafe(
          `INSERT INTO ${quote(table)} SELECT * FROM json_populate_recordset(NULL::${quote(table)}, $1::json)`,
          backup.tables[table]
        );
      }
      return rows;
    },
    { timeout: 120_000 }
  );
}
