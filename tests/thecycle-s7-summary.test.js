'use strict';
// S7 (A): сводка при пустом последнем шаге.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, json, isAnalyst } = require('./thecycle-g3-fixture.js');
const policyApi = require('../disput/thecycle/circle-policy.js');

const row = (step, model, text) => ({ step, model, text });

test('A: summaryInfo — последний шаг пуст, берётся последний шаг с ответами, с пометкой и маркерами', () => {
  const r = policyApi.summaryInfo([row(1, 'Gemini', 'ответ Gemini'), row(1, 'GPT', 'ответ GPT'), row(2, 'DeepSeek', '   ')], 1, 'latest-summary', 2);
  assert.equal(r.source, 'earlier-step'); assert.equal(r.step, 1);
  assert.match(r.text, /^\[СВОДКА НЕПОЛНАЯ: шаг 2 \(последний\) без принятого ответа; ниже — принятые ответы шага 1 \(модели Gemini, GPT\); цикл неполный\]/);
  assert.match(r.text, /\[cycle=1 step=1 model=Gemini PRIMARY\]\nответ Gemini/); assert.doesNotMatch(r.text, /DERIVED-UNVERIFIED-SUMMARY\]/);
  const ok = policyApi.summaryInfo([row(1, 'Gemini', 'x'), row(2, 'DeepSeek', 'свод')], 1, 'latest-summary', 2);
  assert.equal(ok.source, 'last-step'); assert.doesNotMatch(ok.text, /НЕПОЛНАЯ/);
});

test('A: CIRCLE_ANALYST_NO_SUMMARY только без единого принятого непустого ответа', () => {
  assert.throws(() => policyApi.summaryInfo([row(1, 'A', ' \n'), row(2, 'B', '')], 1, 'latest-summary', 2), /CIRCLE_ANALYST_NO_SUMMARY/);
  assert.throws(() => policyApi.summaryInfo([], 1, 'all-evidence', 1), /CIRCLE_ANALYST_NO_SUMMARY/);
  assert.equal(policyApi.summaryFromAnswers([row(1, 'A', 't')], 1, 'all-evidence', 1).includes('step=1 model=A'), true);
});

test('A: обычный цикл latest-summary — сводка последнего шага без пометки (источник last-step)', async () => {
  const work = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [
    { ref: 'r1', kind: 'round', models: [{ name: 'Gemini' }] },
    { ref: 'r2', kind: 'round', models: [{ name: 'DeepSeek' }], input: 'previous' }] };
  const x = await fixture({ models: ['Gemini', 'DeepSeek'], workSchema: work,
    analystAnswers: [json({ action: 'COMPLETE', reason: 'стоп', refs: ['cycle=1 step=2 model=DeepSeek'] })] });
  await x.runner.start({ task: '[CIRCLE_CONTEXT: latest-summary]\nSolve it', maxCalls: 10 });
  const analyst = x.sent.find((s) => isAnalyst(s.text));
  assert.ok(analyst);
  assert.match(analyst.text, /\[cycle=1 run=\S+ step=2 model=DeepSeek DERIVED-UNVERIFIED-SUMMARY\]/);
  assert.doesNotMatch(analyst.text, /СВОДКА НЕПОЛНАЯ: шаг/);
});

test('A, сценарий №2 сквозной: единственная модель шага 2 выбыла, шаг пропущен — аналитик получает ответы шага 1, источник earlier-step', async () => {
  const work = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [
    { ref: 'r1', kind: 'round', models: [{ name: 'Gemini' }] },
    { ref: 'r2', kind: 'round', models: [{ name: 'DeepSeek' }], input: 'previous' }] };
  const events = [];
  const x = await fixture({ models: ['Gemini', 'DeepSeek'], workSchema: work, telemetry: { async append(type, data) { events.push({ type, ...data }); } },
    unanswered: (name) => name === 'DeepSeek',
    analystAnswers: [json({ action: 'COMPLETE', reason: 'стоп', refs: ['cycle=1 step=1 model=Gemini'] })] });
  await x.runner.start({ task: '[CIRCLE_CONTEXT: latest-summary]\nSolve it', maxCalls: 10 });
  const analyst = x.sent.find((s) => isAnalyst(s.text));
  assert.ok(analyst, 'аналитик получил запрос');
  assert.match(analyst.text, /СВОДКА НЕПОЛНАЯ/);
  assert.match(analyst.text, /\[cycle=1 run=\S+ step=1 model=Gemini PARTIAL PRIMARY\]/);
  const ready = events.find((e) => e.type === 'CONTEXT_READY' && e.context?.role === 'analyst');
  assert.ok(ready, 'CONTEXT_READY записан');
  assert.equal(ready.context.summarySource, 'earlier-step');
  assert.equal(ready.context.summaryStep, 1);
});
