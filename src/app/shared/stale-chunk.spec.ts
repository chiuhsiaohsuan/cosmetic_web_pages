import { NavigationError } from '@angular/router';
import { isStaleChunkError, reloadForStaleChunk } from './stale-chunk';

function fakeWindow() {
  const store = new Map<string, string>();
  const calls: string[] = [];
  const w = {
    sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
    history: { state: null, replaceState: (_s: unknown, _t: string, url: string) => calls.push('replace ' + url) },
    location: { reload: () => calls.push('reload') },
  } as unknown as Window;
  return { w, calls };
}
const nav = (error: unknown, url = '/member/coupons') => new NavigationError(1, url, error);

describe('stale chunk reload', () => {
  it('recognises the browsers\' messages for a missing lazy-loaded file', () => {
    expect(isStaleChunkError(new TypeError('Failed to fetch dynamically imported module: https://x/chunk-AB12.js'))).toBe(true);
    expect(isStaleChunkError(new TypeError('error loading dynamically imported module'))).toBe(true);
    expect(isStaleChunkError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isStaleChunkError(new Error('Expected a JavaScript module script but the server responded with a MIME type of "text/html". Strict MIME type checking is enforced for module scripts per HTML spec. is not a valid JavaScript MIME type'))).toBe(true);
    expect(isStaleChunkError(new Error('請先登入'))).toBe(false);
    expect(isStaleChunkError(undefined)).toBe(false);
  });

  it('reloads once at the page the visitor asked for', () => {
    const { w, calls } = fakeWindow();
    expect(reloadForStaleChunk(nav(new TypeError('Failed to fetch dynamically imported module')), w, 1_000_000)).toBe(true);
    expect(calls).toEqual(['replace /member/coupons', 'reload']);
  });

  it('does not loop when the new build also fails right after the reload', () => {
    const { w, calls } = fakeWindow();
    const err = new TypeError('Failed to fetch dynamically imported module');
    reloadForStaleChunk(nav(err), w, 1_000_000);
    expect(reloadForStaleChunk(nav(err), w, 1_005_000)).toBe(false);
    expect(calls.filter((c) => c === 'reload').length).toBe(1);
    expect(reloadForStaleChunk(nav(err), w, 1_020_000)).toBe(true);
  });

  it('leaves other navigation errors to the router', () => {
    const { w, calls } = fakeWindow();
    expect(reloadForStaleChunk(nav(new Error('guard failed')), w)).toBe(false);
    expect(calls).toEqual([]);
  });
});
