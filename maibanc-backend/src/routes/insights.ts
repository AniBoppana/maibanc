import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit } from "../middleware/audit";
import { dayString, toDay, today } from "../services/dates";
import { answer } from "../services/insights/agent";
import { isConfigured } from "../services/insights/claude";

export const insightsRouter = Router();

export const DAILY_QUESTIONS = 50;

const chatSchema = z.object({
  messages: z
    .array(
      z.discriminatedUnion("role", [
        z.object({ role: z.literal("user"), content: z.string().trim().min(1).max(4000) }),
        z.object({ role: z.literal("assistant"), content: z.string().trim().min(1).max(20_000) }),
      ])
    )
    .min(1)
    .max(40)
    .refine((m) => m[0]?.role === "user" && m.at(-1)?.role === "user", "A conversation starts and ends with a question."),
});

const SUGGESTED_PROMPTS = [
  "How much did I spend on food last month?",
  "What bills are due soon?",
  "Where can I cut spending?",
  "What's my biggest recurring charge?",
];

insightsRouter.get("/prompts", (_req, res) => {
  res.json({ prompts: SUGGESTED_PROMPTS });
});

/** Counts a question towards today's limit. The server's day is used, as the browser's can be changed. */
async function countQuestion(userId: string): Promise<number> {
  const key = { userId, day: toDay(dayString(new Date())) };
  const usage = await prisma.insightsUsage.upsert({
    where: { userId_day: key },
    create: { ...key, questions: 1 },
    update: { questions: { increment: 1 } },
  });
  return usage.questions;
}

/**
 * POST /api/insights/chat?today=YYYY-MM-DD
 * Body: { messages: [{role: 'user'|'assistant', content: string}, ...] }
 * Claude answers by looking things up in this workspace (services/insights). The
 * reply is markdown, and may end with a fenced ```chart block (JSON: {type,
 * title, data}) that the web app draws.
 */
insightsRouter.post("/chat", async (req, res) => {
  audit(res, null);
  const parsed = chatSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  if (!isConfigured()) {
    res.status(503).json({ error: "Insights is unavailable right now. Please try again later." });
    return;
  }
  if ((await countQuestion(req.userId)) > DAILY_QUESTIONS) {
    res.status(429).json({ error: `You have asked ${DAILY_QUESTIONS} questions today, which is the daily limit. Please come back tomorrow.` });
    return;
  }

  try {
    const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: req.workspaceId }, select: { id: true, name: true } });
    res.json({ reply: await answer(workspace, parsed.data.messages, today(req)) });
  } catch (err) {
    console.error("Insights failed:", err);
    res.status(502).json({ error: "Insights could not answer just now. Please try again in a moment." });
  }
});
