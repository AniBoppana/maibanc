import { AxiosError, type AxiosAdapter, type AxiosResponse } from "axios";

/**
 * On AWS the app sits on a private network whose free way out is IPv6 only, and
 * Plaid has no IPv6 address. Its calls go through a small function outside that
 * network, which can only reach Plaid (PlaidRelay in infra/aws.yml).
 */
export function plaidRelay(functionName: string, invoke = invokeLambda): AxiosAdapter {
  return async (config) => {
    const reply = await invoke(functionName, {
      path: new URL(config.url!).pathname,
      headers: config.headers.toJSON(),
      body: config.data ?? "",
    });
    const bytes = Buffer.from(reply.body, "base64");
    const data = config.responseType === "arraybuffer" ? bytes : bytes.toString("utf8"); // axios then parses the JSON
    const response: AxiosResponse = { data, status: reply.status, statusText: "", headers: reply.headers, config };
    if (!config.validateStatus || config.validateStatus(reply.status)) return response;
    throw new AxiosError(`Request failed with status code ${reply.status}`, undefined, config, undefined, response);
  };
}

export type RelayReply = { status: number; headers: Record<string, string>; body: string };

async function invokeLambda(FunctionName: string, payload: object): Promise<RelayReply> {
  const { InvokeCommand, LambdaClient } = await import("@aws-sdk/client-lambda");
  client ??= new LambdaClient({ useDualstackEndpoint: true });
  const res = await client.send(new InvokeCommand({ FunctionName, Payload: JSON.stringify(payload) }));
  const text = Buffer.from(res.Payload ?? []).toString("utf8");
  if (res.FunctionError) throw new Error(`Could not reach Plaid: ${JSON.parse(text).errorMessage}`);
  return JSON.parse(text);
}
let client: import("@aws-sdk/client-lambda").LambdaClient | undefined;
