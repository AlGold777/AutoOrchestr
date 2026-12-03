'use strict';
// P7-R3: структурные решения владельца, ревизии участников противоречия, covers в проверке, версия контракта доказательств.
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../disput/thecycle/knowledge.js');
const { fixture, json, isAnalyst } = require('./thecycle-g3-fixture.js');

const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const basis = (id, cycle, kind, ref = {}) => ({ id, kind, ref: { cycleId: cycle, runId: 'r' + cycle, eventId: 'e', ...ref }, provenance: { model: 'M', role: 'work' } });
const covSet = (claimRef, covers) => { const m = /^(.+)@(\d+)$/.exec(claimRef || ''); return m ? { taskVersion: 1, claims: [{ id: m[1], rev: Number(m[2]), covers }], obligations: [] } : undefined; };
const rec = (cycleId, knowledge, claimRef, claim, covers = [], extra = {}) => ({ fresh: true, cycleId, pipelineRef: 'p:verify:c' + (cycleId - 1),
  decision: { detail: { verificationRecord: { verdict: 'VERIFIED', claimRef, independence: 'DIFFERENT_MODEL', claim, coverageSet: covSet(claimRef, covers), ...extra } } }, knowledge });
const two = () => ({ fresh: true, cycleId: 1, knowledge: { claims: [{ id: 'k1', rev: 1, statement: 'a', status: 'CANDIDATE', basisRefs: [] }, { id: 'k2', rev: 1, statement: 'b', status: 'CANDIDATE', basisRefs: [] }] } });
const kc = (status, bases = [], cycleId = 2) => ({ fresh: true, cycleId, knowledge: { bases, contradictions: [{ id: 'x1', rev: 1, status, claimRefs: ['k1', 'k2'], basisRefs: bases.map((b) => b.id) }] } });
const bo = basis('bo', 2, 'OWNER_EVIDENCE');

test('P0-1: OWNER_EVIDENCE разрешает противоречие только записью с решением RESOLVED по этому противоречию', () => {
  const run = (owner) => () => K.fold([two(), kc('RESOLVED', [bo])], [], owner);
  assert.equal(code(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, text: 'разрешено' }])), 'KNOWLEDGE_NO_BASIS', 'записи без решения мало');
  assert.equal(code(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x1', text: 'разрешено' }])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x1', decision: 'ACCEPT_LIMIT', text: 'принимаю' }])), 'KNOWLEDGE_NO_BASIS', 'другое решение');
  assert.equal(code(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x9', decision: 'RESOLVED', text: 'разрешено' }])), 'KNOWLEDGE_NO_BASIS', 'чужое противоречие');
  assert.equal(code(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x1', decision: 'RESOLVED', text: ' ' }])), 'KNOWLEDGE_NO_BASIS', 'пустой текст');
  assert.equal(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x1', decision: 'RESOLVED', text: 'разрешено' }])().contradictions.x1.status, 'RESOLVED');
});
test('P0-1: проверка устаревшей ревизии или другого текста утверждения противоречие не разрешает', () => {
  const bv = basis('bv', 3, 'EXPERT_CONFIRMATION', { claimId: 'k1' });
  const k = { bases: [bv], contradictions: [{ id: 'x1', rev: 1, status: 'RESOLVED', claimRefs: ['k1', 'k2'], basisRefs: ['bv'] }] };
  const rev2 = { fresh: true, cycleId: 2, knowledge: { claims: [{ id: 'k1', rev: 2, statement: 'a2', status: 'CANDIDATE', basisRefs: [] }] } };
  assert.equal(K.fold([two(), rec(3, k, 'k1@1', 'a')]).contradictions.x1.status, 'RESOLVED');
  assert.equal(code(() => K.fold([two(), rec(3, k, 'k1@1', 'другой текст')])), 'KNOWLEDGE_NO_BASIS', 'текст не тот');
  assert.equal(code(() => K.fold([two(), rev2, rec(3, k, 'k1@1', 'a')])), 'KNOWLEDGE_NO_BASIS', 'ревизия устарела');
});
test('P0-2: после RESOLVED новая ревизия участника или версия задачи снова открывают противоречие', () => {
  const resolved = [two(), kc('RESOLVED', [bo])];
  const owner = [{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x1', decision: 'RESOLVED', text: 'разрешено' }];
  assert.equal(K.fold(resolved, [], owner).contradictions.x1.status, 'RESOLVED');
  const rev = { fresh: true, cycleId: 3, knowledge: { claims: [{ id: 'k1', rev: 2, statement: 'a2', status: 'CANDIDATE', basisRefs: [] }] } };
  const after = K.fold([...resolved, rev], [], owner);
  assert.equal(after.contradictions.x1.status, 'OPEN');
  assert.equal(K.openContradictions(after).length, 1);
  assert.equal(K.fold(resolved, [{ taskVersion: 2, atCycle: 3 }], owner).contradictions.x1.status, 'OPEN', 'версия задачи');
});
test('P0-3: ACCEPTED_LIMIT требует решения ACCEPT_LIMIT владельца по этому противоречию', () => {
  const run = (owner) => () => K.fold([two(), kc('ACCEPTED_LIMIT', [bo])], [], owner);
  assert.equal(code(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x1', text: 'принимаю' }])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x1', decision: 'RESOLVED', text: 'принимаю' }])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x1', decision: 'ACCEPT_LIMIT', text: 'принимаю' }])().contradictions.x1.status, 'ACCEPTED_LIMIT');
});

// ---------- P0-4: covers входят в проверенное ----------
const T = 'A верно';
const o1 = { id: 'o1', rev: 1, requirementRef: 'R1', status: 'OPEN' };
const k1 = (rev, covers) => ({ id: 'k1', rev, statement: T, status: 'SUPPORTED', basisRefs: ['b1'], ...(covers ? { covers } : {}) });
const verified = () => rec(1, { bases: [basis('b1', 1, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [o1], claims: [k1(1)] }, 'k1@1', T, []);
test('P0-4: смена covers при том же тексте — новая сущность: проверка прежней ревизии обязательство не закрывает', () => {
  const b2 = basis('b2', 3, 'EXPERT_CONFIRMATION', { claimRef: 'k1@1' });
  const rev2 = { fresh: true, cycleId: 2, knowledge: { claims: [k1(2, ['o1'])] } };
  const close = rec(3, { bases: [b2], obligations: [{ id: 'o1', rev: 2, status: 'CLOSED', closeBasisRefs: ['b2'] }] }, 'k1@1', T, []);
  assert.equal(code(() => K.fold([verified(), rev2, close])), 'KNOWLEDGE_NO_BASIS');
  // та же проверка k1@1 в том же пакете, где ревизия 2 получила covers: проверка старой сущности не переносится
  const b4 = basis('b4', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1' });
  const carried = rec(2, { bases: [b4], claims: [{ ...k1(2, ['o1']), basisRefs: ['b4'] }], obligations: [{ id: 'o1', rev: 2, status: 'CLOSED', closeBasisRefs: ['b4'] }] }, 'k1@1', T, []);
  assert.equal(code(() => K.fold([verified(), carried])), 'KNOWLEDGE_NO_BASIS');
  // та же ревизия, проверенная вместе с covers, закрывает
  const v2 = rec(3, { bases: [basis('b3', 3, 'EXPERT_CONFIRMATION', { claimRef: 'k1@2' })], claims: [{ ...k1(2, ['o1']), basisRefs: ['b3'] }], obligations: [{ id: 'o1', rev: 2, status: 'CLOSED', closeBasisRefs: ['b3'] }] }, 'k1@2', T, ['o1']);
  assert.equal(K.fold([verified(), v2]).obligations.o1.status, 'CLOSED');
});

// ---------- P1-1 ----------
test('P1-1: формула отсутствия подтверждения отклоняет контрпример в любом поле', () => {
  const ok = { result: 'FAIL', counterexample: { input: 'n=4', expected: '16', actual: '15' } };
  assert.equal(K.isCounterexample(ok), true);
  for (const f of ['input', 'expected', 'actual']) {
    assert.equal(K.isCounterexample({ ...ok, counterexample: { ...ok.counterexample, [f]: f === 'input' ? 'n=4; не удалось проверить' : 'не удалось проверить' } }), false, f);
  }
  assert.equal(K.isCounterexample({ ...ok, evidence: 'расчёт: не подтверждено' }), false);
});

// ---------- P1-2 ----------
test('P1-2: пакет с версией контракта доказательств читается строго, пакет без версии и без fresh — мягко', () => {
  const bad = { cycleId: 2, knowledge: { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', { obligationId: 'o1' })], obligations: [{ id: 'o1', rev: 2, status: 'CLOSED', closeBasisRefs: ['b2'] }] } };
  const base = [{ fresh: true, cycleId: 1, knowledge: { obligations: [o1] } }];
  assert.equal(typeof K.EVIDENCE_CONTRACT, 'string');
  assert.equal(code(() => K.fold([...base, { ...bad, evidenceContractVersion: K.EVIDENCE_CONTRACT }])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(K.fold([...base, bad]).obligations.o1.status, 'CLOSED', 'старый пакет загружается');
});
test('P1-2: принятый пакет записывается с версией контракта доказательств', async () => {
  const REF = 'cycle=1 step=1 model=GPT';
  const work = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }] }] };
  const x = await fixture({ models: ['GPT', 'Claude'], workSchema: work, analystAnswers: [json({ action: 'COMPLETE', reason: 'ok', refs: [REF], knowledge: { claims: [{ id: 'k1', rev: 1, statement: 'x', status: 'CANDIDATE', basisRefs: [] }] } })] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 20 });
  const packets = [];
  for (let c = 1; c <= 3; c++) { const p = await x.store.getPacket(r.researchId, c).catch(() => null); if (p) packets.push(p); }
  assert.ok(packets.some((p) => p.knowledge && p.evidenceContractVersion === K.EVIDENCE_CONTRACT), JSON.stringify(packets.map((p) => Object.keys(p))));
});

// ---------- ревью P7-R3 ----------
test('ревью 1: старая запись владельца после переоткрытия противоречия недействительна; новая запись принимается', () => {
  const ent = (id, revs) => ({ basisId: id, taskVersion: 1, revs, contradictionId: 'x1', decision: 'RESOLVED', text: 'разрешено' });
  const old = ent('bo', { k1: 1, k2: 1 });
  const rev2 = { fresh: true, cycleId: 3, knowledge: { claims: [{ id: 'k1', rev: 2, statement: 'a2', status: 'CANDIDATE', basisRefs: [] }] } };
  const again = (bases, ref) => ({ fresh: true, cycleId: 4, knowledge: { bases, contradictions: [{ id: 'x1', rev: 2, status: 'RESOLVED', claimRefs: ['k1', 'k2'], basisRefs: [ref] }] } });
  const head = [two(), kc('RESOLVED', [bo]), rev2];
  assert.equal(K.fold(head, [], [old]).contradictions.x1.status, 'OPEN');
  assert.equal(code(() => K.fold([...head, again([], 'bo')], [], [old])), 'KNOWLEDGE_NO_BASIS', 'старая запись');
  const bo2 = basis('bo2', 4, 'OWNER_EVIDENCE');
  assert.equal(K.fold([...head, again([bo2], 'bo2')], [], [old, ent('bo2', { k1: 2, k2: 1 })]).contradictions.x1.status, 'RESOLVED');
  // то же для ACCEPT_LIMIT
  const lim = { ...old, decision: 'ACCEPT_LIMIT' };
  const againL = { fresh: true, cycleId: 4, knowledge: { contradictions: [{ id: 'x1', rev: 2, status: 'ACCEPTED_LIMIT', claimRefs: ['k1', 'k2'], basisRefs: ['bo'] }] } };
  assert.equal(code(() => K.fold([two(), kc('ACCEPTED_LIMIT', [bo]), rev2, againL], [], [lim])), 'KNOWLEDGE_NO_BASIS');
});
test('ревью 3: смена dependsOn при том же тексте и covers — проверка прежней сущности обязательство не закрывает', () => {
  const k2 = { id: 'k2', rev: 1, statement: 'B', status: 'CANDIDATE', basisRefs: [] };
  const p1 = rec(1, { bases: [basis('b1', 1, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [o1], claims: [k1(1, ['o1']), k2] }, 'k1@1', T, ['o1']);
  const b4 = basis('b4', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1' });
  const next = (dependsOn) => rec(2, { bases: [b4], claims: [{ ...k1(2, ['o1']), basisRefs: ['b4'], ...(dependsOn ? { dependsOn } : {}) }], obligations: [{ id: 'o1', rev: 2, status: 'CLOSED', closeBasisRefs: ['b4'] }] }, 'k1@1', T, ['o1']);
  assert.equal(K.fold([p1, next()]).obligations.o1.status, 'CLOSED');
  assert.equal(code(() => K.fold([p1, next(['k2:1'])])), 'KNOWLEDGE_NO_BASIS');
});
test('ревью 5: RESOLVED по записи с утверждением, но без contradictionId, не принимается', () => {
  const run = (e) => () => K.fold([two(), kc('RESOLVED', [bo])], [], [e]);
  assert.equal(code(run({ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, claimId: 'k1', decision: 'RESOLVED', text: 'разрешено' })), 'KNOWLEDGE_NO_BASIS');
  assert.equal(run({ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x1', decision: 'RESOLVED', text: 'разрешено' })().contradictions.x1.status, 'RESOLVED');
});

// ---------- P1-3 и ревью 2, 4 ----------
const PAD = ' ' + 'x'.repeat(4500);
const cwork = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [
  { ref: 'r1', kind: 'round', models: [{ name: 'Gemini' }, { name: 'DeepSeek' }] },
  { ref: 'r2', kind: 'round', models: [{ name: 'Claude' }], input: 'previous' }] };
const paused = async () => {
  const types = [];
  const x = await fixture({ telemetry: { async append(type) { types.push(type); } }, models: ['Gemini', 'DeepSeek', 'Claude'], workSchema: cwork,
    workAnswer: (name) => ({ Gemini: '37' + PAD, DeepSeek: '41' + PAD, Claude: 'итог 35' })[name],
    analystAnswers: [json({ action: 'CONTINUE', reason: 'ещё', refs: ['cycle=1 step=2 model=Claude'] }), json({ action: 'COMPLETE', reason: 'стоп', refs: ['cycle=1 step=2 model=Claude'] })] });
  const r = await x.runner.start({ task: '[CIRCLE_CONTEXT: latest-summary]\nSolve it', maxCalls: 20, maxPromptChars: 12000 });
  assert.equal(r.state.lastDecision.reason, 'CONFLICT_OUT_OF_CONTEXT');
  return { x, r, types };
};
test('P1-3: acceptTruncation оставляет постоянную запись о нерешённом расхождении; пауза PARTIAL_COMPLETE, публикация с conflict', async () => {
  const { x, r, types } = await paused();
  const r2 = await x.runner.resume(r.researchId, { maxCalls: 20, acceptTruncation: true });
  const ev = (r2.state.ownerEvidence || []).filter((e) => e.decision === 'ACCEPT_TRUNCATION');
  assert.equal(ev.length, 1);
  assert.equal(types.filter((t) => t === 'CONFLICT_TRUNCATION_ACCEPTED').length, 1, 'ровно одно событие');
  const r3 = await x.runner.resume(r.researchId, { maxCalls: 20, maxPromptChars: 60000 });
  assert.equal(r3.state.lastDecision.reason, 'PARTIAL_COMPLETE');
  assert.match(JSON.stringify(r3.state.lastDecision.detail.errors), /усечение контекста/);
  const closed = await x.runner.resolveUnknown(r.researchId, 'close');
  assert.equal(closed.state.phase, 'COMPLETED');
  assert.notEqual(closed.state.finalStatus, 'VERIFIED_SOLUTION');
  assert.equal(closed.state.finalStatus, 'PARTIAL');
  assert.ok(closed.state.finalPublication.unverifiedParts.some((p) => p.kind === 'conflict'), JSON.stringify(closed.state.finalPublication));
});
test('ревью 2: acceptTruncation вне паузы конфликта игнорируется, записи ACCEPT_TRUNCATION нет; с вводом владельца не ломается', async () => {
  const { x, r } = await paused();
  const r2 = await x.runner.resume(r.researchId, { maxCalls: 20, acceptTruncation: true, ownerInput: { text: 'Уточнённая постановка', newTask: true } });
  assert.equal((r2.state.ownerEvidence || []).filter((e) => e.decision === 'ACCEPT_TRUNCATION').length, 1);
  assert.ok((r2.state.taskVersions || []).length >= 1, 'новая постановка принята вместе с принятием усечения');
  const y = await fixture({ models: ['GPT', 'Claude'], workSchema: { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }] }] }, analystAnswers: [json({ action: 'WAIT_OWNER', reason: 'нужен ответ', refs: ['cycle=1 step=1 model=GPT'] })] });
  const p = await y.runner.start({ task: 'Solve it', maxCalls: 20 });
  assert.equal(p.state.phase, 'PAUSED');
  const q = await y.runner.resume(p.researchId, { maxCalls: 20, acceptTruncation: true });
  assert.equal((q.state.ownerEvidence || []).filter((e) => e.decision === 'ACCEPT_TRUNCATION').length, 0);
});

test('ревью 2 (1): повторное закрытие переоткрытого противоречия с суженным набором claimRefs отклоняется; запись владельца покрывает весь набор', () => {
  const cl = (id, rev = 1, st = id) => ({ id, rev, statement: st, status: 'CANDIDATE', basisRefs: [] });
  const three = { fresh: true, cycleId: 1, knowledge: { claims: [cl('k1'), cl('k2'), cl('k3')] } };
  const ent = (id, revs) => ({ basisId: id, taskVersion: 1, revs, contradictionId: 'x1', decision: 'RESOLVED', text: 'разрешено' });
  const close = (cycleId, rev, refs, bid, bases) => ({ fresh: true, cycleId, knowledge: { bases, contradictions: [{ id: 'x1', rev, status: 'RESOLVED', claimRefs: refs, basisRefs: [bid] }] } });
  const first = close(2, 1, ['k1', 'k2', 'k3'], 'bo', [bo]);
  const old = ent('bo', { k1: 1, k2: 1, k3: 1 });
  const edit = { fresh: true, cycleId: 3, knowledge: { claims: [cl('k3', 2, 'k3 новое')] } };
  const head = [three, first, edit];
  assert.equal(K.fold(head, [], [old]).contradictions.x1.status, 'OPEN');
  // суженный набор с прежней записью
  assert.equal(code(() => K.fold([...head, close(4, 2, ['k1', 'k2'], 'bo', [])], [], [old])), 'KNOWLEDGE_NO_BASIS');
  // суженный набор с новой записью, покрывающей только эти ревизии
  const bo2 = basis('bo2', 4, 'OWNER_EVIDENCE');
  assert.equal(code(() => K.fold([...head, close(4, 2, ['k1', 'k2'], 'bo2', [bo2])], [], [old, ent('bo2', { k1: 1, k2: 1 })])), 'KNOWLEDGE_NO_BASIS');
  // та же дельта с правкой k3: суженный набор тоже отклоняется
  const together = { fresh: true, cycleId: 3, knowledge: { claims: [cl('k3', 2, 'k3 новое')], contradictions: [{ id: 'x1', rev: 2, status: 'RESOLVED', claimRefs: ['k1', 'k2'], basisRefs: ['bo'] }] } };
  assert.equal(code(() => K.fold([three, first, together], [], [old])), 'KNOWLEDGE_NO_BASIS');
  // запись, у которой revs уже набора, не годится и для полного набора
  const bo3 = basis('bo3', 4, 'OWNER_EVIDENCE');
  assert.equal(code(() => K.fold([...head, close(4, 2, ['k1', 'k2', 'k3'], 'bo3', [bo3])], [], [old, ent('bo3', { k1: 1, k2: 1 })])), 'KNOWLEDGE_NO_BASIS');
  // полный набор с записью на все участников принимается и хранит всех
  const bo4 = basis('bo4', 4, 'OWNER_EVIDENCE');
  const ok = K.fold([...head, close(4, 2, ['k1', 'k2', 'k3'], 'bo4', [bo4])], [], [old, ent('bo4', { k1: 1, k2: 1, k3: 2 })]);
  assert.equal(ok.contradictions.x1.status, 'RESOLVED');
  assert.deepEqual(Object.keys(ok.contradictions.x1.settled.revs).sort(), ['k1', 'k2', 'k3']);
});

test('ревью 2 (4): путь controller.resume/store.decide с ownerInput {acceptTruncation} пишет ACCEPT_TRUNCATION только при паузе CONFLICT_OUT_OF_CONTEXT', async () => {
  const { createStateStore } = require('../disput/thecycle/state-store.js');
  const { createFakeIndexedDB } = require('./thecycle-fake-idb.js');
  const mk = async (reason) => {
    const store = await createStateStore({ indexedDB: createFakeIndexedDB() });
    await store.createResearch({ researchId: 'r', task: 't', pipelineRef: 'p', maxCalls: 5 });
    const fence = await store.acquire({ researchId: 'r', ownerId: 'o' });
    const s1 = await store.decide(fence, { expectedVersion: 0, action: 'PAUSE', reason });
    return { store, fence, s1 };
  };
  const other = await mk('WAIT_OWNER');
  const a = await other.store.decide(other.fence, { expectedVersion: other.s1.stateVersion, action: 'RESUME', ownerInput: { acceptTruncation: true } });
  assert.deepEqual(a.ownerEvidence || [], [], 'вне конфликтной паузы запись не пишется');
  const conf = await mk('CONFLICT_OUT_OF_CONTEXT');
  const b = await conf.store.decide(conf.fence, { expectedVersion: conf.s1.stateVersion, action: 'RESUME', ownerInput: { acceptTruncation: true } });
  assert.deepEqual((b.ownerEvidence || []).map((e) => e.decision), ['ACCEPT_TRUNCATION']);
});
test('ревью 2 (4): событие CONFLICT_TRUNCATION_ACCEPTED идёт после записи ACCEPT_TRUNCATION', async () => {
  const seen = [];
  const types = [];
  const x = await fixture({ telemetry: { async append(type, payload) { types.push(type); if (type === 'CONFLICT_TRUNCATION_ACCEPTED') seen.push(JSON.stringify(payload)); } }, models: ['Gemini', 'DeepSeek', 'Claude'], workSchema: cwork,
    workAnswer: (name) => ({ Gemini: '37' + PAD, DeepSeek: '41' + PAD, Claude: 'итог 35' })[name],
    analystAnswers: [json({ action: 'CONTINUE', reason: 'ещё', refs: ['cycle=1 step=2 model=Claude'] }), json({ action: 'COMPLETE', reason: 'стоп', refs: ['cycle=1 step=2 model=Claude'] })] });
  const r = await x.runner.start({ task: '[CIRCLE_CONTEXT: latest-summary]\nSolve it', maxCalls: 20, maxPromptChars: 12000 });
  assert.equal(types.includes('CONFLICT_TRUNCATION_ACCEPTED'), false);
  await x.runner.resume(r.researchId, { maxCalls: 20, acceptTruncation: true });
  assert.equal(seen.length, 1);
  assert.match(seen[0], /ACCEPT_TRUNCATION/, 'в событии состояние уже с записью о принятии');
});

test('ревью 3 (1): сужение набора claimRefs через статус OPEN отклоняется; расширение допустимо и переоткрывает прежнее закрытие', () => {
  const cl = (id) => ({ id, rev: 1, statement: id, status: 'CANDIDATE', basisRefs: [] });
  const three = { fresh: true, cycleId: 1, knowledge: { claims: [cl('k1'), cl('k2'), cl('k3'), cl('k4')] } };
  const open = (cycleId, rev, refs) => ({ fresh: true, cycleId, knowledge: { contradictions: [{ id: 'x1', rev, status: 'OPEN', claimRefs: refs, basisRefs: [] }] } });
  const ent = { basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x1', decision: 'ACCEPT_LIMIT', text: 'принято' };
  const lim = (cycleId, rev, refs) => ({ fresh: true, cycleId, knowledge: { bases: [basis('bo', cycleId, 'OWNER_EVIDENCE')], contradictions: [{ id: 'x1', rev, status: 'ACCEPTED_LIMIT', claimRefs: refs, basisRefs: ['bo'] }] } });
  assert.equal(code(() => K.fold([three, open(2, 1, ['k1', 'k2', 'k3']), open(3, 2, ['k1', 'k2'])])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(() => K.fold([three, open(2, 1, ['k1', 'k2', 'k3']), open(3, 2, ['k1', 'k2']), lim(4, 3, ['k1', 'k2'])], [], [ent])), 'KNOWLEDGE_NO_BASIS');
  // расширение: закрытое противоречие дополняется участником и снова открыто
  const closed = K.fold([three, open(2, 1, ['k1', 'k2']), lim(3, 2, ['k1', 'k2'])], [], [ent]);
  assert.equal(closed.contradictions.x1.status, 'ACCEPTED_LIMIT');
  const wide = K.fold([three, open(2, 1, ['k1', 'k2']), lim(3, 2, ['k1', 'k2']), open(4, 3, ['k1', 'k2', 'k3'])], [], [ent]);
  assert.equal(wide.contradictions.x1.status, 'OPEN');
  assert.deepEqual(wide.contradictions.x1.claimRefs, ['k1', 'k2', 'k3']);
});

test('P7-R4 (2): устаревшее VERIFIED-основание (позже независимая проверка с противоположным вердиктом, пометка к переоценке) противоречие не разрешает', () => {
  const bv = basis('bv', 3, 'EXPERT_CONFIRMATION', { claimId: 'k1' });
  const base = [two(), rec(3, { bases: [bv] }, 'k1@1', 'a')];
  const resolve = { fresh: true, cycleId: 5, knowledge: { contradictions: [{ id: 'x1', rev: 1, status: 'RESOLVED', claimRefs: ['k1', 'k2'], basisRefs: ['bv'] }] } };
  assert.equal(K.fold([...base, resolve]).contradictions.x1.status, 'RESOLVED', 'без противоположной проверки разрешает');
  const refuted = rec(4, {}, 'k1@1', 'a', [], { verdict: 'CONTRADICTED' });
  assert.equal(code(() => K.fold([...base, refuted, resolve])), 'KNOWLEDGE_NO_BASIS', 'позже независимое опровержение');
  const weak = rec(4, {}, 'k1@1', 'a', [], { verdict: 'CONTRADICTED', independence: 'SAME_MODEL' });
  assert.equal(K.fold([...base, weak, resolve]).contradictions.x1.status, 'RESOLVED', 'недостаточно независимое опровержение не учитывается');
  // участник DISPUTED с настоящим основанием (ответ модели) той же ревизии, что проверена
  const bm = basis('bm', 1, 'MODEL_ANSWER');
  const disp = { fresh: true, cycleId: 1, knowledge: { bases: [bm], claims: [{ id: 'k1', rev: 1, statement: 'a', status: 'DISPUTED', basisRefs: ['bm'] }, { id: 'k2', rev: 1, statement: 'b', status: 'CANDIDATE', basisRefs: [] }] } };
  assert.equal(K.fold([disp, rec(3, { bases: [bv] }, 'k1@1', 'a')]).claims.k1.status, 'DISPUTED');
  assert.equal(code(() => K.fold([disp, rec(3, { bases: [bv] }, 'k1@1', 'a'), resolve])), 'KNOWLEDGE_NO_BASIS', 'утверждение оспорено');
});

test('P7-R4 (2): пометка claim:<id> в needsReassessment делает VERIFIED-основание устаревшим', () => {
  const cl = (id, rev, extra = {}) => ({ id, rev, statement: id === 'k1' ? 'a' : id, status: 'CANDIDATE', basisRefs: [], ...extra });
  const first = { fresh: true, cycleId: 1, knowledge: { claims: [cl('k3', 1), cl('k1', 1, { dependsOn: ['k3:1'] }), cl('k2', 1)] } };
  const bv = basis('bv', 3, 'EXPERT_CONFIRMATION', { claimId: 'k1' });
  const verified = rec(3, { bases: [bv] }, 'k1@1', 'a');
  const resolve = { fresh: true, cycleId: 5, knowledge: { contradictions: [{ id: 'x1', rev: 1, status: 'RESOLVED', claimRefs: ['k1', 'k2'], basisRefs: ['bv'] }] } };
  assert.equal(K.fold([first, verified, resolve]).contradictions.x1.status, 'RESOLVED', 'без изменения зависимости разрешает');
  const change = { fresh: true, cycleId: 4, knowledge: { claims: [cl('k3', 2)] } };
  const s = K.fold([first, verified, change]);
  assert.ok(s.needsReassessment.includes('claim:k1'), 'k1 помечен к переоценке');
  assert.equal(code(() => K.fold([first, verified, change, resolve])), 'KNOWLEDGE_NO_BASIS');
});

test('P7-R4 (4): старые RESOLVED/ACCEPTED_LIMIT без settled (пакеты без версии контракта) при fold становятся OPEN с историей; заново подтверждаются по правилам P7-R3', () => {
  const ent = { basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x1', decision: 'ACCEPT_LIMIT', text: 'принято' };
  const old = (status) => ({ cycleId: 2, knowledge: { bases: [basis('bo', 2, 'OWNER_EVIDENCE')], contradictions: [{ id: 'x1', rev: 1, status, claimRefs: ['k1', 'k2'], basisRefs: ['bo'] }] } });
  const oldFirst = { cycleId: 1, knowledge: two().knowledge };
  for (const st of ['RESOLVED', 'ACCEPTED_LIMIT']) {
    const s = K.fold([oldFirst, old(st)], [], [ent]);
    assert.equal(s.contradictions.x1.status, 'OPEN', st);
    assert.equal(s.contradictions.x1.reopenedFrom.status, st);
    assert.equal(K.openContradictions(s).length, 1);
  }
  // новое подтверждение по правилам P7-R3 (strict-пакет с записью владельца) закрывает, с settled
  const again = { fresh: true, cycleId: 3, knowledge: { contradictions: [{ id: 'x1', rev: 2, status: 'ACCEPTED_LIMIT', claimRefs: ['k1', 'k2'], basisRefs: ['bo'] }] } };
  const s2 = K.fold([oldFirst, old('ACCEPTED_LIMIT'), again], [], [ent]);
  assert.equal(s2.contradictions.x1.status, 'ACCEPTED_LIMIT');
  assert.ok(s2.contradictions.x1.settled);
});
