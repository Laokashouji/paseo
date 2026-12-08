import { existsSync, watch, type FSWatcher } from "node:fs";

export interface DirectoryWatcherOptions {
  /** Candidate paths ordered from most-specific target to fallback ancestors. */
  candidates: readonly string[];
  debounceMs?: number;
  /**
   * Only activated when the OS refuses `fs.watch` (for example Linux `EMFILE` / `ENOSPC` when
   * inotify instances are exhausted). Keeps the watcher resilient without polling by default.
   */
  fallbackIntervalMs?: number;
  onChange: () => void;
}

/**
 * Event-driven directory watcher that mounts on the most-specific existing path among
 * `candidates` and automatically promotes as deeper directories are created.
 *
 * Uses `fs.watch` with zero polling whenever the host OS allows it, and degrades gracefully to a
 * targeted check timer only if `fs.watch` fails (e.g. Linux inotify `EMFILE`).
 */
export function watchDirectoryWithPromotion(options: DirectoryWatcherOptions): {
  promote: () => void;
  stop: () => void;
} {
  const debounceMs = options.debounceMs ?? 120;
  const fallbackIntervalMs = options.fallbackIntervalMs ?? 500;

  let closed = false;
  let watcher: FSWatcher | null = null;
  let watchedPath: string | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let fallbackTimer: ReturnType<typeof setInterval> | null = null;

  const scheduleChange = () => {
    if (closed) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (closed) return;
      ensureMounted();
      options.onChange();
    }, debounceMs);
  };

  const stopFallback = () => {
    if (fallbackTimer) {
      clearInterval(fallbackTimer);
      fallbackTimer = null;
    }
  };

  const startFallback = () => {
    if (closed || fallbackTimer) return;
    fallbackTimer = setInterval(() => {
      if (closed) return;
      ensureMounted();
      options.onChange();
    }, fallbackIntervalMs);
    fallbackTimer.unref?.();
  };

  const pickTarget = (): string | null => {
    for (const candidate of options.candidates) {
      if (existsSync(candidate)) return candidate;
    }
    return null;
  };

  const ensureMounted = () => {
    if (closed) return;
    const target = pickTarget();
    if (!target) {
      watcher?.close();
      watcher = null;
      watchedPath = null;
      startFallback();
      return;
    }
    if (target === watchedPath && watcher !== null) {
      return;
    }
    watcher?.close();
    watcher = null;
    watchedPath = null;
    try {
      watcher = watch(target, () => {
        ensureMounted();
        scheduleChange();
      });
      watcher.on("error", () => {
        watcher?.close();
        watcher = null;
        watchedPath = null;
        startFallback();
      });
      watchedPath = target;
      stopFallback();
    } catch {
      watcher = null;
      watchedPath = null;
      startFallback();
    }
  };

  ensureMounted();

  return {
    promote: ensureMounted,
    stop() {
      closed = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      stopFallback();
      watcher?.close();
      watcher = null;
      watchedPath = null;
    },
  };
}
