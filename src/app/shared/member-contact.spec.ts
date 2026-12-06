import { contactOf, defaultAddress } from './member-contact';

describe('會員資料預填', () => {
  it('uses the buyer’s own name, phone and Email, never an admin’s', () => {
    expect(contactOf({ name: ' 曹小姐 ', phone: '0912345678', email: 'a@example.test', role: 'member' })).toEqual({ name: '曹小姐', phone: '0912345678', email: 'a@example.test' });
    expect(contactOf({ name: '訪客', phone: '0911111111', email: '', role: 'guest' })).toEqual({ name: '訪客', phone: '0911111111', email: '' });
    expect(contactOf({ name: '管理員', phone: '0900000000', email: 'admin@example.test', role: 'admin' })).toEqual({ name: '', phone: '', email: '' });
    expect(contactOf(null)).toEqual({ name: '', phone: '', email: '' });
  });
  it('starts from the default address, else the first one', () => {
    expect(defaultAddress<{ id: number; isDefault?: boolean }>([{ id: 1 }, { id: 2, isDefault: true }])?.id).toBe(2);
    expect(defaultAddress<{ id: number; isDefault?: boolean }>([{ id: 1 }, { id: 2 }])?.id).toBe(1);
    expect(defaultAddress([])).toBeUndefined();
  });
});
