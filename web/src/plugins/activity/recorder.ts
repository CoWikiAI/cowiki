import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isMacLike } from '../../lib/platform';
import type { Interval } from './report';

export interface Snapshot {
  rows: Interval[];
  recording: boolean;
  active: boolean;
  failed: boolean;
}

// The owner lives in the desktop shell, not the report. Closing the report
// keeps the clock running. Losing access to the device plugin revokes it.
export function useRecorder(available: boolean, continuous: boolean) {
  // A bounded session belongs to this launch only, never to preferences.
  const [until, setUntil] = useState<number>();
  if (!available && until !== undefined) setUntil(undefined);
  const enabled = available && isMacLike() && (continuous || until !== undefined);
  const [status, setStatus] = useState<'off' | 'running' | 'error'>('off');
  useEffect(() => {
    if (until === undefined) return;
    const expire = () => {
      if (Date.now() >= until * 1000) setUntil(undefined);
    };
    const timer = window.setTimeout(() => setUntil(undefined), until * 1000 - Date.now());
    document.addEventListener('visibilitychange', expire);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [until]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    invoke('activity_tracking', { enabled: true, until }).then(
      () => { if (live) setStatus('running'); },
      () => { if (live) setStatus('error'); },
    );
    return () => {
      live = false;
      void invoke('activity_tracking', { enabled: false }).catch(() => setStatus('error'));
    };
  }, [enabled, until]);
  return { status: enabled ? status : 'off' as const, enabled, until, setUntil };
}

export function useReport(start: number, end: number, status: ReturnType<typeof useRecorder>['status'], version: number) {
  const [view, setView] = useState<{ start: number; snapshot?: Snapshot }>();
  useEffect(() => {
    let live = true;
    let timer = 0;
    const load = async () => {
      try {
        const snapshot = await invoke<Snapshot>('activity_read', { start, end });
        if (live) setView({ start, snapshot });
      } catch {
        if (live) setView({ start });
      }
      if (live && status === 'running') timer = window.setTimeout(load, 5000);
    };
    void load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [start, end, status, version]);
  return view?.start === start ? view : undefined;
}
