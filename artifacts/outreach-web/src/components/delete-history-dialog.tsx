import type { Run } from '@workspace/api-client-react';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog';
import { hostOf, fmtTime } from '@/lib/run-utils';

export type DeletionTarget = { kind: 'all' } | { kind: 'run'; run: Run };

export function DeleteHistoryDialog({ target, pending, error, onClose, onConfirm }: {
  target: DeletionTarget | null;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={!!target} onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{target?.kind === 'all' ? 'Delete all browser history?' : 'Delete this saved run?'}</AlertDialogTitle>
          <AlertDialogDescription>
            {target?.kind === 'run' ? `Delete the ${target.run.mode} run for ${hostOf(target.run.jobUrl)} from ${fmtTime(target.run.createdAt)}? Its saved resume, outputs and events will be permanently removed. Other attempts keep their own copies.` : 'Permanently remove every saved run, resume, output and event owned by this browser, including older runs not shown in the history list.'}
            {' '}This cannot be undone. Active runs cannot be deleted. Other browsers are not affected. Minimal content-free usage records remain for daily safety limits.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={pending} className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={(event) => { event.preventDefault(); onConfirm(); }}>
            {pending ? 'Deleting…' : target?.kind === 'all' ? 'Delete all history' : 'Delete run'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
