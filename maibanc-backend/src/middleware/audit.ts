import type { NextFunction, Request, Response } from "express";
import { prisma } from "../db/client";

/**
 * Describes the change a request made, for the audit log. Pass null if it
 * changed nothing worth recording.
 */
export function audit(res: Response, summary: string | null, targetId?: string) {
  res.locals.audit = summary && { summary, targetId };
}

export async function recordAudit(req: Request, workspaceId: string, summary: string, targetId?: string) {
  const action = `${req.method} ${req.baseUrl}${req.route?.path ?? ""}`.replace(/\/$/, "");
  await prisma.auditEntry.create({
    data: { workspaceId, userId: req.userId, action, summary: summary.slice(0, 500), targetId },
  });
}

/**
 * Records every successful change, whether or not the route describes it. The
 * response waits for the entry, because Lambda may stop the process as soon as
 * the response is out.
 */
export function auditChanges(req: Request, res: Response, next: NextFunction) {
  if (req.method === "GET" || req.method === "HEAD") {
    next();
    return;
  }
  const end = res.end.bind(res) as (...args: unknown[]) => Response;
  res.end = ((...args: unknown[]) => {
    res.end = end as typeof res.end;
    const entry = res.locals.audit;
    if (res.statusCode >= 400 || entry === null) return end(...args);
    const id = typeof req.params?.id === "string" ? req.params.id : undefined;
    recordAudit(req, req.workspaceId, entry?.summary ?? "Made a change", entry?.targetId ?? id)
      .catch((err) => console.error("Audit entry failed:", err))
      .finally(() => end(...args));
    return res;
  }) as typeof res.end;
  next();
}

/** "FOOD_AND_DRINK" as "Food and drink"; names people typed stay as they are. */
export const categoryName = (category: string) =>
  /^[A-Z0-9_]+$/.test(category) ? category[0] + category.slice(1).toLowerCase().replace(/_/g, " ") : category;

/** An amount, as summaries show it. */
export const dollars = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
