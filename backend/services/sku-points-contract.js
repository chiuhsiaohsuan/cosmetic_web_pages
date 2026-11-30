'use strict';
const MEMBER_LIMIT_CHECK = `
  (member_limit_unit IS NULL AND per_member_limit IS NULL AND member_limit_scope IS NULL)
  OR (member_limit_unit IS NOT NULL AND member_limit_scope IS NOT NULL
      AND member_limit_scope = 'sku_lifetime'
      AND ((member_limit_unit = 'unlimited' AND per_member_limit IS NULL)
        OR (member_limit_unit IN ('requests','units') AND per_member_limit IS NOT NULL AND per_member_limit > 0)))`;
// Parse the deliberately small CHECK grammar, retaining operator precedence/NULL semantics.
// Unknown syntax fails closed. Parentheses/charset introducers added by MySQL are harmless.
function checkTree(sql) {
  const input = String(sql)
    // The observed MySQL 8.4 escaped introducer representation is valid only
    // for these four reviewed member-limit constants. Retain all logic/NULL guards.
    .replace(/_(?:utf8mb4|ascii|big5)\\'(sku_lifetime|unlimited|requests|units)\\'/g, "'$1'")
    .replace(/`/g, '').replace(/(^|[\s(,=])_[a-z0-9]+(?=')/gi, '$1');
  const tokens = input.match(/'(?:[^']|'')*'|[a-z_][a-z_0-9]*|\d+|[(),=>]/gi) || [];
  if (tokens.join('').toLowerCase() !== input.replace(/\s/g, '').toLowerCase()) throw Error('Unsupported CHECK');
  let at = 0;
  const peek = word => tokens[at]?.toLowerCase() === word;
  const take = word => { if (word && !peek(word)) throw Error('Unexpected CHECK token'); return tokens[at++]; };
  const term = () => {
    if (peek('(')) { take('('); const value = or(); take(')'); return value; }
    const left = take()?.toLowerCase(); if (!left) throw Error('Missing CHECK operand');
    if (peek('is')) { take('is'); const not = peek('not'); if (not) take('not'); take('null'); return ['is', left, not ? 'not-null' : 'null']; }
    if (peek('in')) { take('in'); take('('); const values = [take()]; while (peek(',')) { take(','); values.push(take()); } take(')'); return ['in', left, ...values.sort()]; }
    const op = take(); if (!['=', '>'].includes(op)) throw Error('Unsupported CHECK operator');
    const right = take(); if (!right) throw Error('Missing CHECK operand'); return [op, left, right];
  };
  const combine = (op, values) => {
    const flat = values.flatMap(v => v[0] === op ? v.slice(1) : [v]);
    return flat.length === 1 ? flat[0] : [op, ...flat.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))];
  };
  const and = () => { const values = [term()]; while (peek('and')) { take('and'); values.push(term()); } return combine('and', values); };
  const or = () => { const values = [and()]; while (peek('or')) { take('or'); values.push(and()); } return combine('or', values); };
  const tree = or(); if (at !== tokens.length) throw Error('Trailing CHECK'); return tree;
}
function validMemberLimitCheck(sql) {
  try { return JSON.stringify(checkTree(sql)) === JSON.stringify(checkTree(MEMBER_LIMIT_CHECK)); } catch { return false; }
}
module.exports = { MEMBER_LIMIT_CHECK, validMemberLimitCheck, checkTree };
