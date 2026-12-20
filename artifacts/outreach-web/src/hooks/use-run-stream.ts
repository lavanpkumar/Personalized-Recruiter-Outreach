import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getGetRunQueryKey, getListRunsQueryKey } from '@workspace/api-client-react';
import type { Run, RunEvent } from '@workspace/api-client-react';

export type StreamState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed' | 'polling';

export function useRunStream(run: Run | undefined) {
  const qc = useQueryClient();
  const [state, setState] = useState<StreamState>('idle');
  const id = run?.id;
  const terminal = run ? run.status === 'completed' || run.status === 'failed' : false;
  const cursorRef = useRef(0);
  const cursorRunRef = useRef(id);
  if (cursorRunRef.current !== id) { cursorRef.current = 0; cursorRunRef.current = id; }
  cursorRef.current = Math.max(cursorRef.current, run?.events.reduce((m, e) => Math.max(m, e.eventId), 0) ?? 0);

  useEffect(() => {
    if (!id) { setState('idle'); return; }
    if (terminal) { setState('closed'); return; }
    let es: EventSource | null = null;
    let disposed = false;
    let errors = 0;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const refresh = () => {
      qc.invalidateQueries({ queryKey: getGetRunQueryKey(id) });
      qc.invalidateQueries({ queryKey: getListRunsQueryKey() });
    };
    const startPolling = () => {
      if (pollTimer) return;
      setState('polling');
      pollTimer = setInterval(() => {
        refresh();
      }, 1500);
    };
    const connect = () => {
      setState(errors ? 'reconnecting' : 'connecting');
      es = new EventSource(`/api/runs/${id}/events?after=${cursorRef.current}`);
      es.onopen = () => { errors = 0; setState('open'); };
      es.addEventListener('pipeline', (msg) => {
        try {
          const ev = JSON.parse((msg as MessageEvent).data) as RunEvent;
          cursorRef.current = Math.max(cursorRef.current, ev.eventId);
          refresh();
          if (ev.type === 'run_completed' || ev.type === 'run_failed') {
            es?.close(); setState('closed');
          }
        } catch { refresh(); }
      });
      es.onerror = () => {
        es?.close();
        if (disposed) return;
        errors += 1;
        refresh();
        if (errors >= 3) startPolling();
        else { setState('reconnecting'); setTimeout(() => { if (!disposed) connect(); }, 800 * errors); }
      };
    };
    connect();
    return () => { disposed = true; es?.close(); if (pollTimer) clearInterval(pollTimer); };
  }, [id, terminal, qc]);

  return state;
}
