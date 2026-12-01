import { validatePointsSummary } from './points';
describe('trusted integer points presentation',()=>{
  const summary={pending:19,available:39,debt:0,expiredAwaitingWriteOff:0,
    expiring:{within30:0,within7:0,nextExpiryDate:null},lifetime:{redeemed:0,expired:0,revoked:0},timeZone:'Asia/Taipei',asOf:'2026-11-07T00:00:00Z'};
  it('displays server integer points without converting to currency or deriving from cart totals',()=>{
    expect(validatePointsSummary(summary)).toBe(summary);
    for(const available of [19.99,-1,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])
      expect(()=>validatePointsSummary({...summary,available})).toThrow();
  });
});
