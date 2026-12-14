/* oxlint-disable t3code/no-untranslated-copy -- fork copy stays English; GT catalogs are upstream-owned */
import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { planAtom, planUsageAtomFamily, planUsageKey } from "../clientAtoms";
import type { PlanUsage } from "../wire";
import { formatBurnTokens, UNKNOWN_USAGE_TOOLTIP } from "./burn";
import { costLabel, costNote, orderPlanNodes, planTotalLine } from "./planUsage";

type Amount = PlanUsage["byNode"][number];

function Figures({
  amount,
  pricing,
}: {
  readonly amount: Pick<Amount, "tokens" | "costUsd" | "unpricedTokens" | "unknown" | "threads">;
  readonly pricing: PlanUsage["pricing"];
}) {
  const note = costNote(amount, pricing);
  const cost = <span className="w-16 text-right">{costLabel(amount)}</span>;
  return (
    <span className="flex shrink-0 items-baseline gap-2 text-xs tabular-nums">
      <span className="text-muted-foreground">
        {amount.threads} {amount.threads === 1 ? "agent" : "agents"}
      </span>
      <span className="w-14 text-right">
        {formatBurnTokens(amount.tokens)}
        {amount.unknown ? (
          <SharedTooltipTrigger
            render={<span className="text-muted-foreground" tabIndex={0} />}
            label={UNKNOWN_USAGE_TOOLTIP(null)}
          >
            ?
          </SharedTooltipTrigger>
        ) : null}
      </span>
      {note === null ? (
        cost
      ) : (
        <SharedTooltipTrigger render={<span tabIndex={0} />} label={note}>
          {cost}
        </SharedTooltipTrigger>
      )}
    </span>
  );
}

function Rows({
  title,
  rows,
  pricing,
}: {
  readonly title: string;
  readonly rows: ReadonlyArray<{
    readonly key: string;
    readonly name: string;
    readonly detail: string | null;
    readonly amount: Parameters<typeof Figures>[0]["amount"];
  }>;
  readonly pricing: PlanUsage["pricing"];
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      <ul className="flex flex-col gap-1.5">
        {rows.map((row) => (
          <li key={row.key} data-umcode-plan-usage-row className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">
              {row.name}
              {row.detail === null ? null : (
                <span className="text-muted-foreground"> · {row.detail}</span>
              )}
            </span>
            <Figures amount={row.amount} pricing={pricing} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function UsageBody({ usage }: { readonly usage: PlanUsage }) {
  const note = costNote(usage.total, usage.pricing);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-0.5">
        <p className="text-sm font-medium" data-umcode-plan-usage-total>
          {planTotalLine(usage)}
        </p>
        {note === null ? null : <p className="text-xs text-muted-foreground">{note}</p>}
        <p className="text-xs text-muted-foreground">
          Counts the agents that worked each step and everything they started. The coordinator's own
          turns are not included.
        </p>
      </div>
      <Rows
        title="By step"
        pricing={usage.pricing}
        rows={orderPlanNodes(usage.byNode).map((node) => ({
          key: node.nodeId,
          name: node.title,
          detail: node.status,
          amount: node,
        }))}
      />
      <Rows
        title="By model"
        pricing={usage.pricing}
        rows={usage.byModel.map((share) => ({
          key: share.model ?? "-",
          name: share.model ?? "Unknown model",
          detail: null,
          amount: share,
        }))}
      />
    </div>
  );
}

function PlanUsageFetch({
  threadId,
  planId,
  stamp,
}: {
  readonly threadId: string;
  readonly planId: string;
  readonly stamp: string;
}) {
  const result = useAtomValue(planUsageAtomFamily(planUsageKey(threadId, planId, stamp)));
  const fetched = Option.getOrUndefined(AsyncResult.value(result));
  if (fetched === undefined) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (fetched._tag !== "Ok") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {fetched._tag === "Failed"
          ? fetched.message
          : fetched._tag === "NotFound"
            ? "This plan is gone."
            : "Plan usage is not available on this server."}
      </p>
    );
  }
  return <UsageBody usage={fetched.data} />;
}

export function PlanUsageView({ root }: { readonly root: ScopedThreadRef }) {
  const planState = useAtomValue(planAtom(threadKey(root)));
  const [refreshes, setRefreshes] = useState(0);
  if (planState === null) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const plan = planState._tag === "Ok" ? planState.data.plan : null;
  if (plan === null) {
    return <p className="text-sm text-muted-foreground">This orchestration has no active plan.</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm">{plan.title}</p>
        <button
          type="button"
          className="rounded-md px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent/50"
          onClick={() => setRefreshes((count) => count + 1)}
        >
          Refresh
        </button>
      </div>
      <PlanUsageFetch
        threadId={root.threadId}
        planId={plan.planId}
        stamp={`${plan.revision}:${refreshes}`}
      />
    </div>
  );
}
