import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Entry points for AWS Lambda. The API handler starts the ordinary Express app
 * once per instance and passes each request to it over localhost, so it behaves
 * the same as `npm start`.
 */

// Lambda refuses responses over 6 MB, counted after the body is escaped as JSON; leave room for headers.
const MAX_RESPONSE_BYTES = 5_900_000;
const PARAMETER_PATH = process.env.PARAMETER_PATH;

/** Settings live in Parameter Store and must be in place before the app's modules load. */
async function loadSettings() {
  if (PARAMETER_PATH) {
    const { SSMClient, paginateGetParametersByPath } = await import("@aws-sdk/client-ssm");
    const pages = paginateGetParametersByPath({ client: new SSMClient({ useDualstackEndpoint: true }) }, { Path: PARAMETER_PATH, WithDecryption: true });
    for await (const page of pages) {
      for (const p of page.Parameters ?? []) process.env[p.Name!.split("/").pop()!] = p.Value;
    }
  }
  const { DB_HOST, DATABASE_PASSWORD } = process.env;
  if (DB_HOST) {
    // Each instance serves one request at a time; few connections each keeps a small database within its limit.
    process.env.DATABASE_URL = `postgresql://maibanc:${DATABASE_PASSWORD}@${DB_HOST}:5432/maibanc?sslmode=require&connection_limit=3`;
  }
  for (const key of ["CLERK_SECRET_KEY", "PLAID_CLIENT_ID", "PLAID_SECRET", "DATABASE_URL", "ENCRYPTION_KEY"]) {
    if (!process.env[key]) throw new Error(`Missing setting: ${key}`);
  }
}

/** Runs once per instance; a failure is not remembered, so the next request tries again. */
function once<T>(start: () => Promise<T>): () => Promise<T> {
  let started: Promise<T> | undefined;
  return () =>
    (started ??= start().catch((err) => {
      started = undefined;
      throw err;
    }));
}

const settings = once(loadSettings);
const serverPort = once(async () => {
  await settings();
  const { app } = await import("./app");
  return new Promise<number>((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
    server.on("error", reject);
  });
});

function forward(port: number, event: APIGatewayProxyEventV2) {
  const body = event.body ? Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8") : undefined;
  const headers: Record<string, string | undefined> = { ...event.headers };
  if (event.cookies?.length) headers.cookie = event.cookies.join("; ");
  delete headers["transfer-encoding"];
  delete headers["content-length"];
  if (body) headers["content-length"] = String(body.length);

  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method: event.requestContext.http.method,
        path: event.rawPath + (event.rawQueryString ? `?${event.rawQueryString}` : ""),
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 502, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on("error", reject);
      }
    );
    req.on("error", reject);
    req.end(body);
  });
}

export async function api(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const res = await forward(await serverPort(), event);

  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(res.headers)) {
    if (["set-cookie", "connection", "keep-alive", "transfer-encoding", "content-length"].includes(name)) continue;
    headers[name] = Array.isArray(value) ? value.join(", ") : value ?? "";
  }

  const isText = /^(text\/|application\/json)/.test(headers["content-type"] ?? "text/");
  const body = res.body.toString(isText ? "utf8" : "base64");
  if (Buffer.byteLength(JSON.stringify(body)) > MAX_RESPONSE_BYTES) {
    delete headers.etag;
    return {
      statusCode: 413,
      headers: { ...headers, "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ error: "That's too much data at once. Try a shorter date range." }),
    };
  }
  return {
    statusCode: res.status,
    headers,
    cookies: res.headers["set-cookie"],
    body,
    isBase64Encoded: !isText,
  };
}

/** Scheduled jobs. Throwing marks the run as failed, which raises the alarm. */
export async function job(event: { job?: string; key?: string }) {
  await settings();
  if (event.job === "daily") {
    const { backup } = await import("./jobs/backup");
    const { runDaily } = await import("./jobs/daily");
    await backup(); // first, so a bad sync can never be the newest copy
    const failures = await runDaily();
    if (failures > 0) throw new Error(`Daily job finished with ${failures} failures; see the log above.`);
  } else if (event.job === "backup") {
    const { backup } = await import("./jobs/backup");
    return backup();
  } else if (event.job === "restore") {
    const { restore } = await import("./jobs/backup");
    return restore(event.key!);
  } else if (event.job === "migrate") {
    // The database is only reachable from here, so releases update it with this job.
    const { execFileSync } = await import("node:child_process");
    const cli = [`${__dirname}/node_modules/prisma/build/index.js`, "migrate", "deploy", "--schema", `${__dirname}/prisma/schema.prisma`];
    return execFileSync(process.execPath, cli, {
      env: { ...process.env, HOME: "/tmp", CHECKPOINT_DISABLE: "1", PRISMA_SCHEMA_ENGINE_BINARY: `${__dirname}/schema-engine` },
      encoding: "utf8",
    });
  } else if (event.job === "updateWebhooks") {
    const { updateWebhooks } = await import("./jobs/updateWebhooks");
    const failures = await updateWebhooks();
    if (failures > 0) throw new Error(`${failures} banks could not be updated; see the log above.`);
  } else {
    throw new Error(`Unknown job: ${event.job}`);
  }
}
