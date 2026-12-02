'use strict';
// P7-R2 (P6): расхождение первичного ответа со сводкой, не вошедшее в контекст, останавливает цикл.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, json, isAnalyst } = require('./thecycle-g3-fixture.js');

const PAD = ' ' + 'x'.repeat(4500);
const work = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [
  { ref: 'r1', kind: 'round', models: [{ name: 'Gemini' }, { name: 'DeepSeek' }] },
  { ref: 'r2', kind: 'round', models: [{ name: 'Claude' }], input: 'previous' }] };
const make = (answers) => fixture({ models: ['Gemini', 'DeepSeek', 'Claude'], workSchema: work,
  workAnswer: (name) => ({ Gemini: '37' + PAD, DeepSeek: '41' + PAD, Claude: 'итог 35' })[name],
  analystAnswers: answers });
const cont = () => json({ action: 'CONTINUE', reason: 'ещё', refs: ['cycle=1 step=2 model=Claude'] });
const nextWork = (x) => x.sent.filter((s) => !isAnalyst(s.text) && s.text.includes('[CIRCLE: iteration'));
const START = '[CIRCLE_CONTEXT: latest-summary]\nSolve it';

test('P6: расхождение не вошло в контекст — пауза CONFLICT_OUT_OF_CONTEXT со ссылками, рабочий запрос не отправлен', async () => {
  const x = await make([cont(), json({ action: 'COMPLETE', reason: 'стоп', refs: [] })]);
  const r = await x.runner.start({ task: START, maxCalls: 20, maxPromptChars: 12000 });
  assert.equal(r.state.phase, 'PAUSED');
  assert.equal(r.state.lastDecision.reason, 'CONFLICT_OUT_OF_CONTEXT');
  const errors = r.state.lastDecision.detail.errors;
  assert.ok(errors.length >= 1);
  assert.ok(errors.every((e) => /^cycle=1 run=\S+ step=1 model=(Gemini|DeepSeek) (excluded|truncated)$/.test(e)), JSON.stringify(errors));
  assert.equal(nextWork(x).length, 0, 'рабочий запрос следующего цикла не отправлен');
  assert.equal(x.sent.filter((s) => isAnalyst(s.text)).length, 1, 'после паузы аналитик не вызывался');
});

test('P6: после пересборки контекста без конфликтов цикл продолжается (существующий resume)', async () => {
  const x = await make([cont(), json({ action: 'COMPLETE', reason: 'стоп', refs: [] })]);
  const r = await x.runner.start({ task: START, maxCalls: 20, maxPromptChars: 12000 });
  assert.equal(r.state.lastDecision.reason, 'CONFLICT_OUT_OF_CONTEXT');
  const r2 = await x.runner.resume(r.researchId, { maxCalls: 20, maxPromptChars: 60000 });
  assert.notEqual(r2.state.lastDecision?.reason, 'CONFLICT_OUT_OF_CONTEXT');
  const w = nextWork(x);
  assert.ok(w.length >= 1, 'следующий рабочий запрос отправлен');
  assert.match(w[0].text, /model=DeepSeek PRIMARY\]\n41/);
});

test('P6: выход из паузы при тех же лимитах — владелец принимает усечение (acceptTruncation)', async () => {
  const x = await make([cont(), json({ action: 'COMPLETE', reason: 'стоп', refs: [] })]);
  const r = await x.runner.start({ task: START, maxCalls: 20, maxPromptChars: 12000 });
  assert.equal(r.state.lastDecision.reason, 'CONFLICT_OUT_OF_CONTEXT');
  const again = await x.runner.resume(r.researchId, { maxCalls: 20 });
  assert.equal(again.state.lastDecision.reason, 'CONFLICT_OUT_OF_CONTEXT', 'без принятия пауза повторяется');
  const r2 = await x.runner.resume(r.researchId, { maxCalls: 20, acceptTruncation: true });
  assert.notEqual(r2.state.lastDecision?.reason, 'CONFLICT_OUT_OF_CONTEXT');
  assert.ok(nextWork(x).length >= 1, 'рабочий запрос отправлен при прежнем лимите');
});

test('P6: без расхождения пауза не возникает', async () => {
  const calm = await fixture({ models: ['Gemini', 'DeepSeek', 'Claude'], workSchema: work,
    workAnswer: (name) => ({ Gemini: 'итог 35' + PAD, DeepSeek: 'итог 35' + PAD, Claude: 'итог 35' + PAD })[name],
    analystAnswers: [cont(), json({ action: 'COMPLETE', reason: 'стоп', refs: [] })] });
  const r = await calm.runner.start({ task: START, maxCalls: 20, maxPromptChars: 12000 });
  assert.notEqual(r.state.lastDecision?.reason, 'CONFLICT_OUT_OF_CONTEXT');
  assert.ok(nextWork(calm).length >= 1);
});
