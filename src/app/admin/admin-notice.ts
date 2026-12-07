import { WritableSignal, signal } from '@angular/core';

/** How long a 後台 success note stays before it fades. */
export const NOTICE_MS = 4000;

/**
 * A success-note signal that clears itself NOTICE_MS after each message, so「已儲存…」does not linger on the page.
 * Progress text ending in「…」(e.g.「正在儲存順序…」) stays until the next message replaces it.
 * Errors and notes the admin must act on keep their own plain signals.
 */
export function fadingNotice(ms = NOTICE_MS): WritableSignal<string> {
  const note = signal('');
  const write = note.set.bind(note);
  let timer: ReturnType<typeof setTimeout> | undefined;
  note.set = (value: string) => {
    clearTimeout(timer);
    write(value);
    if (value && !value.endsWith('…')) timer = setTimeout(() => write(''), ms);
  };
  note.update = (fn: (value: string) => string) => note.set(fn(note()));
  return note;
}
