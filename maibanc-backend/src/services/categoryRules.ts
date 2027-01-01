/** Returns the category of the first rule whose text appears in the transaction's name or merchant. */
export function ruleMatcher(rules: { matchValue: string; category: string }[]) {
  return (name: string, merchantName?: string | null): string | null => {
    const haystack = `${name} ${merchantName ?? ""}`.toLowerCase();
    return rules.find((r) => haystack.includes(r.matchValue.toLowerCase()))?.category ?? null;
  };
}
