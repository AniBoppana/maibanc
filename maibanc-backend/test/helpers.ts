import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { AddressInfo } from "node:net";

/** The disposable Postgres set up by `npm run test:db`, if there is one. */
export const url = process.env.TEST_DATABASE_URL;
export const skip = !url && "TEST_DATABASE_URL is not set";

if (url) {
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(url).hostname), "tests only run against a local database");
  Object.assign(process.env, {
    DATABASE_URL: url,
    NODE_ENV: "development",
    CLERK_SECRET_KEY: "sk_test_dummy",
    CLERK_API_URL: "http://127.0.0.1:1", // never the real sign-in service
    CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from("example.clerk.accounts.dev$").toString("base64")}`,
    PLAID_CLIENT_ID: "x",
    PLAID_SECRET: "x",
    PLAID_ENV: "sandbox",
    ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
  });
}

/** Test files run at the same time, so each that changes data uses a database of its own. */
export async function newDatabase(name: string, { migrate = true } = {}): Promise<string> {
  const { PrismaClient } = await import("@prisma/client");
  const admin = new PrismaClient({ datasourceUrl: url });
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${name}`);
  await admin.$executeRawUnsafe(`CREATE DATABASE ${name}`);
  await admin.$disconnect();
  const address = Object.assign(new URL(url!), { pathname: `/${name}` }).toString();
  if (migrate) execFileSync("npx", ["prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: address }, stdio: "ignore" });
  return address;
}

/** Starts the app, with the sign-in provider replaced: user "x" has the verified address x@example.com. */
export async function startApp() {
  const { identity } = await import("../src/services/identity");
  identity.primaryEmail = async (clerkId) => `${clerkId}@example.com`;
  identity.verifiedEmails = async (clerkId) => [`${clerkId}@example.com`];
  const { app, personalRoutes, workspaceRoutes } = await import("../src/app");
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function call(method: string, path: string, body?: unknown, user?: string, workspaceId?: string) {
    const isForm = body instanceof FormData;
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(user ? { "X-Dev-User-Id": user } : {}),
        ...(workspaceId ? { "X-Workspace-Id": workspaceId } : {}),
        ...(body && !isForm ? { "Content-Type": "application/json" } : {}),
      },
      body: isForm ? body : body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, text, body: text.startsWith("{") ? JSON.parse(text) : text };
  }
  return { call, personalRoutes, workspaceRoutes, close: () => { server.closeAllConnections(); server.close(); } };
}

/** Signs someone in for the first time and returns their Personal workspace. */
export async function signUp(call: Awaited<ReturnType<typeof startApp>>["call"], clerkId: string): Promise<string> {
  const { body } = await call("GET", "/api/workspaces", undefined, clerkId);
  return body.workspaces[0].id;
}
