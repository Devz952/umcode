import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import type { PlanEventRow } from "./planHistory.ts";
import type { PlanAttemptRow, PlanNodeRow, PlanRow } from "./planStore.ts";
import { buildPlanTimeline, planList, planTimeline } from "./planTimeline.ts";
import { layerMemory, OrchStore } from "./store.ts";

const SHA_A = "a".repeat(40);

describe("plan history triggers", () => {
  it.effect("record each change to a plan as it runs", () =>
    Effect.gen(function* () {
      const store = yield* OrchStore;
      yield* store.putMode("root", { enabled: true, source: "owner" }, null);
      yield* store.plans.init({
        planId: "plan_1",
        rootThreadId: "root",
        title: "Ship it",
        createdBy: "root",
        nodes: [
          { nodeId: "n1", title: "Build", kind: "lane", ownedFiles: ["src/a.ts"] },
          { nodeId: "n2", title: "Test", kind: "lane", ownedFiles: ["src/b.ts"] },
        ],
        edges: [{ nodeId: "n2", dependsOn: "n1" }],
      });
      yield* store.plans.claimNode("plan_1", "n1", {
        launchAttemptId: "la_1",
        dispatchCommandId: "cmd-1",
        clientRequestAlias: null,
        claimRootHead: SHA_A,
      });
      yield* store.plans.bindNodeExecution("plan_1", "n1", {
        launchAttemptId: "la_1",
        threadId: "thread-build",
        taskId: "task-build",
      });
      yield* store.plans.transitionNodeStatus("plan_1", "n1", { status: "failed" });

      const events = yield* store.planHistory.listEvents("plan_1");
      assert.deepStrictEqual(
        events.map((event) => [event.kind, event.nodeId, event.fromValue, event.toValue]),
        [
          ["plan_created", null, null, "active"],
          ["node_added", "n1", null, "pending"],
          ["node_added", "n2", null, "pending"],
          ["node_status", "n1", "pending", "running"],
          ["node_thread", "n1", null, "running"],
          ["node_status", "n1", "running", "failed"],
        ],
      );
      assert.strictEqual(
        events.find((event) => event.kind === "node_thread")?.threadId,
        "thread-build",
      );
      assert.strictEqual(events.at(-1)?.threadId, "thread-build");
      assert.strictEqual(events[1]?.label, "Build");

      const timeline = yield* planTimeline("root", "plan_1");
      assert.isNotNull(timeline);
      assert.isTrue(timeline!.events.every((event) => !event.reconstructed));
      assert.deepStrictEqual(
        timeline!.nodes.map((node) => [node.nodeId, node.status]),
        [
          ["n1", "failed"],
          ["n2", "pending"],
        ],
      );
      // Another root cannot read it.
      assert.isNull(yield* planTimeline("other-root", "plan_1"));

      const list = yield* planList("root");
      assert.deepStrictEqual(
        list.plans.map((plan) => [plan.planId, plan.title, plan.state]),
        [["plan_1", "Ship it", "active"]],
      );
    }).pipe(Effect.provide(layerMemory)),
  );
});

const plan = (over: Partial<PlanRow> = {}): PlanRow =>
  ({
    planId: "plan_old",
    rootThreadId: "root",
    title: "Old plan",
    state: "archived",
    archiveReason: "owner_archive",
    createdAt: "2026-12-01T10:00:00.000Z",
    archivedAt: "2026-12-01T12:00:00.000Z",
    ...over,
  }) as PlanRow;

const node = (over: Partial<PlanNodeRow>): PlanNodeRow =>
  ({
    planId: "plan_old",
    nodeId: "n1",
    title: "Build",
    kind: "lane",
    status: "done",
    threadId: "thread-2",
    sortKey: 0,
    createdAt: "2026-12-01T10:00:00.000Z",
    startedAt: "2026-12-01T10:30:00.000Z",
    finishedAt: "2026-12-01T11:00:00.000Z",
    ...over,
  }) as PlanNodeRow;

const attempt = (launchAttemptId: string, startedAt: string, endedAt: string | null) =>
  ({
    planId: "plan_old",
    nodeId: "n1",
    launchAttemptId,
    ownedFiles: [],
    startedAt,
    endedAt,
  }) as PlanAttemptRow;

describe("buildPlanTimeline", () => {
  it("reconstructs a plan that ran before history was recorded", () => {
    const timeline = buildPlanTimeline({
      computedAt: "2026-12-14T00:00:00.000Z",
      plan: plan(),
      nodes: [node({})],
      attempts: [
        attempt("la_1", "2026-12-01T10:10:00.000Z", "2026-12-01T10:20:00.000Z"),
        attempt("la_2", "2026-12-01T10:30:00.000Z", "2026-12-01T11:00:00.000Z"),
      ],
      events: [],
    });
    assert.deepStrictEqual(
      timeline.events.map((event) => [event.at.slice(11, 16), event.kind, event.to]),
      [
        ["10:00", "plan_created", "active"],
        ["10:00", "node_added", "pending"],
        ["10:10", "node_status", "running"],
        ["10:20", "node_status", "ended"],
        ["10:30", "node_status", "running"],
        ["11:00", "node_status", "done"],
        ["12:00", "plan_state", "archived"],
      ],
    );
    assert.isTrue(timeline.events.every((event) => event.reconstructed));
    assert.strictEqual(
      new Set(timeline.events.map((event) => event.id)).size,
      timeline.events.length,
    );
    // Only the last run's thread is still known.
    assert.deepStrictEqual(
      timeline.events.filter((event) => event.to === "running").map((event) => event.threadId),
      [null, "thread-2"],
    );
  });

  it("uses recorded events for a step instead of reconstructing it", () => {
    const recorded: PlanEventRow = {
      eventId: 1,
      planId: "plan_old",
      nodeId: "n1",
      kind: "node_status",
      fromValue: "pending",
      toValue: "running",
      threadId: "thread-2",
      label: "Build",
      at: "2026-12-01T10:30:00.000Z",
    };
    const timeline = buildPlanTimeline({
      computedAt: "2026-12-14T00:00:00.000Z",
      plan: plan({ state: "active", archivedAt: null }),
      nodes: [node({ status: "running", finishedAt: null })],
      attempts: [attempt("la_2", "2026-12-01T10:30:00.000Z", null)],
      events: [recorded],
    });
    const forNode = timeline.events.filter((event) => event.nodeId === "n1");
    assert.deepStrictEqual(
      forNode.map((event) => [event.kind, event.to, event.reconstructed]),
      [["node_status", "running", false]],
    );
    assert.isFalse(timeline.truncated);
  });
});
