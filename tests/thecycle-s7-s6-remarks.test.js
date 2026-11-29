'use strict';
// S7: замечания проверки S6 — старые пакеты, сжатие проекции, rollbackTo.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, json } = require('./thecycle-g3-fixture.js');
const { createFakeIndexedDB, installKeyRange } = require('./thecycle-fake-idb.js');
const { createStateStore } = require('../disput/thecycle/state-store.js');
const { restore } = require('../disput/thecycle/restore-service.js');
const K = require('../disput/thecycle/knowledge.js');
const policyApi = require('../disput/thecycle/circle-policy.js');
installKeyRange();

const REF = 'cycle=1 step=1 model=GPT';
const stratSchema = (task) => ({ schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }], input: 'none', task }] });
const change = (extra = {}) => json({ action: 'CHANGE_STRATEGY', reason: 'смена', refs: [REF], ...extra });
const done = json({ action: 'COMPLETE', reason: 'стоп', refs: [REF] });
const OBL = { id: 'o1', rev: 1, requirementRef: 'R1', statement: 'доказать границу X', status: 'OPEN' };
const CL = { id: 'k1', rev: 1, statement: 'утверждение', status: 'CANDIDATE', basisRefs: [] };
const run = async (answers, options = {}) => {
  const x = await fixture({ analystAnswers: answers, ...options });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 60 });
  return { x, r, packet: (n) => x.store.getPacket(r.researchId, n) };
};

test('S6(а): старый пакет с нестроковыми expected/outcome восстанавливается; новое решение проверяется строго', () => {
  const knowledge = { knowledgeFormat: K.FORMAT, methods: [{ method: 'm', expected: ['a', 'b'], outcome: { x: 1 } }] };
  const s = K.fold([{ cycleId: 2, knowledge }]);
  assert.equal(s.methods.length, 1);
  assert.equal(typeof s.methods[0].expected, 'string');
  assert.equal(typeof s.methods[0].outcome, 'string');
  assert.ok(s.methods[0].expected.length <= 500);
  const long = K.fold([{ cycleId: 2, knowledge: { knowledgeFormat: K.FORMAT, methods: [{ method: 'm', expected: ['z'.repeat(2000)] }] } }]);
  assert.ok(long.methods[0].expected.length <= 500);
  assert.throws(() => K.fold([{ cycleId: 2, fresh: true, knowledge }]), /method|KNOWLEDGE_SHAPE_INVALID/);
});

test('S6(б): при сжатии проекции у каждого непустого раздела остаётся первая строка, id снимаются раньше', () => {
  const s = K.emptyState();
  for (let i = 1; i <= 30; i++) {
    s.obligations['o' + i] = { id: 'o' + i, rev: 1, requirementRef: 'R' + i, statement: 'обяз ' + i, status: 'OPEN' };
    s.claims['k' + i] = { id: 'k' + i, rev: 1, statement: 'утв ' + i + ' ' + 'x'.repeat(100), status: 'CANDIDATE', basisRefs: [] };
    s.methods.push({ method: 'm' + i, cycleId: i });
  }
  const r = K.projection(s, 500);
  assert.ok(r.text.length <= 500);
  for (const key of ['obligations', 'claims', 'methods']) assert.ok(r.manifest.lists[key].shown >= 1, key);
});

test('S6(в): текст ошибки диапазона rollbackTo', () => {
  const ctx = { lastCommittedPacket: 4, packets: new Map(), roles: new Map() };
  const p = policyApi.parseDecision(json({ action: 'CHANGE_STRATEGY', reason: 'r', refs: [], rollbackTo: 9 }), ctx);
  assert.match(p.errors.join('|'), /rollbackTo: номер цикла, целое от 1 до 4/);
});

test('S6(в): rollbackTo на цикл со ссылкой schema:cK берёт схему из пакета K; недоступная схема отклоняется', async () => {
  const answers = [change({ schema: stratSchema('A') }), change({ schema: stratSchema('B'), knowledge: { obligations: [OBL] } }), change({ rollbackTo: 3, knowledge: { claims: [CL] } }), done];
  const ok = await run([...answers]);
  const p6 = await ok.packet(6);
  assert.equal(p6.decision.reason, 'STRATEGY_CHANGED');
  assert.equal(p6.decision.detail.rollbackTo, 3);
  assert.equal(p6.decision.detail.schema.steps[0].task, 'A');
  let late = false;
  const wrap = (store) => ({ ...store, getPacket: async (id, n) => { const p = await store.getPacket(id, n); if (n === 5 && p) late = true; if (late && n === 2 && p?.decision?.detail?.schema) { const c = JSON.parse(JSON.stringify(p)); delete c.decision.detail.schema; return c; } return p; } });
  const bad = await run([...answers], { storeWrap: wrap });
  assert.equal(bad.r.state.lastDecision.reason, 'STRATEGY_REJECTED');
  assert.match(bad.r.state.lastDecision.detail.errors[0], /rollbackTo: схема цикла 3 недоступна/);
});

test('S6(в): rollbackPoint=null, если до смены не было рабочего цикла; строки «точка возврата» нет', async () => {
  const packets = new Map([[1, { cycleId: 1, pipelineRef: 'thecycle:circle:r:analyst:c1', decision: { action: 'CONTINUE', detail: { action: 'CHANGE_STRATEGY', schema: stratSchema('A') } } }]]);
  const store = { getPacket: async (id, n) => packets.get(n) || null };
  const state = { researchId: 'r', lastCommittedPacket: 1, taskVersions: [], ownerEvidence: [], budget: { maxCalls: 10, usedCalls: 1 } };
  const dyn = await policyApi.dynamics({ store, state, role: (ref) => (/:analyst:/.test(ref) ? 'analyst' : 'work') });
  assert.equal(dyn.rollbackPoint, null);
  assert.doesNotMatch(dyn.text(), /точка возврата/);
});

test('S6(в): исследование с rollbackTo/rollbackPoint переживает копию и восстановление', async () => {
  const { x, r } = await run([change({ schema: stratSchema('A') }), change({ rollbackTo: 1, knowledge: { obligations: [OBL] } }), done]);
  const id = r.researchId;
  const before = (await x.store.getPacket(id, 4)).decision.detail;
  assert.equal(before.rollbackTo, 1);
  const envelope = await x.store.exportVerifiedBackup();
  const idb = createFakeIndexedDB();
  const holder = await createStateStore({ indexedDB: idb });
  const res = await restore({ backupService: { async getVerifiedEnvelope() { return envelope; } }, stateStore: holder, indexedDB: idb, key: 'k', targetName: 'auto-orchestr-thecycle-restore-abcdef12', transportQuiescent: true });
  assert.equal(res.status, 'RESTORED_PAUSED');
  const again = await createStateStore({ indexedDB: idb, name: 'auto-orchestr-thecycle-restore-abcdef12' });
  const after = (await again.getPacket(id, 4)).decision.detail;
  assert.equal(after.rollbackTo, 1);
  assert.equal(after.rollbackPoint, before.rollbackPoint);
});
