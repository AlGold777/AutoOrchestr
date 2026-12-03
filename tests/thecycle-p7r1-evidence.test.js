'use strict';
// P7-R1: P4 (обязательства и зависимости) и P6 (первичные свидетельства).
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../disput/thecycle/knowledge.js');
const policyApi = require('../disput/thecycle/circle-policy.js');
const context = require('../disput/thecycle/circle-context.js');
const { fixture, json } = require('./thecycle-g3-fixture.js');

const basis = (id, cycle, kind, ref = {}, extra = {}) => ({ id, kind, ref: { cycleId: cycle, runId: 'r' + cycle, eventId: 'e', ...ref }, provenance: { model: 'M', role: 'work' }, ...extra });
// P7-R3: запись проверки несёт набор результатов с covers проверенной ревизии (covers по умолчанию — o1).
const covSet = (claimRef, covers) => { const m = /^(.+)@(\d+)$/.exec(claimRef || ''); return m ? { taskVersion: 1, claims: [{ id: m[1], rev: Number(m[2]), covers }], obligations: [] } : undefined; };
const rec = (cycleId, knowledge, verdict, claimRef, claim, covers = ['o1']) => ({ fresh: true, cycleId, pipelineRef: 'p:verify:c' + (cycleId - 1), decision: { detail: { verificationRecord: { verdict, claimRef, independence: 'DIFFERENT_MODEL', claim, coverageSet: covSet(claimRef, covers) } } }, knowledge });
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const T = 'A верно';
const o1 = { id: 'o1', rev: 1, requirementRef: 'R1', status: 'OPEN' };
const close = (rev, refs) => ({ id: 'o1', rev, status: 'CLOSED', closeBasisRefs: refs });
const fold = (...p) => K.fold(p);
// k1 SUPPORTED по проверке, o1 открыто.
const c1 = () => rec(1, { bases: [basis('b1', 1, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [o1],
  claims: [{ id: 'k1', rev: 1, statement: T, status: 'SUPPORTED', basisRefs: ['b1'], covers: ['o1'] }] }, 'VERIFIED', 'k1@1', T);
const cand = (statement = T) => ({ cycleId: 1, knowledge: { bases: [basis('bm', 1, 'MODEL_ANSWER')], obligations: [o1], claims: [{ id: 'k1', rev: 1, statement, status: 'CANDIDATE', basisRefs: ['bm'] }] } });

// ---------- P4 ----------
test('P4: закрытие сильным основанием без привязки к обязательству или утверждению отклонено', () => {
  const free = rec(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION')], obligations: [close(2, ['b2'])] }, 'VERIFIED', 'k1@1', T);
  assert.equal(code(() => fold(c1(), free)), 'KNOWLEDGE_NO_BASIS');
  const linked = rec(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [close(2, ['b2'])] }, 'VERIFIED', 'k1@1', T);
  assert.equal(fold(c1(), linked).obligations.o1.status, 'CLOSED');
});

test('P4: основание, привязанное к утверждению CANDIDATE или INSUFFICIENT, обязательство не закрывает', () => {
  const byClaim = rec(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [close(2, ['b2'])] }, 'VERIFIED', 'k1@1', T);
  assert.equal(code(() => fold(cand(), byClaim)), 'KNOWLEDGE_NO_BASIS');
  const insufficient = { cycleId: 2, knowledge: { bases: [basis('bi', 2, 'MODEL_ANSWER')], claims: [{ id: 'k1', rev: 2, statement: T, status: 'INSUFFICIENT', basisRefs: ['bi'] }] } };
  const late = rec(3, { bases: [basis('b3', 3, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [close(2, ['b3'])] }, 'VERIFIED', 'k1@1', T);
  assert.equal(fold(cand(), insufficient).claims.k1.status, 'INSUFFICIENT');
  assert.equal(code(() => fold(cand(), insufficient, late)), 'KNOWLEDGE_NO_BASIS');
  // подтверждённое утверждение закрывает
  const ok = rec(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [close(2, ['b2'])] }, 'VERIFIED', 'k1@1', T);
  assert.equal(fold(c1(), ok).obligations.o1.status, 'CLOSED');
});

test('P4: основание на устаревшую ревизию утверждения (claimRef) не годится', () => {
  const r2 = rec(3, { bases: [basis('b5', 3, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k1', rev: 2, statement: T, status: 'SUPPORTED', basisRefs: ['b5'] }] }, 'VERIFIED', 'k1@2', T);
  const stale = rec(4, { bases: [basis('b6', 4, 'EXPERT_CONFIRMATION', { claimRef: 'k1@1' })], obligations: [close(2, ['b6'])] }, 'VERIFIED', 'k1@1', T);
  const fresh = rec(4, { bases: [basis('b6', 4, 'EXPERT_CONFIRMATION', { claimRef: 'k1@2' })], obligations: [close(2, ['b6'])] }, 'VERIFIED', 'k1@2', T);
  assert.equal(code(() => fold(c1(), { cycleId: 2, knowledge: {} }, r2, stale)), 'KNOWLEDGE_NO_BASIS');
  assert.equal(fold(c1(), { cycleId: 2, knowledge: {} }, r2, fresh).obligations.o1.status, 'CLOSED');
});

test('P4: dependsOn на устаревшую ревизию отклонён, на действующую принят', () => {
  const a = (rev, statement) => ({ cycleId: rev, knowledge: { claims: [{ id: 'A', rev, statement, status: 'CANDIDATE' }] } });
  const dep = (ref) => ({ cycleId: 3, knowledge: { claims: [{ id: 'B', rev: 1, statement: 'B', status: 'CANDIDATE', dependsOn: [ref] }] } });
  assert.equal(code(() => fold(a(1, 'a1'), a(2, 'a2'), dep('A:1'))), 'KNOWLEDGE_BAD_REF');
  assert.equal(code(() => fold(a(1, 'a1'), a(2, 'a2'), dep('A:3'))), 'KNOWLEDGE_BAD_REF');
  assert.equal(fold(a(1, 'a1'), a(2, 'a2'), dep('A:2')).claims.B.dependsOn[0], 'A:2');
});

test('P4: изменение A переоценивает всю цепочку A -> B -> C', () => {
  const chain = { cycleId: 1, knowledge: { claims: [
    { id: 'A', rev: 1, statement: 'a1', status: 'CANDIDATE' },
    { id: 'B', rev: 1, statement: 'b', status: 'CANDIDATE', dependsOn: ['A:1'] },
    { id: 'C', rev: 1, statement: 'c', status: 'CANDIDATE', dependsOn: ['B:1'] }] } };
  assert.deepEqual(fold(chain).needsReassessment, []);
  const s = fold(chain, { cycleId: 2, knowledge: { claims: [{ id: 'A', rev: 2, statement: 'a2', status: 'CANDIDATE' }] } });
  assert.deepEqual(s.needsReassessment, ['claim:B', 'claim:C']);
  // пометка C сохраняется, пока B не переоценено, и не размножается на A
  const s2 = fold(chain, { cycleId: 2, knowledge: { claims: [{ id: 'A', rev: 2, statement: 'a2', status: 'CANDIDATE' }] } }, { cycleId: 3, knowledge: {} });
  assert.deepEqual(s2.needsReassessment, ['claim:B', 'claim:C']);
});

test('P4: закрытое обязательство с needsReassessment не считается закрытым (pendingReassessment)', () => {
  const closeP = rec(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [close(2, ['b2'])] }, 'VERIFIED', 'k1@1', T);
  const s = fold(c1(), closeP, rec(3, {}, 'CONTRADICTED', 'k1@1', T));
  assert.equal(s.obligations.o1.status, 'CLOSED');
  assert.deepEqual(K.pendingReassessment(s), ['claim:k1', 'obligation:o1']);
  assert.deepEqual(K.pendingReassessment(fold(c1(), closeP)), []);
  // снятое обязательство переоценки не требует
  const w = K.fold([cand(), { cycleId: 2, knowledge: { obligations: [{ id: 'o9', rev: 1, derivedFrom: 'o1', derivationReason: 'x', status: 'OPEN' }] } },
    { cycleId: 3, knowledge: { obligations: [{ id: 'o9', rev: 2, status: 'WITHDRAWN', reason: 'не нужно' }] } }], [{ taskVersion: 2, atCycle: 3 }]);
  assert.ok(!K.pendingReassessment(w).includes('obligation:o9'));
});

test('P4: COMPLETE блокируется, пока есть утверждения, требующие переоценки', async () => {
  const REF = 'cycle=1 step=1 model=GPT';
  const first = { bases: [basis('b1', 1, 'MODEL_ANSWER', { step: 1, model: 'GPT' })], claims: [
    { id: 'A', rev: 1, statement: 'a1', status: 'CANDIDATE', basisRefs: ['b1'] },
    { id: 'B', rev: 1, statement: 'b', status: 'CANDIDATE', basisRefs: ['b1'], dependsOn: ['A:1'] }] };
  const x = await fixture({ analystAnswers: [
    json({ action: 'CONTINUE', reason: 'ещё', refs: [REF], knowledge: first }),
    json({ action: 'COMPLETE', reason: 'готово', refs: ['cycle=3 step=1 model=GPT'], knowledge: { claims: [{ id: 'A', rev: 2, statement: 'a2', status: 'CANDIDATE' }] } })] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 10 });
  assert.equal(r.state.phase, 'PAUSED');
  assert.equal(r.state.lastDecision.reason, 'REASSESSMENT_PENDING');
  assert.deepEqual(r.state.lastDecision.detail.errors, ['claim:B']);
});

// ---------- P6 ----------
const row = (step, model, text, extra = {}) => ({ step, model, text, ...extra });
const mkStore = (cycles) => ({
  async getPacket(r, id) { return cycles[id] ? { researchId: r, cycleId: id, runId: 'run-' + id, status: 'RECORDED_RESULT', resultEventId: 'e' + id } : null; },
  async getEvents(r, run) { const id = Number(run.split('-')[1]); return [{ eventId: 'e' + id, payload: { report: cycles[id] } }]; } });
const done = (steps) => ({ status: 'PIPELINE_COMPLETE', unresolvedBatchIds: [], steps });
const ok = (text) => ({ ok: true, text });
const task = async (cycles, o = {}) => {
  let meta;
  const text = await context.buildTask({ state: { researchId: 'r', task: 'T', nextCycle: 2, lastCommittedPacket: 1 }, store: mkStore(cycles), mode: 'latest-summary', onContext: (m) => { meta = m; }, ...o });
  return { text, meta };
};

test('P6: расхождение со сводкой — неразрешённый конфликт, а не «верны первичные»', async () => {
  const r = policyApi.summaryInfo([row(1, 'Gemini', '37'), row(2, 'Claude', 'итог 35')], 1, 'latest-summary', 2, 'run-1');
  assert.doesNotMatch(r.text, /верны они/);
  assert.match(r.text, /неразрешённый конфликт/);
  const { text } = await task({ 1: done([{ outcome: { Gemini: ok('37') } }, { outcome: { Claude: ok('итог 35') } }]) });
  assert.doesNotMatch(text, /is the evidence/);
  assert.match(text, /unresolved conflict/);
});

test('P6: пустая последняя сводка — ранее принятые ответы остаются PRIMARY', () => {
  const r = policyApi.summaryInfo([row(1, 'Gemini', '37'), row(1, 'DeepSeek', '35'), row(2, 'Claude', '  ')], 1, 'latest-summary', 2, 'run-1');
  assert.equal(r.source, 'earlier-step');
  assert.match(r.text, /model=Gemini PRIMARY\]\n37/);
  assert.match(r.text, /model=DeepSeek PRIMARY\]\n35/);
  assert.doesNotMatch(r.text, /DERIVED-UNVERIFIED-SUMMARY\]/);
});

test('P6: ответы цикла PARTIAL, технически завершённого (steps_done), идут с меткой PARTIAL', async () => {
  const report = { status: 'PARTIAL', stopReason: 'steps_done', unresolvedBatchIds: [], steps: [{ outcome: { A: ok('a1') } }, { outcome: { S: ok('s1') } }] };
  const rows = context.extractAnswers(report);
  assert.ok(rows.every((r) => r.partial === true), JSON.stringify(rows));
  const { text } = await task({ 1: report });
  assert.match(text, /step=1 model=A PARTIAL PRIMARY\]\na1/);
  assert.match(text, /step=2 model=S PARTIAL DERIVED-UNVERIFIED-SUMMARY\]\ns1/);
  const s = policyApi.summaryInfo(rows.map((r) => ({ ...r, run: 'run-1' })), 1, 'latest-summary', 2, 'run-1');
  assert.match(s.text, /model=A PARTIAL PRIMARY\]/);
  assert.match(s.text, /model=S PARTIAL DERIVED-UNVERIFIED-SUMMARY\]/);
  // PIPELINE_COMPLETE метки PARTIAL не получает
  assert.ok(context.extractAnswers(done([{ outcome: { A: ok('a') } }])).every((r) => !r.partial));
});

test('P6: 37/35 — ответ с расходящимся значением идёт первым', async () => {
  const { text } = await task({ 1: done([{ outcome: { DeepSeek: ok('значение 35'), Gemini: ok('значение 37') } }, { outcome: { Claude: ok('итог 35') } }]) });
  assert.ok(text.indexOf('model=Gemini PRIMARY') < text.indexOf('model=DeepSeek PRIMARY'));
});

test('P6: смысловое расхождение при одинаковых числах получает приоритет в тесном контексте', async () => {
  const pad = ' ' + 'x'.repeat(3000);
  const cycles = { 1: done([{ outcome: { Agree: ok('значение 37 допустимо' + pad), Oppose: ok('значение 37 недопустимо' + pad) } }, { outcome: { Claude: ok('значение 37 допустимо') } }]) };
  const { text, meta } = await task(cycles, { maxChars: 4200 });
  assert.match(text, /model=Oppose PRIMARY\]\nзначение 37 недопустимо/);
  assert.ok(meta.included.some((i) => i.model === 'Oppose'));
  assert.ok(text.length <= 4200);
});

test('P6: конфликт, не поместившийся в контекст, явно назван в манифесте и тексте', async () => {
  const pad = ' ' + 'x'.repeat(3000);
  const cycles = { 1: done([{ outcome: { Gemini: ok('37' + pad), DeepSeek: ok('41' + pad) } }, { outcome: { Claude: ok('итог 35') } }]) };
  const { text, meta } = await task(cycles, { maxChars: 4200 });
  assert.ok(Array.isArray(meta.conflicts) && meta.conflicts.length >= 1, JSON.stringify(meta.conflicts));
  assert.ok(meta.conflicts.every((c) => c.cycleId === 1 && c.model && ['excluded', 'truncated'].includes(c.status)));
  assert.match(text, /РАСХОЖДЕНИЕ СО СВОДКОЙ/);
  assert.ok(text.length <= 4200);
  // без расхождения сигнала нет
  const calm = await task({ 1: done([{ outcome: { Gemini: ok('итог 35') } }, { outcome: { Claude: ok('итог 35') } }]) });
  assert.deepEqual(calm.meta.conflicts || [], []);
  assert.doesNotMatch(calm.text, /РАСХОЖДЕНИЕ СО СВОДКОЙ/);
});
