import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit } from "../middleware/audit";

/** Clients and vendors. */
export const contactsRouter = Router();

const findOwn = (req: Request<{ id: string }>) =>
  prisma.contact.findFirst({ where: { id: req.params.id, workspaceId: req.workspaceId } });

/** GET /api/contacts — everyone, archived ones included, by name. */
contactsRouter.get("/", async (req, res) => {
  const contacts = await prisma.contact.findMany({ where: { workspaceId: req.workspaceId } });
  res.json({
    contacts: contacts
      .map(({ workspaceId: _, archivedAt, createdAt: __, ...c }) => ({ ...c, archived: archivedAt !== null }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  });
});

const text = (max: number) => z.string().trim().max(max).transform((s) => s || null).nullable();
const fields = z.object({
  name: z.string().trim().min(1).max(120),
  isClient: z.boolean(),
  isVendor: z.boolean(),
  email: z.union([z.literal("").transform(() => null), z.string().trim().email().max(254)]).nullable(),
  phone: text(60),
  address: text(500),
  notes: text(2000),
});
const INVALID = "Enter a name, and check the email address.";
const NO_ROLE = "Choose client, vendor or both.";

/** POST /api/contacts — Body: { name, isClient?, isVendor?, email?, phone?, address?, notes? } */
contactsRouter.post("/", async (req, res) => {
  const parsed = fields.partial().required({ name: true }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: INVALID });
    return;
  }
  const { isVendor = false, isClient = !isVendor } = parsed.data;
  if (!isClient && !isVendor) {
    res.status(400).json({ error: NO_ROLE });
    return;
  }
  const contact = await prisma.contact.create({ data: { ...parsed.data, isClient, isVendor, workspaceId: req.workspaceId } });
  audit(res, `Added the ${isClient ? "client" : "vendor"} ${contact.name}`, contact.id);
  res.status(201).json({ contact: { id: contact.id, name: contact.name } });
});

/** PATCH /api/contacts/:id — any of the same fields, or { archived: boolean } */
contactsRouter.patch("/:id", async (req, res) => {
  const parsed = fields.extend({ archived: z.boolean() }).partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: INVALID });
    return;
  }
  const contact = await findOwn(req);
  if (!contact) {
    res.status(404).json({ error: "Contact not found." });
    return;
  }
  const { archived, ...data } = parsed.data;
  if (!(data.isClient ?? contact.isClient) && !(data.isVendor ?? contact.isVendor)) {
    res.status(400).json({ error: NO_ROLE });
    return;
  }
  const updated = await prisma.contact.update({
    where: { id: contact.id },
    data: { ...data, ...(archived === undefined ? {} : { archivedAt: archived ? contact.archivedAt ?? new Date() : null }) },
  });
  audit(res, archived === undefined ? `Changed the details of ${updated.name}` : `${archived ? "Archived" : "Restored"} ${updated.name}`);
  res.json({ contact: { id: updated.id, name: updated.name } });
});

/** DELETE /api/contacts/:id — one that nothing refers to. */
contactsRouter.delete("/:id", async (req, res) => {
  const contact = await findOwn(req);
  if (!contact) {
    res.status(404).json({ error: "Contact not found." });
    return;
  }
  const where = { contactId: contact.id };
  if ((await prisma.invoice.count({ where })) + (await prisma.bill.count({ where })) > 0) {
    res.status(409).json({ error: `${contact.name} has invoices, estimates or bills. Archive them instead, which keeps the history.` });
    return;
  }
  await prisma.contact.delete({ where: { id: contact.id } });
  audit(res, `Deleted the contact ${contact.name}`);
  res.status(204).send();
});
