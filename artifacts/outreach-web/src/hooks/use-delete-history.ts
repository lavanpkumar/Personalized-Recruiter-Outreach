import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useDeleteRun, useDeleteRuns, getListRunsQueryKey, getGetRunQueryKey, type Run } from '@workspace/api-client-react';
import type { DeletionTarget } from '@/components/delete-history-dialog';
import { errMsg } from '@/lib/run-utils';

export function useDeleteHistory(selectedId: string, onSelectedDeleted: () => void) {
  const qc = useQueryClient();
  const one = useDeleteRun();
  const all = useDeleteRuns();
  const [target, setTarget] = useState<DeletionTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pending = one.isPending || all.isPending;
  const open = (value: DeletionTarget) => { setError(null); setNotice(null); setTarget(value); };
  const close = () => { if (!pending) { setTarget(null); setError(null); } };
  const confirm = async () => {
    if (!target || pending) return;
    setError(null);
    try {
      if (target.kind === 'all') await all.mutateAsync();
      else await one.mutateAsync({ id: target.run.id });
      // Cancel in-flight reads before clearing sensitive cached details. Clearing
      // alone lets an older response repopulate data that the server just deleted.
      const deletedDetail = (key: readonly unknown[]) => target.kind === 'all'
        ? typeof key[0] === 'string' && key[0].startsWith('/api/runs/')
        : key[0] === getGetRunQueryKey(target.run.id)[0];
      await qc.cancelQueries({ predicate: q => deletedDetail(q.queryKey) || q.queryKey[0] === getListRunsQueryKey()[0] });
      if (target.kind === 'all' || selectedId === target.run.id) onSelectedDeleted();
      qc.removeQueries({ predicate: q => deletedDetail(q.queryKey) });
      qc.setQueryData<Run[]>(getListRunsQueryKey(), old => target.kind === 'all' ? [] : old?.filter(r => r.id !== target.run.id) ?? []);
      setNotice(target.kind === 'all' ? 'All saved browser history was deleted.' : 'Saved run and resume deleted.');
      setTarget(null);
      await qc.invalidateQueries({ queryKey: getListRunsQueryKey() });
    } catch (e) {
      setError(errMsg(e));
      void qc.invalidateQueries({ queryKey: getListRunsQueryKey() });
    }
  };
  return { target, open, close, confirm, pending, error, notice };
}
