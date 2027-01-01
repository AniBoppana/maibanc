import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit } from "../middleware/audit";
import { requireOwner, ROLES } from "../middleware/auth";
import { hashToken, INVITATION_DAYS, newToken } from "../services/invitations";

/** Running a workspace: its name, people, invitations and audit log. Owners only. */
export const ownerRouter = Router();
ownerRouter.use(requireOwner);

/**
 * PATCH /api/workspace
 * Body: { name: string }
 */
ownerRouter.patch("/", async (req, res) => {
  const parsed = z.object({ name: z.string().trim().min(1).max(80) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a name of up to 80 characters." });
    return;
  }
  if (!req.isBusinessWorkspace) {
    res.status(400).json({ error: "A Personal workspace cannot be renamed." });
    return;
  }
  const { name } = await prisma.workspace.update({ where: { id: req.workspaceId }, data: { name: parsed.data.name } });
  audit(res, `Renamed the business to "${name}"`, req.workspaceId);
  res.json({ workspace: { id: req.workspaceId, name } });
});

/**
 * PATCH /api/workspace/business-tools
 * Body: { enabled: boolean }
 * Shows or hides the business pages (clients, invoices, mileage and so on) for
 * everyone in this workspace. Hiding them keeps their records.
 */
ownerRouter.patch("/business-tools", async (req, res) => {
  const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Choose on or off." });
    return;
  }
  await prisma.workspace.update({ where: { id: req.workspaceId }, data: { businessTools: parsed.data.enabled } });
  audit(res, `Turned business tools ${parsed.data.enabled ? "on" : "off"}`, req.workspaceId);
  res.status(204).send();
});

/**
 * GET /api/workspace/members
 * Who can open this workspace, and the invitations still waiting.
 */
ownerRouter.get("/members", async (req, res) => {
  const [members, invitations] = await Promise.all([
    prisma.membership.findMany({
      where: { workspaceId: req.workspaceId },
      include: { user: { select: { email: true } }, workspace: { select: { personalForUserId: true } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.invitation.findMany({
      where: { workspaceId: req.workspaceId, acceptedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, email: true, role: true, expiresAt: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  res.json({
    members: members.map((m) => ({
      id: m.id,
      email: m.user.email,
      role: m.role,
      isYou: m.userId === req.userId,
      // A Personal workspace always keeps the person it was made for as an owner.
      isPermanent: m.workspace.personalForUserId === m.userId,
    })),
    invitations,
  });
});

const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  role: z.enum(ROLES),
});

/**
 * POST /api/workspace/invitations
 * Body: { email: string, role: Role }
 * Returns the secret for the link, which is not stored and cannot be shown
 * again. Sending it is up to the owner. A newer invitation replaces an older
 * one to the same address.
 */
ownerRouter.post("/invitations", async (req, res) => {
  const parsed = inviteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a valid email address and choose a role." });
    return;
  }
  const { email, role } = parsed.data;
  const token = newToken();
  const [, invitation] = await prisma.$transaction([
    prisma.invitation.deleteMany({ where: { workspaceId: req.workspaceId, email, acceptedAt: null } }),
    prisma.invitation.create({
      data: {
        workspaceId: req.workspaceId,
        email,
        role,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + INVITATION_DAYS * 86_400_000),
      },
      select: { id: true, email: true, role: true, expiresAt: true },
    }),
  ]);
  audit(res, `Invited ${email} as ${role}`, invitation.id);
  res.status(201).json({ invitation, token });
});

/** DELETE /api/workspace/invitations/:id — the link stops working. */
ownerRouter.delete("/invitations/:id", async (req, res) => {
  const invitation = await prisma.invitation.findFirst({
    where: { id: req.params.id, workspaceId: req.workspaceId, acceptedAt: null },
  });
  if (!invitation) {
    res.status(404).json({ error: "Invitation not found." });
    return;
  }
  await prisma.invitation.deleteMany({ where: { id: invitation.id, acceptedAt: null } });
  audit(res, `Withdrew the invitation to ${invitation.email}`);
  res.status(204).send();
});

/**
 * Changes or removes a membership, unless that would leave the workspace
 * without an owner. The workspace row is locked so that two owners cannot
 * remove each other at the same moment.
 */
async function changeMember(id: string, workspaceId: string, role: string | null) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "Workspace" WHERE "id" = ${workspaceId} FOR UPDATE`;
    const member = await tx.membership.findFirst({
      where: { id, workspaceId },
      include: { user: { select: { email: true } }, workspace: true },
    });
    if (!member) return { status: 404, error: "Member not found." } as const;
    if (member.userId === member.workspace.personalForUserId) {
      return { status: 400, error: "This is their Personal workspace, so they always own it." } as const;
    }
    if (member.role === "owner" && role !== "owner") {
      const owners = await tx.membership.count({ where: { workspaceId, role: "owner" } });
      if (owners === 1) return { status: 400, error: "A workspace needs at least one owner." } as const;
    }
    if (role) await tx.membership.update({ where: { id }, data: { role } });
    else await tx.membership.delete({ where: { id } });
    return { status: 200, email: member.user.email ?? "a member", was: member.role } as const;
  });
}

/** PATCH /api/workspace/members/:id — Body: { role: Role } */
ownerRouter.patch("/members/:id", async (req, res) => {
  const parsed = z.object({ role: z.enum(ROLES) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Choose a role." });
    return;
  }
  const result = await changeMember(req.params.id, req.workspaceId, parsed.data.role);
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  audit(res, `Changed ${result.email} from ${result.was} to ${parsed.data.role}`);
  res.status(204).send();
});

/** DELETE /api/workspace/members/:id — takes effect on their next request. */
ownerRouter.delete("/members/:id", async (req, res) => {
  const result = await changeMember(req.params.id, req.workspaceId, null);
  if (result.status !== 200) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  audit(res, `Removed ${result.email} (${result.was})`);
  res.status(204).send();
});

const AUDIT_PAGE = 50;

/**
 * GET /api/workspace/audit-log?after=<entry id>
 * Changes made in this workspace, newest first, a page at a time. `after` is
 * the last entry of the previous page.
 */
ownerRouter.get("/audit-log", async (req, res) => {
  const after = typeof req.query.after === "string" ? req.query.after : undefined;
  const entries = await prisma.auditEntry.findMany({
    where: { workspaceId: req.workspaceId },
    include: { user: { select: { email: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: AUDIT_PAGE + 1,
    ...(after ? { cursor: { id: after }, skip: 1 } : {}),
  });
  res.json({
    entries: entries.slice(0, AUDIT_PAGE).map((e) => ({
      id: e.id,
      at: e.createdAt,
      who: e.user?.email ?? "Unknown",
      summary: e.summary,
      action: e.action,
      targetId: e.targetId,
    })),
    hasMore: entries.length > AUDIT_PAGE,
  });
});
