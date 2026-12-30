"use client";

import { CopyField } from "@/components/copy-field";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

/**
 * After New instance with an SSH Odoo source: the source is read with its deploy
 * key, so no database is created until that key is added to the git host. Shown
 * once; Continue opens the instance, whose Update now creates the database.
 */
export function SourceDeployKeyDialog({
  instanceName,
  deployKey,
  onContinue,
}: {
  instanceName: string;
  /** The source repository's deploy key; null keeps the dialog closed. */
  deployKey: string | null;
  onContinue(): void;
}) {
  return (
    <AlertDialog open={deployKey !== null} onOpenChange={(open) => !open && onContinue()}>
      <AlertDialogContent className="sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>Add the deploy key to the Odoo source</AlertDialogTitle>
          <AlertDialogDescription>
            {instanceName} reads its Odoo source over SSH. Add this key as a read-only deploy key on the repository&apos;s
            git host, then choose Update now on the instance to create its database. The key is shown here and on the
            instance&apos;s repositories tab.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <CopyField label="Deploy key" value={deployKey ?? ""} />
        <AlertDialogFooter>
          <Button type="button" onClick={onContinue}>
            Open instance
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
