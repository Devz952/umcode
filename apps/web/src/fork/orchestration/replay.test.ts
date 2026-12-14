import { describe, expect, it } from "vite-plus/test";

import { describeEvent, formatDuration, replayStateAt, timeByNode } from "./replay";
import type { PlanTimeline, PlanTimelineEvent } from "./wire";

const event = (
  at: string,
  kind: string,
  over: Partial<PlanTimelineEvent> = {},
): PlanTimelineEvent => ({
  id: `${at}:${kind}:${over.nodeId ?? ""}`,
  at: `2026-12-14T${at}:00.000Z`,
  kind,
  nodeId: null,
  from: null,
  to: null,
  threadId: null,
  label: null,
  reconstructed: false,
  ...over,
});

const timeline: PlanTimeline = {
  version: 1,
  planId: "plan",
  title: "Ship it",
  state: "archived",
  createdAt: "2026-12-14T10:00:00.000Z",
  archivedAt: "2026-12-14T12:00:00.000Z",
  computedAt: "2026-12-14T12:30:00.000Z",
  nodes: [
    { nodeId: "build", title: "Build", kind: "lane", status: "done" },
    { nodeId: "test", title: "Test", kind: "lane", status: "done" },
  ],
  events: [
    event("10:00", "plan_created", { to: "active", label: "Ship it" }),
    event("10:00", "node_added", { nodeId: "build", to: "pending", label: "Build" }),
    event("10:00", "node_added", { nodeId: "test", to: "pending", label: "Test" }),
    event("10:00", "node_added", { nodeId: "docs", to: "pending", label: "Docs" }),
    event("10:05", "node_status", { nodeId: "build", from: "pending", to: "running" }),
    event("10:05", "node_thread", { nodeId: "build", threadId: "thread-build" }),
    event("10:20", "node_status", { nodeId: "build", from: "running", to: "failed" }),
    event("10:25", "node_status", { nodeId: "build", from: "failed", to: "running" }),
    event("10:45", "node_status", { nodeId: "build", from: "running", to: "done" }),
    event("10:50", "node_removed", { nodeId: "docs", from: "pending", label: "Docs" }),
    event("10:50", "node_status", { nodeId: "test", from: "pending", to: "running" }),
    event("11:00", "node_status", { nodeId: "test", from: "running", to: "done" }),
    event("12:00", "plan_state", { from: "active", to: "archived" }),
  ],
  truncated: false,
};

describe("replayStateAt", () => {
  it("shows each step as it stood at that point", () => {
    const afterFirstRun = replayStateAt(timeline, 7);
    expect(afterFirstRun.map((node) => [node.nodeId, node.status, node.threadId])).toEqual([
      ["build", "failed", "thread-build"],
      ["test", "pending", null],
      ["docs", "pending", null],
    ]);
  });

  it("marks removed steps and keeps their title", () => {
    const end = replayStateAt(timeline, timeline.events.length);
    const docs = end.find((node) => node.nodeId === "docs");
    expect(docs).toMatchObject({ title: "Docs", removed: true });
    expect(end.find((node) => node.nodeId === "build")?.status).toBe("done");
  });

  it("is empty before the first event", () => {
    expect(replayStateAt(timeline, 0)).toEqual([]);
  });
});

describe("describeEvent", () => {
  const titleOf = (nodeId: string) =>
    timeline.nodes.find((node) => node.nodeId === nodeId)?.title ?? nodeId;

  it("reads each event as a short line", () => {
    expect(timeline.events.map((item) => describeEvent(item, titleOf))).toEqual([
      "Plan created: Ship it",
      "Build added",
      "Test added",
      "docs added",
      "Build started",
      "Build assigned an agent",
      "Build failed",
      "Build started",
      "Build finished",
      "docs removed",
      "Test started",
      "Test finished",
      "Plan archived",
    ]);
  });
});

describe("timeByNode", () => {
  it("sums each step's runs, longest first", () => {
    expect(timeByNode(timeline, Date.parse("2026-12-14T12:00:00.000Z"))).toEqual([
      { nodeId: "build", title: "Build", runningMs: 35 * 60_000, runs: 2 },
      { nodeId: "test", title: "Test", runningMs: 10 * 60_000, runs: 1 },
    ]);
  });

  it("counts a run still open until the given time", () => {
    const open: PlanTimeline = {
      ...timeline,
      events: [event("10:00", "node_status", { nodeId: "build", to: "running" })],
    };
    expect(timeByNode(open, Date.parse("2026-12-14T10:30:00.000Z"))[0]?.runningMs).toBe(
      30 * 60_000,
    );
  });
});

describe("formatDuration", () => {
  it("uses seconds, minutes, then hours", () => {
    expect(formatDuration(45_000)).toBe("45s");
    expect(formatDuration(12 * 60_000)).toBe("12m");
    expect(formatDuration(125 * 60_000)).toBe("2h 05m");
  });
});
