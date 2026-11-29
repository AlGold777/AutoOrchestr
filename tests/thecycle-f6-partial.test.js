'use strict';
// F6: ответы незавершённого цикла попадают в контекст с пометкой PARTIAL, а Resume не посылает их заново.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeIndexedDB, installKeyRange } = require('./thecycle-fake-idb.js');
require('../disput/custom-engine.js');
require('../disput/basic-schema.js');
const { createStateStore } = require('../disput/thecycle/state-store.js');
const { createBasicAdapter } = require('../disput/thecycle/basic-adapter.js');
const { createController } = require('../disput/thecycle/controller.js');
const context = require('../disput/thecycle/circle-context.js');
const { createCircleRunner } = require('../disput/thecycle/circle-runtime.js');
const { createBackupGate } = require('../disput/thecycle/backup-gate.js');
installKeyRange();
const clone = (v) => JSON.parse(JSON.stringify(v));

// script: ответы на последовательные запросы; 'FAIL' — доставленная ошибка без ответа.
async function fixture({ script }) {
  const store = await createStateStore({ indexedDB: createFakeIndexedDB() });
  const values = new Map(), prompts = [], metadata = new Map(); let seq = 0, backups = 0;
  const storage = { async get(k) { return { [k]: values.get(k) }; }, async set(o) { for (const [k, v] of Object.entries(o)) values.set(k, clone(v)); } };
  const bridge = {
    capture: () => ({ models: ['GPT'], errors: [], schema: { schemaVersion: 1, origin: 'user', run: { policy: 'manual' },
      steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }] }, { ref: 'r2', kind: 'round', models: [{ name: 'GPT' }] }] } }),
    accept: () => ({ ok: true }), roleText: () => '', begin() {}, end() {},
    async send(models, byModel) {
      prompts.push(byModel.GPT);
      const next = script.shift();
      return { byModel: { GPT: next === 'FAIL' ? { text: '', status: 'ERROR', answered: false } : { text: next, status: 'SUCCESS', answered: true } } };
    }
  };
  const gate = createBackupGate({ clock: () => 1000 + backups, metadata: {
    async get(id) { return metadata.get(id) || null; },
    async put(id, rev, v) { if ((metadata.get(id)?.revision || 0) !== rev) return false; metadata.set(id, clone(v)); return true; } },
    backup: { async save(key, { requiredCommitId }) { backups++; return { key, verified: true, packetCommitId: requiredCommitId }; } } });
  const runner = createCircleRunner({ bridge, storage, activeStore: { async createActiveStateStore() { return { store, database: 'test', close() {} }; } },
    controllerApi: { createController }, adapterApi: { createBasicAdapter }, contextApi: context,
    createBackup: async () => ({ gate, close() {} }), uuid: () => String(++seq) });
  return { runner, store, prompts };
}

test('F6: после неполного цикла Resume не посылает принятый шаг 1 заново, а ответ входит в отчёт', async () => {
  const x = await fixture({ script: ['Ответ шага 1', 'FAIL', 'FAIL', 'Ответ шага 2'] });
  const r = await x.runner.start({ task: 'Задача', maxCalls: 7 });
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'PARTIAL_OR_UNCERTAIN');
  // шаг 2 пуст: один автоматический повтор в новой вкладке (этап B), оба запроса без ответа
  assert.equal(x.prompts.length, 3);
  const again = await x.runner.resume(r.researchId);
  // повторяется только шаг 2: третий запрос — это шаг 2 с ответом шага 1, четвёртый — уже следующий цикл
  assert.match(x.prompts[3], /Ответ 1:\nОтвет шага 1/);
  assert.match(x.prompts[4], /CIRCLE: iteration 3/);
  assert.match(x.prompts[4], /\[cycle=2 [^\]]*step=1[^\]]*\]\nОтвет шага 1/);
  assert.equal(again.state.budget.usedCalls, 5);
  const packet = await x.store.getPacket(r.researchId, 2);
  const events = await x.store.getEvents(r.researchId, packet.runId);
  const report = events.find((e) => e.eventId === packet.resultEventId).payload.report;
  assert.equal(report.status, 'PIPELINE_COMPLETE');
  assert.equal(report.steps[1].outcome.GPT.text, 'Ответ шага 2');
});

test('F6: ответы неполного цикла видны следующему циклу с пометкой PARTIAL', async () => {
  const x = await fixture({ script: ['Ответ шага 1', 'FAIL'] });
  const r = await x.runner.start({ task: 'Задача', maxCalls: 6 });
  const packet = await x.store.getPacket(r.researchId, 1);
  const events = await x.store.getEvents(r.researchId, packet.runId);
  const report = events.find((e) => e.eventId === packet.resultEventId).payload.report;
  assert.throws(() => context.extractAnswers(report), /CIRCLE_RESULT_NOT_SETTLED/);
  const rows = context.extractAnswers(report, { partial: true });
  assert.deepEqual(rows.map((row) => [row.step, row.text, row.partial]), [[1, 'Ответ шага 1', true]]);
  const state = await x.store.load(r.researchId);
  const task = await context.buildTask({ state: { ...state, task: 'Задача', nextCycle: 2, lastCommittedPacket: 1 }, store: x.store, cycles: [1] });
  assert.match(task, /cycle=1 [^\]]*PARTIAL[^\]]*\]\nОтвет шага 1/);
});
