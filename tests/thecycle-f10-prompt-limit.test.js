'use strict';
// F10: после паузы CONTEXT_UNAVAILABLE владелец меняет лимит знаков, нажимает Resume — и он действует.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, json } = require('./thecycle-g3-fixture.js');

test('F10: Resume с новым maxPromptChars снимает паузу CONTEXT_UNAVAILABLE; лимит сохраняется для следующих продолжений', async () => {
  const x = await fixture({ analystAnswers: [json({ action: 'WAIT_OWNER', reason: 'r', refs: [], question: 'q?' })] });
  const task = 'Z'.repeat(1700);
  const r = await x.runner.start({ task, maxCalls: 6, maxPromptChars: 2000 });
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'CONTEXT_UNAVAILABLE');
  assert.equal(x.sent.length, 0);
  await assert.rejects(() => x.runner.resume(r.researchId, { maxPromptChars: 500 }), /CIRCLE_INPUT_INVALID/);
  const again = await x.runner.resume(r.researchId, { maxPromptChars: 20000 });
  assert.ok(x.sent.length >= 1); assert.ok(x.sent[0].text.includes(task));
  assert.notEqual(again.state.lastDecision.reason, 'CONTEXT_UNAVAILABLE');
});

test('F10: без нового значения Resume берёт сохранённый лимит, по умолчанию 48000 не меняется', async () => {
  const x = await fixture({ analystAnswers: [] });
  const task = 'Z'.repeat(1700);
  const r = await x.runner.start({ task, maxCalls: 6, maxPromptChars: 2000 });
  const again = await x.runner.resume(r.researchId);
  assert.equal(again.state.lastDecision.reason, 'CONTEXT_UNAVAILABLE'); assert.equal(x.sent.length, 0);
});
