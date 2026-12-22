import { useEffect, useState } from 'react';
import type { CloudClient } from './client';

const POLL_INTERVAL_MS = 60_000;

/**
 * Keeps the rail's Cloud notification badge fresh while signed in:
 * fetches immediately, refreshes whenever the window regains focus or becomes
 * visible again, and polls gently once a minute while visible.
 */
export function useCloudUnreadCount(
  client: CloudClient | null,
  pollIntervalMs = POLL_INTERVAL_MS,
): [number, React.Dispatch<React.SetStateAction<number>>] {
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    if (!client) {
      const reset = window.setTimeout(() => setUnread(0), 0);
      return () => window.clearTimeout(reset);
    }
    let active = true;
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      void client.notificationUnreadCount()
        .then((value) => { if (active) setUnread(value.count); })
        .catch(() => undefined);
    };
    refresh();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    const timer = pollIntervalMs > 0 ? window.setInterval(refresh, pollIntervalMs) : null;
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [client, pollIntervalMs]);

  return [unread, setUnread];
}
