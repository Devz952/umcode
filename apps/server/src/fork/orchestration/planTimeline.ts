import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { PLAN_EVENT_READ_LIMIT, type PlanEventRow } from "./planHistory.ts";
import type { PlanAttemptRow, PlanNodeRow, PlanRow } from "./planStore.ts";
import { OrchStore } from "./store.ts";
import type { PlanList, PlanTimeline, PlanTimelineEvent } from "./wire.ts";

type TimelineEvent = PlanTimelineEvent;

const recorded = (row: PlanEventRow): TimelineEvent => ({
  id: `e${row.eventId}`,
  at: row.at,
  kind: row.kind,
  nodeId: row.nodeId,
  from: row.fromValue,
  to: row.toValue,
  threadId: row.threadId,
  label: row.label,
  reconstructed: false,
});

type InferredFields = Pick<TimelineEvent, "at" | "kind"> &
  Partial<Omit<TimelineEvent, "id" | "reconstructed">>;

// Reconstructed ids are assigned once every reconstructed event is known.
const inferred = (fields: InferredFields): TimelineEvent => ({
  id: "",
  nodeId: null,
  from: null,
  to: null,
  threadId: null,
  label: null,
  ...fields,
  reconstructed: true,
});

/**
 * What a step's timestamps and launch attempts still show of a run that predates the history
 * log: when it was added, each launch, and how its last run ended. Earlier outcomes are lost.
 */
const reconstructNode = (
  node: PlanNodeRow,
  attempts: ReadonlyArray<PlanAttemptRow>,
): ReadonlyArray<TimelineEvent> => {
  const base = { nodeId: node.nodeId, label: node.title };
  const events: TimelineEvent[] = [
    inferred({ ...base, at: node.createdAt, kind: "node_added", to: "pending" }),
  ];
  const launches = attempts.toSorted((a, b) => a.startedAt.localeCompare(b.startedAt));
  for (const [index, attempt] of launches.entries()) {
    const last = index === launches.length - 1;
    events.push(
      inferred({
        ...base,
        at: attempt.startedAt,
        kind: "node_status",
        to: "running",
        threadId: last ? node.threadId : null,
      }),
    );
    // Only the last run's outcome survives; an earlier run just ended.
    if (!last && attempt.endedAt !== null) {
      events.push(inferred({ ...base, at: attempt.endedAt, kind: "node_status", to: "ended" }));
    }
  }
  if (launches.length === 0 && node.startedAt !== null) {
    events.push(
      inferred({
        ...base,
        at: node.startedAt,
        kind: "node_status",
        to: "running",
        threadId: node.threadId,
      }),
    );
  }
  if (node.finishedAt !== null && node.status !== "running" && node.status !== "pending") {
    events.push(inferred({ ...base, at: node.finishedAt, kind: "node_status", to: node.status }));
  }
  return events;
};

/** Recorded history, plus a reconstruction for whatever ran before the history log existed. */
export const buildPlanTimeline = (input: {
  readonly computedAt: string;
  readonly plan: PlanRow;
  readonly nodes: ReadonlyArray<PlanNodeRow>;
  readonly attempts: ReadonlyArray<PlanAttemptRow>;
  readonly events: ReadonlyArray<PlanEventRow>;
}): PlanTimeline => {
  const { plan } = input;
  const logged = input.events.map(recorded);
  const loggedNodes = new Set(
    input.events.flatMap((row) => (row.nodeId === null ? [] : [row.nodeId])),
  );
  const extra: TimelineEvent[] = [];
  if (!input.events.some((row) => row.kind === "plan_created")) {
    extra.push(
      inferred({ at: plan.createdAt, kind: "plan_created", to: "active", label: plan.title }),
    );
  }
  if (
    plan.archivedAt !== null &&
    !input.events.some((row) => row.kind === "plan_state" && row.toValue === "archived")
  ) {
    extra.push(
      inferred({
        at: plan.archivedAt,
        kind: "plan_state",
        from: "active",
        to: "archived",
        label: plan.archiveReason,
      }),
    );
  }
  const attemptsByNode = Map.groupBy(input.attempts, (attempt) => attempt.nodeId);
  for (const node of input.nodes) {
    if (loggedNodes.has(node.nodeId)) continue;
    extra.push(...reconstructNode(node, attemptsByNode.get(node.nodeId) ?? []));
  }
  // Stable: recorded events keep their commit order where timestamps tie.
  const reconstructed = extra.map((event, index) => ({ ...event, id: `r${index}` }));
  const events = [...logged, ...reconstructed].toSorted((a, b) => a.at.localeCompare(b.at));
  return {
    version: 1,
    planId: plan.planId,
    title: plan.title,
    state: plan.state,
    createdAt: plan.createdAt,
    archivedAt: plan.archivedAt,
    computedAt: input.computedAt,
    nodes: input.nodes
      .toSorted((a, b) => a.sortKey - b.sortKey)
      .map((node) => ({
        nodeId: node.nodeId,
        title: node.title,
        kind: node.kind,
        status: node.status,
      })),
    events,
    truncated: input.events.length >= PLAN_EVENT_READ_LIMIT,
  };
};

/** Null when the plan does not exist or belongs to another root. */
export const planTimeline = Effect.fn("OrchPlanTimeline.read")(function* (
  rootThreadId: string,
  planId: string,
) {
  const store = yield* OrchStore;
  const snapshot = yield* store.plans.getSnapshot(planId);
  if (snapshot === null || snapshot.plan.rootThreadId !== rootThreadId) return null;
  const [attempts, events] = yield* Effect.all(
    [store.plans.listAttempts(planId), store.planHistory.listEvents(planId)],
    { concurrency: 1 },
  );
  return buildPlanTimeline({
    computedAt: DateTime.formatIso(yield* DateTime.now),
    plan: snapshot.plan,
    nodes: snapshot.nodes,
    attempts,
    events,
  });
});

export const planList = Effect.fn("OrchPlanTimeline.list")(function* (rootThreadId: string) {
  const store = yield* OrchStore;
  const plans = yield* store.planHistory.listPlans(rootThreadId);
  return { version: 1, plans } satisfies PlanList;
});
