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

// №14: при нехватке места блок отказа сокращается до кода и id с меткой «[сокращено: N]»; пауза — только если не помещается и минимум.
// Порог ищется двоичным поиском, чтобы тест не зависел от длины шаблона аналитика.
async function runWith(limit) {
  const x = await fixture({ analystAnswers: [cont(first), cont(bad), cont(undefined)] });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12, maxPromptChars: limit });
  return { r, analysts: x.sent.filter((s) => isAnalyst(s.text)) };
}
async function firstFittingLimit() {
  // граница монотонна: двоичный поиск наименьшего лимита, при котором третий запрос аналитика уходит
  let lo = 6000, hi = 12000, best = null;
  while (hi - lo > 10) {
    const mid = Math.floor((lo + hi) / 2), run = await runWith(mid);
    if (run.analysts.length >= 3) { hi = mid; best = { limit: mid, ...run }; } else lo = mid;
  }
  return best || { limit: hi, ...(await runWith(hi)) };
}

test('малое место: запрос аналитика уходит с сокращённым блоком отказа, пауз нет', async () => {
  const { limit, r, analysts } = await firstFittingLimit();
  const text = analysts[2].text;
  assert.notEqual(r.state.lastDecision?.reason, 'CONTEXT_UNAVAILABLE');
  assert.match(text, /\[сокращено: 1\]/);
  assert.match(text, /KNOWLEDGE_WEAK_BASIS: k1\n\[END OF KNOWLEDGE REFUSAL\]/);
  assert.doesNotMatch(text, /KNOWLEDGE_WEAK_BASIS: k1:/);
  assert.ok(text.length <= limit);
});

test('не помещается и минимум: пауза CIRCLE_CONTEXT_LIMIT остаётся', async () => {
  const { limit } = await firstFittingLimit();
  const { r, analysts } = await runWith(limit - 10);
  assert.equal(analysts.length, 2); // граница: на limit третий запрос уходит, на limit-10 уже нет
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'CONTEXT_UNAVAILABLE');
  assert.equal(r.outcomes.at(-1).error, 'CIRCLE_CONTEXT_LIMIT');
});
