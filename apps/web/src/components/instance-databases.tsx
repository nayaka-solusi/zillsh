"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useId, useState, type FormEvent } from "react";
import { AddDatabaseDialog } from "@/components/add-database-dialog";
import { LogPanel } from "@/components/log-panel";
import type { MenuItem } from "@/components/kit/actions-menu";
import { ConfirmDialog } from "@/components/kit/confirm-dialog";
import { DataList, type Column } from "@/components/kit/data-list";
import { FailureBanner } from "@/components/kit/failure-banner";
import { ListHeading } from "@/components/kit/list-heading";
import { StatusPill, statusWords } from "@/components/kit/status-pill";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RestoreDatabaseDialog } from "@/components/restore-database-dialog";
import { useApiCall } from "@/hooks/use-api-call";
import { useHydrated } from "@/hooks/use-hydrated";
import { useRunLog } from "@/hooks/use-run-log";
import { api } from "@/lib/api/client";
import { orThrow } from "@/lib/api/error-message";
import type { components } from "@/lib/api/schema";
import { formatDay } from "@/lib/format";

type Database = components["schemas"]["InstanceDatabaseDto"];
type Run = components["schemas"]["DatabasesDto"]["run"];

const firstLine = (text: string | null | undefined) =>
  text
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");

export const runActive = (run: Run) => run?.status === "queued" || run?.status === "running";

/** Starts the browser's download of a file the API streams as an attachment; the page stays. */
function download(href: string) {
  const link = document.createElement("a");
  link.href = href;
  link.download = "";
  document.body.append(link);
  link.click();
  link.remove();
}

/**
 * An instance's Databases tab, in place of Odoo's database manager: the
 * databases it serves, main first. Each ready database can be downloaded as a
 * backup, duplicated or restored from an upload; a non-main one can become the
 * main one or be removed. Owners and admins do all that, add databases and
 * change the prefix their names start with; developers read.
 */
export function InstanceDatabases({
  teamId,
  instance,
  prefix,
  databases,
  run,
  failedStep,
  canChange,
}: {
  teamId: string;
  instance: {
    id: string;
    name: string;
    serverId: string;
    serverName: string;
    odooVersion: string;
    removing: boolean;
  };
  prefix: string;
  databases: Database[];
  run: Run;
  failedStep: string | null;
  canChange: boolean;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const change = useApiCall();
  const [adding, setAdding] = useState(false);
  const [duplicating, setDuplicating] = useState<Database>();
  const [restoring, setRestoring] = useState<Database | null>(null);
  const [removing, setRemoving] = useState<Database | null>(null);
  const [keep, setKeep] = useState(true);
  const [logOpen, setLogOpen] = useState(false);
  const [notice, setNotice] = useState<string>();

  const active = runActive(run);
  // Changes wait for the run, and for nothing while the instance is being removed.
  const locked = !hydrated || active || change.pending || instance.removing;

  const log = useRunLog(teamId, instance.serverId, run?.id ?? null, active || logOpen);
  const runEnded = active && log?.done === true && log.id === run?.id;
  const onRunEnded = useEffectEvent(() => router.refresh());
  useEffect(() => {
    if (!runEnded) return;
    const timer = setTimeout(onRunEnded, 500);
    return () => clearTimeout(timer);
  }, [runEnded]);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(timer);
  }, [active, router]);

  const shown = [...databases].sort((a, b) => Number(b.main) - Number(a.main));

  function makeMain(database: Database) {
    setNotice(undefined);
    change.run(
      () =>
        api.POST("/teams/{teamId}/instances/{instanceId}/databases/{databaseId}/main", {
          params: { path: { teamId, instanceId: instance.id, databaseId: database.id } },
        }),
      () => {
        setNotice(`${database.name} is becoming the main database.`);
        router.refresh();
      },
    );
  }

  const columns: Column<Database>[] = [
    {
      header: "Name",
      cell: (database) => (
        <span className="flex items-center gap-2">
          <span className="font-mono">{database.name}</span>
          {database.main && <Badge variant="secondary">Main</Badge>}
        </span>
      ),
    },
    { header: "Status", cell: (database) => <StatusPill status={statusWords.database[database.status]} /> },
    { header: "Created", cell: (database) => <span className="text-muted-foreground">{formatDay(database.createdAt)}</span> },
  ];

  function menu(database: Database): MenuItem[] {
    if (!canChange || database.status !== "ready") return [];
    const backup = `/api/teams/${encodeURIComponent(teamId)}/instances/${encodeURIComponent(instance.id)}/databases/${encodeURIComponent(database.id)}/backup`;
    const items: MenuItem[] = [
      { label: "Download backup (.zip)", disabled: !hydrated, onClick: () => download(`${backup}?format=zip`) },
      { label: "Download PostgreSQL dump", disabled: !hydrated, onClick: () => download(`${backup}?format=dump`) },
      {
        label: "Duplicate…",
        disabled: locked,
        onClick: () => {
          setDuplicating(database);
          setAdding(true);
        },
      },
      { label: "Restore…", disabled: locked, onClick: () => setRestoring(database) },
    ];
    if (database.main) return items;
    return [
      ...items,
      { label: "Make main", disabled: locked, onClick: () => makeMain(database) },
      {
        label: "Remove",
        destructive: true,
        disabled: locked,
        onClick: () => {
          setKeep(true);
          setRemoving(database);
        },
      },
    ];
  }

  return (
    <>
      {run?.status === "failed" && !instance.removing && (
        <FailureBanner
          title="The last database run failed"
          step={failedStep}
          error={firstLine(run.error) ?? "The run failed: see its log."}
        />
      )}
      <div className="flex flex-col gap-4">
        <ListHeading
          title="Databases"
          count={databases.length}
          description={
            prefix
              ? `Databases are named ${prefix}_<name>. The main database is the one the instance's address serves.`
              : "The main database is the one the instance's address serves."
          }
          action={
            canChange && (
              <Button
              variant="outline"
              disabled={locked}
              onClick={() => {
                setDuplicating(undefined);
                setAdding(true);
              }}
            >
                Add database
              </Button>
            )
          }
        />
        {active && run && (
          <div role="status" data-databases-run className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <StatusPill status={statusWords.run[run.status]} />
            <span className="text-muted-foreground">Working on the databases on {instance.serverName}.</span>
            <Button type="button" variant="link" className="h-auto p-0" onClick={() => setLogOpen((open) => !open)}>
              {logOpen ? "Hide the log" : "Show the log"}
            </Button>
          </div>
        )}
        {run?.status === "failed" && !active && (
          <div className="flex">
            <Button type="button" variant="link" className="h-auto p-0" onClick={() => setLogOpen((open) => !open)}>
              {logOpen ? "Hide the log" : "Show the run's log"}
            </Button>
          </div>
        )}
        {logOpen && run && (run.status !== "success" || active) && (
          <LogPanel log={log?.log ?? ""} label="Log of the database run" empty={log ? "Waiting for output…" : "Loading the log…"} />
        )}
        {notice && (
          <p role="status" className="text-muted-foreground">
            {notice}
          </p>
        )}
        {change.error && (
          <Alert variant="destructive">
            <AlertDescription>{change.error}</AlertDescription>
          </Alert>
        )}
        <DataList
          kind="secondary"
          columns={columns}
          rows={shown}
          rowKey={(database) => database.id}
          rowLabel={(database) => database.name}
          rowMenu={menu}
          empty="No database yet."
        />
      </div>

      {canChange && <PrefixForm teamId={teamId} instanceId={instance.id} prefix={prefix} disabled={locked} />}

      {canChange && (
        <>
          <AddDatabaseDialog
            teamId={teamId}
            instance={{ id: instance.id, serverId: instance.serverId, odooVersion: instance.odooVersion }}
            prefix={prefix}
            duplicate={duplicating}
            open={adding}
            onOpenChange={setAdding}
          />
          <RestoreDatabaseDialog
            teamId={teamId}
            instanceId={instance.id}
            database={restoring}
            onOpenChange={(open) => !open && setRestoring(null)}
            onQueued={(database) => {
              setNotice(`${database.name} is being restored. Odoo restarts once it is.`);
              router.refresh();
            }}
          />
          <ConfirmDialog
            title={`Remove ${removing?.name ?? ""}?`}
            description={`${removing?.name ?? "The database"} stops being served by ${instance.name}. Its files and data are handled as chosen below.`}
            confirmLabel="Remove database"
            destructive
            open={removing !== null}
            onOpenChange={(open) => !open && setRemoving(null)}
            onConfirm={async () => {
              if (!removing) return;
              await orThrow(
                api.DELETE("/teams/{teamId}/instances/{instanceId}/databases/{databaseId}", {
                  params: {
                    path: { teamId, instanceId: instance.id, databaseId: removing.id },
                    query: { keep: keep ? "true" : "false" },
                  },
                }),
              );
              setNotice(`${removing.name} is being removed.`);
              router.refresh();
            }}
          >
            <div className="flex items-start gap-2">
              <Checkbox id="remove-database-keep" checked={keep} onCheckedChange={(checked) => setKeep(checked === true)} />
              <div className="grid gap-1">
                <Label htmlFor="remove-database-keep">Keep the database</Label>
                <FieldDescription>
                  Renames it to {removing?.name ?? "the database"}_removed_&lt;date&gt; and hands it to postgres, so it can be
                  restored. Turn this off to delete it.
                </FieldDescription>
              </div>
            </div>
          </ConfirmDialog>
        </>
      )}
    </>
  );
}

/** The prefix every database name starts with. Changing it renames nothing. */
function PrefixForm({
  teamId,
  instanceId,
  prefix,
  disabled,
}: {
  teamId: string;
  instanceId: string;
  prefix: string;
  disabled: boolean;
}) {
  const id = useId();
  const hydrated = useHydrated();
  const router = useRouter();
  const [value, setValue] = useState(prefix);
  const [saved, setSaved] = useState(false);
  const { pending, error, run } = useApiCall();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = value.trim();
    setSaved(false);
    run(
      () =>
        api.PATCH("/teams/{teamId}/instances/{instanceId}", {
          params: { path: { teamId, instanceId } },
          body: { databasePrefix: trimmed === "" ? null : trimmed },
        }),
      () => {
        setSaved(true);
        router.refresh();
      },
    );
  }

  return (
    <form method="post" onSubmit={onSubmit} className="mt-6 grid max-w-xl gap-3">
      <Field>
        <FieldLabel htmlFor={`${id}-prefix`}>Database prefix</FieldLabel>
        <Input
          id={`${id}-prefix`}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="zill_<instance id>"
          autoComplete="off"
          aria-describedby={`${id}-prefix-hint`}
        />
        <FieldDescription id={`${id}-prefix-hint`}>
          New databases are named prefix_name. Existing databases keep their names. Leave empty to use the default.
        </FieldDescription>
      </Field>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {saved && (
        <p role="status" className="text-sm text-muted-foreground">
          Prefix saved.
        </p>
      )}
      <div>
        <Button type="submit" variant="outline" disabled={!hydrated || disabled || pending || value.trim() === prefix}>
          {pending ? "Saving…" : "Save prefix"}
        </Button>
      </div>
    </form>
  );
}

