'use strict';
// B: an empty answer of a participant gets ONE more request in a new tab of the same model (engine option freshTabRetry, switched on by the
// TheCycle adapter). Only for no text at all (empty, not_sent) on a page that is not generating; the budget and the journal count it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('../disput/custom-engine.js');
require('../disput/basic-schema.js');
const { createBasicAdapter, newTabByModel } = require('../disput/thecycle/basic-adapter.js');

const GOOD = 'A sufficiently long answer with substance.';
const two = { schemaVersion: 1, origin: 'user', run: { policy: 'auto' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }, { name: 'Claude' }] }] };
const chain = { schemaVersion: 1, origin: 'user', run: { policy: 'auto' }, steps: [
  { ref: 'r1', kind: 'round', models: [{ name: 'Claude' }] },
  { ref: 'r2', kind: 'round', input: 'previous', models: [{ name: 'Claude' }] }] };
const EMPTY = { text: '', answered: false, status: 'PARTIAL', attribution: '', reason: 'generation_inactive', sentPrompt: 'P' };
const ok = (name, n = 1) => ({ text: GOOD + ' ' + name + n, answered: true, status: 'SUCCESS', attribution: 'verified', transportRequestId: 'T:' + name + n, sentPrompt: 'P' });

// script(name, callNo, meta) -> the result of the model; callNo counts the requests of this model.
const setup = ({ schema = two, task = 'Task', script, maxCalls = 12, settings = { waitMinutes: 0.01, skipNoAnswer: false }, accept = ({ text }) => ({ ok: String(text).length > 10 }), reread = async () => ({ found: false, reason: 'no_reply' }) }) => {
  const sends = [], journal = [], calls = {};
  const send = async (models, prompts, meta) => {
    sends.push({ models: [...models], prompts: { ...prompts }, meta });
    return { byModel: Object.fromEntries(models.map((name) => { calls[name] = (calls[name] || 0) + 1; return [name, script(name, calls[name], meta)]; })) };
  };
  const adapter = createBasicAdapter({ availableModels: ['GPT', 'Claude'], isRole: () => true, roleText: () => '', accept,
    journal: async (event) => journal.push(event), send, reread, settings: () => settings });
  return { sends, journal, exec: () => adapter.execute({ researchId: 'r', runId: 'r:cycle:1', cycleId: 1, schema, task, maxCalls, maxPromptChars: 20000 }) };
};
const retryEntries = (report) => report.history.filter((e) => e.triggerReason === 'empty_answer_fresh_tab');

test('empty answer: one more request of the same model in a new tab, the answer of it is accepted', async () => {
  const x = setup({ script: (name, n) => (name === 'Claude' && n === 1 ? EMPTY : ok(name, n)) });
  const report = await x.exec();
  assert.equal(x.sends.length, 2);
  assert.deepEqual(x.sends[1].models, ['Claude']);
  assert.equal(x.sends[1].meta.freshRetry, true);
  assert.deepEqual(x.sends[1].meta.freshTab, ['Claude']);
  assert.equal(x.sends[0].meta.freshRetry, undefined);
  assert.equal(report.steps[0].outcome.Claude.ok, true);
  assert.equal(report.status, 'PIPELINE_COMPLETE');
});

test('the history of the step marks the automatic repeat and its reason (item 6)', async () => {
  const x = setup({ script: (name, n) => (name === 'Claude' && n === 1 ? EMPTY : ok(name, n)) });
  const report = await x.exec();
  const entries = retryEntries(report);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].trigger, 'automatic_retry');
  assert.equal(entries[0].freshTab, true);
  assert.equal(entries[0].model, 'Claude');
  assert.equal(entries[0].attempt, 2);
  assert.ok(entries[0].retryOf === 1 && entries[0].previousAttemptKey);
});

test('the repeat is a batch of its own: own batchId, intent and response in the journal, counted in reservedCalls', async () => {
  const x = setup({ script: (name, n) => (name === 'Claude' && n === 1 ? EMPTY : ok(name, n)) });
  const report = await x.exec();
  const intents = x.journal.filter((e) => e.type === 'DISPATCH_INTENT');
  assert.equal(intents.length, 2);
  assert.notEqual(intents[0].batchId, intents[1].batchId);
  assert.deepEqual(intents[1].models, ['Claude']);
  assert.equal(intents[1].meta.freshRetry, true);
  assert.equal(x.journal.filter((e) => e.type === 'DISPATCH_RESPONSE' && e.batchId === intents[1].batchId).length, 1);
  assert.equal(report.reservedCalls, 3);
  assert.deepEqual(report.unresolvedBatchIds, []);
});

test('the repeat is built again with the full task: the chat of the participant is dropped', async () => {
  const task = 'Long task. ' + 'x'.repeat(2000);
  const x = setup({ schema: chain, task, script: (name, n) => (n === 2 ? EMPTY : ok(name, n)) });
  const report = await x.exec();
  assert.equal(x.sends.length, 3);
  const second = x.sends[1].prompts.Claude, repeated = x.sends[2].prompts.Claude;
  assert.match(second, /Задача — в первом сообщении этого чата/);
  assert.doesNotMatch(repeated, /Задача — в первом сообщении этого чата/);
  assert.ok(repeated.includes(task));
  assert.equal(report.steps[1].outcome.Claude.ok, true);
});

test('not repeated: timeout, usage limit, captcha, token only, generating page, a rejected non-empty text', async () => {
  const cases = {
    timeout: { ...EMPTY, status: 'TIMEOUT' },
    usage_limit: { ...EMPTY, status: 'ERROR', reason: 'usage_limit:14:30' },
    captcha: { ...EMPTY, status: 'ERROR', reason: 'captcha_required' },
    token_only: { ...EMPTY, answered: true, status: 'SUCCESS', attribution: 'verified' },
    generating: { ...EMPTY, reason: 'generation_active' },
    rejected_text: { text: 'short', answered: true, status: 'SUCCESS', attribution: 'verified' }
  };
  // control: the plain empty answer of the same page is repeated
  const control = setup({ script: (name) => (name === 'Claude' ? EMPTY : ok(name)), settings: { waitMinutes: 0.01, skipNoAnswer: true } });
  await control.exec();
  assert.equal(control.sends.filter((s) => s.meta.freshRetry).length, 1);
  for (const [label, result] of Object.entries(cases)) {
    const x = setup({ script: (name) => (name === 'Claude' ? result : ok(name)), settings: { waitMinutes: 0.01, skipNoAnswer: true } });
    await x.exec();
    assert.equal(x.sends.filter((s) => s.meta.freshRetry).length, 0, label);
    assert.equal(x.sends.length, 1, label);
  }
});

test('an unclear outcome (UNCERTAIN) is never repeated: the run stops with the batch unresolved', async () => {
  const control = setup({ script: (name) => (name === 'Claude' ? EMPTY : ok(name)), settings: { waitMinutes: 0.01, skipNoAnswer: true } });
  await control.exec();
  assert.equal(control.sends.length, 2);
  const x = setup({ script: (name) => (name === 'Claude' ? { ...EMPTY, status: 'UNCERTAIN' } : ok(name)) });
  const report = await x.exec();
  assert.equal(x.sends.length, 1);
  assert.equal(report.status, 'UNKNOWN');
});

test('the reread of the first request comes first: the answer found on the page means no repeat', async () => {
  const x = setup({ script: (name) => (name === 'Claude' ? EMPTY : ok(name)),
    reread: async () => ({ found: true, text: GOOD + ' from the page', status: 'SUCCESS', completion: 'complete' }) });
  const report = await x.exec();
  assert.equal(x.sends.length, 1);
  assert.equal(report.steps[0].outcome.Claude.ok, true);
  assert.equal(retryEntries(report).length, 0);
  // control: with nothing on the page the repeat goes out
  const bare = setup({ script: (name) => (name === 'Claude' ? EMPTY : ok(name)), settings: { waitMinutes: 0.01, skipNoAnswer: true } });
  await bare.exec();
  assert.equal(bare.sends.length, 2);
});

test('the repeat is empty again: no third request, Basic settings decide (skip), the run goes on', async () => {
  const x = setup({ script: (name) => (name === 'Claude' ? EMPTY : ok(name)), settings: { waitMinutes: 0.01, skipNoAnswer: true } });
  const report = await x.exec();
  assert.equal(x.sends.length, 2);
  assert.equal(x.sends.filter((s) => s.meta.freshRetry).length, 1);
  assert.equal(report.steps[0].outcome.Claude.ok, false);
});

test('no budget left: the repeat is skipped without BUDGET_EXHAUSTED, the history says so (item 5)', async () => {
  const x = setup({ maxCalls: 2, script: (name) => (name === 'Claude' ? EMPTY : ok(name)), settings: { waitMinutes: 0.01, skipNoAnswer: true } });
  const report = await x.exec();
  assert.equal(x.sends.length, 1);
  assert.notEqual(report.status, 'BUDGET_EXHAUSTED');
  assert.notEqual(report.stopReason, 'BUDGET_EXHAUSTED');
  assert.equal(report.reservedCalls, 2);
  const skipped = report.history.filter((e) => e.note === 'повтор пропущен: бюджет');
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].model, 'Claude');
  assert.equal(x.journal.filter((e) => e.type === 'DISPATCH_INTENT').length, 1);
});

test('an unclear outcome of the repeat leaves its batch unresolved: it is reconciled by its own batchId (item 7)', async () => {
  const x = setup({ script: (name, n) => (name === 'Claude' && n === 1 ? EMPTY : name === 'Claude' ? { status: 'UNCERTAIN' } : ok(name)) });
  // the transport leaves the item of the repeat out
  const report = await x.exec();
  const intents = x.journal.filter((e) => e.type === 'DISPATCH_INTENT');
  assert.equal(intents.length, 2);
  assert.equal(report.status, 'UNKNOWN');
  assert.deepEqual(report.unresolvedBatchIds, [intents[1].batchId]);
  assert.ok(x.journal.some((e) => e.type === 'DISPATCH_UNKNOWN' && e.batchId === intents[1].batchId));
});

test('replay of a journal that holds the repeat gives the same report; a journal without it goes on (item 7)', async () => {
  const live = setup({ script: (name, n) => (name === 'Claude' && n === 1 ? EMPTY : ok(name, n)) });
  const first = await live.exec();
  const events = live.journal;
  const recorded = events.filter((e) => e.type === 'DISPATCH_INTENT').map((intent) => ({ step: intent.meta.step,
    byModel: events.find((e) => e.type === 'DISPATCH_RESPONSE' && e.batchId === intent.batchId).response.byModel }));
  const replay = (list) => createBasicAdapter({ availableModels: ['GPT', 'Claude'], isRole: () => true, roleText: () => '',
    accept: ({ text }) => ({ ok: String(text).length > 10 }), journal: async () => {},
    send: async (names, _, meta) => {
      const at = list.findIndex((r) => r.step === meta.step && names.every((n) => r.byModel[n]));
      if (at < 0) throw Object.assign(Error('CIRCLE_ANSWER_NOT_RECORDED'), meta.freshRetry ? { code: 'retry_skipped', reason: 'not_recorded' } : { notSent: true });
      return { byModel: list.splice(at, 1)[0].byModel };
    } }).execute({ researchId: 'r', runId: 'r:cycle:1', cycleId: 1, schema: two, task: 'Task', maxCalls: 12, maxPromptChars: 20000 });
  const again = await replay(recorded.slice());
  assert.equal(again.steps[0].outcome.Claude.ok, true);
  assert.equal(again.steps[0].outcome.Claude.text, first.steps[0].outcome.Claude.text);
  assert.equal(again.reservedCalls, first.reservedCalls);
  const without = await replay(recorded.slice(0, 1));
  assert.equal(without.steps[0].outcome.Claude.ok, false);
  assert.equal(without.steps[0].outcome.GPT.ok, true);
});

test('the bridge sends the repeat in a new tab and the verifier stays in a fresh tab (item 8)', () => {
  // the model of the repeat leaves the list of tabs already opened in the run before openedBefore is taken
  const source = fs.readFileSync(path.join(__dirname, '..', 'results.js'), 'utf8');
  const at = source.indexOf('async send(models, promptsByModel, {');
  const body = source.slice(at, at + 6000);
  assert.match(body, /freshTab = \[\]/);
  assert.ok(body.indexOf('newPagesModels?.delete?.(name)') > 0);
  assert.ok(body.indexOf('newPagesModels?.delete?.(name)') < body.indexOf('const openedBefore'));
  // after the repeat the tab is new for the run: newTab is true, so the independence of the verifier is kept
  assert.equal(newTabByModel(['DeepSeek'], [], ['DeepSeek']).DeepSeek, true);
});

// The cap of a cycle is often the estimate of the cycle: the repeat must leave the calls of the later steps alone.
const twoByTwo = { schemaVersion: 1, origin: 'user', run: { policy: 'auto' }, steps: [
  { ref: 'r1', kind: 'round', models: [{ name: 'GPT' }, { name: 'Claude' }] },
  { ref: 'r2', kind: 'round', input: 'previous', models: [{ name: 'GPT' }, { name: 'Claude' }] }] };
const claudeEmptyFirst = (name, n) => (name === 'Claude' && n === 1 ? EMPTY : ok(name, n));

test('the repeat does not take the calls of the later steps: skipped with the note, step 2 runs, no BUDGET_EXHAUSTED', async () => {
  const x = setup({ schema: twoByTwo, maxCalls: 4, script: claudeEmptyFirst });
  const report = await x.exec();
  assert.equal(x.sends.length, 2);
  assert.equal(x.sends.filter((s) => s.meta.freshRetry).length, 0);
  assert.equal(report.history.filter((e) => e.note === 'повтор пропущен: бюджет').length, 1);
  assert.equal(report.steps.length, 2);
  assert.notEqual(report.status, 'BUDGET_EXHAUSTED');
  assert.ok(!x.journal.some((e) => /BUDGET_EXHAUSTED/.test(JSON.stringify(e))));
});

test('the budget covers the repeat and the later steps: the repeat goes', async () => {
  const x = setup({ schema: twoByTwo, maxCalls: 5, script: claudeEmptyFirst });
  const report = await x.exec();
  assert.equal(x.sends.filter((s) => s.meta.freshRetry).length, 1);
  assert.equal(x.sends.length, 3);
  assert.equal(report.status, 'PIPELINE_COMPLETE');
});
