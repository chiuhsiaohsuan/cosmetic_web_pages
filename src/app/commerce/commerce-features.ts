import { InjectionToken } from '@angular/core';
export const COMMERCE_RELEASE_UI = new InjectionToken<boolean>('COMMERCE_RELEASE_UI', { providedIn: 'root', factory: () => false });

interface ReleaseCapabilities {
  enabled: true;
  policyVersion: 'commerce-completion-8d-v2';
  profile?: unknown;
  addresses?: unknown;
  emailChange?: unknown;
  // Optional legacy modules must be advertised by the server composition before probing.
  legacyMallShipping?: unknown;
  legacyMallRefundCases?: unknown;
}

export function commerceReleaseReady(value: unknown): value is ReleaseCapabilities {
  if (!value || typeof value !== 'object') return false;
  const cap = value as Record<string, unknown>;
  return cap['enabled'] === true && cap['policyVersion'] === 'commerce-completion-8d-v2';
}
