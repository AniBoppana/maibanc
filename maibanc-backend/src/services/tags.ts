import { z } from "zod";
import { prisma } from "../db/client";

export const tagsInput = z.array(z.string().trim().min(1).max(40)).max(20);

/** Every tag in the workspace, with how many transactions have it. */
export const allTags = (workspaceId: string) =>
  prisma.$queryRaw<{ tag: string; count: number }[]>`
    SELECT tag, count(*)::int AS count
    FROM "Transaction" t JOIN "Account" a ON a."id" = t."accountId" JOIN "PlaidItem" i ON i."id" = a."itemId", unnest(t."tags") AS tag
    WHERE i."workspaceId" = ${workspaceId} GROUP BY tag ORDER BY lower(tag)`;

/** Drops repeats and keeps to spellings already in use, so "Trip" and "trip" stay one tag. */
export async function normalizeTags(workspaceId: string, tags: string[]): Promise<string[]> {
  if (tags.length === 0) return [];
  const spelling = new Map((await allTags(workspaceId)).map((t) => [t.tag.toLowerCase(), t.tag]));
  const result = new Map<string, string>();
  for (const tag of tags) {
    const key = tag.toLowerCase();
    if (!result.has(key)) result.set(key, spelling.get(key) ?? tag);
  }
  return Array.from(result.values());
}

/** Renames a tag everywhere, merging it into `to` where a transaction has both. Without `to`, removes it. */
export const renameTag = (workspaceId: string, from: string, to: string | null) =>
  prisma.$executeRaw`
    UPDATE "Transaction" t SET "tags" = ARRAY(
      SELECT DISTINCT tag FROM unnest(CASE WHEN ${to}::text IS NULL THEN array_remove(t."tags", ${from}) ELSE array_replace(t."tags", ${from}, ${to}) END) AS tag
    )
    FROM "Account" a JOIN "PlaidItem" i ON i."id" = a."itemId"
    WHERE a."id" = t."accountId" AND i."workspaceId" = ${workspaceId} AND ${from} = ANY(t."tags")`;
