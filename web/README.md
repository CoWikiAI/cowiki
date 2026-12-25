# CoWiki Web/Desktop Client

React + TypeScript + Vite client for CoWiki, with a Tauri 2 desktop shell.

## Development

```bash
npm install
npm run dev
```

For browser development Vite proxies `/api` to `http://127.0.0.1:8787`.

## Desktop

```bash
npm run desktop:dev
```

The desktop app works locally without signing in. For shared Spaces it defaults
to `https://api.cowiki.app`. The Tauri shell sends hosted Cloud API requests
to the production or test origin directly, without requiring WebView origins in
the server's CORS policy. Custom origins continue to use browser fetch and must
allow the relevant origin. Restart the desktop app after updating native code.

Override the API origin with either:

```bash
VITE_API_BASE=https://api-test.cowiki.app npm run desktop:dev
```

or at runtime:

```js
localStorage.setItem('cowiki.apiOrigin', 'https://api-test.cowiki.app')
```

## Build

```bash
npm run build
npm run desktop:build
```
