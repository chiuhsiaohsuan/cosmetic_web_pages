import { firstInvalidField, installFormGuard } from './form-guard';

describe('site-wide form guard', () => {
  let host: HTMLDivElement;
  beforeAll(() => installFormGuard(document));
  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    // jsdom has no layout; treat every attached element as visible.
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  });
  afterEach(() => { host.remove(); vi.restoreAllMocks(); });

  function form(html: string) {
    host.innerHTML = `<form novalidate>${html}<button type="submit">送出</button></form>`;
    const f = host.querySelector('form')!;
    const handler = vi.fn((e: Event) => e.preventDefault());
    f.addEventListener('submit', handler);
    return { f, handler, submit: () => f.querySelector<HTMLButtonElement>('button[type=submit]')!.click() };
  }

  it('blocks the submit and focuses the first empty required field', () => {
    const { handler, submit } = form('<input id="a" value="ok" required><input id="b" required><input id="c" required>');
    submit();
    expect(handler).not.toHaveBeenCalled();
    expect(document.activeElement?.id).toBe('b');
  });

  it('also catches wrong formats and fields the page marked invalid', () => {
    const { f, handler, submit } = form('<input id="mail" type="email" value="not-an-email"><input id="x" aria-invalid="true">');
    submit();
    expect(document.activeElement?.id).toBe('mail');
    (f.querySelector('#mail') as HTMLInputElement).value = 'a@b.co';
    submit();
    expect(document.activeElement?.id).toBe('x');
    expect(handler).not.toHaveBeenCalled();
  });

  it('lets a complete form through, and skips disabled fields and custom forms', () => {
    const ok = form('<input value="filled" required><input disabled required>');
    ok.submit();
    expect(ok.handler).toHaveBeenCalledTimes(1);
    const custom = form('<input required>');
    custom.f.dataset['formGuard'] = 'custom';
    custom.submit();
    expect(custom.handler).toHaveBeenCalledTimes(1);
  });

  it('finds nothing in a valid area', () => {
    host.innerHTML = '<input value="x" required><select required><option value="1" selected>1</option></select>';
    expect(firstInvalidField(host)).toBeNull();
  });
});
