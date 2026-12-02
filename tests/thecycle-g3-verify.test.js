'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { closePartial, fixture, json, isVerifier } = require('./thecycle-g3-fixture.js');
const policyApi = require('../disput/thecycle/circle-policy.js');
const { parseVerification, COVERS_TASK } = policyApi;
const REF = 'cycle=1 step=1 model=GPT';
const proc = [{ id: 'p1', check: 'пересчитать' }, { id: 'p2', check: 'найти контрпример' }];
const verify = json({ action: 'VERIFY', reason: 'SECRET-ANALYST-REASON', refs: [REF], claim: 'x=1', procedure: proc });
const complete = json({ action: 'COMPLETE', reason: 'ok', refs: [REF] });
const checks = (r1 = 'PASS', r2 = 'PASS') => [{ id: 'p1', result: r1, evidence: 'e1', ...(r1 === 'FAIL' ? { counterexample: { input: 'x=2', expected: '4', actual: '3' } } : {}) }, { id: 'p2', result: r2, evidence: 'e2', ...(r2 === 'FAIL' ? { counterexample: { input: 'x=2', expected: '4', actual: '3' } } : {}) }];
// A live verifier also answers the check the code adds to every procedure.
const cover = { id: 'COVERS_TASK', result: 'PASS', evidence: 'covers' };
const verdict = (v, c = checks(), extra = {}) => json({ verdict: v, checks: [...c], limitations: [], coverage: { result: 'PASS', evidence: 'covers' }, ...extra });
const TWO = ['GPT', 'Claude'];

const work2 = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }, { name: 'DeepSeek' }] }] };
// F1: SUPPORTED выставляется только по циклу verify (3): при VERIFY утверждение — кандидат, после проверки аналитик ссылается на цикл проверки.
const sup = (claim) => ({ bases: [{ id: 'b2', kind: 'EXPERT_CONFIRMATION', ref: { cycleId: 3, step: 1, model: 'Qwen' }, provenance: { model: 'Qwen', role: 'verify' } }], claims: [{ id: 'k1', rev: 2, statement: claim, status: 'SUPPORTED', basisRefs: ['b2'] }] });
const kn = (claim) => ({ claims: [{ id: 'k1', rev: 1, statement: claim, status: 'CANDIDATE', basisRefs: [] }] });
const verifyDS = json({ action: 'VERIFY', reason: 'SECRET-ANALYST-REASON', refs: ['cycle=1 step=1 model=DeepSeek'], claim: 'x=1', procedure: proc, knowledge: kn('x=1') });
const completeK = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: sup('x=1') });

test('verifier is a third model: not in refs, not the analyst, not a work answerer; fresh independence; sees only task, claim and procedure', async () => {
  const x = await fixture({ models: ['GPT', 'DeepSeek', 'Qwen'], workSchema: work2, analystAnswers: [verifyDS, completeK], verifierAnswers: [verdict('VERIFIED')] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal(r.state.phase, 'COMPLETED'); assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
  const v = x.sent.filter((s) => isVerifier(s.text));
  assert.equal(v.length, 1); assert.equal(v[0].model, 'Qwen');
  assert.match(v[0].text, /ИСХОДНАЯ ЗАДАЧА:\nSolve it/); assert.match(v[0].text, /x=1/); assert.match(v[0].text, /p1: пересчитать/);
  assert.doesNotMatch(v[0].text, /Work (GPT|DeepSeek)/); assert.doesNotMatch(v[0].text, /SECRET-ANALYST-REASON/);
  const verifyPacket = await x.store.getPacket(r.researchId, 3);
  assert.match(verifyPacket.pipelineRef, /:verify:c2$/);
  const rec = verifyPacket.decision.detail.verificationRecord;
  const { coverageSet, requestSource, ...rest } = rec;
  assert.equal(coverageSet.taskVersion, 1); assert.deepEqual(coverageSet.claims.map((c) => c.id), ['k1']); assert.equal(requestSource.event, 'DISPATCH_PROMPT');
  assert.deepEqual({ ...rest, checks: undefined }, { claim: 'x=1', procedure: proc, verdict: 'VERIFIED', checks: undefined, method: 'TARGETED_AUDIT', scope: 'CLAIM', coverage: 'PASS', coverageEvidence: 'covers', independence: 'FRESH_TAB_OTHER_MODEL', verifierModel: 'Qwen', analystModel: 'GPT', limitations: [], level: 'EXPERT_SUPPORTED', standardVersion: 1, claimRef: 'k1@1', taskVersion: 1 });
  assert.equal(rec.checks.length, 2);
  const second = x.sent.filter((s) => s.text.includes('Ты управляешь исследованием'))[1];
  assert.match(second.text, /РЕЗУЛЬТАТ ПРОВЕРКИ:\nцикл проверки: 3[^\n]*\nclaimRef: k1@1\nвердикт: VERIFIED/);
  assert.equal(r.state.budget.usedCalls, 2 + 1 + 1 + 1);
});

test('P7: no third model, but the verifier is not the author of the claim: the check is independent', async () => {
  const x = await fixture({ models: TWO, analystAnswers: [verify, complete], verifierAnswers: [verdict('VERIFIED')] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal(x.sent.filter((s) => isVerifier(s.text))[0].model, 'Claude'); // analyst and author are GPT
  const rec = (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord;
  assert.equal(rec.independence, 'FRESH_TAB_OTHER_MODEL'); assert.equal(rec.verdict, 'VERIFIED');
});

test('verifier prompt larger than 0.8 of maxPromptChars pauses before sending', async () => {
  const big = json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'x'.repeat(2000), procedure: Array.from({ length: 10 }, (_, i) => ({ id: 'p' + i, check: 'y'.repeat(600) })) });
  const x = await fixture({ models: TWO, analystAnswers: [big], verifierAnswers: [verdict('VERIFIED')] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12, maxPromptChars: 13000 });
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'VERIFY_PROMPT_TOO_LARGE');
  assert.equal(x.sent.filter((s) => isVerifier(s.text)).length, 0);
});

test('no other model: the check runs but is UNPROVEN; VERIFIED is downgraded and VERIFIED_SOLUTION is impossible', async () => {
  const x = await fixture({ models: ['GPT'], analystAnswers: [verify, complete], verifierAnswers: [verdict('VERIFIED')] });
  const r = await closePartial(x.runner, await x.runner.start({ task: 'Solve it', maxCalls: 10 }));
  assert.equal(x.sent.filter((s) => isVerifier(s.text))[0].model, 'GPT');
  const rec = (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord;
  assert.equal(rec.independence, 'UNPROVEN'); assert.equal(rec.verdict, 'INSUFFICIENT'); assert.ok(rec.downgrades.length);
  assert.equal(r.state.phase, 'COMPLETED'); assert.equal(r.state.finalStatus, 'PARTIAL');
});

test('incomplete, extra, repeated or unknown checks lower the verdict to INSUFFICIENT; other verdicts keep their checks', () => {
  const opt = { procedure: proc, independence: 'FRESH_TAB_OTHER_MODEL' };
  const parse = (o) => parseVerification(json(o), opt);
  const base = { verdict: 'VERIFIED', checks: checks(), limitations: [] };
  assert.equal(parse(base).verdict, 'VERIFIED');
  assert.equal(parse({ ...base, checks: [checks()[0]] }).verdict, 'INSUFFICIENT');
  assert.equal(parse({ ...base, checks: [...checks(), { id: 'p3', result: 'PASS', evidence: 'x' }] }).verdict, 'INSUFFICIENT');
  assert.equal(parse({ ...base, checks: [checks()[0], checks()[0]] }).verdict, 'INSUFFICIENT');
  assert.equal(parse({ ...base, extra: 1 }).verdict, 'INSUFFICIENT');
  assert.equal(parse({ ...base, checks: checks('PASS', 'FAIL') }).verdict, 'INSUFFICIENT');
  assert.equal(parse({ ...base, verdict: 'SUPPORTED', checks: [checks()[0]] }).verdict, 'INSUFFICIENT');
  assert.equal(parse({ ...base, verdict: 'CONTRADICTED', checks: checks('PASS', 'FAIL') }).verdict, 'CONTRADICTED');
  assert.equal(parse({ ...base, verdict: 'SUPPORTED' }).verdict, 'SUPPORTED');
  assert.equal(parseVerification(json(base), { ...opt, independence: 'UNPROVEN' }).verdict, 'INSUFFICIENT');
  assert.equal(parseVerification('нет json', opt).ok, false);
  assert.equal(parseVerification(verdict('VERIFIED') + verdict('VERIFIED'), opt).ok, false);
});

test('incomplete checks in a live run: INSUFFICIENT, COMPLETE gives PARTIAL', async () => {
  const x = await fixture({ models: TWO, analystAnswers: [verify, complete], verifierAnswers: [verdict('VERIFIED', [checks()[0]])] });
  const r = await closePartial(x.runner, await x.runner.start({ task: 'Solve it', maxCalls: 12 }));
  const rec = (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord;
  assert.equal(rec.verdict, 'INSUFFICIENT');
  assert.equal(r.state.finalStatus, 'PARTIAL');
});

test('invalid verifier JSON pauses with DECISION_FORMAT_INVALID, no retry', async () => {
  const x = await fixture({ models: TWO, analystAnswers: [verify, complete], verifierAnswers: ['не JSON', verdict('VERIFIED')] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'DECISION_FORMAT_INVALID');
  assert.equal(x.sent.filter((s) => isVerifier(s.text)).length, 1);
});

test('COMPLETE after a work cycle that followed the verification is only PARTIAL', async () => {
  const cont = json({ action: 'CONTINUE', reason: 'ещё', refs: [REF] });
  const x = await fixture({ models: TWO, analystAnswers: [verify, cont, complete], verifierAnswers: [verdict('VERIFIED')] });
  const r = await closePartial(x.runner, await x.runner.start({ task: 'Solve it', maxCalls: 20 }));
  assert.equal(r.state.phase, 'COMPLETED'); assert.equal(r.state.finalStatus, 'PARTIAL');
});

test('budget must cover the check plus the analyst after it, before anything is sent', async () => {
  // S3 №17: старт с остатком меньше цикла + аналитика + резерва не проходит, поэтому остаток 1 после аналитика арифметикой не получить;
  // защиту проверяем, занижая остаток в состоянии, которое видит политика при решении аналитика: work 1 + analyst 1 = 2 used, 1 left.
  const wrapped = { ...policyApi, createPolicy: (o) => { const p = policyApi.createPolicy(o);
    return (a) => p(a.state.lastCommittedPacket === 2 ? { ...a, state: { ...a.state, budget: { ...a.state.budget, usedCalls: a.state.budget.maxCalls - 1 } } } : a); } };
  const x = await fixture({ models: ['GPT'], policyOverride: wrapped, analystAnswers: [verify], verifierAnswers: [verdict('VERIFIED')] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'BUDGET_INSUFFICIENT_FOR_VERIFY');
  assert.equal(x.sent.length, 2);
});

// P6: проверка привязана к утверждению реестра; финал, не совпадающий с проверенным, не получает VERIFIED_SOLUTION.
const bas = (id, cycleId) => ({ id, kind: 'EXPERT_CONFIRMATION', ref: { cycleId, step: 1, model: 'Qwen' }, provenance: { model: 'Qwen', role: 'verify' } });
const k1 = kn('x=1');
const verifyK = json({ action: 'VERIFY', reason: 'r', refs: ['cycle=1 step=1 model=DeepSeek'], claim: 'x=1', procedure: proc, knowledge: k1 });
const p6 = (analystAnswers) => fixture({ models: ['GPT', 'DeepSeek', 'Qwen'], workSchema: work2, analystAnswers, verifierAnswers: [verdict('VERIFIED')] });

test('P6: COMPLETE с verifies на проверенное SUPPORTED-утверждение даёт VERIFIED_SOLUTION', async () => {
  const x = await p6([verifyK, completeK]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
});

test('P6: проверка без привязки к утверждению не засчитывается: возобновляемая пауза VERIFICATION_MISMATCH', async () => {
  const x = await p6([verifyK, json({ action: 'COMPLETE', reason: 'ok', refs: [REF] })]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'VERIFICATION_MISMATCH');
  assert.equal(r.state.finalStatus, undefined);
  assert.match(r.state.lastDecision.detail.errors[0], /verifies/);
});

test('P6: финал с иным содержанием (утверждение пересмотрено после проверки) не получает VERIFIED_SOLUTION', async () => {
  const revised = { bases: [bas('b2', 3)], claims: [{ id: 'k1', rev: 2, statement: 'x=2', status: 'SUPPORTED', basisRefs: ['b2'] }] };
  const x = await p6([verifyK, json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: revised })]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'VERIFICATION_MISMATCH');
  // F1++: пересмотренный текст без проверки этого текста уже в реестре остаётся CANDIDATE, поэтому отказ приходит раньше сверки текста.
  assert.match(r.state.lastDecision.detail.errors[0], /не совпадает с проверенным|имеет статус CANDIDATE/);
});

test('P6: verifies допустим только при COMPLETE', () => {
  const p = require('../disput/thecycle/circle-policy.js').parseDecision(json({ action: 'CONTINUE', reason: 'x', refs: [], verifies: 'k1' }), { lastCommittedPacket: 1, packets: new Map() });
  assert.equal(p.ok, false);
});

// P6 (замечания GPT): реестр обязателен; изоляция проверяющего — по фактически отправленному запросу; привязка к ревизии.
const noKn = json({ action: 'VERIFY', reason: 'r', refs: ['cycle=1 step=1 model=DeepSeek'], claim: 'x=1', procedure: proc });
const completeK2 = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1' });
// partial: сценарий кончается COMPLETE без доказанной проверки — пауза PARTIAL_COMPLETE видна явно, затем владелец закрывает.
const run6 = async (analystAnswers, { partial = false, ...extra } = {}) => {
  const x = await fixture({ models: ['GPT', 'DeepSeek', 'Qwen'], workSchema: work2, analystAnswers, verifierAnswers: [verdict('VERIFIED')], ...extra });
  const started = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  const r = partial ? await closePartial(x.runner, started) : started;
  const rec = (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord;
  return { x, r, rec };
};

test('P6: без реестра знаний VERIFIED_SOLUTION невозможен даже при полной проверке: пауза с причиной', async () => {
  const { r } = await run6([noKn, completeK2]);
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'VERIFICATION_MISMATCH');
  assert.match(r.state.lastDecision.detail.errors[0], /реестр знаний пуст/);
});

test('P6: запрос проверяющему не зафиксирован в журнале отправки — независимость UNPROVEN, финал PARTIAL', async () => {
  const { r, rec } = await run6([verifyDS, completeK2], { partial: true, noJournal: true });
  assert.equal(rec.independence, 'UNPROVEN'); assert.match(rec.downgrades.join(' '), /не зафиксирован/);
  assert.equal(r.state.finalStatus, 'PARTIAL');
});

test('P6: в отправленный проверяющему запрос попал чужой ответ — независимость UNPROVEN, финал PARTIAL', async () => {
  const { r, rec } = await run6([verifyDS, completeK2], { partial: true, verifierJournalSuffix: ' ' + verifyDS });
  assert.equal(rec.independence, 'UNPROVEN'); assert.match(rec.downgrades.join(' '), /ответ другой модели/);
  assert.equal(r.state.finalStatus, 'PARTIAL');
});

test('P6: проверка записана с ревизией утверждения и стандартом; новая ревизия с тем же текстом допустима', async () => {
  const rev2 = sup('x=1');
  const { r, rec } = await run6([verifyDS, json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: rev2 })]);
  assert.equal(rec.claimRef, 'k1@1'); assert.equal(rec.level, 'EXPERT_SUPPORTED'); assert.equal(rec.standardVersion, 1);
  assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
});

test('P6: утверждение зарегистрировано только при COMPLETE — проверка не привязана к ревизии, VERIFIED_SOLUTION невозможен', async () => {
  const { r } = await run6([noKn, json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: kn('x=1') })]);
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'VERIFICATION_MISMATCH');
  assert.match(r.state.lastDecision.detail.errors.join(' '), /не привязана к утверждению реестра/);
});

test('N1: участники с id, отличным от имени модели: автор работы не выбирается независимым проверяющим', async () => {
  const workId = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ id: 'g1', name: 'GPT' }, { id: 'q1', name: 'Qwen' }] }] };
  const x = await fixture({ models: ['GPT', 'Qwen', 'DeepSeek'], workSchema: workId, analystAnswers: [verify, complete], verifierAnswers: [verdict('VERIFIED')] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  const v = x.sent.filter((s) => isVerifier(s.text));
  assert.equal(v.length, 1); assert.equal(v[0].model, 'DeepSeek'); // Qwen отвечал в работе
  const rec = (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord;
  assert.equal(rec.verifierModel, 'DeepSeek');
});

// F1++: после правки F1 текст нельзя поменять в самом финале (статус сбросится в CANDIDATE), поэтому до сверки текста в COMPLETE
// доходит только утверждение, честно ставшее SUPPORTED раньше, когда последняя проверка относится к другому утверждению.
test('P6: финал проходит статус SUPPORTED, но отклоняется на сверке текста с проверенным', async () => {
  const cont = json({ action: 'CONTINUE', reason: 'k1 подтверждён проверкой', refs: [REF], knowledge: sup('x=1') });
  const verify2 = json({ action: 'VERIFY', reason: 'r', refs: ['cycle=5 step=1 model=DeepSeek'], claim: 'y=2', procedure: proc, knowledge: { claims: [{ id: 'k2', rev: 1, statement: 'y=2', status: 'CANDIDATE', basisRefs: [] }] } });
  const fin = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1' });
  const x = await fixture({ models: ['GPT', 'DeepSeek', 'Qwen'], workSchema: work2, analystAnswers: [verifyK, cont, verify2, fin], verifierAnswers: [verdict('VERIFIED'), verdict('VERIFIED')] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 40 });
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'VERIFICATION_MISMATCH');
  const errs = r.state.lastDecision.detail.errors;
  assert.ok(errs.some((e) => /не совпадает с проверенным/.test(e)), JSON.stringify(errs));
  assert.ok(!errs.some((e) => /имеет статус/.test(e)), JSON.stringify(errs));
});
