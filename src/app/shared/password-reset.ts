export function validResetToken(value:unknown):value is string{return typeof value==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(value);}
export function validResetPassword(value:unknown):value is string{return typeof value==='string'&&Array.from(value).length>=8&&new TextEncoder().encode(value).length<=72;}
