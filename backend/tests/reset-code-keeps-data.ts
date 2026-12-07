/* An admin code reset must change ONLY the sign-in code: the person's songs and progress stay exactly as they were. Runs in memory (no DATABASE_URL). */
delete process.env.DATABASE_URL;
const A = await import('../src/accounts.js');
const fail = (m: string) => { console.error('FAIL: ' + m); process.exit(1); };
const r = await A.register('Sky', 'old1'); const id = A.verifyToken(r.token) as string; if (!id) fail('no account');
const data: any = { 'majick-profiles': JSON.stringify([{ id: 'p1', name: 'Sky' }]), 'music-p1-x:mjk-sw': JSON.stringify({ songs: [{ id: 's1', title: 'Hearing test song', at: 5 }], cur: 's1' }), 'music-p1-level': '7' };
await A.saveState(id, data);
const before = JSON.stringify((await A.loadState(id)).data);
if (!(await A.setCode('  SKY ', 'new2'))) fail('reset did not find Sky by name (case/spaces)');
if (await A.setCode('nobody', 'new2')) fail('reset claimed an account that does not exist');
const after = JSON.stringify((await A.loadState(id)).data);
if (before !== after) fail('songs/progress changed after a code reset');
if (!after.includes('Hearing test song') || !after.includes('"7"')) fail('song or level missing after reset');
try { await A.login('sky', 'old1'); fail('old code still works'); } catch (e: any) { if (e?.status !== 401) throw e; }
const l = await A.login('sky', 'new2'); if (A.verifyToken(l.token) !== id) fail('new code signed into a different account');
if (!(await A.similarNames('sk')).includes('sky')) fail('similar names did not find sky');
console.log('PASS: reset changes only the code — songs and progress untouched'); process.exit(0);
