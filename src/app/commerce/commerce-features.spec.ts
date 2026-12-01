import { commerceReleaseReady } from './commerce-features';

describe('commerce release capabilities', () => {
  it('accepts the current enabled policy and rejects older or unavailable policies', () => {
    expect(commerceReleaseReady({ enabled: true, policyVersion: 'commerce-completion-8d-v2' })).toBe(true);
    for (const value of [
      null, {}, { enabled: false, policyVersion: 'commerce-completion-8d-v2' },
      { enabled: true, policyVersion: 'commerce-completion-7d-v1' },
    ]) expect(commerceReleaseReady(value)).toBe(false);
  });
});
