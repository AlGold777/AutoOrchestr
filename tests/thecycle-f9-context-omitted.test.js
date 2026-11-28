'use strict';
// F9: circle-context не теряет строки молча: метка и перечень пропущенного.
const test = require('node:test');
const assert = require('node:assert/strict');
const context = require('../disput/thecycle/circle-context.js');

const report = (texts) => ({ status: 'PIPELINE_COMPLETE', stopReason: 'steps_done', unresolvedBatchIds: [],
  steps: texts.map((t) => ({ skipped: false, outcome: { GPT: { ok: true, text: t, model: 'GPT' } } })) });
function stub(cycles) {
  return { async getPacket(rid, id) { const c = cycles[id]; return c ? { researchId: rid, cycleId: id, status: 'RECORDED_RESULT', runId: 'run' + id, resultEventId: 'e' + id } : null; },
    async getEvents(rid, runId) { const id = Number(runId.slice(3)); return [{ eventId: 'e' + id, payload: { report: report(cycles[id]) } }]; } };
}
const state = (n) => ({ researchId: 'r', task: 'T', nextCycle: n + 1, lastCommittedPacket: n });

test('F9: строки без места не теряются молча — метка в тексте и перечень в манифесте', async () => {
  const store = stub({ 1: ['A'.repeat(300), 'B'.repeat(300), 'C'.repeat(300), 'D'.repeat(300), 'E'.repeat(300)] });
  let ctx;
  const task = await context.buildTask({ state: state(1), store, maxChars: 1300, onContext: (v) => { ctx = v; } });
  assert.ok(task.length <= 1300);
  assert.ok(ctx.omitted.length >= 1);
  assert.match(task, /\[CIRCLE: пропущено/);
  for (const row of ctx.omitted) assert.ok(task.includes('cycle=' + row.cycleId + ' step=' + row.step), JSON.stringify(row));
  assert.equal(ctx.included.length + ctx.omitted.length, 5);
});

test('F9: когда пропусков нет, метки нет', async () => {
  const store = stub({ 1: ['короткий ответ'] });
  let ctx;
  const task = await context.buildTask({ state: state(1), store, maxChars: 5000, onContext: (v) => { ctx = v; } });
  assert.doesNotMatch(task, /пропущено/); assert.deepEqual(ctx.omitted, []);
});
