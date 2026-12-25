import { isDesktopClient } from '../runtime.ts';

const hostedOrigins = new Set(['https://api.cowiki.app', 'https://api-test.cowiki.app']);

/** JSON requests only. Custom servers retain the existing browser/CORS contract. */
export async function cloudFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  if (!isDesktopClient()) return fetch(input, init);
  const url = new URL(input instanceof Request ? input.url : input);
  if (!hostedOrigins.has(url.origin)) return fetch(input, init);

  const request = new Request(input, init);
  const body = request.body === null && init.body == null ? null : await request.text();
  const { invoke } = await import('@tauri-apps/api/core');
  // Don't retry via fetch on failure: a write might already have reached Cloud.
  const { status, body: text } = await invoke<{ status: number; body: string }>('cloud_api_request', {
    url: request.url,
    method: request.method,
    authorization: request.headers.get('Authorization'),
    body,
  }).catch((error: unknown) => { throw error instanceof Error ? error : new Error(String(error)); });
  return new Response(text || null, { status, headers: { 'Content-Type': 'application/json' } });
}
