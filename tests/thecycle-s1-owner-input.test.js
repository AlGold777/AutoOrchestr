'use strict';
// S1: ввод владельца при продолжении (№13) и смена постановки задачи (№6).
const test = require('node:test');
const assert = require('node:assert/strict');
const { closePartial, fixture, json } = require('./thecycle-g3-fixture.js');
const { createFakeIndexedDB } = require('./thecycle-fake-idb.js');
const { createStateStore } = require('../disput/thecycle/state-store.js');
const { restore } = require('../disput/thecycle/restore-service.js');
const policyApi = require('../disput/thecycle/circle-policy.js');
const K = require('../disput/thecycle/knowledge.js');

const REF = 'cycle=1 step=1 model=GPT';
const kn = (st = 'x=1') => ({ claims: [{ id: 'k1', rev: 1, statement: st, status: 'CANDIDATE', basisRefs: [] }] });
const wait = (extra = {}) => json({ action: 'WAIT_OWNER', reason: 'нужен ответ', refs: [REF], question: 'x=1 верно?', knowledge: kn(), ...extra });
const ownerBasis = (cycleId) => ({ id: 'owner-1', kind: 'OWNER_EVIDENCE', ref: { cycleId }, provenance: { role: 'owner' } });
const supportByOwner = (rev = 2) => json({ action: 'WAIT_OWNER', reason: 'ok', refs: [REF], question: 'дальше?',
  knowledge: { bases: [ownerBasis(2)], claims: [{ id: 'k1', rev, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['owner-1'] }] } });
const analystTexts = (x) => x.sent.filter((s) => s.text.includes('Ты управляешь исследованием')).map((s) => s.text);
const known = async (x, r, upTo) => K.load(x.store, await x.store.load(r.researchId), upTo);
const packet = (x, r, n) => x.store.getPacket(r.researchId, n);

async function paused(analystAnswers, opts = {}) {
  const x = await fixture({ models: ['GPT'], analystAnswers, ...opts });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 20 });
  assert.equal(r.state.lastDecision.reason, 'WAIT_OWNER');
  return { x, r };
}

test('запись с claimRef: блок в запросе аналитика, SUPPORTED принят', async () => {
  const { x, r } = await paused([wait({ claimRef: 'k1@1' }), supportByOwner()]);
  assert.equal(r.state.lastDecision.detail.claimRef, 'k1@1');
  const res = await x.runner.resume(r.researchId, { ownerInput: { text: 'Да, x=1 верно, проверил сам.', result: 'PASS' } });
  const st = await x.store.load(r.researchId);
  assert.deepEqual(st.ownerEvidence.map((e) => ({ id: e.basisId, c: e.claimId, rev: e.claimRev, claim: e.claim, cycle: e.cycleId, text: e.text })),
    [{ id: 'owner-1', c: 'k1', rev: 1, claim: 'x=1', cycle: 2, text: 'Да, x=1 верно, проверил сам.' }]);
  const t = analystTexts(x).pop();
  assert.ok(t.includes('[ВВОД ВЛАДЕЛЬЦА') && t.includes('Да, x=1 верно, проверил сам.') && t.includes('"kind":"OWNER_EVIDENCE"') && t.includes('"id":"owner-1"'));
  assert.equal((await packet(x, res, 3)).knowledgeRejected, undefined);
  assert.equal((await known(x, res, 3)).claims.k1.status, 'SUPPORTED');
});

test('запись без claimRef: SUPPORTED не принят', async () => {
  const { x, r } = await paused([wait(), supportByOwner()]);
  const res = await x.runner.resume(r.researchId, { ownerInput: { text: 'Да.' } });
  const st = await x.store.load(r.researchId);
  assert.equal(st.ownerEvidence[0].claimId, undefined);
  assert.equal((await packet(x, res, 3)).knowledgeRejected.code, 'KNOWLEDGE_WEAK_BASIS');
  assert.equal((await known(x, res, 3)).claims.k1.status, 'CANDIDATE');
});

test('claimRef неверного утверждения или ревизии — DECISION_FORMAT_INVALID', async () => {
  for (const ref of ['k9@1', 'k1@5']) {
    const x = await fixture({ models: ['GPT'], analystAnswers: [wait({ claimRef: ref })] });
    const r = await x.runner.start({ task: 'Solve it', maxCalls: 20 });
    assert.equal(r.state.lastDecision.reason, 'DECISION_FORMAT_INVALID');
    assert.match(r.state.lastDecision.detail.errors.join(' '), /claimRef/);
  }
  assert.equal(policyApi.parseDecision(json({ action: 'CONTINUE', reason: 'r', refs: [REF], claimRef: 'k1@1' }), { lastCommittedPacket: 2, packets: [], roles: [] }).ok, false);
});

test('после новой ревизии утверждения запись не засчитывается (окно ревизий)', () => {
  const b = (id, c) => ({ id, kind: 'OWNER_EVIDENCE', ref: { cycleId: c }, provenance: { role: 'owner' } });
  const p1 = { cycleId: 1, knowledge: { knowledgeFormat: 1, claims: [{ id: 'k1', rev: 1, statement: 'A', status: 'CANDIDATE', basisRefs: [] }] } };
  const p2 = { cycleId: 2, knowledge: { knowledgeFormat: 1, claims: [{ id: 'k1', rev: 2, statement: 'A', status: 'CANDIDATE', basisRefs: [] }] } };
  const p3 = { cycleId: 3, knowledge: { knowledgeFormat: 1, bases: [b('owner-1', 1)], claims: [{ id: 'k1', rev: 3, statement: 'A', status: 'SUPPORTED', basisRefs: ['owner-1'] }] } };
  const ev = (rev) => [{ basisId: 'owner-1', claimId: 'k1', claimRev: rev, claim: 'A', result: 'PASS' }];
  assert.throws(() => K.fold([p1, p2, p3], [], ev(1)), /WEAK_BASIS/);
  assert.equal(K.fold([p1, p2, p3], [], ev(2)).claims.k1.status, 'SUPPORTED');
});

test('новая постановка: версия задачи и state.task меняются, ownerEvidence не меняется, claim помечен', async () => {
  const { x, r } = await paused([wait(), wait({ knowledge: undefined })]);
  const res = await x.runner.resume(r.researchId, { ownerInput: { text: 'Теперь решай y=2', newTask: true } });
  const st = await x.store.load(r.researchId);
  assert.equal(st.task, 'Теперь решай y=2');
  assert.deepEqual(st.ownerEvidence, []);
  assert.equal(st.taskVersions.length, 1);
  assert.deepEqual({ v: st.taskVersions[0].taskVersion, at: st.taskVersions[0].atCycle, prev: st.taskVersions[0].previousText }, { v: 2, at: 3, prev: 'Solve it' });
  const t = analystTexts(x).pop();
  assert.match(t, /Задача изменена владельцем перед циклом 3, версия 2; пересмотри помеченное \(needsReassessment\)/);
  assert.ok(!t.includes('[ВВОД ВЛАДЕЛЬЦА'));
  assert.ok((await known(x, res, 2)).needsReassessment.includes('claim:k1'));
});

test('старая проверка при новой постановке — PARTIAL_COMPLETE-путь: VERIFICATION_MISMATCH, затем новая проверка даёт VERIFIED_SOLUTION', async () => {
  const proc = [{ id: 'p1', check: 'пересчитать' }, { id: 'p2', check: 'найти контрпример' }];
  const cover = { id: 'COVERS_TASK', result: 'PASS', evidence: 'covers' };
  const verdict = () => json({ verdict: 'VERIFIED', checks: [{ id: 'p1', result: 'PASS', evidence: 'e1' }, { id: 'p2', result: 'PASS', evidence: 'e2' }], limitations: [], coverage: { result: 'PASS', evidence: 'covers' } });
  const sup = (cycle, model, rev) => ({ bases: [{ id: 'b' + cycle, kind: 'EXPERT_CONFIRMATION', ref: { cycleId: cycle, step: 1, model }, provenance: { model, role: 'verify' } }],
    claims: [{ id: 'k1', rev, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['b' + cycle] }] });
  const work = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }, { name: 'DeepSeek' }] }] };
  const x = await fixture({ models: ['GPT', 'DeepSeek', 'Qwen', 'Grok'], workSchema: work, verifierAnswers: [verdict(), verdict()], analystAnswers: [
    json({ action: 'VERIFY', reason: 'r', refs: ['cycle=1 step=1 model=DeepSeek'], claim: 'x=1', procedure: proc, knowledge: kn() }),
    json({ action: 'WAIT_OWNER', reason: 'нужна новая постановка', refs: [REF], question: 'как дальше?' }),
    json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: sup(3, 'Qwen', 2) }),
    json({ action: 'VERIFY', reason: 'r2', refs: ['cycle=1 step=1 model=DeepSeek'], claim: 'x=1', procedure: proc }),
    json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1' })] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 40 });
  assert.equal(r.state.lastDecision.reason, 'WAIT_OWNER');
  assert.equal((await packet(x, r, 3)).decision.detail.verificationRecord.taskVersion, 1);
  const r2 = await x.runner.resume(r.researchId, { ownerInput: { text: 'Новая постановка: то же, но строже', newTask: true } });
  assert.equal(r2.state.lastDecision.reason, 'VERIFICATION_MISMATCH');
  assert.match(r2.state.lastDecision.detail.errors.join(' '), /версии задачи 1, действует 2/);
  const r3 = await x.runner.resume(r.researchId);
  assert.equal((await packet(x, r3, 7)).decision.detail.verificationRecord.taskVersion, 2);
  assert.equal(r3.state.finalStatus, 'VERIFIED_SOLUTION');
});

test('цикл проверки, оценённый после смены задачи, — UNPROVEN (отправлено с прежней постановкой)', async () => {
  const proc = [{ id: 'p1', check: 'пересчитать' }];
  const verdict = json({ verdict: 'VERIFIED', checks: [{ id: 'p1', result: 'PASS', evidence: 'e' }], limitations: [], coverage: { result: 'PASS', evidence: 'covers' } });
  const wrapped = { ...policyApi, createPolicy: (o) => { const p = policyApi.createPolicy(o);
    return async (a) => { if (/verify/.test(a.packet?.pipelineRef || '')) { a.state.task = 'Другая постановка'; a.state.taskVersions = [{ taskVersion: 2, atCycle: 3 }]; } return p(a); }; } };
  const work = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }, { name: 'DeepSeek' }] }] };
  const x = await fixture({ models: ['GPT', 'DeepSeek', 'Qwen'], workSchema: work, policyOverride: wrapped, verifierAnswers: [verdict],
    analystAnswers: [json({ action: 'VERIFY', reason: 'r', refs: ['cycle=1 step=1 model=DeepSeek'], claim: 'x=1', procedure: proc, knowledge: kn() }), wait()] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 20 });
  const rec = (await packet(x, r, 3)).decision.detail.verificationRecord;
  assert.equal(rec.independence, 'UNPROVEN'); assert.equal(rec.taskVersion, 2);
  assert.ok(rec.downgrades.some((n) => /не совпадает с заданием/.test(n)), JSON.stringify(rec.downgrades));
});

test('неверный ввод: CIRCLE_INPUT_INVALID, состояние и лимит не меняются', async () => {
  const { x, r } = await paused([wait()]);
  const before = await x.store.load(r.researchId);
  for (const ownerInput of [{ text: 'a'.repeat(4001) }, { text: '', newTask: true }, { text: '   ', newTask: true }, { text: 5 }, 'text']) {
    await assert.rejects(() => x.runner.resume(r.researchId, { maxCalls: 99, ownerInput }), /CIRCLE_INPUT_INVALID/);
    assert.deepEqual(await x.store.load(r.researchId), before);
  }
  assert.equal(K.normalizeOwnerInput({ text: '' }), null);
  assert.equal(K.normalizeOwnerInput({ text: 'a'.repeat(4000) }).text.length, 4000);
});

test('исследование не на паузе: ввод отклонён до любых изменений', async () => {
  const x = await fixture({ models: ['GPT'], analystAnswers: [json({ action: 'COMPLETE', reason: 'ok', refs: [REF] })] });
  const r = await closePartial(x.runner, await x.runner.start({ task: 'Solve it', maxCalls: 20 }));
  const before = await x.store.load(r.researchId);
  await assert.rejects(() => x.runner.resume(r.researchId, { maxCalls: 99, ownerInput: { text: 'Поздно.' } }), /CIRCLE_INPUT_INVALID/);
  assert.deepEqual(await x.store.load(r.researchId), before);
});

test('резервная копия и восстановление сохраняют ownerEvidence и taskVersions', async () => {
  const { x, r } = await paused([wait({ claimRef: 'k1@1' }), wait({ question: 'ещё?' }), wait({ question: 'ещё2?' })]);
  await x.runner.resume(r.researchId, { ownerInput: { text: 'Подтверждаю.' } });
  await x.runner.resume(r.researchId, { ownerInput: { text: 'Новая постановка', newTask: true } });
  const live = await x.store.load(r.researchId);
  assert.equal(live.ownerEvidence.length, 1); assert.equal(live.taskVersions.length, 1);
  const envelope = await x.store.exportVerifiedBackup();
  const newIdb = createFakeIndexedDB();
  const holder = await createStateStore({ indexedDB: newIdb });
  const res = await restore({ backupService: { async getVerifiedEnvelope() { return envelope; } }, stateStore: holder, indexedDB: newIdb,
    key: 'b1', targetName: 'auto-orchestr-thecycle-restore-abcdef12', transportQuiescent: true });
  assert.equal(res.status, 'RESTORED_PAUSED');
  const active = await createStateStore({ indexedDB: newIdb, name: 'auto-orchestr-thecycle-restore-abcdef12' });
  const back = await active.load(r.researchId);
  assert.deepEqual(back.ownerEvidence, live.ownerEvidence); assert.deepEqual(back.taskVersions, live.taskVersions);
  assert.equal(back.task, live.task);
});

test('блок владельца не влезает в запрос: CIRCLE_CONTEXT_LIMIT, без тихого обрезания', async () => {
  const x = await fixture({ models: ['GPT'], analystAnswers: [wait({ claimRef: 'k1@1' }), wait({ question: 'ещё?' })] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 20 });
  const res = await x.runner.resume(r.researchId, { maxPromptChars: 5000, ownerInput: { text: 'в'.repeat(4000) } });
  assert.equal(res.state.lastDecision.reason, 'CONTEXT_UNAVAILABLE');
  assert.equal(analystTexts(x).length, 1, 'запрос аналитику с обрезанным блоком не отправлялся');
  // тот же ввод при достаточном лимите проходит целиком
  const y = await fixture({ models: ['GPT'], analystAnswers: [wait({ claimRef: 'k1@1' }), wait({ question: 'ещё?' })] });
  const r1 = await y.runner.start({ task: 'Solve it', maxCalls: 20 });
  const ok = await y.runner.resume(r1.researchId, { ownerInput: { text: 'в'.repeat(4000) } });
  assert.equal(ok.state.lastDecision.reason, 'WAIT_OWNER');
  assert.ok(analystTexts(y).pop().includes('в'.repeat(4000)));
});

test('ownerBlockText: последняя запись целиком, ранние кратко, не больше 10', () => {
  const list = Array.from({ length: 12 }, (_, i) => ({ basisId: 'owner-' + (i + 1), text: 'т' + i + ' ' + 'я'.repeat(500), cycleId: 2, claimId: 'k1', claimRev: 1 }));
  const t = policyApi.ownerBlockText(list, '');
  assert.ok(t.includes('ещё записей владельца: 2') && !t.includes('owner-2 ') && t.includes('я'.repeat(500)) && t.includes('"id":"owner-12"'));
  assert.equal(policyApi.ownerBlockText([], ''), '');
});

test('пауза с неснятой резервной копией: ввод не записан, исхода RESUMED нет', async () => {
  const decides = []; let hold = false;
  const storeWrap = (t) => ({ ...t,
    load: async (id) => { const st = await t.load(id); return hold && st ? { ...st, backupRequiredCycleId: st.lastCommittedPacket } : st; },
    decide: async (...a) => { decides.push(a[1]?.action); return t.decide(...a); } });
  const x = await fixture({ models: ['GPT'], analystAnswers: [wait({ claimRef: 'k1@1' })], storeWrap });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 20 });
  const before = await x.store.load(r.researchId);
  const n = decides.length; hold = true;
  const res = await x.runner.resume(r.researchId, { ownerInput: { text: 'Да.' } });
  hold = false;
  assert.equal(res.outcomes.some((o) => o.outcome === 'RESUMED'), false);
  assert.equal(decides.slice(n).includes('RESUME'), false);
  const after = await x.store.load(r.researchId);
  assert.deepEqual(after.ownerEvidence, before.ownerEvidence);
  assert.deepEqual(after.taskVersions, before.taskVersions);
  assert.equal(analystTexts(x).length, 1);
});

test('CHANGE_STRATEGY: длинный ввод владельца сокращает место под схему', async () => {
  const mk = (len) => {
    const schema = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }], input: 'none', task: 'y'.repeat(len) }] };
    return json({ action: 'CHANGE_STRATEGY', reason: 'смена', refs: [REF], schema });
  };
  const run = async (ownerText) => {
    const x = await fixture({ models: ['GPT'], analystAnswers: [wait({ claimRef: 'k1@1' }), mk(5000)] });
    const r = await x.runner.start({ task: 'Solve it', maxCalls: 20, maxPromptChars: 17900 });
    return x.runner.resume(r.researchId, { ownerInput: { text: ownerText } });
  };
  const small = await run('да');
  assert.notEqual(small.state.lastDecision.detail?.errors?.[0], 'SCHEMA_TOO_LARGE_FOR_PROMPT');
  const big = await run('в'.repeat(4000));
  assert.equal(big.state.lastDecision.reason, 'STRATEGY_REJECTED');
  assert.match(big.state.lastDecision.detail.errors.join(' '), /SCHEMA_TOO_LARGE_FOR_PROMPT/);
});
