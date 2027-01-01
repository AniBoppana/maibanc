import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { recordAudit } from "../middleware/audit";
import { identity } from "../services/identity";
import { hashToken } from "../services/invitations";

/** For the person invited, who is not a member yet. Owners manage invitations under /api/workspace. */
export const invitationsRouter = Router();

const tokenSchema = z.object({ token: z.string().min(1).max(200) });

/** The invitation behind a link, if it is still open and was sent to an address this person controls. */
async function openInvitation(req: Request, res: Response) {
  const parsed = tokenSchema.safeParse(req.body);
  const invitation = parsed.success
    ? await prisma.invitation.findUnique({
        where: { tokenHash: hashToken(parsed.data.token) },
        include: { workspace: { include: { personalFor: { select: { email: true } } } } },
      })
    : null;
  if (!invitation || invitation.acceptedAt || invitation.expiresAt < new Date()) {
    res.status(404).json({ error: "This invitation is no longer valid. Ask for a new one." });
    return null;
  }
  if (!(await identity.verifiedEmails(req.clerkId)).includes(invitation.email)) {
    res.status(403).json({
      error: "This invitation was sent to a different email address. Sign in with the address it was sent to.",
    });
    return null;
  }
  return invitation;
}

/**
 * POST /api/invitations/lookup
 * Body: { token: string }
 * What the invitation is for, so it can be shown before accepting.
 */
invitationsRouter.post("/lookup", async (req, res) => {
  const invitation = await openInvitation(req, res);
  if (!invitation) return;
  const { workspace } = invitation;
  res.json({
    invitation: {
      workspaceName: workspace.personalFor ? `${workspace.name} (${workspace.personalFor.email ?? "shared"})` : workspace.name,
      role: invitation.role,
    },
  });
});

/**
 * POST /api/invitations/accept
 * Body: { token: string }
 */
invitationsRouter.post("/accept", async (req, res) => {
  const invitation = await openInvitation(req, res);
  if (!invitation) return;
  const { workspaceId, role } = invitation;

  const outcome = await prisma.$transaction(async (tx) => {
    const member = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: req.userId } } });
    if (member) return "member";
    // Two clicks at once: only one of them gets to use the invitation.
    const { count } = await tx.invitation.updateMany({
      where: { id: invitation.id, acceptedAt: null },
      data: { acceptedAt: new Date() },
    });
    if (count === 0) return "used";
    await tx.membership.create({ data: { workspaceId, userId: req.userId, role } });
    return "joined";
  });
  if (outcome === "member") {
    res.status(409).json({ error: "You already belong to this workspace." });
    return;
  }
  if (outcome === "used") {
    res.status(404).json({ error: "This invitation is no longer valid. Ask for a new one." });
    return;
  }
  await recordAudit(req, workspaceId, `${invitation.email} joined as ${role}`, req.userId);
  res.json({ workspaceId, role });
});
