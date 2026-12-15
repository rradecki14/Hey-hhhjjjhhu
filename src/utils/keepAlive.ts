export function shouldAutoResumeMedia(state: {
  wantsPlaying: boolean;
  isBusy: boolean;
  paused: boolean;
  ended?: boolean;
}): boolean {
  if (!state.wantsPlaying || state.isBusy) return false;
  return Boolean(state.paused || state.ended);
}

/**
 * Yields to the browser main thread without incurring setTimeout's 4ms/1000ms
 * inactive-tab timer throttling clamps.
 */
export function yieldWithoutThrottle(): Promise<void> {
  if (typeof MessageChannel !== 'undefined') {
    return new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
  }
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/**
 * Sleeps for `ms` using a dedicated Web Worker timer when available so background
 * tab intensive throttling does not freeze or pause polling/retry loops.
 */
export function sleepUnthrottled(ms: number): Promise<void> {
  const safeMs = Math.max(0, Math.round(ms));
  if (
    typeof Worker !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    return new Promise<void>((resolve) => {
      let worker: Worker | null = null;
      let blobUrl: string | null = null;
      const cleanup = () => {
        if (worker) {
          worker.terminate();
          worker = null;
        }
        if (blobUrl) {
          URL.revokeObjectURL(blobUrl);
          blobUrl = null;
        }
      };
      try {
        const script = `setTimeout(() => postMessage(1), ${safeMs});`;
        blobUrl = URL.createObjectURL(
          new Blob([script], { type: 'application/javascript' })
        );
        worker = new Worker(blobUrl);
        worker.onmessage = () => {
          cleanup();
          resolve();
        };
        worker.onerror = () => {
          cleanup();
          setTimeout(resolve, safeMs);
        };
      } catch {
        cleanup();
        setTimeout(resolve, safeMs);
      }
    });
  }
  return new Promise<void>((resolve) => setTimeout(resolve, safeMs));
}

/**
 * Acquires a Web Lock and best-effort Screen Wake Lock while long-running video
 * work executes so the browser will not suspend/freeze the tab mid-operation.
 */
export async function withActiveTaskLock<T>(
  lockName: string,
  task: () => Promise<T>
): Promise<T> {
  let wakeSentinel: { release?: () => Promise<void> } | null = null;
  try {
    const nav = typeof navigator !== 'undefined' ? (navigator as unknown as {
      wakeLock?: { request: (type: 'screen') => Promise<{ release?: () => Promise<void> }> };
    }) : null;
    if (nav?.wakeLock && typeof document !== 'undefined' && document.visibilityState === 'visible') {
      wakeSentinel = await nav.wakeLock.request('screen').catch(() => null);
    }
  } catch {
    wakeSentinel = null;
  }

  const runWithCleanup = async () => {
    try {
      return await task();
    } finally {
      if (wakeSentinel?.release) {
        await wakeSentinel.release().catch(() => {});
      }
    }
  };

  const navWithLocks =
    typeof navigator !== 'undefined'
      ? (navigator as unknown as {
          locks?: {
            request: <R>(
              name: string,
              options: { mode: 'exclusive' },
              cb: () => Promise<R>
            ) => Promise<R>;
          };
        })
      : null;

  if (navWithLocks?.locks?.request) {
    return navWithLocks.locks.request(lockName, { mode: 'exclusive' }, runWithCleanup);
  }
  return runWithCleanup();
}
