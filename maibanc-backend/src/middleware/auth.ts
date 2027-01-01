import type { NextFunction, Request, Response } from "express";
import { randomUUID } from "node:crypto";
import { getAuth } from "@clerk/express";
import { prisma } from "../db/client";
import { identity } from "../services/identity";

/**
 * owner: everything, including people, bank connections and the audit log.
 * bookkeeper: everything about the records themselves.
 * viewer: reading only.
 */
export const ROLES = ["owner", "bookkeeper", "viewer"] as const;
export type Role = (typeof ROLES)[number];

declare global {
  namespace Express {
    // Set by requireAuth and requireWorkspace, which app.ts puts in front of every API route.
    interface Request {
      userId: string;
      clerkId: string;
      workspaceId: string;
      isBusinessWorkspace: boolean;
      role: Role;
    }
  }
}

/** Finds our user for a sign-in. The first time, creates it along with its Personal workspace. */
async function findOrCreateUser(clerkId: string) {
  const existing = await prisma.user.findUnique({ where: { clerkId } });
  if (existing) return existing;
  const id = randomUUID();
  const email = await identity.primaryEmail(clerkId);
  try {
    return await prisma.user.create({
      data: {
        id,
        clerkId,
        email,
        personalWorkspace: {
          create: { name: "Personal", members: { create: { role: "owner", user: { connect: { id } } } } },
        },
      },
    });
  } catch (err: any) {
    // A new user's first page sends several requests at once; another one got here first.
    if (err?.code === "P2002") return prisma.user.findUniqueOrThrow({ where: { clerkId } });
    throw err;
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  // In development, an X-Dev-User-Id header (a Clerk user id) skips signing in. Never runs in production.
  const devUserId = process.env.NODE_ENV === "development" ? req.header("x-dev-user-id") : undefined;
  const auth = devUserId ? { isAuthenticated: true, userId: devUserId } : getAuth(req);
  if (!auth.isAuthenticated || !auth.userId) {
    res.status(401).json({ error: "Not authenticated." });
    return;
  }

  try {
    const user = await findOrCreateUser(auth.userId);
    req.userId = user.id;
    req.clerkId = user.clerkId;
  } catch (err) {
    console.error("Failed to provision local user record:", err);
    res.status(500).json({ error: "Failed to provision user." });
    return;
  }
  next();
}

/**
 * Chooses the workspace a request is about: the one named in the X-Workspace-Id
 * header, or the user's Personal one. Only members get past, and viewers only
 * to read, so a route needs no check of its own unless it is for owners.
 */
export async function requireWorkspace(req: Request, res: Response, next: NextFunction) {
  const requested = req.header("x-workspace-id");
  const membership = await prisma.membership.findFirst({
    where: {
      userId: req.userId,
      ...(requested ? { workspaceId: requested } : { workspace: { personalForUserId: req.userId } }),
    },
    include: { workspace: true },
  });
  if (!membership) {
    res.status(404).json({ error: "Workspace not found.", code: "workspace_not_found" });
    return;
  }
  req.workspaceId = membership.workspaceId;
  req.isBusinessWorkspace = membership.workspace.personalForUserId === null;
  req.role = membership.role as Role;

  if (req.role !== "owner" && req.role !== "bookkeeper" && req.method !== "GET" && req.method !== "HEAD") {
    res.status(403).json({ error: "You have view-only access to this workspace." });
    return;
  }
  next();
}

export function requireOwner(req: Request<any>, res: Response, next: NextFunction) {
  if (req.role !== "owner") {
    res.status(403).json({ error: "Only an owner of this workspace can do this." });
    return;
  }
  next();
}
