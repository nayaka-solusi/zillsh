"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { formats, megabytes } from "@/components/add-database-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useHydrated } from "@/hooks/use-hydrated";
import type { components } from "@/lib/api/schema";
import { uploadForm } from "@/lib/api/upload";

type Database = components["schemas"]["InstanceDatabaseDto"];

/**
 * Replaces one of an instance's databases with an upload, as Odoo's database
 * manager restores a backup: the upload is restored beside it, then Odoo
 * restarts on it. The database it replaces is kept unless asked otherwise.
 * The form is mounted only while open, so each opening starts afresh.
 */
export function RestoreDatabaseDialog({
  teamId,
  instanceId,
  database,
  onOpenChange,
  onQueued,
}: {
  teamId: string;
  instanceId: string;
  database: Database | null;
  onOpenChange(open: boolean): void;
  onQueued(database: Database): void;
}) {
  return (
    <Dialog open={database !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" showCloseButton={false}>
        {database && (
          <RestoreForm
            teamId={teamId}
            instanceId={instanceId}
            database={database}
            onClose={() => onOpenChange(false)}
            onQueued={() => onQueued(database)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RestoreForm({
  teamId,
  instanceId,
  database,
  onClose,
  onQueued,
}: {
  teamId: string;
  instanceId: string;
  database: Database;
  onClose(): void;
  onQueued(): void;
}) {
  const id = useId();
  const hydrated = useHydrated();
  const [format, setFormat] = useState<(typeof formats)[number]["value"]>("odoo_zip");
  const [neutralize, setNeutralize] = useState(false);
  const [keep, setKeep] = useState(true);
  const [invalid, setInvalid] = useState<string>();
  const [uploading, setUploading] = useState(false);
  const [sent, setSent] = useState<{ bytes: number; total: number }>();
  const [error, setError] = useState<string>();
  const active = useRef<{ cancel: () => void }>(undefined);

  // Unmounting with an upload running cancels it, so no request outlives its dialog.
  useEffect(() => () => active.current?.cancel(), []);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const picked = new FormData(event.currentTarget);
    const dump = picked.get("dump");
    if (!(dump instanceof File) || dump.size === 0) return setInvalid("Choose the backup file.");
    // The browser streams the files from disk; they are never read into memory here.
    const body = new FormData();
    body.set("format", format);
    body.set("neutralize", String(neutralize));
    body.set("keep", String(keep));
    body.set("dump", dump);
    const filestore = picked.get("filestore");
    if (format === "pg_dump" && filestore instanceof File && filestore.size > 0) body.set("filestore", filestore);
    setInvalid(undefined);
    setError(undefined);
    setSent(undefined);
    setUploading(true);
    const url = `/api/teams/${encodeURIComponent(teamId)}/instances/${encodeURIComponent(instanceId)}/databases/${encodeURIComponent(database.id)}/restore`;
    const request = uploadForm<components["schemas"]["DatabaseRunDto"]>(url, body, { "x-zill-upload": "1" }, (bytes, total) =>
      setSent({ bytes, total }),
    );
    active.current = request;
    void request.outcome.then((outcome) => {
      active.current = undefined;
      setUploading(false);
      setSent(undefined);
      if (outcome.status === "done") {
        onQueued();
        onClose();
        return;
      }
      if (outcome.status === "failed") setError(outcome.message);
    });
  }

  const percent = sent && sent.total > 0 ? Math.round((sent.bytes / sent.total) * 100) : 0;

  return (
    <form method="post" encType="multipart/form-data" onSubmit={onSubmit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Restore {database.name}</DialogTitle>
        <DialogDescription>
          The backup replaces {database.name}
          {database.main ? ", the main database" : ""}. Odoo restarts once it is restored, for every database of the instance.
        </DialogDescription>
      </DialogHeader>
      <Field>
        <FieldLabel>Format</FieldLabel>
        <RadioGroup value={format} onValueChange={(value) => setFormat(value as typeof format)}>
          {formats.map(({ value, label }) => (
            <div key={value} className="flex items-center gap-2">
              <RadioGroupItem id={`${id}-${value}`} value={value} />
              <Label htmlFor={`${id}-${value}`}>{label}</Label>
            </div>
          ))}
        </RadioGroup>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-dump`}>{format === "odoo_zip" ? "Backup file" : "Dump file"}</FieldLabel>
        <Input id={`${id}-dump`} name="dump" type="file" required aria-invalid={invalid !== undefined} />
      </Field>
      {format === "pg_dump" && (
        <Field>
          <FieldLabel htmlFor={`${id}-filestore`}>Filestore, optional</FieldLabel>
          <Input id={`${id}-filestore`} name="filestore" type="file" accept=".tar.gz,.tgz,application/gzip" />
          <FieldDescription>A .tar.gz of the filestore folder. Without it, the restored database has no files.</FieldDescription>
        </Field>
      )}
      <div className="flex items-start gap-2">
        <Checkbox id={`${id}-keep`} checked={keep} onCheckedChange={(checked) => setKeep(checked === true)} aria-describedby={`${id}-keep-hint`} />
        <div className="grid gap-1">
          <Label htmlFor={`${id}-keep`}>Keep the database it replaces</Label>
          <FieldDescription id={`${id}-keep-hint`}>
            Renames the current one to {database.name}_removed_&lt;date&gt; and hands it to postgres. Turn this off to delete it.
          </FieldDescription>
        </div>
      </div>
      <div className="flex items-start gap-2">
        <Checkbox
          id={`${id}-neutralize`}
          checked={neutralize}
          onCheckedChange={(checked) => setNeutralize(checked === true)}
          aria-describedby={`${id}-neutralize-hint`}
        />
        <div className="grid gap-1">
          <Label htmlFor={`${id}-neutralize`}>Neutralize the database</Label>
          <FieldDescription id={`${id}-neutralize-hint`}>
            Turns off outgoing mail, scheduled actions and webhooks. Keep it off for a backup of this database you want to run as it is.
          </FieldDescription>
        </div>
      </div>
      {invalid && (
        <p role="alert" className="text-sm text-destructive">
          {invalid}
        </p>
      )}
      {uploading && (
        <div role="status" className="grid gap-2">
          <Progress value={percent} aria-label="Upload progress" />
          <p className="text-sm tabular-nums text-muted-foreground">
            {sent ? `${percent}% · ${megabytes(sent.bytes)} of ${megabytes(sent.total)} MB sent` : "Starting upload…"}
          </p>
        </div>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        {uploading ? (
          <Button type="button" variant="outline" onClick={() => active.current?.cancel()}>
            Cancel upload
          </Button>
        ) : (
          <DialogClose render={<Button type="button" variant="outline" />} onClick={onClose}>
            Cancel
          </DialogClose>
        )}
        <Button type="submit" variant="destructive" disabled={!hydrated || uploading}>
          {uploading ? "Uploading…" : "Upload and restore"}
        </Button>
      </DialogFooter>
    </form>
  );
}
