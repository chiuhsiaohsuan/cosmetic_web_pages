/**
 * Site-wide form behaviour: a form is not submitted while a field is empty or wrong, and the visitor is taken to
 * the first field that needs attention (scrolled into view, focused, with the browser's own hint).
 *
 * A field counts as needing attention when
 *  - it fails its HTML rules (required, type="email", min/max, maxlength, pattern …), or
 *  - the page marked it with aria-invalid="true" (errors found by page code or returned by the server).
 *
 * Pages with their own per-field messages add `data-form-guard="custom"` to the <form>: the guard leaves those
 * forms alone and the page calls focusFirstInvalid() after it has shown its messages.
 * A submit button with `formnovalidate` (e.g. "save draft") is never blocked.
 */
const FIELDS = 'input, select, textarea, [contenteditable="true"], [aria-invalid="true"]';

function visible(el: HTMLElement) {
  if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  return el.getClientRects().length > 0;
}

function disabled(el: HTMLElement) {
  return (el as HTMLInputElement).disabled === true || el.closest('fieldset:disabled') !== null;
}

/** First field inside `root` that is visible, enabled and either marked invalid or failing its HTML rules. */
export function firstInvalidField(root: ParentNode): HTMLElement | null {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(FIELDS))) {
    if (disabled(el) || !visible(el)) continue;
    if (el.getAttribute('aria-invalid') === 'true') return el;
    const control = el as HTMLInputElement;
    if (control.willValidate && !control.validity.valid) return el;
  }
  return null;
}

/** Scrolls the field to the middle of the screen and puts the cursor in it. */
export function focusField(el: HTMLElement) {
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView?.({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
  el.focus({ preventScroll: true });
}

/**
 * Takes the visitor to the first field needing attention. Call it after showing error messages (also after a
 * server error mapped to a field). Runs after the next render so messages added in the same tick are included.
 */
export function focusFirstInvalid(root: ParentNode | null | undefined, report = false): Promise<HTMLElement | null> {
  return new Promise((resolve) => {
    setTimeout(() => {
      const el = root ? firstInvalidField(root) : null;
      if (el) {
        focusField(el);
        if (report && 'reportValidity' in el && !(el as HTMLInputElement).validity.valid) (el as HTMLInputElement).reportValidity();
      }
      resolve(el);
    });
  });
}

/** Installs the guard once for the whole document (capture phase, so it runs before any page handler). */
export function installFormGuard(doc: Document) {
  doc.addEventListener(
    'submit',
    (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || form.dataset['formGuard'] === 'custom' || form.dataset['formGuard'] === 'off') return;
      const submitter = (event as SubmitEvent).submitter as HTMLButtonElement | HTMLInputElement | null;
      if (submitter?.formNoValidate) return;
      const field = firstInvalidField(form);
      form.classList.add('form-attempted');
      if (!field) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      focusField(field);
      if ('reportValidity' in field && !(field as HTMLInputElement).validity.valid) (field as HTMLInputElement).reportValidity();
    },
    true,
  );
}
