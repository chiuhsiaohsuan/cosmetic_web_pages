import policy from '../../../shared/email-policy.json';
export const EMAIL_MAX_LENGTH = policy.maxLength;
const pattern = new RegExp(policy.pattern);
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) return null;
  const email = value.trim().toLowerCase();
  return email.length <= EMAIL_MAX_LENGTH && pattern.test(email) && !email.includes('..')
    ? email
    : null;
}
