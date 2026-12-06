import { TestBed } from '@angular/core/testing';
import { DialogHost, DialogService, dialogs } from './dialog';

describe('site dialogs (instead of alert / confirm)', () => {
  it('confirm resolves with the answer and alert waits for OK; later dialogs queue', async () => {
    const d = new DialogService();
    const first = d.confirm('刪除？', { danger: true });
    const second = d.alert('已刪除');
    expect(d.current()?.message).toBe('刪除？');
    d.close(false);
    expect(await first).toBe(false);
    expect(d.current()?.message).toBe('已刪除');
    d.close(true);
    await second;
    expect(d.current()).toBeNull();
  });

  it('renders the message with OK / cancel buttons, and Escape cancels a confirmation', async () => {
    // The site has one shared queue; another spec in the same run may have left a question unanswered.
    while (dialogs.current()) dialogs.close(false);
    TestBed.configureTestingModule({ imports: [DialogHost] });
    const f = TestBed.createComponent(DialogHost), host = f.componentInstance;
    const answer = host.dialog.confirm('確定刪除此地址？', { okText: '刪除', danger: true });
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelector('[role="alertdialog"]')?.textContent).toContain('確定刪除此地址？');
    expect(el.querySelector('.dlg-ok')?.textContent?.trim()).toBe('刪除');
    expect(el.querySelector('.dlg-ok')?.classList.contains('danger')).toBe(true);
    el.querySelector('.dlg')!.dispatchEvent(new Event('cancel', { cancelable: true })); // what Escape fires on a modal <dialog>
    expect(await answer).toBe(false);
    f.detectChanges();
    expect(el.querySelector('.dlg-ok')).toBeNull();
  });
});
