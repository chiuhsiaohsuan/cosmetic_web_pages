import { NavigationError } from '@angular/router';

// After a deploy the previous build's lazy-loaded files are gone from Firebase Hosting (a missing file is answered
// with index.html), so a tab opened before the deploy cannot load the page the visitor clicks. Reload once, at the
// page they asked for, so the browser fetches the new build. A second failure within RETRY_MS is left alone so a
// real outage cannot turn into a reload loop.
const KEY = 'cy-stale-chunk-reload';
const RETRY_MS = 10_000;
const PATTERN = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|is not a valid JavaScript MIME type|ChunkLoadError|Loading chunk [\w-]+ failed/i;

export function isStaleChunkError(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? '');
  return PATTERN.test(message);
}

export function reloadForStaleChunk(event: NavigationError, w: Window = window, now = Date.now()): boolean {
  if (!isStaleChunkError(event.error)) return false;
  let last = 0;
  try { last = Number(w.sessionStorage.getItem(KEY)) || 0; } catch { /* storage blocked: still reload once */ }
  if (now - last < RETRY_MS) return false;
  try { w.sessionStorage.setItem(KEY, String(now)); } catch { /* ignore */ }
  // reload() (not assign) so the browser revalidates index.html instead of reusing a cached copy.
  try { w.history.replaceState(w.history.state, '', event.url); } catch { /* keep the current address */ }
  w.location.reload();
  return true;
}
