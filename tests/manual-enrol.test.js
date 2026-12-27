'use strict';
// End-to-end test of admin manual enrolment. Runs the real server in file mode on a throw-away copy of the project.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawn, spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'enrol-'));
fs.cpSync(path.join(root, 'server'), path.join(tmp, 'server'), { recursive: true, filter: f => path.basename(f) !== 'data' });
fs.cpSync(path.join(root, 'public'), path.join(tmp, 'public'), { recursive: true });
fs.symlinkSync(path.join(root, 'node_modules'), path.join(tmp, 'node_modules'), 'dir');
const PORT = 3900 + Math.floor(Math.random() * 90), BASE = 'http://localhost:' + PORT;
const env = Object.assign({}, process.env, { PORT: String(PORT), SUPABASE_URL: '', RESEND_API_KEY: '' });
const app = path.join(tmp, 'server/server.js');
assert.equal(spawnSync('node', [app, '--create-admin', 'admin@test.ng', 'password123', 'Boss'], { env }).status, 0);
const child = spawn('node', [app], { env, stdio: 'ignore' });

async function call(cookie, method, url, body) {
  const res = await fetch(BASE + url, { method, headers: Object.assign({ Origin: BASE, 'Content-Type': 'application/json' }, cookie ? { Cookie: cookie } : {}), body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})), cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}
(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/courses'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  const admin = (await call('', 'POST', '/api/staff/login', { email: 'admin@test.ng', password: 'password123' })).cookie;
  const signup = async n => { const r = await call('', 'POST', '/api/auth/signup', { name: 'Student ' + n, email: `s${n}@test.ng`, password: 'password123', whatsapp: '0803123456' + n }); assert.equal(r.status, 201, r.body.error); return { id: r.body.user.id, cookie: r.cookie }; };
  const a = await signup(1), b = await signup(2), c = await signup(3);
  const course = (await call('', 'GET', '/api/courses')).body.courses.find(x => x.price >= 30000 && !x.comingSoon);
  assert.ok(course, 'a paid course exists');
  const opts = (await call(admin, 'GET', `/api/staff/enrolments/options?userId=${a.id}&courseId=${course.id}`)).body;
  const total = opts.priceNaira, base = { courseId: course.id, totalNaira: total, method: 'cash', confirmed: true };
  const enrol = body => call(admin, 'POST', '/api/staff/enrolments', Object.assign({}, base, body));
  const access = async s => (await call(s.cookie, 'GET', '/api/me/plans')).body.plans;

  // only admins
  assert.equal((await call(a.cookie, 'POST', '/api/staff/enrolments', Object.assign({ userId: a.id, mode: 'full' }, base))).status, 403);
  // validation
  assert.equal((await enrol({ userId: a.id, mode: 'full', confirmed: false })).status, 400);
  assert.equal((await enrol({ userId: a.id, mode: 'full', totalNaira: total - 1000 })).status, 400, 'a discount needs a reason');
  assert.equal((await enrol({ userId: a.id, mode: 'full', receivedOn: '2999-01-01' })).status, 400);
  const rows = opts.schedules[2];
  assert.equal((await enrol({ userId: a.id, mode: 'installment', paidCount: 2, schedule: rows })).status, 400);
  assert.equal((await enrol({ userId: a.id, mode: 'installment', paidCount: 1, schedule: [rows[0], Object.assign({}, rows[1], { amountNaira: 1 })] })).status, 400, 'must add up');

  // full
  let r = await enrol({ userId: a.id, mode: 'full', bankRef: 'TRX-1' });
  assert.equal(r.status, 201, r.body.error); assert.equal(r.body.enrolment.balanceNaira, 0);
  assert.equal((await enrol({ userId: a.id, mode: 'full' })).status, 409, 'no double enrolment');
  assert.equal((await enrol({ userId: b.id, mode: 'full', bankRef: 'trx-1' })).status, 409, 'reference used once');

  // installments, then reverse
  r = await enrol({ userId: b.id, mode: 'installment', paidCount: 1, schedule: rows });
  assert.equal(r.status, 201, r.body.error); assert.equal(r.body.enrolment.paidNaira, rows[0].amountNaira);
  assert.equal((await access(b))[0].balanceNaira, rows[1].amountNaira);
  const rid = r.body.enrolment.id;
  assert.equal((await call(admin, 'POST', `/api/staff/enrolments/${rid}/reverse`, { reason: 'wrong student' })).status, 200);
  assert.equal((await access(b))[0].status, 'cancelled');
  const pays = (await call(admin, 'GET', '/api/staff/payments')).body.payments;
  assert.equal(pays.filter(p => p.studentEmail === 's2@test.ng' && p.status === 'voided').length, 1);

  // part payment, then a further part payment, after which reversal is refused
  const due = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
  r = await enrol({ userId: c.id, mode: 'part', schedule: [{ amountNaira: 10000 }, { amountNaira: total - 10000, dueOn: due }] });
  assert.equal(r.status, 201, r.body.error);
  let plan = (await access(c))[0];
  assert.equal(plan.paidNaira, 10000);
  const record = amountNaira => call(admin, 'PATCH', '/api/staff/plans/' + plan.id, { action: 'record', amountNaira });
  assert.equal((await record(total)).status, 400, 'more than the next payment');
  assert.equal((await record(5000)).status, 200);
  plan = (await access(c))[0];
  assert.equal(plan.paidNaira, 15000); assert.equal(plan.count, 3); assert.equal(plan.balanceNaira, total - 15000);
  assert.deepEqual(plan.schedule.map(s => s.no), [1, 2, 3]);
  assert.equal((await call(admin, 'POST', `/api/staff/enrolments/${r.body.enrolment.id}/reverse`, { reason: 'test reason' })).status, 409);
  assert.equal((await record(total - 15000)).status, 200);
  assert.equal((await access(c))[0].status, 'completed');
  console.log('manual enrolment tests passed');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => { child.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });
