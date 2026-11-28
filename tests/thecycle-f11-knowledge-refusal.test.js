'use strict';
// Аналитик видит отказ по знаниям прошлого цикла: код, id утверждения, причину.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, json, isAnalyst } = require('./thecycle-g3-fixture.js');
const REF = 'cycle=1 step=1 model=GPT';
const basis = (id, cycleId, kind) => ({ id, kind, ref: { cycleId, step: 1, model: 'GPT' }, provenance: { model: 'GPT', role: 'work' } });
const first = { bases: [basis('b1', 1, 'MODEL_ANSWER')], claims: [{ id: 'k1', rev: 1, statement: 'всё доказано', status: 'CANDIDATE', basisRefs: ['b1'] }] };
const bad = { bases: [basis('b2', 3, 'MODEL_ANSWER')], claims: [{ id: 'k1', rev: 2, statement: 'всё доказано', status: 'SUPPORTED', basisRefs: ['b2'] }] };
const cont = (knowledge) => json({ action: 'CONTINUE', reason: 'ещё', refs: [REF], knowledge });

test('следующий запрос аналитика несёт отказ знаний: код, id утверждения, причина', async () => {
  const x = await fixture({ analystAnswers: [cont(first), cont(bad), cont(undefined)] });
  await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  const analysts = x.sent.filter((s) => isAnalyst(s.text));
  assert.ok(analysts.length >= 3);
  assert.doesNotMatch(analysts[1].text, /дельта знаний отклонена/);
  assert.match(analysts[2].text, /дельта знаний отклонена/);
  assert.match(analysts[2].text, /KNOWLEDGE_WEAK_BASIS/);
  assert.match(analysts[2].text.split('дельта знаний отклонена')[1], /k1/);
});

test('блок отказа входит в лимит знаков и присутствует без условий', async () => {
  const x = await fixture({ analystAnswers: [cont(first), cont(bad), cont(undefined)] });
  await x.runner.start({ task: 'Solve it', maxCalls: 12, maxPromptChars: 16000 });
  const analysts = x.sent.filter((s) => isAnalyst(s.text));
  assert.ok(analysts.length >= 3, 'аналитик должен сделать третий запрос: ' + analysts.length);
  assert.ok(analysts[2].text.length <= 16000);
  assert.match(analysts[2].text, /KNOWLEDGE_WEAK_BASIS: k1:/);
});
