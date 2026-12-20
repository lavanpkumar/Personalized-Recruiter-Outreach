import type { Response } from "express";
import type { Run } from "@workspace/api-zod";

// readRun is always a session-scoped database read provided by the route.
export async function streamEvents(res: Response, readRun: () => Promise<Run | null>, after: number): Promise<void> {
  let closed = res.destroyed;
  let wake: (() => void) | undefined;
  const onClose = () => { closed = true; wake?.(); };
  res.once("close", onClose);
  try {
    let run = await readRun();
    if (closed) return;
    if (!run) { res.status(404).json({ error: "Run not found." }); return; }
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    while (!closed && run) {
      for (const event of run.events.filter(e => e.eventId > after)) {
        if (closed) break;
        res.write(`id: ${event.eventId}\nevent: pipeline\ndata: ${JSON.stringify(event)}\n\n`);
        after = event.eventId;
      }
      if (closed || ["completed", "failed"].includes(run.status)) break;
      res.write(": heartbeat\n\n");
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => { wake = undefined; resolve(); }, 400);
        wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
        if (closed) wake();
      });
      if (closed) break;
      run = await readRun();
      if (closed) break;
    }
  } finally {
    wake?.();
    res.off("close", onClose);
    if (!closed) res.end();
  }
}
