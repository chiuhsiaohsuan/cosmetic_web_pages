'use strict';
// Taiwan office-calendar initialization for the points mall review deadlines (2 working days, cross-year).
// Source: 行政院人事行政總處「中華民國政府行政機關辦公日曆表」(data.gov.tw/dataset/14718, 政府資料開放授權條款-第1版).
//
// Offline (no DB):
//   node backend/tools/points-mall-calendar-init.cjs prepare-manifest   write MANIFEST.json once (never overwrites)
//   node backend/tools/points-mall-calendar-init.cjs verify             re-hash raw files, re-parse, compare with MANIFEST
// Database (each is a SEPARATE explicit operation, one transaction, one record file):
//   ... import  --year 2026 --target <schema>@<server_uuid> --actor-id <admin user id> --actor-auth-version <n>
//   ... approve --version-id <id> --target ... --actor-id ... --actor-auth-version ... --source-confirmed
//   ... select  --version-id <id> --expected-revision <0|n> --target ... --actor-id ... --actor-auth-version ...
// Writes go through services/points-mall-calendar-admin (append-only versions, single approval, CAS selection).
// Run DB operations with the operator/DBA account only: the site and mall accounts have SELECT-only on calendar
// tables by design. Passwords are prompted (hidden) and never stored. Nothing here runs automatically.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const Version = require('../services/points-mall-calendar-version');
const Calendar = require('../services/points-mall-review-calendar');
const Admin = require('../services/points-mall-calendar-admin');

const DIR = path.join(__dirname, '../data/points-mall-calendars');
const DATASET = 'https://data.gov.tw/dataset/14718';
const SOURCES = {
  2026: { file: 'raw/2026-115-dgpa.csv', rocYear: 115,
    url: 'https://www.dgpa.gov.tw/FileConversion?filename=dgpa/files/202506/a52331bd-a189-466b-b0f0-cae3062bbf74.csv&nfix=&name=115%e5%b9%b4%e4%b8%ad%e8%8f%af%e6%b0%91%e5%9c%8b%e6%94%bf%e5%ba%9c%e8%a1%8c%e6%94%bf%e6%a9%9f%e9%97%9c%e8%be%a6%e5%85%ac%e6%97%a5%e6%9b%86%e8%a1%a8.csv' },
  2027: { file: 'raw/2027-116-dgpa.csv', rocYear: 116,
    url: 'https://www.dgpa.gov.tw/FileConversion?filename=dgpa/files/202607/f538b1ff-ba60-4c63-9477-10db8e6612d1.csv&nfix=&name=116%e5%b9%b4%e4%b8%ad%e8%8f%af%e6%b0%91%e5%9c%8b%e6%94%bf%e5%ba%9c%e8%a1%8c%e6%94%bf%e6%a9%9f%e9%97%9c%e8%be%a6%e5%85%ac%e6%97%a5%e6%9b%86%e8%a1%a8_utf8bom.csv' },
};
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const need = (ok, msg) => { if (!ok) throw Error('STOP: ' + msg); };

function describe(year) {
  const src = SOURCES[year]; need(src, 'unsupported year ' + year);
  const raw = fs.readFileSync(path.join(DIR, src.file));
  const text = raw.toString('utf8');
  need(Buffer.from(text, 'utf8').equals(raw), year + ' is not exact UTF-8');
  const candidate = Version.prepare(text, year);          // same validation the checkout uses
  const days = Object.values(Calendar.parseOfficialCalendar(text, year).days);
  return { year, rocYear: src.rocYear, file: src.file, sourceUrl: src.url, encoding: raw.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 'UTF-8 with BOM' : 'UTF-8',
    rawSha256: sha(raw), sourceDigest: candidate.sourceDigest, calendarDigest: candidate.calendarDigest,
    days: days.length, workdays: days.filter(Boolean).length, offDays: days.filter(d => !d).length };
}
function crossYearCheck() {
  const cals = Object.keys(SOURCES).map(Number).map(y => Calendar.parseOfficialCalendar(fs.readFileSync(path.join(DIR, SOURCES[y].file), 'utf8'), y));
  // 2026-12-31 (Thu) 09:00 Taipei: 2027-01-01 is a holiday and 01-02/03 a weekend, so the 2nd working day is 2027-01-05.
  const deadline = Calendar.reviewDeadline('2026-12-31T01:00:00.000Z', cals);
  need(deadline === '2027-01-05T15:59:59.000Z', 'cross-year deadline ' + deadline);
  return { submittedAt: '2026-12-31T01:00:00.000Z', reviewDeadline: deadline };
}
function prepareManifest() {
  const file = path.join(DIR, 'MANIFEST.json');
  need(!fs.existsSync(file), 'MANIFEST.json exists; never overwritten');
  const manifest = { dataset: DATASET, publisher: '行政院人事行政總處', title: '中華民國政府行政機關辦公日曆表',
    license: '政府資料開放授權條款-第1版', semantics: '是否放假: 0 = 上班日, 2 = 放假日', downloadedAt: new Date().toISOString(),
    years: Object.keys(SOURCES).map(Number).map(describe), crossYearCheck: crossYearCheck(),
    review: { status: 'pending', reviewer: null, reviewedAt: null,
      note: 'A human reviewer compares the files with the official publication before any DB import. Approval in the DB is a separate, explicit operation.' } };
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return manifest;
}
function verify() {
  const m = JSON.parse(fs.readFileSync(path.join(DIR, 'MANIFEST.json'), 'utf8'));
  for (const recorded of m.years) {
    const now = describe(recorded.year);
    for (const k of ['rawSha256', 'sourceDigest', 'calendarDigest', 'days', 'workdays', 'offDays', 'sourceUrl'])
      need(now[k] === recorded[k], `${recorded.year} ${k} differs from MANIFEST`);
  }
  crossYearCheck();
  return { verified: m.years.map(y => ({ year: y.year, rawSha256: y.rawSha256, calendarDigest: y.calendarDigest })), review: m.review.status };
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; out[k] = v;
  }
  return out;
}
async function database(op, a) {
  need(typeof a.target === 'string' && /^[a-z0-9_]+@[0-9a-f-]{36}$/.test(a.target), '--target <schema>@<server_uuid> required');
  const [schema, uuid] = a.target.split('@');
  const actor = { id: String(a['actor-id'] ?? ''), authVersion: Number(a['actor-auth-version']) };
  need(/^[1-9]\d*$/.test(actor.id) && Number.isSafeInteger(actor.authVersion), '--actor-id and --actor-auth-version required');
  if (op !== 'import') { const m = verify(); need(m, 'manifest'); } else verify();
  const readline = require('node:readline/promises');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const host = (await rl.question('DB host [127.0.0.1]: ')).trim() || '127.0.0.1', port = Number((await rl.question('DB port: ')).trim());
  const user = (await rl.question('Operator DB account (not the site/mall account): ')).trim(); rl.close();
  need(user && !/^cosmetic_v2r?_(app|mall)$/.test(user), 'site/mall accounts are not calendar operators');
  let password = await require('../services/terminal-password')(`${user} password (hidden, memory only): `);
  const mysql = require('mysql2/promise');
  const c = await mysql.createConnection({ host, port, database: schema, user, password, multipleStatements: false,
    supportBigNumbers: true, bigNumberStrings: true, dateStrings: true, timezone: 'Z' });
  password = null;
  const record = { op, target: a.target, actorId: actor.id, at: new Date().toISOString() };
  try {
    const [[id]] = await c.query('SELECT DATABASE() AS db,@@server_uuid AS uuid,@@foreign_key_checks AS fk');
    need(id.db === schema && id.uuid === uuid && Number(id.fk) === 1, 'target mismatch ' + JSON.stringify(id));
    await c.query("SET SESSION time_zone='+00:00'");
    await c.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED'); await c.beginTransaction();
    let result;
    try {
      if (op === 'import') {
        const year = Number(a.year); const d = describe(year);
        result = await Admin.importVersion(c, actor, { year, rawCsv: fs.readFileSync(path.join(DIR, SOURCES[year].file), 'utf8'), sourceUrl: d.sourceUrl }, new Date());
      } else if (op === 'approve') {
        need(a['source-confirmed'] === true, '--source-confirmed is required (reviewer confirmed the official source)');
        const [[v]] = await c.query('SELECT calendar_year AS year,source_sha256 AS s,calendar_sha256 AS k FROM points_mall_calendar_versions WHERE id=?', [String(a['version-id'])]);
        need(v, 'version not found');
        const expected = JSON.parse(fs.readFileSync(path.join(DIR, 'MANIFEST.json'), 'utf8')).years.find(y => y.year === Number(v.year));
        need(expected && expected.sourceDigest === v.s && expected.calendarDigest === v.k, 'DB version does not match the reviewed MANIFEST');
        result = await Admin.approve(c, actor, { versionId: String(a['version-id']), sourceDigest: v.s, calendarDigest: v.k, sourceConfirmed: true }, new Date());
      } else if (op === 'select') {
        need(a['expected-revision'] !== undefined, '--expected-revision required (0 for the first selection)');
        result = await Admin.select(c, actor, { versionId: String(a['version-id']), expectedRevision: String(a['expected-revision']) }, new Date(), crypto.randomUUID());
      } else need(false, 'unknown operation');
      await c.commit();
    } catch (e) { await c.rollback().catch(() => {}); throw e; }
    record.result = result; record.status = 'committed';
    return record;
  } catch (e) { record.status = 'failed'; record.error = e.code || e.message; throw e; }
  finally {
    await c.end().catch(() => {});
    const dir = path.join(DIR, 'records'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${record.at.replace(/[:.]/g, '-')}-${op}.json`), JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
  }
}
async function main(argv = process.argv.slice(2)) {
  const [op, ...rest] = argv;
  if (op === 'prepare-manifest') return prepareManifest();
  if (op === 'verify') return verify();
  if (['import', 'approve', 'select'].includes(op)) return database(op, args(rest));
  throw Error('Usage: prepare-manifest | verify | import | approve | select (see header)');
}
module.exports = { describe, verify, crossYearCheck, SOURCES };
if (require.main === module) main().then(r => console.log(JSON.stringify(r, null, 2)), e => { console.error(e.message); process.exitCode = 1; });
