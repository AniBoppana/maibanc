import type { Response } from "express";

/** Stops a change, with the reason to show. Thrown inside a database transaction, it also undoes what was done so far. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

/** Runs a change, answering a Refusal with its message. Undefined means the answer has been sent. */
export async function attempt<T>(res: Response, work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (err) {
    if (!(err instanceof Refusal)) throw err;
    res.status(err.status).json({ error: err.message });
    return undefined;
  }
}
