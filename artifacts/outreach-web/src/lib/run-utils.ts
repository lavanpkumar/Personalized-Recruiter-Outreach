export function errMsg(e: unknown): string {
  if (e && typeof e === 'object') {
    const d = (e as { data?: unknown }).data;
    if (d && typeof d === 'object' && 'error' in d) {
      const v = (d as { error: unknown }).error;
      if (typeof v === 'string') return v;
      return JSON.stringify(v);
    }
    if (e instanceof Error) return e.message;
  }
  return 'Something went wrong.';
}

export function fmtMs(ms?: number | null): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function fmtTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function hostOf(url: string): string {
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; }
}

export const statusTone: Record<string, string> = {
  waiting: 'bg-muted text-muted-foreground border-border',
  running: 'bg-[hsl(38_80%_92%)] text-[hsl(30_70%_32%)] border-[hsl(38_60%_75%)]',
  completed: 'bg-[hsl(158_35%_92%)] text-[hsl(158_45%_26%)] border-[hsl(158_30%_75%)]',
  failed: 'bg-[hsl(2_70%_95%)] text-destructive border-[hsl(2_50%_80%)]',
  skipped: 'bg-transparent text-muted-foreground border-dashed border-border',
};
export const dotTone: Record<string, string> = {
  waiting: 'bg-muted-foreground/40',
  running: 'bg-[hsl(38_80%_50%)]',
  completed: 'bg-[hsl(158_40%_36%)]',
  failed: 'bg-destructive',
  skipped: 'bg-transparent border border-muted-foreground/50',
};
