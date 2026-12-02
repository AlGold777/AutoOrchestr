'use strict';
const test = require('node:test');
const assert = require('node:assert');
const api = require('../disput/thecycle/circle-policy.js');
const procedure = [{ id: 'p1', check: 'a' }, { id: 'p2', check: 'b' }];
const ans = (verdict, r1, r2) => JSON.stringify({ verdict, checks: [{ id: 'p1', result: r1, evidence: 'e', ...(r1 === 'FAIL' ? { counterexample: { input: 'x=2', expected: '4', actual: '3' } } : {}) }, { id: 'p2', result: r2, evidence: 'e', ...(r2 === 'FAIL' ? { counterexample: { input: 'x=2', expected: '4', actual: '3' } } : {}) }], limitations: [] });
const run = (v, a, b) => api.parseVerification(ans(v, a, b), { procedure, independence: 'DIFFERENT_MODEL' });

test('SUPPORTED без PASS -> INSUFFICIENT с пометкой', () => {
  const r = run('SUPPORTED', 'FAIL', 'FAIL');
  assert.equal(r.verdict, 'INSUFFICIENT');
  assert.ok(r.downgrades.includes('SUPPORTED без проверки PASS'));
});
test('SUPPORTED с PASS и FAIL остаётся, пометка частичной обоснованности с id', () => {
  const r = run('SUPPORTED', 'PASS', 'FAIL');
  assert.equal(r.verdict, 'SUPPORTED');
  assert.deepEqual(r.downgrades, []);
  assert.ok(r.limitations.some(l => l.includes('частично обосновано') && l.includes('p2')));
});
test('CONTRADICTED без FAIL -> INSUFFICIENT с пометкой', () => {
  const r = run('CONTRADICTED', 'PASS', 'PASS');
  assert.equal(r.verdict, 'INSUFFICIENT');
  assert.ok(r.downgrades.includes('CONTRADICTED без проверки FAIL'));
});
test('согласованные вердикты не меняются', () => {
  assert.equal(run('SUPPORTED', 'PASS', 'PASS').verdict, 'SUPPORTED');
  assert.equal(run('CONTRADICTED', 'FAIL', 'PASS').verdict, 'CONTRADICTED');
  assert.equal(run('VERIFIED', 'PASS', 'PASS').verdict, 'VERIFIED');
  assert.equal(run('VERIFIED', 'PASS', 'FAIL').verdict, 'INSUFFICIENT');
});
test('правило вердикта есть в запросе проверяющего', () => {
  assert.match(api.buildVerifierTask({ task: 't', claim: 'c', procedure }), /SUPPORTED требует хотя бы одной проверки PASS/);
});
