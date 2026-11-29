'use strict';
// S7: rollbackTo восстанавливает схему, которая шла в указанном цикле, а не текущий выбор панели или копию в хранилище страницы.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, json } = require('./thecycle-g3-fixture.js');
const REF = 'cycle=1 step=1 model=GPT';
const panel = (task) => ({ schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }], task }] });
const wait = json({ action: 'WAIT_OWNER', reason: 'стоп', refs: [REF], question: 'q' });
const back = json({ action: 'CHANGE_STRATEGY', reason: 'назад', refs: [REF], rollbackTo: 1, knowledge: { claims: [{ id: 'k1', rev: 1, statement: 's', status: 'CANDIDATE', basisRefs: [] }] } });
const edit = async (x, id, task) => { const k = 'thecycle.circle.research.' + id; const cur = (await x.storage.get(k))[k]; await x.storage.set({ [k]: { ...cur, schema: { ...panel(task), run: { policy: 'auto' } } } }); };

test('схему правят в панели и в хранилище страницы после старта, Resume, rollbackTo: восстановлена исходная версия', async () => {
  const live = panel('ИСХОДНАЯ');
  const x = await fixture({ models: ['GPT'], workSchema: live, analystAnswers: [wait, back, wait] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30 });
  assert.equal(r.state.lastDecision.reason, 'WAIT_OWNER');
  live.steps[0].task = 'ПРАВКА В ПАНЕЛИ';
  await edit(x, r.researchId, 'ПРАВКА В ХРАНИЛИЩЕ');
  const again = await x.runner.resume(r.researchId, { ownerInput: { text: 'продолжай' } });
  const p = await x.store.getPacket(r.researchId, 3);
  assert.equal(p.decision.detail.rollbackTo, 1, JSON.stringify(again.state.lastDecision));
  assert.equal(p.decision.detail.schema.steps[0].task, 'ИСХОДНАЯ');
});

test('старое исследование без записанного хеша и расхождение копий схемы: rollbackTo отклонён, причина в паузе', async () => {
  const live = panel('ИСХОДНАЯ');
  // исследование начато на старой версии: в состоянии нет хеша схемы
  const strip = (store) => ({ ...store, createResearch: (a) => { const c = { ...a.config }; delete c.schemaHash; return store.createResearch({ ...a, config: c }); } });
  const x = await fixture({ models: ['GPT'], workSchema: live, storeWrap: strip, analystAnswers: [wait, back, wait, wait] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30 });
  await edit(x, r.researchId, 'ПРАВКА В ХРАНИЛИЩЕ');
  const a = await x.runner.resume(r.researchId, { ownerInput: { text: 'продолжай' } });
  const p = await x.store.getPacket(r.researchId, 3);
  assert.notEqual(p?.decision?.detail?.rollbackTo, 1, 'откат принят без проверки версии схемы');
  assert.equal(a.state.lastDecision.reason, 'STRATEGY_REJECTED');
  assert.match(JSON.stringify(a.state.lastDecision.detail.errors), /версия схемы цикла 1 недоступна/);
});
