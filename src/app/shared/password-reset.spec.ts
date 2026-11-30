import { validResetPassword } from './password-reset';
describe('Unified password policy',()=>{
  it('counts Unicode characters and enforces UTF-8 bytes independently',()=>{
    for(const value of ['12345678','a'.repeat(72),'密'.repeat(24),'😀'.repeat(8)]) expect(validResetPassword(value)).toBe(true);
    for(const value of ['1234567','a'.repeat(73),'密'.repeat(25),'😀'.repeat(7),null,{}]) expect(validResetPassword(value)).toBe(false);
  });
});
