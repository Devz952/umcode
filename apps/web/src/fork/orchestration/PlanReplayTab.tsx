/* oxlint-disable t3code/no-untranslated-copy -- fork copy stays English; GT catalogs are upstream-owned */
import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { PauseIcon, PlayIcon, RefreshCwIcon, SkipBackIcon, SkipForwardIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { cn } from "~/lib/utils";
import {
  planListAtomFamily,
  planListKey,
  planTimelineAtomFamily,
  planTimelineKey,
} from "./clientAtoms";
import { describeEvent, formatDuration, replayStateAt, timeByNode } from "./replay";
import type { PlanList, PlanTimeline } from "./wire";

const STEP_MS = 700;

const STATUS_VARIANT: Record<string, "secondary" | "success" | "error" | "warning" | "default"> = {
  pending: "secondary",
  running: "default",
  done: "success",
  failed: "error",
  blocked: "warning",
  ended: "secondary",
};

function Message({ children }: { readonly children: string }) {
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {children}
    </p>
  );
}

const formatTime = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
};

function Replay({ timeline }: { readonly timeline: PlanTimeline }) {
  const total = timeline.events.length;
  const [position, setPosition] = useState(total);
  const [playRequested, setPlayRequested] = useState(false);
  // Playback stops by itself at the last event.
  const playing = playRequested && position < total;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the playback timer: one step per tick while playing, cleared on pause or unmount
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(
      () => setPosition((current) => Math.min(total, current + 1)),
      STEP_MS,
    );
    return () => clearInterval(timer);
  }, [playing, total]);

  const nodes = replayStateAt(timeline, position);
  const times = timeByNode(timeline, Date.parse(timeline.archivedAt ?? timeline.computedAt));
  const titleOf = (nodeId: string) =>
    timeline.nodes.find((node) => node.nodeId === nodeId)?.title ??
    timeline.events.find((event) => event.nodeId === nodeId)?.label ??
    nodeId;
  const current = position === 0 ? null : (timeline.events[position - 1] ?? null);
  const longest = times[0]?.runningMs ?? 0;
  const reconstructed = timeline.events.some((event) => event.reconstructed);

  if (total === 0) return <Message>This plan has no recorded history yet.</Message>;

  const play = () => {
    if (playing) {
      setPlayRequested(false);
      return;
    }
    if (position >= total) setPosition(0);
    setPlayRequested(true);
  };
  const pause = () => setPlayRequested(false);

  return (
    <div className="flex flex-col gap-4">
      {reconstructed ? (
        <p className="text-xs text-muted-foreground">
          Part of this plan ran before history was recorded. Those steps show only when they were
          added, started and how their last run ended.
        </p>
      ) : null}
      {timeline.truncated ? (
        <p className="text-xs text-muted-foreground">
          This plan has a very long history; its oldest events are not shown.
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Previous event"
            className="rounded-md p-1 text-muted-foreground hover:bg-accent/50"
            onClick={() => setPosition((value) => Math.max(0, value - 1))}
          >
            <SkipBackIcon className="size-4" />
          </button>
          <button
            type="button"
            aria-label={playing ? "Pause" : "Play"}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent/50"
            onClick={play}
          >
            {playing ? <PauseIcon className="size-4" /> : <PlayIcon className="size-4" />}
          </button>
          <button
            type="button"
            aria-label="Next event"
            className="rounded-md p-1 text-muted-foreground hover:bg-accent/50"
            onClick={() => setPosition((value) => Math.min(total, value + 1))}
          >
            <SkipForwardIcon className="size-4" />
          </button>
          <input
            type="range"
            aria-label="Replay position"
            className="min-w-0 flex-1"
            min={0}
            max={total}
            value={position}
            onChange={(event) => {
              pause();
              setPosition(Number(event.target.value));
            }}
          />
          <span className="w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
            {position} / {total}
          </span>
        </div>
        <p className="text-sm" data-umcode-replay-current>
          {current === null ? (
            <span className="text-muted-foreground">Before the plan started</span>
          ) : (
            <>
              <span className="text-muted-foreground">{formatTime(current.at)} · </span>
              {describeEvent(current, titleOf)}
            </>
          )}
        </p>
      </div>

      <section aria-label="Steps at this point" className="flex flex-col gap-1.5">
        <h3 className="text-xs font-medium text-muted-foreground">Steps at this point</h3>
        {nodes.length === 0 ? (
          <Message>No steps yet.</Message>
        ) : (
          <ul className="flex flex-col gap-1">
            {nodes.map((node) => (
              <li
                key={node.nodeId}
                data-umcode-replay-node
                className={cn("flex items-center gap-2 text-sm", node.removed && "opacity-50")}
              >
                <span className={cn("min-w-0 flex-1 truncate", node.removed && "line-through")}>
                  {node.title}
                </span>
                <Badge size="sm" variant={STATUS_VARIANT[node.status] ?? "secondary"}>
                  {node.removed ? "removed" : node.status}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>

      {times.length === 0 ? null : (
        <section aria-label="Where time went" className="flex flex-col gap-1.5">
          <h3 className="text-xs font-medium text-muted-foreground">Where time went</h3>
          <ul className="flex flex-col gap-1">
            {times.map((entry) => (
              <li key={entry.nodeId} className="flex items-center gap-2 text-sm">
                <span className="w-1/3 min-w-0 truncate">{entry.title}</span>
                <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                  <span
                    className="block h-full rounded-full bg-primary/70"
                    style={{
                      width: `${longest === 0 ? 0 : Math.max(2, (entry.runningMs / longest) * 100)}%`,
                    }}
                  />
                </span>
                <span className="w-20 shrink-0 text-right text-xs tabular-nums">
                  {formatDuration(entry.runningMs)}
                  {entry.runs > 1 ? (
                    <span className="text-muted-foreground"> · {entry.runs} runs</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Events" className="flex flex-col gap-1.5">
        <h3 className="text-xs font-medium text-muted-foreground">Events</h3>
        <ol className="flex flex-col gap-0.5">
          {timeline.events.map((event, index) => (
            <li key={event.id}>
              <button
                type="button"
                className={cn(
                  "flex w-full items-baseline gap-2 rounded-md px-1.5 py-0.5 text-left text-xs",
                  index === position - 1
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-accent/50",
                  index >= position && "text-muted-foreground",
                )}
                onClick={() => {
                  pause();
                  setPosition(index + 1);
                }}
              >
                <span className="shrink-0 tabular-nums">{formatTime(event.at)}</span>
                <span className="min-w-0 flex-1 truncate">
                  {describeEvent(event, titleOf)}
                  {event.reconstructed ? (
                    <span className="text-muted-foreground"> (inferred)</span>
                  ) : null}
                </span>
              </button>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function TimelineFetch({
  threadId,
  planId,
  stamp,
}: {
  readonly threadId: string;
  readonly planId: string;
  readonly stamp: string;
}) {
  const result = useAtomValue(planTimelineAtomFamily(planTimelineKey(threadId, planId, stamp)));
  const fetched = Option.getOrUndefined(AsyncResult.value(result));
  if (fetched === undefined) return <Message>Loading history…</Message>;
  if (fetched._tag !== "Ok") {
    return (
      <Message>
        {fetched._tag === "Failed"
          ? fetched.message
          : fetched._tag === "NotFound"
            ? "This plan is gone."
            : "Plan history is not available on this server."}
      </Message>
    );
  }
  // Keyed by the plan and fetch so a new plan or refresh starts at the latest event.
  return <Replay key={`${planId}:${stamp}`} timeline={fetched.data} />;
}

function PlanPicker({
  plans,
  planId,
  onSelect,
}: {
  readonly plans: PlanList["plans"];
  readonly planId: string;
  readonly onSelect: (planId: string) => void;
}) {
  return (
    <select
      aria-label="Plan"
      className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-sm"
      value={planId}
      onChange={(event) => onSelect(event.target.value)}
    >
      {plans.map((plan) => (
        <option key={plan.planId} value={plan.planId}>
          {plan.title} ({plan.state === "active" ? "active" : "archived"},{" "}
          {formatTime(plan.createdAt)})
        </option>
      ))}
    </select>
  );
}

export function PlanReplayTab({ root }: { readonly root: ScopedThreadRef }) {
  const [refreshes, setRefreshes] = useState(0);
  const [chosen, setChosen] = useState<string | null>(null);
  const stamp = String(refreshes);
  const result = useAtomValue(planListAtomFamily(planListKey(root.threadId, stamp)));
  const fetched = Option.getOrUndefined(AsyncResult.value(result));
  if (fetched === undefined) return <Message>Loading plans…</Message>;
  if (fetched._tag !== "Ok") {
    return (
      <Message>
        {fetched._tag === "Failed"
          ? fetched.message
          : fetched._tag === "NotFound"
            ? "This thread is not part of an orchestration."
            : "Plan history is not available on this server."}
      </Message>
    );
  }
  const { plans } = fetched.data;
  if (plans.length === 0) return <Message>This orchestration has no plans yet.</Message>;
  const planId = plans.some((plan) => plan.planId === chosen) ? chosen! : plans[0]!.planId;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <PlanPicker plans={plans} planId={planId} onSelect={setChosen} />
        <button
          type="button"
          aria-label="Refresh"
          className="rounded-md p-1 text-muted-foreground hover:bg-accent/50"
          onClick={() => setRefreshes((count) => count + 1)}
        >
          <RefreshCwIcon className="size-4" />
        </button>
      </div>
      <TimelineFetch threadId={root.threadId} planId={planId} stamp={stamp} />
    </div>
  );
}
