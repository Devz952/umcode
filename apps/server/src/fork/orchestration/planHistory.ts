import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { OrchStoreError } from "./store.ts";

type StoreResult<A> = Effect.Effect<A, OrchStoreError>;

// Plan rows are updated in place, so a plan's past is otherwise lost. These triggers append each
// change to fork_orch_plan_events in the same transaction, whichever code path made it.
const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;
const LABEL_LIMIT = 200;

const appendEvent = (
  planId: string,
  nodeId: string,
  kind: string,
  fromValue: string,
  toValue: string,
  threadId: string,
  label: string,
) => `INSERT INTO fork_orch_plan_events (plan_id, node_id, kind, from_value, to_value, thread_id, label, at)
      VALUES (${planId}, ${nodeId}, '${kind}', ${fromValue}, ${toValue}, ${threadId}, substr(${label}, 1, ${LABEL_LIMIT}), ${NOW})`;

const trigger = (name: string, on: string, body: string) =>
  `CREATE TRIGGER ${name} ${on} BEGIN ${body}; END`;

export const PLAN_HISTORY_MIGRATION: ReadonlyArray<string> = [
  `CREATE TABLE fork_orch_plan_events (
    event_id   INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id    TEXT NOT NULL,
    node_id    TEXT,
    kind       TEXT NOT NULL,
    from_value TEXT,
    to_value   TEXT,
    thread_id  TEXT,
    label      TEXT,
    at         TEXT NOT NULL
  )`,
  `CREATE INDEX fork_orch_plan_events_plan ON fork_orch_plan_events (plan_id, event_id)`,
  trigger(
    "fork_orch_plan_events_plan_created",
    "AFTER INSERT ON fork_orch_plans",
    appendEvent("NEW.plan_id", "NULL", "plan_created", "NULL", "NEW.state", "NULL", "NEW.title"),
  ),
  trigger(
    "fork_orch_plan_events_plan_state",
    "AFTER UPDATE OF state ON fork_orch_plans WHEN NEW.state IS NOT OLD.state",
    appendEvent(
      "NEW.plan_id",
      "NULL",
      "plan_state",
      "OLD.state",
      "NEW.state",
      "NULL",
      "NEW.archive_reason",
    ),
  ),
  trigger(
    "fork_orch_plan_events_plan_review",
    "AFTER UPDATE OF review_state ON fork_orch_plans WHEN NEW.review_state IS NOT OLD.review_state",
    appendEvent(
      "NEW.plan_id",
      "NULL",
      "plan_review",
      "OLD.review_state",
      "NEW.review_state",
      "NEW.reviewer_thread_id",
      "NEW.review_note",
    ),
  ),
  trigger(
    "fork_orch_plan_events_node_added",
    "AFTER INSERT ON fork_orch_plan_nodes",
    appendEvent(
      "NEW.plan_id",
      "NEW.node_id",
      "node_added",
      "NULL",
      "NEW.status",
      "NEW.thread_id",
      "NEW.title",
    ),
  ),
  trigger(
    "fork_orch_plan_events_node_status",
    "AFTER UPDATE OF status ON fork_orch_plan_nodes WHEN NEW.status IS NOT OLD.status",
    appendEvent(
      "NEW.plan_id",
      "NEW.node_id",
      "node_status",
      "OLD.status",
      "NEW.status",
      "COALESCE(NEW.thread_id, OLD.thread_id)",
      "NEW.title",
    ),
  ),
  trigger(
    "fork_orch_plan_events_node_thread",
    `AFTER UPDATE OF thread_id ON fork_orch_plan_nodes
      WHEN NEW.thread_id IS NOT NULL AND NEW.thread_id IS NOT OLD.thread_id`,
    appendEvent(
      "NEW.plan_id",
      "NEW.node_id",
      "node_thread",
      "OLD.thread_id",
      "NEW.status",
      "NEW.thread_id",
      "NEW.title",
    ),
  ),
  trigger(
    "fork_orch_plan_events_node_removed",
    "AFTER DELETE ON fork_orch_plan_nodes",
    appendEvent(
      "OLD.plan_id",
      "OLD.node_id",
      "node_removed",
      "OLD.status",
      "NULL",
      "OLD.thread_id",
      "OLD.title",
    ),
  ),
  trigger(
    "fork_orch_plan_events_decision_added",
    "AFTER INSERT ON fork_orch_plan_decisions",
    appendEvent(
      "NEW.plan_id",
      "NEW.node_id",
      "decision_added",
      "NULL",
      "NEW.status",
      "NULL",
      "NEW.question",
    ),
  ),
  trigger(
    "fork_orch_plan_events_decision_status",
    "AFTER UPDATE OF status ON fork_orch_plan_decisions WHEN NEW.status IS NOT OLD.status",
    appendEvent(
      "NEW.plan_id",
      "NEW.node_id",
      "decision_status",
      "OLD.status",
      "NEW.status",
      "NULL",
      "COALESCE(NEW.answer, NEW.question)",
    ),
  ),
  trigger(
    "fork_orch_plan_events_finding_added",
    "AFTER INSERT ON fork_orch_plan_findings",
    appendEvent(
      "NEW.plan_id",
      "NEW.node_id",
      "finding_added",
      "NULL",
      "NEW.severity",
      "NULL",
      "NEW.summary",
    ),
  ),
  trigger(
    "fork_orch_plan_events_verified",
    "AFTER INSERT ON fork_orch_plan_stamps",
    appendEvent("NEW.plan_id", "NEW.node_id", "node_verified", "NULL", "NULL", "NULL", "NULL"),
  ),
];

const PLAN_EVENT_KINDS = [
  "plan_created",
  "plan_state",
  "plan_review",
  "node_added",
  "node_status",
  "node_thread",
  "node_removed",
  "decision_added",
  "decision_status",
  "finding_added",
  "node_verified",
] as const;
export type PlanEventKind = (typeof PLAN_EVENT_KINDS)[number];

export interface PlanEventRow {
  readonly eventId: number;
  readonly planId: string;
  readonly nodeId: string | null;
  readonly kind: PlanEventKind;
  readonly fromValue: string | null;
  readonly toValue: string | null;
  readonly threadId: string | null;
  readonly label: string | null;
  readonly at: string;
}

export interface PlanListRow {
  readonly planId: string;
  readonly title: string;
  readonly state: string;
  readonly createdAt: string;
  readonly archivedAt: string | null;
}

interface PlanEventDb {
  readonly event_id: number;
  readonly plan_id: string;
  readonly node_id: string | null;
  readonly kind: PlanEventKind;
  readonly from_value: string | null;
  readonly to_value: string | null;
  readonly thread_id: string | null;
  readonly label: string | null;
  readonly at: string;
}

interface PlanListDb {
  readonly plan_id: string;
  readonly title: string;
  readonly state: string;
  readonly created_at: string;
  readonly archived_at: string | null;
}

/** The most events one timeline read returns; a plan past it loses its oldest. */
export const PLAN_EVENT_READ_LIMIT = 5000;

export const makePlanHistoryQueries = ({
  sql,
  query,
}: {
  readonly sql: SqlClient.SqlClient;
  readonly query: <A>(message: string, effect: Effect.Effect<A, SqlError>) => StoreResult<A>;
}) => {
  const listEvents = (planId: string): StoreResult<ReadonlyArray<PlanEventRow>> =>
    query(
      "Could not read the plan history.",
      sql<PlanEventDb>`SELECT * FROM (
          SELECT * FROM fork_orch_plan_events WHERE plan_id = ${planId}
          ORDER BY event_id DESC LIMIT ${PLAN_EVENT_READ_LIMIT}
        ) ORDER BY event_id`.pipe(
        Effect.map((rows) =>
          rows.map((row) => ({
            eventId: row.event_id,
            planId: row.plan_id,
            nodeId: row.node_id,
            kind: row.kind,
            fromValue: row.from_value,
            toValue: row.to_value,
            threadId: row.thread_id,
            label: row.label,
            at: row.at,
          })),
        ),
      ),
    );

  const listPlans = (rootThreadId: string): StoreResult<ReadonlyArray<PlanListRow>> =>
    query(
      "Could not list the plans.",
      sql<PlanListDb>`SELECT plan_id, title, state, created_at, archived_at FROM fork_orch_plans
        WHERE root_thread_id = ${rootThreadId} ORDER BY created_at DESC, plan_id`.pipe(
        Effect.map((rows) =>
          rows.map((row) => ({
            planId: row.plan_id,
            title: row.title,
            state: row.state,
            createdAt: row.created_at,
            archivedAt: row.archived_at,
          })),
        ),
      ),
    );

  return { listEvents, listPlans };
};

export type PlanHistoryQueries = ReturnType<typeof makePlanHistoryQueries>;
