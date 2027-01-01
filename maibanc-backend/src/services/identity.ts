import { clerkClient } from "@clerk/express";

/** What the sign-in provider knows about a person. The only place that asks it. */
export const identity = {
  async primaryEmail(clerkId: string): Promise<string | null> {
    const user = await clerkClient.users.getUser(clerkId);
    const primary = user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId);
    return (primary ?? user.emailAddresses[0])?.emailAddress ?? null;
  },

  /** Addresses the person has proved they control, in lower case. */
  async verifiedEmails(clerkId: string): Promise<string[]> {
    const user = await clerkClient.users.getUser(clerkId);
    return user.emailAddresses
      .filter((e) => e.verification?.status === "verified")
      .map((e) => e.emailAddress.toLowerCase());
  },
};
