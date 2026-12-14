import { assert, describe, it } from "@effect/vitest";

import {
  planNodeThreads,
  pricedTurnOf,
  summarizePlanUsage,
  type PricedTurn,
  type TurnPricer,
} from "./planUsage.ts";

const completeTurn = (fields: {
  readonly input: number;
  readonly output: number;
  readonly cached?: number;
  readonly written?: number;
  readonly other?: { readonly inputTokens: number; readonly outputTokens: number };
}) =>
  ({
    id: "turn",
    runAttemptId: null,
    model: "model-a",
    status: "completed",
    promptDropped: false,
    tokenUsage: undefined,
    turnTokenUsage: {
      usageScope: "main_agent",
      usageStatus: "complete",
      hasSubagents: false,
      inputTokens: fields.input,
      outputTokens: fields.output,
      cachedInputTokens: fields.cached,
      cacheCreationTokens: fields.written,
      otherUsage: fields.other,
    },
  }) as unknown as Parameters<typeof pricedTurnOf>[0];

const turn = (model: string | null, tokens: number, unknown = false): PricedTurn => ({
  model,
  tokens,
  unknown,
  totals: {
    uncachedInputTokens: tokens,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  },
});

// One dollar per thousand tokens for model-a; nothing else has a rate.
const pricer: TurnPricer = (model, totals) =>
  model === "model-a" ? (totals.uncachedInputTokens + totals.outputTokens) / 1000 : null;

describe("pricedTurnOf", () => {
  it("splits input into uncached, cache reads and cache writes", () => {
    const priced = pricedTurnOf(
      completeTurn({ input: 1000, output: 200, cached: 600, written: 100 }),
      "model-a",
    );
    assert.strictEqual(priced.tokens, 1200);
    assert.deepStrictEqual(priced.totals, {
      uncachedInputTokens: 300,
      cachedInputTokens: 600,
      cacheCreationTokens: 100,
      outputTokens: 200,
      reasoningTokens: 0,
    });
  });

  it("prices native subagent usage as uncached input and output", () => {
    const priced = pricedTurnOf(
      completeTurn({ input: 100, output: 10, other: { inputTokens: 50, outputTokens: 5 } }),
      "model-a",
    );
    assert.strictEqual(priced.tokens, 165);
    assert.strictEqual(priced.totals?.uncachedInputTokens, 150);
    assert.strictEqual(priced.totals?.outputTokens, 15);
  });

  it("never reports more cache reads than input", () => {
    const priced = pricedTurnOf(completeTurn({ input: 100, output: 0, cached: 500 }), "model-a");
    assert.strictEqual(priced.totals?.cachedInputTokens, 100);
    assert.strictEqual(priced.totals?.uncachedInputTokens, 0);
  });
});

describe("planNodeThreads", () => {
  it("collects the node's threads and every nested member once", () => {
    const children = new Map([
      ["worker", ["sub-1", "sub-2"]],
      ["sub-1", ["sub-1a"]],
      ["previous", ["previous-sub"]],
    ]);
    assert.deepStrictEqual(
      planNodeThreads(
        { threadId: "worker", lastThreadId: "previous", reuseThreadId: "worker" },
        children,
      ).toSorted(),
      ["previous", "previous-sub", "sub-1", "sub-1a", "sub-2", "worker"],
    );
  });

  it("is empty for a node that never ran", () => {
    assert.deepStrictEqual(
      planNodeThreads({ threadId: null, lastThreadId: null, reuseThreadId: null }, new Map()),
      [],
    );
  });
});

describe("summarizePlanUsage", () => {
  const base = {
    planId: "plan",
    computedAt: "2026-12-14T00:00:00.000Z",
    pricing: "fresh",
  } as const;

  it("totals nodes and models, pricing what has a rate", () => {
    const usage = summarizePlanUsage({
      ...base,
      nodes: [
        { nodeId: "a", title: "A", status: "done", threadIds: ["t1"] },
        { nodeId: "b", title: "B", status: "running", threadIds: ["t2"] },
      ],
      turnsByThread: new Map([
        ["t1", [turn("model-a", 2000)]],
        ["t2", [turn("model-b", 500, true)]],
      ]),
      price: pricer,
    });
    assert.deepStrictEqual(usage.total, {
      tokens: 2500,
      costUsd: 2,
      unpricedTokens: 500,
      unknown: true,
      threads: 2,
    });
    assert.deepStrictEqual(
      usage.byNode.map((node) => [node.nodeId, node.tokens, node.costUsd, node.unknown]),
      [
        ["a", 2000, 2, false],
        ["b", 500, null, true],
      ],
    );
    assert.deepStrictEqual(
      usage.byModel.map((share) => [share.model, share.tokens, share.costUsd]),
      [
        ["model-a", 2000, 2],
        ["model-b", 500, null],
      ],
    );
  });

  it("counts a thread shared by two nodes once in the total", () => {
    const usage = summarizePlanUsage({
      ...base,
      nodes: [
        { nodeId: "a", title: "A", status: "done", threadIds: ["shared"] },
        { nodeId: "b", title: "B", status: "done", threadIds: ["shared"] },
      ],
      turnsByThread: new Map([["shared", [turn("model-a", 1000)]]]),
      price: pricer,
    });
    assert.deepStrictEqual(
      usage.byNode.map((node) => node.tokens),
      [1000, 1000],
    );
    assert.strictEqual(usage.total.tokens, 1000);
    assert.strictEqual(usage.total.threads, 1);
    assert.strictEqual(usage.byModel[0]?.threads, 1);
  });

  it("marks unreadable threads unknown and leaves cost null without rates", () => {
    const usage = summarizePlanUsage({
      ...base,
      pricing: "unavailable",
      nodes: [{ nodeId: "a", title: "A", status: "done", threadIds: ["t1", "gone"] }],
      turnsByThread: new Map([
        ["t1", [turn("model-a", 100)]],
        ["gone", null],
      ]),
      price: null,
    });
    assert.isTrue(usage.byNode[0]?.unknown);
    assert.isTrue(usage.total.unknown);
    assert.strictEqual(usage.total.costUsd, null);
    assert.strictEqual(usage.total.unpricedTokens, 100);
  });
});
