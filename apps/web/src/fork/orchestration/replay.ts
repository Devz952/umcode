/* oxlint-disable t3code/no-untranslated-copy -- fork copy stays English; GT catalogs are upstream-owned */
import type { PlanTimeline, PlanTimelineEvent } from "./wire";

export interface ReplayNode {
  readonly nodeId: string;
  readonly title: string;
  readonly status: string;
  readonly threadId: string | null;
  readonly removed: boolean;
}

/** Each step as it stood once the first `count` events had happened, in first-seen order. */
export function replayStateAt(timeline: PlanTimeline, count: number): ReadonlyArray<ReplayNode> {
  const nodes = new Map<string, ReplayNode>();
  const titleOf = (event: PlanTimelineEvent) =>
    timeline.nodes.find((node) => node.nodeId === event.nodeId)?.title ??
    event.label ??
    event.nodeId ??
    "";
  for (const event of timeline.events.slice(0, Math.max(0, count))) {
    if (event.nodeId === null) continue;
    const before = nodes.get(event.nodeId);
    const base: ReplayNode = before ?? {
      nodeId: event.nodeId,
      title: titleOf(event),
      status: "pending",
      threadId: null,
      removed: false,
    };
    switch (event.kind) {
      case "node_added":
        nodes.set(event.nodeId, { ...base, status: event.to ?? base.status, removed: false });
        break;
      case "node_status":
        nodes.set(event.nodeId, {
          ...base,
          status: event.to ?? base.status,
          threadId: event.threadId ?? base.threadId,
        });
        break;
      case "node_thread":
        nodes.set(event.nodeId, { ...base, threadId: event.threadId ?? base.threadId });
        break;
      case "node_removed":
        nodes.set(event.nodeId, { ...base, removed: true });
        break;
      default:
        if (before === undefined) nodes.set(event.nodeId, base);
    }
  }
  return [...nodes.values()];
}

const STATUS_WORD: Record<string, string> = {
  pending: "waiting",
  running: "started",
  done: "finished",
  failed: "failed",
  blocked: "blocked",
  ended: "stopped",
};

/** One line for the event list, e.g. `Build started`. */
export function describeEvent(
  event: PlanTimelineEvent,
  titleOf: (nodeId: string) => string,
): string {
  const step = event.nodeId === null ? "" : titleOf(event.nodeId);
  switch (event.kind) {
    case "plan_created":
      return `Plan created${event.label === null ? "" : `: ${event.label}`}`;
    case "plan_state":
      return event.to === "archived" ? "Plan archived" : `Plan is ${event.to ?? "updated"}`;
    case "plan_review":
      return `Plan review: ${(event.to ?? "updated").replaceAll("_", " ")}`;
    case "node_added":
      return `${step} added`;
    case "node_status":
      return `${step} ${STATUS_WORD[event.to ?? ""] ?? event.to ?? "changed"}`;
    case "node_thread":
      return `${step} assigned an agent`;
    case "node_removed":
      return `${step} removed`;
    case "decision_added":
      return `Decision asked on ${step}`;
    case "decision_status":
      return event.to === "resolved"
        ? `Decision answered on ${step}`
        : `Decision reopened on ${step}`;
    case "finding_added":
      return `${event.to ?? "Finding"} finding on ${step}`;
    case "node_verified":
      return `${step} verified`;
    default:
      return step === "" ? event.kind : `${step}: ${event.kind}`;
  }
}

export interface NodeTime {
  readonly nodeId: string;
  readonly title: string;
  readonly runningMs: number;
  readonly runs: number;
}

/**
 * How long each step spent running, summed over its runs. A run still open at the end counts
 * until `untilMs`, the plan's archive time or now.
 */
export function timeByNode(timeline: PlanTimeline, untilMs: number): ReadonlyArray<NodeTime> {
  const open = new Map<string, number>();
  const totals = new Map<string, { runningMs: number; runs: number; title: string }>();
  const titleOf = (nodeId: string, label: string | null) =>
    timeline.nodes.find((node) => node.nodeId === nodeId)?.title ?? label ?? nodeId;
  const close = (nodeId: string, atMs: number, label: string | null) => {
    const startedMs = open.get(nodeId);
    if (startedMs === undefined) return;
    open.delete(nodeId);
    const entry = totals.get(nodeId) ?? { runningMs: 0, runs: 0, title: titleOf(nodeId, label) };
    entry.runningMs += Math.max(0, atMs - startedMs);
    entry.runs += 1;
    totals.set(nodeId, entry);
  };
  for (const event of timeline.events) {
    if (event.nodeId === null) continue;
    const atMs = Date.parse(event.at);
    if (Number.isNaN(atMs)) continue;
    if (event.kind === "node_status" && event.to === "running") {
      if (!open.has(event.nodeId)) open.set(event.nodeId, atMs);
    } else if (event.kind === "node_status" || event.kind === "node_removed") {
      close(event.nodeId, atMs, event.label);
    }
  }
  for (const nodeId of open.keys()) close(nodeId, untilMs, null);
  return [...totals.entries()]
    .map(([nodeId, entry]) => ({ nodeId, ...entry }))
    .toSorted((a, b) => b.runningMs - a.runningMs);
}

/** `45s`, `12m`, `2h 05m`. */
export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}
