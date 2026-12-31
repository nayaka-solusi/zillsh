"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { LogPanel } from "@/components/log-panel";
import { Panel } from "@/components/kit/panel";
import { useLiveEvents } from "@/components/live/use-live-events";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useApiCall } from "@/hooks/use-api-call";
import { useHydrated } from "@/hooks/use-hydrated";
import { useRunLog } from "@/hooks/use-run-log";
import { api } from "@/lib/api/client";
import { formatMoment } from "@/lib/format";
import type { components } from "@/lib/api/schema";

type Sources = components["schemas"]["OdooSourcesDto"];
type Source = components["schemas"]["OdooSourceDto"];
type SourceRun = NonNullable<Source["lastRun"]>;

const ACTIVE: SourceRun["status"][] = ["queued", "running"];

/** How the latest update went, in one sentence. */
export function outcomeOf(run: SourceRun): string {
  if (run.status === "queued") return "Update queued…";
  if (run.status === "running") return "Updating: fetching the branch's latest commit…";
  if (run.status === "failed") return "The last update failed. Its log says why.";
  const when = run.finishedAt ? ` (${formatMoment(run.finishedAt)})` : "";
  const restarted = run.restarted.length
    ? `, restarted ${run.restarted.length} ${run.restarted.length === 1 ? "instance" : "instances"}`
    : "";
  if (!run.commit) return `Last update succeeded${when}.`;
  if (run.previousCommit === run.commit) return `Already at the branch's latest commit${when}.`;
  if (!run.previousCommit) return `Downloaded ${run.commit.slice(0, 8)}${restarted}${when}.`;
  return `Updated ${run.previousCommit.slice(0, 8)} → ${run.commit.slice(0, 8)}${restarted}${when}.`;
}

/**
 * The shared Odoo sources of a server, one per version. Owners and admins update
 * one to its branch's latest commit; the running instances keep their code until
 * they restart, unless the update restarts them too. Each shows how its latest
 * update went, read again every few seconds while one runs.
 */
export function OdooSources({
  teamId,
  serverId,
  initial,
  canManage,
}: {
  teamId: string;
  serverId: string;
  initial: Sources;
  canManage: boolean;
}) {
  const [sources, setSources] = useState(initial);

  const reload = useCallback(async () => {
    try {
      const { data } = await api.GET("/teams/{teamId}/servers/{serverId}/odoo-sources", {
        params: { path: { teamId, serverId } },
      });
      if (data) setSources(data);
    } catch {
      // a missed read keeps what is shown
    }
  }, [teamId, serverId]);

  useLiveEvents((event) => {
    if (event.type === "reset" || (event.type === "changed" && event.kind === "server")) void reload();
  });

  // Live events may lag or be down: poll while an update is queued or running.
  const active = sources.sources.some((s) => s.lastRun && ACTIVE.includes(s.lastRun.status));
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void reload(), 3000);
    return () => clearInterval(timer);
  }, [active, reload]);

  return (
    <Panel title="Odoo sources">
      {!sources.reachable && (
        <Alert variant="destructive" className="mb-3">
          <AlertDescription>
            Zillsh cannot reach this server right now, so the commits are unknown. The instance counts are still right.
          </AlertDescription>
        </Alert>
      )}
      {sources.sources.length === 0 ? (
        <p className="text-muted-foreground">
          No Odoo source yet. One appears when an instance on this server gets its source.
        </p>
      ) : (
        <ul className="divide-y">
          {sources.sources.map((source) => (
            <SourceRow
              key={source.version}
              teamId={teamId}
              serverId={serverId}
              source={source}
              canManage={canManage}
              onQueued={() => void reload()}
            />
          ))}
        </ul>
      )}
    </Panel>
  );
}

function SourceRow({
  teamId,
  serverId,
  source,
  canManage,
  onQueued,
}: {
  teamId: string;
  serverId: string;
  source: Source;
  canManage: boolean;
  onQueued(): void;
}) {
  const id = useId();
  const hydrated = useHydrated();
  const call = useApiCall();
  const [restart, setRestart] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const run = source.lastRun;
  const updating = run !== null && ACTIVE.includes(run.status);
  const log = useRunLog(teamId, serverId, run?.id ?? null, logOpen);

  function update() {
    call.run(
      () =>
        api.POST("/teams/{teamId}/servers/{serverId}/odoo-sources/{version}/update", {
          params: { path: { teamId, serverId, version: source.version } },
          body: { restart },
        }),
      onQueued,
    );
  }

  return (
    <li className="grid gap-2 py-3">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="font-mono text-mono font-medium">Odoo {source.version}</span>
        {source.commit ? (
          <span className="font-mono text-mono" title={source.commit}>
            {source.commit.slice(0, 8)}
          </span>
        ) : (
          <span className="text-muted-foreground">No commit yet</span>
        )}
        {source.committedAt && (
          <time dateTime={source.committedAt} className="text-muted-foreground">
            {source.committedAt.slice(0, 10)}
          </time>
        )}
        <span className="text-muted-foreground">
          {source.instances} {source.instances === 1 ? "instance" : "instances"}
        </span>
      </div>
      {source.message && <p className="truncate text-muted-foreground">{source.message}</p>}
      {run && (
        <p role="status" className={run.status === "failed" ? "text-destructive" : "text-muted-foreground"}>
          {outcomeOf(run)}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {canManage && (
          <>
            <Button type="button" disabled={!hydrated || call.pending || updating} onClick={update}>
              {updating ? "Updating…" : "Update source"}
            </Button>
            <div className="flex items-center gap-2">
              <Checkbox id={`${id}-restart`} checked={restart} onCheckedChange={(checked) => setRestart(checked === true)} />
              <Label htmlFor={`${id}-restart`}>Restart the instances that use it</Label>
            </div>
          </>
        )}
        {run && (
          <Button type="button" variant="link" onClick={() => setLogOpen((open) => !open)}>
            {logOpen ? "Hide the update's log" : "Show the update's log"}
          </Button>
        )}
      </div>
      {call.error && (
        <Alert variant="destructive">
          <AlertDescription>{call.error}</AlertDescription>
        </Alert>
      )}
      {logOpen && (log ? <LogPanel log={log.log} label="Update log" /> : <p className="text-muted-foreground">Loading the log…</p>)}
    </li>
  );
}
