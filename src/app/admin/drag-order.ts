import { signal } from '@angular/core';

/**
 * Drag-to-reorder for a table of rows (HTML drag and drop). Bind a row with
 * `[attr.draggable]`, `(dragstart)="d.start(i, $event)"`, `(dragover)="d.enter(i, $event)"`, `(drop)="d.drop(i, $event)"`,
 * `(dragend)="d.end()"`, and mark where it lands with `d.above(i)` / `d.below(i)`. Keep ↑↓ buttons for the keyboard.
 */
export class DragOrder {
  readonly from = signal<number | null>(null);
  readonly over = signal<number | null>(null);
  constructor(
    private readonly move: (from: number, to: number) => void,
    private readonly blocked: () => boolean = () => false,
    /** Rows a row may land on (e.g. only its siblings); others refuse the drop. */
    private readonly canDrop: (from: number, to: number) => boolean = () => true,
  ) {}
  start(i: number, e: DragEvent) {
    if (this.blocked()) { e.preventDefault(); return; }
    this.from.set(i);
    e.dataTransfer?.setData('text/plain', String(i)); // Firefox starts a drag only with data
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  }
  enter(i: number, e: DragEvent) {
    const from = this.from();
    if (from === null) return;
    if (!this.canDrop(from, i)) { this.over.set(null); return; }
    e.preventDefault(); this.over.set(i);
  }
  end() { this.from.set(null); this.over.set(null); }
  drop(i: number, e: DragEvent) {
    e.preventDefault();
    const from = this.from();
    this.end();
    if (from !== null && from !== i && this.canDrop(from, i)) this.move(from, i);
  }
  dragging(i: number) { return this.from() === i; }
  above(i: number) { const f = this.from(); return this.over() === i && f !== null && f > i; }
  below(i: number) { const f = this.from(); return this.over() === i && f !== null && f < i; }
}

/** The list with one item moved (a new array). */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
