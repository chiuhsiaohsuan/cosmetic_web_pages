import { RecipientAddress } from '../member/member-api';

/**
 * The signed-in buyer's own name, phone and Email, used to start contact / recipient fields so they need not
 * be typed again. Guest buyers get what they entered when starting a guest checkout (no Email in their session);
 * admins and signed-out visitors get nothing. Every field stays editable.
 */
export function contactOf(user: { name?: unknown; phone?: unknown; email?: unknown; role?: unknown } | null | undefined) {
  if (!user || user.role === 'admin') return { name: '', phone: '', email: '' };
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  return { name: text(user.name), phone: text(user.phone), email: text(user.email) };
}

/** The address to start from: the default one, else the first saved one. */
export function defaultAddress<T extends Pick<RecipientAddress, 'isDefault'>>(list: readonly T[]): T | undefined {
  return list.find((a) => a.isDefault) ?? list[0];
}
