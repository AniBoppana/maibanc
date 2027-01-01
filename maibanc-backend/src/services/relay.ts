export type RelayRequest = { path: string; headers: object; body: string };
export type RelayReply = { status: number; headers: Record<string, string>; body: string };

/**
 * Sends a request through a relay function, which passes it to the one host it
 * serves. Needed for services without an IPv6 address; see infra/aws.yml.
 */
export async function invokeRelay(FunctionName: string, payload: RelayRequest, abortSignal?: AbortSignal): Promise<RelayReply> {
  const { InvokeCommand, LambdaClient } = await import("@aws-sdk/client-lambda");
  client ??= new LambdaClient({ useDualstackEndpoint: true });
  const res = await client.send(new InvokeCommand({ FunctionName, Payload: JSON.stringify(payload) }), { abortSignal });
  const text = Buffer.from(res.Payload ?? []).toString("utf8");
  if (res.FunctionError) throw new Error(`${FunctionName} failed: ${JSON.parse(text).errorMessage}`);
  return JSON.parse(text);
}
let client: import("@aws-sdk/client-lambda").LambdaClient | undefined;
