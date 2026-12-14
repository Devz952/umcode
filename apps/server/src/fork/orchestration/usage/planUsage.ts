import {
  ThreadId,
  type OrchestrationV2ProviderTurn,
  type UsageTokenTotals,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { priceUsage } from "../../../usage/usagePricing.ts";
import * as UsageService from "../../../usage/UsageService.ts";
import { turnUsage } from "../../workflows/driver.ts";
import type { PlanNodeRow, PlanRow } from "../planStore.ts";
import { OrchStore, type MemberRow } from "../store.ts";
import { readShellFacts } from "../treeCache.ts";
import type { PlanUsage } from "../wire.ts";

type UsageTurn = Pick<
  OrchestrationV2ProviderTurn,
  "id" | "runAttemptId" | "model" | "status" | "promptDropped" | "tokenUsage" | "turnTokenUsage"
>;

/** One provider turn as the plan view counts and prices it. */
export interface PricedTurn {
  readonly model: string | null;
  readonly tokens: number;
  readonly unknown: boolean;
  // Null when the turn has no counts to price.
  readonly totals: UsageTokenTotals | null;
}

/** Tokens split the way rates are; the token total matches the Ops burn view's turnUsage. */
export const pricedTurnOf = (turn: UsageTurn, model: string | null): PricedTurn => {
  const { tokens, unknown } = turnUsage(turn);
  if (tokens === 0) return { model, tokens, unknown, totals: null };
  const exact = turn.turnTokenUsage;
  const other = exact?.otherUsage;
  if (
    exact !== undefined &&
    exact.usageStatus !== "unavailable" &&
    (exact.inputTokens !== undefined || exact.outputTokens !== undefined)
  ) {
    const input = exact.inputTokens ?? 0;
    const cached = Math.min(exact.cachedInputTokens ?? 0, input);
    const written = Math.min(exact.cacheCreationTokens ?? 0, input - cached);
    return {
      model,
      tokens,
      unknown,
      totals: {
        // Native subagent and compaction counts carry no cache split; price them as uncached.
        uncachedInputTokens: input - cached - written + (other?.inputTokens ?? 0),
        cachedInputTokens: cached,
        cacheCreationTokens: written,
        outputTokens: (exact.outputTokens ?? 0) + (other?.outputTokens ?? 0),
        reasoningTokens: exact.reasoningTokens ?? 0,
      },
    };
  }
  // A context snapshot has no cache split either.
  return {
    model,
    tokens,
    unknown,
    totals: {
      uncachedInputTokens: turn.tokenUsage?.inputTokens ?? 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: turn.tokenUsage?.outputTokens ?? 0,
      reasoningTokens: 0,
    },
  };
};

/** USD for one turn, or null when its model has no rate. */
export type TurnPricer = (model: string, totals: UsageTokenTotals) => number | null;

export interface PlanUsageNodeInput {
  readonly nodeId: string;
  readonly title: string;
  readonly status: string;
  readonly threadIds: ReadonlyArray<string>;
}

interface Amount {
  tokens: number;
  costUsd: number | null;
  unpricedTokens: number;
  unknown: boolean;
}

const emptyAmount = (): Amount => ({ tokens: 0, costUsd: null, unpricedTokens: 0, unknown: false });

const addTurn = (amount: Amount, turn: PricedTurn, price: TurnPricer | null) => {
  amount.tokens += turn.tokens;
  amount.unknown ||= turn.unknown;
  if (turn.tokens === 0 || turn.totals === null) return;
  const cost = price === null || turn.model === null ? null : price(turn.model, turn.totals);
  if (cost === null) {
    amount.unpricedTokens += turn.tokens;
  } else {
    amount.costUsd = (amount.costUsd ?? 0) + cost;
  }
};

/**
 * Sums each node's threads. A thread a node reused can sit under two nodes: each node counts
 * it, while the plan total and the model rows count every thread once.
 */
export const summarizePlanUsage = (input: {
  readonly planId: string;
  readonly computedAt: string;
  readonly pricing: PlanUsage["pricing"];
  readonly nodes: ReadonlyArray<PlanUsageNodeInput>;
  readonly turnsByThread: ReadonlyMap<string, ReadonlyArray<PricedTurn> | null>;
  readonly price: TurnPricer | null;
}): PlanUsage => {
  const turnsOf = (threadId: string) => input.turnsByThread.get(threadId) ?? null;
  const total = emptyAmount();
  const models = new Map<string, Amount & { model: string | null; threads: Set<string> }>();
  const counted = new Set<string>();
  const byNode = input.nodes.map((node) => {
    const amount = emptyAmount();
    const threads = new Set(node.threadIds);
    for (const threadId of threads) {
      const turns = turnsOf(threadId);
      // An unreadable thread (purged, or a read that failed) leaves the count incomplete.
      if (turns === null) amount.unknown = true;
      for (const turn of turns ?? []) addTurn(amount, turn, input.price);
      if (counted.has(threadId)) continue;
      counted.add(threadId);
      if (turns === null) total.unknown = true;
      for (const turn of turns ?? []) {
        addTurn(total, turn, input.price);
        const key = turn.model ?? "";
        const share = models.get(key) ?? {
          ...emptyAmount(),
          model: turn.model,
          threads: new Set(),
        };
        addTurn(share, turn, input.price);
        share.threads.add(threadId);
        models.set(key, share);
      }
    }
    return {
      nodeId: node.nodeId,
      title: node.title,
      status: node.status,
      threads: threads.size,
      ...amount,
    };
  });
  return {
    version: 1,
    planId: input.planId,
    computedAt: input.computedAt,
    pricing: input.pricing,
    total: { ...total, threads: counted.size },
    byNode,
    byModel: [...models.values()]
      .map(({ threads, ...share }) => ({ ...share, threads: threads.size }))
      .toSorted((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0) || b.tokens - a.tokens),
  };
};

/** The node's own threads (current, previous and reused) plus every member below them. */
export const planNodeThreads = (
  node: Pick<PlanNodeRow, "threadId" | "lastThreadId" | "reuseThreadId">,
  childrenOf: ReadonlyMap<string, ReadonlyArray<string>>,
): ReadonlyArray<string> => {
  const seen = new Set<string>();
  const queue = [node.threadId, node.lastThreadId, node.reuseThreadId].filter(
    (id): id is string => id !== null,
  );
  while (queue.length > 0) {
    const threadId = queue.shift()!;
    if (seen.has(threadId)) continue;
    seen.add(threadId);
    queue.push(...(childrenOf.get(threadId) ?? []));
  }
  return [...seen];
};

const REVIEW_NODE_ID = "plan-review";

const childrenByParent = (members: ReadonlyArray<MemberRow>) => {
  const children = new Map<string, string[]>();
  for (const member of members) {
    const list = children.get(member.parentThreadId) ?? [];
    list.push(member.threadId);
    children.set(member.parentThreadId, list);
  }
  return children;
};

const nodeInputsOf = (
  plan: PlanRow,
  nodes: ReadonlyArray<PlanNodeRow>,
  members: ReadonlyArray<MemberRow>,
): ReadonlyArray<PlanUsageNodeInput> => {
  const children = childrenByParent(members);
  const inputs: PlanUsageNodeInput[] = nodes
    .toSorted((a, b) => a.sortKey - b.sortKey)
    .map((node) => ({
      nodeId: node.nodeId,
      title: node.title,
      status: node.status,
      threadIds: planNodeThreads(node, children),
    }));
  if (plan.reviewerThreadId !== null) {
    inputs.push({
      nodeId: REVIEW_NODE_ID,
      title: "Plan review",
      status: plan.reviewState,
      threadIds: planNodeThreads(
        { threadId: plan.reviewerThreadId, lastThreadId: null, reuseThreadId: null },
        children,
      ),
    });
  }
  return inputs;
};

const readThreadTurns = Effect.fn("OrchPlanUsage.thread")(function* (threadId: string) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const records = yield* threads
    .getThreadRecords(ThreadId.make(threadId), ["providerTurns", "attempts", "runs"])
    .pipe(Effect.orElseSucceed(() => undefined));
  if (records === undefined) return null;
  const facts = yield* readShellFacts(threads, threadId);
  const runOfAttempt = new Map((records.attempts ?? []).map((a) => [a.id, a.runId] as const));
  const modelOfRun = new Map((records.runs ?? []).map((r) => [r.id, r.modelSelection.model]));
  const seen = new Set<string>();
  const turns: PricedTurn[] = [];
  for (const turn of records.providerTurns ?? []) {
    if (seen.has(turn.id)) continue;
    seen.add(turn.id);
    const runId = turn.runAttemptId === null ? undefined : runOfAttempt.get(turn.runAttemptId);
    const model =
      turn.model ?? (runId === undefined ? undefined : modelOfRun.get(runId)) ?? facts?.model;
    turns.push(pricedTurnOf(turn, model ?? null));
  }
  return turns;
});

const pricerOf =
  (rates: UsageService.UsageRates): TurnPricer =>
  (model, totals) => {
    const priced = priceUsage(
      rates.table,
      { model, totals, reportedCostUsd: null, speed: "standard" },
      rates.overrides,
    );
    return priced.costSource === "unpriced" ? null : priced.costUsd;
  };

/** Null when the plan does not exist or belongs to another root. */
export const planUsage = Effect.fn("OrchPlanUsage.plan")(function* (
  rootThreadId: string,
  planId: string,
) {
  const store = yield* OrchStore;
  const snapshot = yield* store.plans.getSnapshot(planId);
  if (snapshot === null || snapshot.plan.rootThreadId !== rootThreadId) return null;
  const members = yield* store.membersOfRoot(rootThreadId, { includeDeleted: true });
  const nodes = nodeInputsOf(snapshot.plan, snapshot.nodes, members);
  const threadIds = [...new Set(nodes.flatMap((node) => node.threadIds))];
  const turns = yield* Effect.forEach(
    threadIds,
    (threadId) => Effect.map(readThreadTurns(threadId), (read) => [threadId, read] as const),
    { concurrency: 8 },
  );
  const usage = yield* Effect.serviceOption(UsageService.UsageService);
  const rates = Option.isSome(usage) ? yield* usage.value.readRates : null;
  const pricing = rates === null || rates.table.size === 0 ? "unavailable" : rates.pricing.status;
  return summarizePlanUsage({
    planId,
    computedAt: DateTime.formatIso(yield* DateTime.now),
    pricing,
    nodes,
    turnsByThread: new Map(turns),
    price: rates === null ? null : pricerOf(rates),
  });
});
