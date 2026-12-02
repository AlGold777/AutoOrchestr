'use strict';
// P7: проверка Claim и проверка полноты задачи разделены. Полнота хранится отдельно и не меняет вердикт Claim.
const test = require('node:test');
const assert = require('node:assert/strict');
const { closePartial, fixture, json } = require('./thecycle-g3-fixture.js');
const policyApi = require('../disput/thecycle/circle-policy.js');
const { parseVerification, buildVerifierTask, verificationText, ANALYST_PROMPT } = policyApi;
const REF = 'cycle=1 step=1 model=GPT';
const proc = [{ id: 'p1', check: 'пересчитать' }];
const p1 = { id: 'p1', result: 'PASS', evidence: 'e1' };
const opt = { procedure: proc, independence: 'FRESH_TAB_OTHER_MODEL' };
const answer = (extra = {}, v = 'VERIFIED', checks = [p1]) => json({ verdict: v, checks, limitations: [], ...extra });
const work = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }] }] };
const claim = 'x=1';
const kn = { claims: [{ id: 'k1', rev: 1, statement: claim, status: 'CANDIDATE', basisRefs: [] }, { id: 'k2', rev: 1, statement: 'список целиком', status: 'CANDIDATE', basisRefs: [] }] };
const sup = { bases: [{ id: 'b2', kind: 'EXPERT_CONFIRMATION', ref: { cycleId: 3, step: 1, model: 'Claude' }, provenance: { model: 'Claude', role: 'verify' } }],
  claims: [{ id: 'k1', rev: 2, statement: claim, status: 'SUPPORTED', basisRefs: ['b2'] }] };
const verify = json({ action: 'VERIFY', reason: 'r', refs: [REF], claim, procedure: proc, knowledge: kn });
const complete = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: sup });
const run = async (verifierAnswer, { partial = false } = {}) => {
  const x = await fixture({ models: ['GPT', 'Claude', 'Qwen'], workSchema: work, analystAnswers: [verify, complete], verifierAnswers: [verifierAnswer] });
  const started = await x.runner.start({ task: 'Solve the whole task', maxCalls: 20 });
  const r = partial ? await closePartial(x.runner, started) : started;
  return { x, r, rec: async () => (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord };
};

test('P7: VERIFIED возможен без COVERS_TASK в procedure; запрос проверяющему не содержит служебной проверки', async () => {
  const { x, r, rec } = await run(answer({ coverage: { result: 'PASS', evidence: 'всё' } }));
  assert.deepEqual((await rec()).procedure.map((p) => p.id), ['p1']);
  assert.equal((await rec()).verdict, 'VERIFIED');
  assert.doesNotMatch(x.sent.find((s) => s.text.includes('независимый проверяющий')).text, /COVERS_TASK/);
  assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
});

test('P7: FAIL покрытия не опровергает и не понижает Claim; итог PARTIAL', async () => {
  const { r, rec } = await run(answer({ coverage: { result: 'FAIL', evidence: 'только часть' } }), { partial: true });
  assert.equal((await rec()).verdict, 'VERIFIED');
  assert.equal((await rec()).coverage, 'FAIL');
  assert.equal(r.state.finalStatus, 'PARTIAL');
});

test('P7: VERIFIED_SOLUTION требует отдельного coverage PASS: без блока — NOT_CHECKED и PARTIAL', async () => {
  const { r, rec } = await run(answer(), { partial: true });
  assert.equal((await rec()).verdict, 'VERIFIED');
  assert.equal((await rec()).coverage, 'NOT_CHECKED');
  assert.equal(r.state.finalStatus, 'PARTIAL');
});

test('P7: VERIFIED_SOLUTION перечисляет остальные непроверенные утверждения в unverifiedParts', async () => {
  const { r } = await run(answer({ coverage: { result: 'PASS', evidence: 'всё' } }));
  assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
  const pub = r.state.finalPublication;
  assert.deepEqual(pub.composedFrom.map((e) => e.claimId), ['k1']);
  assert.deepEqual(pub.unverifiedParts.map((u) => u.id), ['k2']);
});

test('P7: parseVerification — coverage отдельно от checks и verdict', () => {
  const ok = parseVerification(answer({ coverage: { result: 'FAIL', evidence: 'часть' } }), opt);
  assert.equal(ok.verdict, 'VERIFIED'); assert.equal(ok.coverage.result, 'FAIL');
  assert.equal(parseVerification(answer(), opt).coverage.result, 'NOT_CHECKED');
  // кривой блок полноты не ломает вердикт, а только оставляет NOT_CHECKED
  const bad = parseVerification(answer({ coverage: 'PASS' }), opt);
  assert.equal(bad.verdict, 'VERIFIED'); assert.equal(bad.coverage.result, 'NOT_CHECKED'); assert.match(bad.downgrades.join(), /coverage/);
  // PASS полноты без evidence не засчитывается
  assert.equal(parseVerification(answer({ coverage: { result: 'PASS', evidence: ' ' } }), opt).coverage.result, 'NOT_CHECKED');
});

test('P7: CONTRADICTED только по проверкам самой процедуры; FAIL покрытия его не даёт', () => {
  const noFail = parseVerification(answer({ coverage: { result: 'FAIL', evidence: 'x' } }, 'CONTRADICTED'), opt);
  assert.equal(noFail.verdict, 'INSUFFICIENT'); assert.match(noFail.downgrades.join(), /CONTRADICTED без проверки FAIL/);
  const real = parseVerification(answer({ coverage: { result: 'PASS', evidence: 'x' } }, 'CONTRADICTED', [{ id: 'p1', result: 'FAIL', evidence: 'контрпример', counterexample: { input: 'x=2', expected: '4', actual: '3' } }]), opt);
  assert.equal(real.verdict, 'CONTRADICTED');
});

test('P7: старая запись с COVERS_TASK внутри checks не даёт покрытия; запрос и текст записи', () => {
  const old = parseVerification(json({ verdict: 'VERIFIED', checks: [p1, { id: 'COVERS_TASK', result: 'PASS', evidence: 'c' }], limitations: [] }), opt);
  assert.equal(old.verdict, 'INSUFFICIENT'); // чужого id в procedure больше нет
  assert.match(buildVerifierTask({ task: 'T', claim: 'C', procedure: proc }), /coverage/);
  assert.match(verificationText({ verdict: 'VERIFIED', independence: 'X', claim: 'C', checks: [p1], limitations: [], coverage: 'FAIL', coverageEvidence: 'часть' }), /полнота совокупного решения \(отдельно от утверждения\): FAIL — часть/);
});

test('P7: правило атомарности перенесено в раздел ЗНАНИЯ запроса аналитику', () => {
  const i = ANALYST_PROMPT.indexOf('ЗНАНИЯ.');
  assert.ok(i > 0);
  assert.match(ANALYST_PROMPT.slice(i, i + 300), /число, список, оптимум — отдельные утверждения/);
  assert.equal(ANALYST_PROMPT.split('число, список, оптимум').length, 2);
});

test('P7: старая запись (COVERS_TASK PASS в checks, без coverage) не даёт VERIFIED_SOLUTION; состояние читается', async () => {
  const strip = (store) => {
    const out = {};
    for (const k of Object.keys(store)) out[k] = typeof store[k] === 'function' ? store[k].bind(store) : store[k];
    out.getPacket = async (...a) => {
      const p = await store.getPacket(...a);
      if (!p?.decision?.detail?.verificationRecord) return p;
      const q = JSON.parse(JSON.stringify(p)), r = q.decision.detail.verificationRecord;
      delete r.coverage; delete r.coverageEvidence; delete r.method; delete r.scope;
      r.checks.push({ id: 'COVERS_TASK', result: 'PASS', evidence: 'c' });
      return q;
    };
    return out;
  };
  const x = await fixture({ models: ['GPT', 'Claude', 'Qwen'], workSchema: work, analystAnswers: [verify, complete], verifierAnswers: [answer({ coverage: { result: 'PASS', evidence: 'всё' } })], storeWrap: strip });
  const r = await x.runner.start({ task: 'Solve the whole task', maxCalls: 20 });
  assert.equal(r.state.phase, 'PAUSED');
  assert.equal(r.state.lastDecision.reason, 'PARTIAL_COMPLETE');
  assert.notEqual(r.state.finalStatus, 'VERIFIED_SOLUTION');
  const closed = await x.runner.resolveUnknown(r.researchId, 'close');
  assert.equal(closed.state.finalStatus, 'PARTIAL');
  const old = await x.store.getPacket(r.researchId, 3);
  assert.equal(old.status, 'RECORDED_RESULT');
});

test('P7: запись проверки хранит method и scope; старая запись без method читается как UNKNOWN_LEGACY_METHOD', async () => {
  const { rec } = await run(answer({ coverage: { result: 'PASS', evidence: 'всё' } }));
  const r = await rec();
  assert.equal(r.method, 'TARGETED_AUDIT'); assert.equal(r.scope, 'CLAIM');
  assert.equal(policyApi.methodOf({ verdict: 'VERIFIED' }), 'UNKNOWN_LEGACY_METHOD');
  assert.equal(policyApi.methodOf({ method: 'INDEPENDENT_REPRODUCTION' }), 'INDEPENDENT_REPRODUCTION');
  assert.match(verificationText({ verdict: 'VERIFIED', independence: 'X', claim: 'C', checks: [p1], limitations: [] }), /метод: UNKNOWN_LEGACY_METHOD, область: UNKNOWN/);
});

test('P7-R1: утверждение, добавленное после оценки полноты, не даёт VERIFIED_SOLUTION', async () => {
  const kn1 = { claims: [{ id: 'k1', rev: 1, statement: claim, status: 'CANDIDATE', basisRefs: [] }] };
  const v = json({ action: 'VERIFY', reason: 'r', refs: [REF], claim, procedure: proc, knowledge: kn1 });
  const late = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: { ...sup, claims: [...sup.claims, { id: 'k3', rev: 1, statement: 'позже', status: 'CANDIDATE', basisRefs: [] }] } });
  const x = await fixture({ models: ['GPT', 'Claude', 'Qwen'], workSchema: work, analystAnswers: [v, late], verifierAnswers: [answer({ coverage: { result: 'PASS', evidence: 'всё' } })] });
  const r = await x.runner.start({ task: 'Solve the whole task', maxCalls: 20 });
  assert.notEqual(r.state.finalStatus, 'VERIFIED_SOLUTION');
});
