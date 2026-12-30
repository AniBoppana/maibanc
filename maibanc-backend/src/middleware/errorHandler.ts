import type { NextFunction, Request, Response } from "express";
import multer from "multer";

/**
 * Every API error leaves as `{ error: string }`. Express's default handler
 * sends HTML, which the client can't tell apart from an unreachable server.
 */
export function errorHandler(err: any, _req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err?.type === "entity.too.large" || (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE")) {
    res.status(413).json({ error: "That file is too large. Try exporting a shorter date range." });
    return;
  }
  const status = err instanceof multer.MulterError ? 400 : Number(err?.status ?? err?.statusCode);
  if (status >= 400 && status < 500) {
    res.status(status).json({ error: "The request could not be read." });
    return;
  }
  console.error("Unhandled request error:", err);
  res.status(500).json({ error: "Something went wrong on our side. Please try again." });
}
