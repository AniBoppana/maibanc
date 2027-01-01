import { AnthropicBedrock } from "@anthropic-ai/bedrock-sdk";
import type Anthropic from "@anthropic-ai/sdk";
import { invokeRelay } from "../relay";

const MODEL = "us.anthropic.claude-haiku-5-5";

export type ModelRequest = Omit<Anthropic.MessageCreateParamsNonStreaming, "model">;
export type AskModel = (request: ModelRequest, timeoutMs: number) => Promise<Anthropic.Message>;

export const isConfigured = () => Boolean(process.env.BEDROCK_REGION);

/** Bedrock has no IPv6 address either, so on AWS its calls take a relay too. They are signed here, by this function's own role. */
export function relayFetch(functionName: string, invoke = invokeRelay): typeof fetch {
  return async (url, init) => {
    const reply = await invoke(
      functionName,
      {
        path: new URL(String(url)).pathname,
        headers: Object.fromEntries(new Headers(init?.headers)),
        body: String(init?.body ?? ""),
      },
      init?.signal ?? undefined
    );
    return new Response(Buffer.from(reply.body, "base64"), { status: reply.status, headers: reply.headers });
  };
}

let client: AnthropicBedrock | undefined;
function bedrock() {
  const { BEDROCK_REGION: awsRegion, AI_RELAY_FUNCTION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN } = process.env;
  const options = { awsRegion, apiKey: null, maxRetries: 1, ...(AI_RELAY_FUNCTION ? { fetch: relayFetch(AI_RELAY_FUNCTION) } : {}) };
  // Lambda supplies keys for the life of an instance; elsewhere the usual AWS sign-in is used.
  return (client ??=
    AWS_ACCESS_KEY_ID && AWS_SECRET_ACCESS_KEY
      ? new AnthropicBedrock({ ...options, awsAccessKey: AWS_ACCESS_KEY_ID, awsSecretKey: AWS_SECRET_ACCESS_KEY, awsSessionToken: AWS_SESSION_TOKEN })
      : new AnthropicBedrock(options));
}

/** The time limit covers any retry too. */
export const askClaude: AskModel = (request, timeoutMs) =>
  bedrock().messages.create({ model: MODEL, ...request }, { signal: AbortSignal.timeout(timeoutMs) });
