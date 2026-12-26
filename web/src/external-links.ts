import { invoke } from '@tauri-apps/api/core';
import { isDesktopClient } from './runtime';

function browserExternalUrl(url: string): string {
  const parsed = new URL(url);
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.host) {
    throw new Error('external URL must be HTTP(S) and include a host');
  }
  return parsed.toString();
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isDesktopClient()) {
    await invoke('open_external_url', { url });
    return;
  }
  const opened = window.open(browserExternalUrl(url), '_blank');
  if (!opened) throw new Error('Could not open the link');
  opened.opener = null;
}
