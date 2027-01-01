import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { recordAudit } from "../middleware/audit";

/** Routes about the signed-in person rather than one workspace, so they need no workspace. */
export const workspacesRouter = Router();

/**
 * GET /api/workspaces
 * The workspaces the signed-in user belongs to, their own Personal one first.
 */
workspacesRouter.get("/", async (req, res) => {
  const memberships = await prisma.membership.findMany({
    where: { userId: req.userId },
    include: { workspace: { include: { personalFor: { select: { email: true } } } } },
    orderBy: { createdAt: "asc" },
  });
  const workspaces = memberships.map(({ role, workspace }) => {
    const isOwnPersonal = workspace.personalForUserId === req.userId;
    const sharedPersonal = workspace.personalForUserId !== null && !isOwnPersonal;
    return {
      id: workspace.id,
      // Someone else's "Personal" would look like your own.
      name: sharedPersonal ? `${workspace.name} (${workspace.personalFor?.email ?? "shared"})` : workspace.name,
      kind: workspace.personalForUserId === null ? "business" : "personal",
      isOwnPersonal,
      role,
      businessTools: workspace.businessTools ?? workspace.personalForUserId === null,
    };
  });
  workspaces.sort((a, b) => Number(b.isOwnPersonal) - Number(a.isOwnPersonal));
  res.json({ workspaces });
});

const createSchema = z.object({ name: z.string().trim().min(1).max(80) });

/**
 * POST /api/workspaces
 * Body: { name: string }
 * Adds a business with its own books, owned by the signed-in user.
 */
workspacesRouter.post("/", async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const workspace = await prisma.workspace.create({
    data: { name: parsed.data.name, members: { create: { userId: req.userId, role: "owner" } } },
  });
  await recordAudit(req, workspace.id, `Created the business "${workspace.name}"`, workspace.id);
  res.status(201).json({
    workspace: { id: workspace.id, name: workspace.name, kind: "business", isOwnPersonal: false, role: "owner", businessTools: true },
  });
});
