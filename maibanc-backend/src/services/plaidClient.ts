import { Configuration, PlaidApi, PlaidEnvironments } from "plaid";
import { plaidRelay } from "./plaidRelay";

const env = (process.env.PLAID_ENV ?? "sandbox") as keyof typeof PlaidEnvironments;

if (!PlaidEnvironments[env]) {
  throw new Error(
    `Invalid PLAID_ENV "${process.env.PLAID_ENV}". Must be sandbox | development | production.`
  );
}

const configuration = new Configuration({
  basePath: PlaidEnvironments[env],
  baseOptions: {
    ...(process.env.PLAID_RELAY_FUNCTION && { adapter: plaidRelay(process.env.PLAID_RELAY_FUNCTION) }),
    headers: {
      "PLAID-CLIENT-ID": process.env.PLAID_CLIENT_ID,
      "PLAID-SECRET": process.env.PLAID_SECRET,
    },
  },
});

export const plaidClient = new PlaidApi(configuration);
