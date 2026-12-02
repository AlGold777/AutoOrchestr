'use strict';
// R01–R05 of the G3 code review: no false VERIFIED_SOLUTION, no lost verdict, no reference to an unaccepted answer.
// R04 lives in thecycle-g3-policy.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { closePartial, fixture, json, isAnalyst, isVerifier } = require('./thecycle-g3-fixture.js');
const policyApi = require('../disput/thecycle/circle-policy.js');
const { parseDecision, parseVerification, COVERS_TASK, VERIFIER_PROMPT } = policyApi;
const REF = 'cycle=1 step=1 model=GPT';
const proc = [{ id: 'p1', check: 'пересчитать' }];
const p1 = { id: 'p1', result: 'PASS', evidence: 'e1' };
const cover = (result = 'PASS') => ({ result, evidence: 'охват' });
const verdict = (v, checks = [p1], limitations = [], coverage = cover()) => json({ verdict: v, checks, limitations, coverage });
// F1: при VERIFY утверждение — кандидат; SUPPORTED выставляется после проверки со ссылкой на цикл verify (3).
const sup = (claim) => ({ bases: [{ id: 'b2', kind: 'EXPERT_CONFIRMATION', ref: { cycleId: 3, step: 1, model: 'Claude' }, provenance: { model: 'Claude', role: 'verify' } }], claims: [{ id: 'k1', rev: 2, statement: claim, status: 'SUPPORTED', basisRefs: ['b2'] }] });
const kn = (claim) => ({ claims: [{ id: 'k1', rev: 1, statement: claim, status: 'CANDIDATE', basisRefs: [] }] });
const verify = (procedure = proc, claim = 'часть задачи решена') => json({ action: 'VERIFY', reason: 'r', refs: [REF], claim, procedure, knowledge: kn(claim) });
const complete = json({ action: 'COMPLETE', reason: 'ok', refs: [REF] });
const completeK = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: sup('часть задачи решена') });
const cont = json({ action: 'CONTINUE', reason: 'ещё', refs: [REF] });
const work = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }] }] };
const THREE = ['GPT', 'Claude', 'Qwen'];
// partial: сценарий кончается COMPLETE без доказанной проверки — пауза PARTIAL_COMPLETE видна явно, затем владелец закрывает.
const run = async (analystAnswers, verifierAnswers, { partial = false, ...options } = {}) => {
  const x = await fixture({ models: THREE, workSchema: work, analystAnswers, verifierAnswers });
  const started = await x.runner.start({ task: 'Solve the whole task', maxCalls: 20, ...options });
  const r = partial ? await closePartial(x.runner, started) : started;
  return { x, r, rec: async () => (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord };
};

test('R01 (P7): procedure is the analyst\'s own; coverage is a separate block, the verifier sees it with the original task', async () => {
  const { x, r, rec } = await run([verify(), completeK], [verdict('VERIFIED')]);
  const sent = x.sent.find((s) => isVerifier(s.text)).text;
  assert.match(sent, /ИСХОДНАЯ ЗАДАЧА:\nSolve the whole task/);
  assert.doesNotMatch(sent, /COVERS_TASK/);
  assert.match(sent, /coverage/);
  assert.deepEqual((await rec()).procedure.map((p) => p.id), ['p1']);
  assert.equal((await rec()).coverage, 'PASS');
  assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
});

test('R01 (P7): coverage FAIL or missing does not change the claim verdict; the final is PARTIAL', async () => {
  for (const [cov, expected] of [[{ result: 'FAIL', evidence: 'часть' }, 'FAIL'], [undefined, 'NOT_CHECKED']]) {
    const answer = json({ verdict: 'VERIFIED', checks: [p1], limitations: [], ...(cov ? { coverage: cov } : {}) });
    const { r, rec } = await run([verify(), complete], [answer], { partial: true });
    assert.equal((await rec()).verdict, 'VERIFIED');
    assert.equal((await rec()).coverage, expected);
    assert.equal(r.state.phase, 'COMPLETED'); assert.equal(r.state.finalStatus, 'PARTIAL');
  }
});

const opt = { procedure: proc, independence: 'FRESH_TAB_OTHER_MODEL' };
const one = (check, limitations = [], v = 'VERIFIED') => parseVerification(json({ verdict: v, checks: [check], limitations }), opt);

test('R02: PASS with empty evidence is a defect: INSUFFICIENT', () => {
  for (const evidence of ['', '  \n ']) {
    for (const v of ['VERIFIED', 'SUPPORTED']) {
      const res = one({ ...p1, evidence }, [], v);
      assert.equal(res.verdict, 'INSUFFICIENT'); assert.match(res.downgrades.join('\n'), /без evidence/);
    }
  }
  // P7-R1 (P1): пустой FAIL больше не опровергает — нужен конкретный контрпример.
  assert.equal(one({ id: 'p1', result: 'FAIL', evidence: '' }, [], 'CONTRADICTED').verdict, 'INSUFFICIENT');
  assert.equal(one({ id: 'p1', result: 'FAIL', evidence: 'контрпример x=2', counterexample: { input: 'x=2', expected: '4', actual: '3' } }, [], 'CONTRADICTED').verdict, 'CONTRADICTED');
});

test('R02: PASS evidence is checked as stored, after the 1000-character cut', () => {
  const res = one({ ...p1, evidence: ' '.repeat(1000) + 'proof' });
  assert.equal(res.verdict, 'INSUFFICIENT'); assert.match(res.downgrades.join('\n'), /без evidence/);
});

test('R02: VERIFIED with limitations is lowered to SUPPORTED; other verdicts stay', async () => {
  const res = one(p1, ['проверен только частный случай']);
  assert.equal(res.verdict, 'SUPPORTED'); assert.match(res.downgrades.join('\n'), /limitations/);
  assert.equal(one(p1).verdict, 'VERIFIED');
  assert.equal(one(p1, ['x'], 'INSUFFICIENT').verdict, 'INSUFFICIENT');
  assert.match(VERIFIER_PROMPT, /только существенные ограничения/);
  const { r } = await run([verify(), complete], [verdict('VERIFIED', [p1], ['только частный случай'])], { partial: true });
  assert.equal(r.state.finalStatus, 'PARTIAL');
});

const BLOCK = /\[CIRCLE: latest independent verification[^\n]*\]\n(?:[^\n]*\n)*?вердикт: (\w+)/;
const workPrompts = (x) => x.sent.filter((s) => !isAnalyst(s.text) && !isVerifier(s.text)).map((s) => s.text);

test('R03: a CONTRADICTED verdict reaches the next work cycle, whole, and stays until a newer check', async () => {
  const two = { ...work, steps: [...work.steps, { ref: 'r2', kind: 'round', input: 'previous', models: [{ name: 'GPT' }] }] };
  for (const [task, workSchema] of [['Solve the whole task', work], ['[CIRCLE_CONTEXT: latest-summary]\nSolve the whole task', two]]) {
    const evidence = 'контрпример x=2 ' + 'z'.repeat(900);
    const contradicted = verdict('CONTRADICTED', [{ id: 'p1', result: 'FAIL', evidence, counterexample: { input: 'x=2', expected: '4', actual: '3' } }], [], cover('FAIL'));
    const x = await fixture({ models: THREE, workSchema, analystAnswers: [verify(), cont, cont, verify(), cont, complete], verifierAnswers: [contradicted, verdict('SUPPORTED')], policyOverride: { ...policyApi, createPolicy: (o) => policyApi.createPolicy({ ...o, stagnationLimit: 100 }) } });
    const r = await closePartial(x.runner, await x.runner.start({ task, maxCalls: 30 }));
    assert.equal(r.state.phase, 'COMPLETED');
    const prompts = workPrompts(x);
    const checked = prompts.filter((t) => BLOCK.test(t)).map((t) => BLOCK.exec(t)[1]);
    assert.doesNotMatch(prompts[0], BLOCK);
    assert.deepEqual([...new Set(checked)], ['CONTRADICTED', 'SUPPORTED']);
    const first = prompts.find((t) => BLOCK.test(t));
    assert.ok(first.includes(evidence)); assert.match(first, /\[END OF VERIFICATION\]/);
    assert.doesNotMatch(prompts.at(-1), /контрпример x=2/);
    if (workSchema === work) assert.deepEqual(checked, ['CONTRADICTED', 'CONTRADICTED', 'SUPPORTED']);
  }
});

test('R05: a reference needs an accepted, non-empty answer of the model on that step', () => {
  const report = { steps: [{ outcome: { GPT: { ok: true, text: 'a' }, Claude: { ok: false, text: 'отклонён' }, Qwen: { ok: true, text: '  ' }, Grok: { text: 'без ok' } } }] };
  const parse = (model) => parseDecision(json({ action: 'COMPLETE', reason: 'r', refs: ['cycle=1 step=1 model=' + model] }), { lastCommittedPacket: 1, packets: new Map([[1, report]]) });
  assert.equal(parse('GPT').ok, true);
  for (const model of ['Claude', 'Qwen', 'Grok']) {
    const res = parse(model);
    assert.equal(res.ok, false, model); assert.match(res.errors.join('\n'), /нет принятого ответа модели/);
  }
  assert.match(parse('Nope').errors.join('\n'), /нет такой модели/);
});
