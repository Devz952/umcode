import { describe, expect, it } from "vite-plus/test";

import type { PlanUsage } from "../wire";
import { costLabel, costNote, formatUsd, orderPlanNodes, planTotalLine } from "./planUsage";

const amount = (over: Partial<PlanUsage["total"]> = {}) => ({
  tokens: 1_240_000,
  costUsd: 3.5,
  unpricedTokens: 0,
  unknown: false,
  threads: 4,
  ...over,
});

const node = (nodeId: string, over: Partial<PlanUsage["byNode"][number]> = {}) => ({
  nodeId,
  title: nodeId,
  status: "done",
  ...amount(over),
  ...over,
});

describe("formatUsd", () => {
  it("shows cents, more digits under a cent, and whole dollars from $100", () => {
    expect(formatUsd(0)).toBe("$0");
    expect(formatUsd(0.0042)).toBe("$0.004");
    expect(formatUsd(1.236)).toBe("$1.24");
    expect(formatUsd(1312.6)).toBe("$1,313");
  });
});

describe("costLabel and costNote", () => {
  it("marks a partly priced cost with + and explains it", () => {
    const partial = amount({ unpricedTokens: 20_000 });
    expect(costLabel(partial)).toBe("$3.50+");
    expect(costNote(partial, "fresh")).toBe(
      "Leaves out 20k tokens from models with no known price.",
    );
  });

  it("shows a dash when nothing could be priced", () => {
    const none = amount({ costUsd: null, unpricedTokens: 1_240_000 });
    expect(costLabel(none)).toBe("n/a");
    expect(costNote(none, "cached")).toBe("No price is known for these models (1.24M tokens).");
    expect(costNote(none, "unavailable")).toBe("No price list is available, so cost is not shown.");
  });

  it("needs no note when everything was priced", () => {
    expect(costNote(amount(), "fresh")).toBeNull();
  });
});

describe("planTotalLine", () => {
  it("reads tokens, cost and agents", () => {
    const usage: PlanUsage = {
      version: 1,
      planId: "plan",
      computedAt: "2026-12-14T00:00:00.000Z",
      pricing: "fresh",
      total: amount({ threads: 1 }),
      byNode: [],
      byModel: [],
    };
    expect(planTotalLine(usage)).toBe("1.24M tokens · $3.50 · 1 agent");
  });
});

describe("orderPlanNodes", () => {
  it("puts the most expensive first and steps that never ran last", () => {
    const order = orderPlanNodes([
      node("idle", { threads: 0, tokens: 0, costUsd: null }),
      node("cheap", { costUsd: 0.5 }),
      node("dear", { costUsd: 9 }),
    ]).map((row) => row.nodeId);
    expect(order).toEqual(["dear", "cheap", "idle"]);
  });
});
