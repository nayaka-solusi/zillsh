"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Progress } from "@/components/ui/progress";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useApiCall } from "@/hooks/use-api-call";
import { useHydrated } from "@/hooks/use-hydrated";
import { api } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { uploadForm } from "@/lib/api/upload";
import { countries, odooLanguages } from "@/lib/odoo-locales";

type Added = components["schemas"]["AddedDatabaseDto"];
type Database = components["schemas"]["InstanceDatabaseDto"];
type Target = { id: string; serverId: string; odooVersion: string };
type Source = { id: string; name: string; hostname: string };

const suffix = /^[A-Za-z0-9_]{1,30}$/;

/** The suffix the API accepts, and the full name within its 40 characters. */
export function nameProblem(prefix: string, name: string): string | undefined {
  if (!suffix.test(name)) return "Use 1 to 30 letters, digits or _.";
  if (prefix.length + 1 + name.length > 40) return "The full name is at most 40 characters.";
  return undefined;
}

/**
 * Adds a database to an instance: created empty, copied from a ready database
 * of this instance or another on the same server at the same Odoo version, or
 * uploaded as a dump. With `duplicate`, it opens on Copy with that database of
 * this instance chosen. The form is mounted only while open, so each opening
 * starts afresh.
 */
export function AddDatabaseDialog({
  teamId,
  instance,
  prefix,
  duplicate,
  open,
  onOpenChange,
}: {
  teamId: string;
  instance: Target;
  prefix: string;
  duplicate?: Database;
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" showCloseButton={false}>
        {open && (
          <AddForm
            teamId={teamId}
            instance={instance}
            prefix={prefix}
            duplicate={duplicate}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function AddForm({
  teamId,
  instance,
  prefix,
  duplicate,
  onClose,
}: {
  teamId: string;
  instance: Target;
  prefix: string;
  duplicate?: Database;
  onClose(): void;
}) {
  const router = useRouter();
  const [added, setAdded] = useState<Added>();

  if (added) {
    return <Added added={added} onClose={onClose} />;
  }

  return (
    <Tabs defaultValue={duplicate ? "copy" : "empty"} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Add a database</DialogTitle>
        <DialogDescription>
          The name is added after the prefix {prefix}_. The database is added to this instance; the main one stays as it is.
        </DialogDescription>
      </DialogHeader>
      <TabsList variant="line" aria-label="How to add the database">
        <TabsTrigger value="empty">Empty</TabsTrigger>
        <TabsTrigger value="copy">Copy</TabsTrigger>
        <TabsTrigger value="upload">Upload</TabsTrigger>
      </TabsList>
      <TabsContent value="empty">
        <EmptyForm
          teamId={teamId}
          instance={instance}
          prefix={prefix}
          onDone={(data) => {
            router.refresh();
            setAdded(data);
          }}
          onClose={onClose}
        />
      </TabsContent>
      <TabsContent value="copy">
        <CopyForm
          teamId={teamId}
          instance={instance}
          prefix={prefix}
          duplicate={duplicate}
          onDone={(data) => {
            router.refresh();
            setAdded(data);
          }}
          onClose={onClose}
        />
      </TabsContent>
      <TabsContent value="upload">
        <UploadForm
          teamId={teamId}
          instance={instance}
          prefix={prefix}
          onDone={(data) => {
            router.refresh();
            setAdded(data);
          }}
          onClose={onClose}
        />
      </TabsContent>
    </Tabs>
  );
}

function Added({ added, onClose }: { added: Added; onClose(): void }) {
  const [copied, setCopied] = useState(false);
  const password = added.adminPassword;
  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{added.database.name} is being added</DialogTitle>
        <DialogDescription>Its run shows the progress on the instance&apos;s page.</DialogDescription>
      </DialogHeader>
      {password !== null && (
        <Alert>
          <AlertTitle>Admin password, shown once</AlertTitle>
          <AlertDescription>
            <code className="block break-all font-mono text-foreground">{password}</code>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => {
                void navigator.clipboard.writeText(password).then(() => setCopied(true));
              }}
            >
              {copied ? "Copied" : "Copy password"}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        <Button type="button" onClick={onClose}>
          Done
        </Button>
      </DialogFooter>
    </div>
  );
}

type FormProps = {
  teamId: string;
  instance: Target;
  prefix: string;
  onDone(data: Added): void;
  onClose(): void;
};

function NameField({
  id,
  prefix,
  value,
  onChange,
}: {
  id: string;
  prefix: string;
  value: string;
  onChange(value: string): void;
}) {
  const problem = value === "" ? undefined : nameProblem(prefix, value);
  return (
    <Field>
      <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
      <Input
        id={`${id}-name`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        required
        aria-invalid={problem !== undefined}
        aria-describedby={`${id}-name-hint`}
        autoComplete="off"
      />
      <FieldDescription id={`${id}-name-hint`}>
        {problem ?? (value === "" ? `Becomes ${prefix}_<name>. 1 to 30 letters, digits or _.` : `Becomes ${prefix}_${value}.`)}
      </FieldDescription>
    </Field>
  );
}

function EmptyForm({ teamId, instance, prefix, onDone, onClose }: FormProps) {
  const id = useId();
  const hydrated = useHydrated();
  const [name, setName] = useState("");
  const [language, setLanguage] = useState("en_US");
  const [country, setCountry] = useState("");
  const [demo, setDemo] = useState(false);
  const { pending, error, run } = useApiCall();
  const problem = name === "" ? "Enter a name." : nameProblem(prefix, name);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (problem) return;
    run(
      () =>
        api.POST("/teams/{teamId}/instances/{instanceId}/databases", {
          params: { path: { teamId, instanceId: instance.id } },
          body: { mode: "create", name, language, country, demo, neutralize: false },
        }),
      onDone,
    );
  }

  return (
    <form method="post" onSubmit={onSubmit} className="grid gap-4">
      <NameField id={id} prefix={prefix} value={name} onChange={setName} />
      <Field>
        <FieldLabel htmlFor={`${id}-language`}>Language</FieldLabel>
        <NativeSelect id={`${id}-language`} value={language} onChange={(event) => setLanguage(event.target.value)}>
          {odooLanguages.map(([code, label]) => (
            <NativeSelectOption key={code} value={code}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-country`}>Country</FieldLabel>
        <NativeSelect id={`${id}-country`} value={country} onChange={(event) => setCountry(event.target.value)}>
          <NativeSelectOption value="">None</NativeSelectOption>
          {countries.map(([code, label]) => (
            <NativeSelectOption key={code} value={code}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <div className="flex items-center gap-2">
        <Checkbox id={`${id}-demo`} checked={demo} onCheckedChange={(checked) => setDemo(checked === true)} />
        <Label htmlFor={`${id}-demo`}>Install the demo data</Label>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />} disabled={pending} onClick={onClose}>
          Cancel
        </DialogClose>
        <Button type="submit" disabled={!hydrated || pending || problem !== undefined}>
          {pending ? "Adding…" : "Add database"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** A name for a duplicate of `database`: its own after the prefix, then _copy, when that fits. */
export function duplicateName(prefix: string, database: string): string {
  const own = database.startsWith(`${prefix}_`) ? database.slice(prefix.length + 1) : database;
  const name = `${own}_copy`;
  return nameProblem(prefix, name) ? "" : name;
}

function CopyForm({ teamId, instance, prefix, duplicate, onDone, onClose }: FormProps & { duplicate?: Database }) {
  const id = useId();
  const hydrated = useHydrated();
  const [name, setName] = useState(() => (duplicate ? duplicateName(prefix, duplicate.name) : ""));
  const [sources, setSources] = useState<Source[] | "error">();
  const [from, setFrom] = useState("");
  const [databases, setDatabases] = useState<Database[] | "error">();
  const [database, setDatabase] = useState("");
  const [neutralize, setNeutralize] = useState(true);
  const { pending, error, run } = useApiCall();
  const problem = name === "" ? "Enter a name." : nameProblem(prefix, name);

  useEffect(() => {
    let stopped = false;
    api
      .GET("/teams/{teamId}/instances", { params: { path: { teamId }, query: { limit: 100 } } })
      .then(({ data }) => {
        if (stopped) return;
        if (!data) return setSources("error");
        // This instance first: a copy of one of its own databases is a duplicate.
        const same = data
          .filter((other) => other.serverId === instance.serverId && other.odooVersion === instance.odooVersion)
          .sort((a, b) => Number(b.id === instance.id) - Number(a.id === instance.id))
          .map(({ id, name, hostname }) => ({ id, name, hostname }));
        setSources(same);
        setFrom(same[0]?.id ?? "");
      })
      .catch(() => !stopped && setSources("error"));
    return () => {
      stopped = true;
    };
  }, [teamId, instance.id, instance.serverId, instance.odooVersion]);

  useEffect(() => {
    if (!from) return;
    let stopped = false;
    api
      .GET("/teams/{teamId}/instances/{instanceId}/databases", {
        params: { path: { teamId, instanceId: from } },
      })
      .then(({ data }) => {
        if (stopped) return;
        if (!data) return setDatabases("error");
        const ready = data.databases.filter((item) => item.status === "ready");
        setDatabases(ready);
        const chosen = from === instance.id && duplicate && ready.find((item) => item.id === duplicate.id);
        setDatabase(chosen ? chosen.id : (ready[0]?.id ?? ""));
      })
      .catch(() => !stopped && setDatabases("error"));
    return () => {
      stopped = true;
    };
  }, [teamId, from, instance.id, duplicate]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (problem || !from || !database) return;
    run(
      () =>
        api.POST("/teams/{teamId}/instances/{instanceId}/databases", {
          params: { path: { teamId, instanceId: instance.id } },
          body: {
            mode: "copy",
            name,
            language: "en_US",
            country: "",
            demo: false,
            copyFrom: { instanceId: from, databaseId: database },
            neutralize,
          },
        }),
      onDone,
    );
  }

  if (sources === undefined) {
    return <p role="status" className="text-sm text-muted-foreground">Finding the instances to copy from…</p>;
  }
  if (sources === "error") {
    return (
      <p role="alert" className="text-sm text-destructive">
        The instances could not be listed. Close this and try again.
      </p>
    );
  }

  return (
    <form method="post" onSubmit={onSubmit} className="grid gap-4">
      <NameField id={id} prefix={prefix} value={name} onChange={setName} />
      <Field>
        <FieldLabel htmlFor={`${id}-from`}>Instance</FieldLabel>
        <NativeSelect
          id={`${id}-from`}
          value={from}
          onChange={(event) => {
            setDatabases(undefined);
            setFrom(event.target.value);
          }}
        >
          {sources.map((other) => (
            <NativeSelectOption key={other.id} value={other.id}>
              {other.name} ({other.id === instance.id ? "this instance" : other.hostname})
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldDescription>This instance, or another on the same server at the same Odoo version.</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-database`}>Database</FieldLabel>
        {databases === undefined ? (
          <p role="status" className="text-sm text-muted-foreground">Loading its databases…</p>
        ) : databases === "error" ? (
          <p role="alert" className="text-sm text-destructive">The databases could not be listed.</p>
        ) : databases.length === 0 ? (
          <p className="text-sm text-muted-foreground">That instance has no ready database to copy.</p>
        ) : (
          <NativeSelect id={`${id}-database`} value={database} onChange={(event) => setDatabase(event.target.value)}>
            {databases.map((item) => (
              <NativeSelectOption key={item.id} value={item.id}>
                {item.name}
                {item.main ? " (main)" : ""}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </Field>
      <div className="flex items-start gap-2">
        <Checkbox
          id={`${id}-neutralize`}
          checked={neutralize}
          onCheckedChange={(checked) => setNeutralize(checked === true)}
          aria-describedby={`${id}-neutralize-hint`}
        />
        <div className="grid gap-1">
          <Label htmlFor={`${id}-neutralize`}>Neutralize the copy</Label>
          <FieldDescription id={`${id}-neutralize-hint`}>
            Odoo turns off outgoing mail, scheduled actions and webhooks in the copy. Keep this on for a copy of a live database.
          </FieldDescription>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />} disabled={pending} onClick={onClose}>
          Cancel
        </DialogClose>
        <Button type="submit" disabled={!hydrated || pending || problem !== undefined || !database}>
          {pending ? "Copying…" : "Copy database"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export const formats = [
  { value: "odoo_zip", label: "Odoo backup (.zip)" },
  { value: "pg_dump", label: "PostgreSQL dump, with an optional filestore" },
] as const;

function UploadForm({ teamId, instance, prefix, onDone, onClose }: FormProps) {
  const id = useId();
  const hydrated = useHydrated();
  const [, startTransition] = useTransition();
  const [name, setName] = useState("");
  const [format, setFormat] = useState<(typeof formats)[number]["value"]>("odoo_zip");
  const [neutralize, setNeutralize] = useState(false);
  const [invalid, setInvalid] = useState<string>();
  const [phase, setPhase] = useState<"idle" | "uploading" | "added">("idle");
  const [sent, setSent] = useState<{ bytes: number; total: number }>();
  const [error, setError] = useState<string>();
  const active = useRef<{ cancel: () => void }>(undefined);
  const problem = name === "" ? "Enter a name." : nameProblem(prefix, name);

  // Unmounting with an upload running cancels it, so no request outlives its dialog.
  useEffect(() => () => active.current?.cancel(), []);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const picked = new FormData(event.currentTarget);
    const dump = picked.get("dump");
    if (!(dump instanceof File) || dump.size === 0) return setInvalid("Choose the dump file.");
    if (problem) return;
    // The browser streams the files from disk; they are never read into memory here.
    const body = new FormData();
    body.set("name", name);
    body.set("format", format);
    body.set("neutralize", String(neutralize));
    body.set("dump", dump);
    const filestore = picked.get("filestore");
    if (format === "pg_dump" && filestore instanceof File && filestore.size > 0) body.set("filestore", filestore);
    setInvalid(undefined);
    setError(undefined);
    setSent(undefined);
    setPhase("uploading");
    const url = `/api/teams/${encodeURIComponent(teamId)}/instances/${encodeURIComponent(instance.id)}/databases/upload`;
    const request = uploadForm<components["schemas"]["AddedDatabaseDto"]>(url, body, { "x-zill-upload": "1" }, (bytes, total) =>
      setSent({ bytes, total }),
    );
    active.current = request;
    void request.outcome.then((outcome) => {
      active.current = undefined;
      if (outcome.status === "done") {
        setPhase("added");
        startTransition(() => onDone(outcome.data));
        return;
      }
      setPhase("idle");
      setSent(undefined);
      if (outcome.status === "failed") setError(outcome.message);
    });
  }

  const percent = sent && sent.total > 0 ? Math.round((sent.bytes / sent.total) * 100) : 0;

  return (
    <form method="post" encType="multipart/form-data" onSubmit={onSubmit} className="grid gap-4">
      <NameField id={id} prefix={prefix} value={name} onChange={setName} />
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
          <FieldDescription>A .tar.gz of the filestore folder, when the database uses attachments on disk.</FieldDescription>
        </Field>
      )}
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
            Turns off outgoing mail, scheduled actions and webhooks. Keep it off for a backup you want to run as it is.
          </FieldDescription>
        </div>
      </div>
      {invalid && (
        <p role="alert" className="text-sm text-destructive">
          {invalid}
        </p>
      )}
      {phase === "uploading" && (
        <div role="status" className="grid gap-2">
          <Progress value={percent} aria-label="Upload progress" />
          <p className="text-sm tabular-nums text-muted-foreground">
            {sent ? `${percent}% · ${megabytes(sent.bytes)} of ${megabytes(sent.total)} MB sent` : "Starting upload…"}
          </p>
          <p className="text-sm text-muted-foreground">Keep this page open until the upload finishes; large files take a while.</p>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        {phase === "uploading" ? (
          <Button type="button" variant="outline" onClick={() => active.current?.cancel()}>
            Cancel upload
          </Button>
        ) : (
          <DialogClose render={<Button type="button" variant="outline" />} onClick={onClose}>
            Cancel
          </DialogClose>
        )}
        <Button type="submit" disabled={!hydrated || phase !== "idle" || problem !== undefined}>
          {phase === "uploading" ? "Uploading…" : phase === "added" ? "Added" : "Upload and add"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function megabytes(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(1);
}
