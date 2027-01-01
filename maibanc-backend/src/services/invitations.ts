import { createHash, randomBytes } from "node:crypto";

export const INVITATION_DAYS = 14;

export const newToken = () => randomBytes(32).toString("base64url");

/** Only the hash is stored, so the database cannot be used to join a workspace. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
