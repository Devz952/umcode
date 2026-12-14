/* oxlint-disable t3code/no-untranslated-copy -- fork copy stays English; GT catalogs are upstream-owned */
import type { PlanUsage } from "../wire";
import { formatBurnTokens } from "./burn";

type Amount = Pick<PlanUsage["total"], "tokens" | "costUsd" | "unpricedTokens" | "unknown">;

/** `$0.004`, `$1.24`, `$312`: cents for most amounts, more digits only under a cent. */
export function formatUsd(amount: number): string {
  if (amount === 0) return "$0";
  if (amount < 0.01) return `$${amount.toPrecision(1)}`;
  if (amount < 100) return `$${amount.toFixed(2)}`;
  return `$${Math.round(amount).toLocaleString("en-US")}`;
}

/** The cost as shown: `$1.24`, `$1.24+` when some tokens had no rate, `n/a` when none had one. */
export function costLabel(amount: Amount): string {
  if (amount.costUsd === null) return amount.tokens === 0 ? formatUsd(0) : "n/a";
  return `${formatUsd(amount.costUsd)}${amount.unpricedTokens > 0 ? "+" : ""}`;
}

/** Why a cost reads `+` or `n/a`, or null when it needs no note. */
export function costNote(amount: Amount, pricing: PlanUsage["pricing"]): string | null {
  if (amount.unpricedTokens === 0) return null;
  if (pricing === "unavailable") return "No price list is available, so cost is not shown.";
  const unpriced = `${formatBurnTokens(amount.unpricedTokens)} tokens`;
  return amount.costUsd === null
    ? `No price is known for these models (${unpriced}).`
    : `Leaves out ${unpriced} from models with no known price.`;
}

export function planTotalLine(usage: PlanUsage): string {
  const { total } = usage;
  const agents = `${total.threads} ${total.threads === 1 ? "agent" : "agents"}`;
  return `${formatBurnTokens(total.tokens)} tokens · ${costLabel(total)} · ${agents}`;
}

/** Nodes that used tokens, most expensive first; nodes that never ran come last. */
export function orderPlanNodes(byNode: PlanUsage["byNode"]): PlanUsage["byNode"] {
  return byNode.toSorted(
    (a, b) =>
      Number(b.threads > 0) - Number(a.threads > 0) ||
      (b.costUsd ?? 0) - (a.costUsd ?? 0) ||
      b.tokens - a.tokens,
  );
}
