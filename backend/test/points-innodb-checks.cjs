'use strict';
// Pure helpers for the points InnoDB acceptance runner. No database access: they only judge text that
// MySQL returned, so their behavior can be unit tested without an instance.
const SYSTEM_VISIBLE = ['information_schema', 'performance_schema'];

const rowText = r => (typeof r === 'string' ? r : Object.values(r ?? {})[0]);
const unquote = s => s.replace(/`/g, '').replace(/\\([_%])/g, '$1');

function splitTop(list) {
  const parts = []; let depth = 0, cur = '';
  for (const ch of list) {
    if (ch === '(') depth++; if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

// Equivalent spellings only: whitespace, backticks and column order inside UPDATE (...) are normalized.
function normPriv(p) {
  const m = p.replace(/`/g, '').replace(/\s+/g, ' ').trim().match(/^([A-Z ]+?)\s*(?:\(([^)]*)\))?$/);
  if (!m) return p.trim();
  const cols = m[2] === undefined ? '' : ' (' + m[2].split(',').map(s => s.trim()).filter(Boolean).sort().join(', ') + ')';
  return m[1].trim().toUpperCase() + cols;
}

function parseGrant(line) {
  const m = String(line).trim().match(/^GRANT\s+([^]+?)\s+ON\s+([^]+?)\s+TO\s+([^]+?)(\s+WITH GRANT OPTION)?$/i);
  if (!m) return null;
  const target = m[2].trim(), dot = target.match(/^(`[^`]*`|[^.`]+)\.(`[^`]*`|\*)$/);
  return { privs: splitTop(m[1]).map(normPriv), db: dot ? unquote(dot[1]) : unquote(target), table: dot ? (dot[2] === '*' ? '*' : unquote(dot[2])) : '*', grantOption: !!m[4] };
}

function collect(rows) {
  const problems = [], byTable = {}, parsed = [];
  for (const raw of rows) {
    const text = rowText(raw), g = typeof text === 'string' ? parseGrant(text) : null;
    if (!g) { problems.push('unparseable grant row: ' + String(text).slice(0, 120)); continue; }
    parsed.push(g);
  }
  return { problems, byTable, parsed };
}

// Compares SHOW GRANTS rows with the expected table => "PRIV, PRIV (cols)" map. Anything missing,
// extra, global, database-wide, on another schema, or with GRANT OPTION is a problem.
function compareGrants(rows, wanted, db) {
  const { problems, parsed } = collect(rows), got = {};
  for (const g of parsed) {
    const where = g.db + '.' + g.table;
    if (g.grantOption) problems.push('GRANT OPTION on ' + where);
    if (g.db === '*') {
      if (g.privs.some(p => p !== 'USAGE')) problems.push('global privilege: ' + g.privs.join(', '));
      continue;
    }
    if (g.db !== db) { problems.push('grant on another schema: ' + where); continue; }
    if (g.table === '*') { problems.push('database-wide grant: ' + where); continue; }
    (got[g.table] ??= []).push(...g.privs);
  }
  for (const [t, spec] of Object.entries(wanted)) {
    const want = splitTop(spec).map(normPriv).sort(), have = (got[t] ?? []).sort();
    for (const p of want) if (!have.includes(p)) problems.push('missing ' + t + ': ' + p);
    for (const p of have) if (!want.includes(p)) problems.push('extra ' + t + ': ' + p);
  }
  for (const t of Object.keys(got)) if (!(t in wanted)) problems.push('unexpected table grant: ' + t);
  return problems;
}

function compareReadonlyGrants(rows, tables, db) {
  return compareGrants(rows, Object.fromEntries(tables.map(t => [t, 'SELECT'])), db);
}

// MySQL always shows information_schema / performance_schema; they are not a privilege.
// Any other visible schema (mysql, sys, another application database) is a problem.
function checkVisibleDatabases(rows, db) {
  const names = rows.map(r => String(rowText(r)).toLowerCase()), problems = [];
  if (!names.includes(db.toLowerCase())) problems.push('own database not visible');
  for (const n of names) if (n !== db.toLowerCase() && !SYSTEM_VISIBLE.includes(n)) problems.push('unexpected visible schema: ' + n);
  return problems;
}

function parseOnly(args, known) {
  const arg = args.find(a => a.startsWith('--only='));
  if (!arg) return null;
  const list = arg.slice(7).split(',').map(s => s.trim()).filter(Boolean);
  if (!list.length || new Set(list).size !== list.length) throw new Error('invalid --only list');
  for (const n of list) if (!known.includes(n)) throw new Error('unknown scenario: ' + n);
  return known.filter(n => list.includes(n));
}

module.exports = { normPriv, parseGrant, compareGrants, compareReadonlyGrants, checkVisibleDatabases, parseOnly, SYSTEM_VISIBLE };
