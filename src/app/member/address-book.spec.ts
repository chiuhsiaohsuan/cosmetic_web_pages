import { TestBed } from '@angular/core/testing';
import { dialogs } from '../shared/dialog';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AddressBook } from './address-book';
import { AddressFields, addressErrors, emptyAddress, RECIPIENT_AREAS } from './address-fields';
import { MEMBER_FEATURES } from './member-api';
import { AuthService } from '../services/auth';
import { environment } from '../../enviroments/enviroment';
import { vi } from 'vitest';
export const validAddress = {
  ...emptyAddress(),
  recipientName: '合成收件人',
  phone: '0912345678',
  county: '臺北市',
  district: '中正區',
  postalCode: '100',
  detail: '測試路一號',
  id: 1,
  version: 1,
  isDefault: true,
};
const url = environment.apiUrl + '/member/addresses';
describe('AddressBook Mock lifecycle', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [AddressBook],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: MEMBER_FEATURES, useValue: { addresses: true } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
  });
  function setup(rows: any[] = []) {
    const f = TestBed.createComponent(AddressBook);
    f.detectChanges();
    http.expectOne(url).flush(rows);
    return f;
  }
  it('同會員資料 fills the recipient name and phone from the member profile', async () => {
    TestBed.inject(AuthService).setUser({ id: 3, name: '會員本人', phone: '0922333444', role: 'member' } as never);
    const f = setup(), c = f.componentInstance;
    await c.edit();
    c.useMemberContact();
    expect(c.draft()).toEqual(expect.objectContaining({ recipientName: '會員本人', phone: '0922333444', county: '' }));
  });
  it('adds only after a successful server response and reads the server list back', async () => {
    const f = setup(),
      c = f.componentInstance;
    await c.edit();
    c.draft.set({ ...validAddress, id: undefined, version: undefined });
    c.save();
    expect(c.addresses()).toEqual([]);
    expect(c.busy()).toBe(true);
    const r = http.expectOne(url);
    expect(r.request.method).toBe('POST');
    r.flush(validAddress);
    http.expectOne(url).flush([validAddress]);
    expect(c.addresses().length).toBe(1);
  });
  it('edits a copy with expected version; a conflict keeps the draft and never retries', async () => {
    const c = setup([validAddress]).componentInstance;
    await c.edit(c.addresses()[0]);
    c.draft.update((a) => ({ ...a!, detail: '更正路二號' }));
    c.save();
    expect(c.addresses()[0].detail).toBe('測試路一號');
    const r = http.expectOne(url + '/1');
    expect(r.request.body.expectedVersion).toBe(1);
    r.flush({}, { status: 409, statusText: 'Conflict' });
    expect(c.error()).toContain('版本');
    expect(c.draft()?.detail).toBe('更正路二號');
    http.expectNone(url + '/1');
  });
  it('switches default through a versioned request and refreshes server truth', async () => {
    const c = setup([validAddress]).componentInstance;
    await c.makeDefault({ ...validAddress, isDefault: false });
    const r = http.expectOne(url + '/1/default');
    expect(r.request.body).toEqual({ expectedVersion: 1 });
    r.flush({});
    http.expectOne(url).flush([validAddress]);
    expect(c.addresses()[0].isDefault).toBe(true);
  });
  it('deletes only the selected version, with explicit confirmation', async () => {
    vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    const c = setup([validAddress]).componentInstance;
    await c.remove(validAddress);
    const r = http.expectOne(url + '/1');
    expect(r.request.method).toBe('DELETE');
    expect(r.request.body.expectedVersion).toBe(1);
    r.flush({});
    http.expectOne(url).flush([]);
    expect(c.addresses()).toEqual([]);
  });
  it('rejects incomplete and mismatched data before a write', async () => {
    const c = setup().componentInstance;
    await c.edit();
    c.save();
    expect(c.error()).toContain('姓名');
    http.expectNone((r) => r.method !== 'GET');
    expect(addressErrors({ ...validAddress, county: '高雄市' })).not.toEqual([]);
    expect(
      addressErrors({ ...validAddress, phone: '123', detail: '<script>', dataVersion: 'old' })
        .length,
    ).toBeGreaterThan(2);
    expect(addressErrors({ ...validAddress, postalCode: '100000' })).not.toEqual([]);
  });
  it('prompts before discarding unsaved edits and keeps data if cancelled', async () => {
    const c = setup().componentInstance;
    await c.edit();
    c.draft.set({ ...validAddress });
    vi.spyOn(dialogs, 'confirm').mockResolvedValue(false);
    await c.cancel();
    expect(c.draft()).not.toBeNull();
    const event = new Event('beforeunload', { cancelable: true });
    c.beforeUnload(event as BeforeUnloadEvent);
    expect(event.defaultPrevented).toBe(true);
  });
  it('renders a labelled single-address editing panel and real buttons', async () => {
    const f = setup();
    await f.componentInstance.edit();
    f.detectChanges();
    expect(f.nativeElement.querySelector('[aria-label="地址編輯面板"]')).not.toBeNull();
    expect(f.nativeElement.querySelectorAll('label input').length).toBeGreaterThan(2);
    expect(f.nativeElement.querySelector('select')).not.toBeNull();
  });
  it('keeps one request key and only queries after an unknown create result', async () => {
    const c = setup().componentInstance;
    await c.edit();
    c.draft.set({ ...validAddress, id: undefined, version: undefined });
    c.save();
    const first = http.expectOne(url),
      key = first.request.headers.get('Idempotency-Key');
    expect(key).toBeTruthy();
    expect(first.request.body.id).toBeUndefined();
    first.flush({}, { status: 503, statusText: 'Unknown' });
    c.save();
    http.expectNone(url);
    expect(c.pendingRequest()).toBe(key);
    c.resolveSave();
    http.expectOne(url + '/by-request/' + key).flush({ status: 'not_found' });
    http.expectNone(url);
    c.save();
    const second = http.expectOne(url);
    expect(second.request.headers.get('Idempotency-Key')).toBe(key);
    second.flush(validAddress);
    http.expectOne(url).flush([validAddress]);
  });
});
describe('Official postal area linkage', () => {
  it('contains all 22 counties and 368 towns, with three digit official codes only', () => {
    expect(new Set(RECIPIENT_AREAS.map((x) => x.county)).size).toBe(22);
    expect(RECIPIENT_AREAS.length).toBe(368);
    expect(RECIPIENT_AREAS.every((x) => /^\d{3}$/.test(x.postalCode))).toBe(true);
  });
  it('clears district and postal code when changing county, and sets matching district code', () => {
    const f = TestBed.createComponent(AddressFields);
    f.componentRef.setInput('value', validAddress);
    let changed: any;
    f.componentInstance.valueChange.subscribe((a) => (changed = a));
    f.componentInstance.countyChanged('高雄市');
    expect(changed.district).toBe('');
    expect(changed.postalCode).toBe('');
    f.componentRef.setInput('value', changed);
    f.componentInstance.districtChanged('苓雅區');
    expect(changed.postalCode).toBe('802');
    expect(addressErrors(changed)).toEqual([]);
  });
  it('keeps every field when autofill fills several at once (before the page passes the value back)', () => {
    const f = TestBed.createComponent(AddressFields);
    f.componentRef.setInput('value', emptyAddress());
    let changed: any;
    f.componentInstance.valueChange.subscribe((a) => (changed = a));
    f.componentInstance.change('recipientName', '自動填入');
    f.componentInstance.change('detail', '中清北街17號');
    expect(changed).toEqual(expect.objectContaining({ recipientName: '自動填入', detail: '中清北街17號' }));
    f.componentRef.setInput('value', { ...emptyAddress(), recipientName: '頁面重設' });
    expect(f.componentInstance.current().recipientName).toBe('頁面重設');
  });
});
