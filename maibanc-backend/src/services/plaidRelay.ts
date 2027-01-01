import { AxiosError, type AxiosAdapter, type AxiosResponse } from "axios";
import { invokeRelay } from "./relay";

/**
 * On AWS the app sits on a private network whose free way out is IPv6 only, and
 * Plaid has no IPv6 address. Its calls go through a small function outside that
 * network, which can only reach Plaid (PlaidRelay in infra/aws.yml).
 */
export function plaidRelay(functionName: string, invoke = invokeRelay): AxiosAdapter {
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
