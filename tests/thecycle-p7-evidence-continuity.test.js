'use strict';
// P7 P2: primary evidence is not lost in latest-summary mode.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, json, isAnalyst } = require('./thecycle-g3-fixture.js');
const policyApi = require('../disput/thecycle/circle-policy.js');
const { buildTask } = require('../disput/thecycle/circle-context.js');

const row = (step, model, text) => ({ step, model, text });
const mkStore = (cycles) => ({
  async getPacket(r, id) { return cycles[id] ? { researchId: r, cycleId: id, runId: 'run-' + id, status: 'RECORDED_RESULT', resultEventId: 'e' + id } : null; },
  async getEvents(r, run) { const id = Number(run.split('-')[1]); return [{ eventId: 'e' + id, payload: { report: cycles[id] } }]; } });
const done = (steps) => ({ status: 'PIPELINE_COMPLETE', unresolvedBatchIds: [], steps });
const ok = (text) => ({ ok: true, text });

test('scenario: Gemini 37, DeepSeek 35, Claude summary "итог 35" — 37 is in the analyst and the next work request', async () => {
  const work = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [
    { ref: 'r1', kind: 'round', models: [{ name: 'Gemini' }, { name: 'DeepSeek' }] },
    { ref: 'r2', kind: 'round', models: [{ name: 'Claude' }], input: 'previous' }] };
  const x = await fixture({ models: ['Gemini', 'DeepSeek', 'Claude'], workSchema: work,
    workAnswer: (name) => ({ Gemini: 'значение 37', DeepSeek: 'значение 35', Claude: 'итог 35' })[name],
    analystAnswers: [json({ action: 'CONTINUE', reason: 'ещё', refs: ['cycle=1 step=2 model=Claude'] }), json({ action: 'COMPLETE', reason: 'стоп', refs: ['cycle=1 step=2 model=Claude'] })] });
  await x.runner.start({ task: '[CIRCLE_CONTEXT: latest-summary]\nSolve it', maxCalls: 20 });
  const analyst = x.sent.find((s) => isAnalyst(s.text));
  assert.ok(analyst);
  assert.match(analyst.text, /\[cycle=1 run=\S+ step=1 model=Gemini PRIMARY\]\nзначение 37/);
  assert.match(analyst.text, /DERIVED-UNVERIFIED-SUMMARY\]\nитог 35/);
  const next = x.sent.filter((s) => !isAnalyst(s.text) && s.text.includes('[CIRCLE: iteration')).find((s) => s.model === 'Gemini' && s.text.includes('PRIOR EVIDENCE'));
  assert.ok(next, 'следующий рабочий цикл отправлен');
  assert.match(next.text, /\[cycle=1 run=\S+ step=1 model=Gemini PRIMARY\]\nзначение 37/);
  assert.match(next.text, /DERIVED-UNVERIFIED-SUMMARY/);
});

test('summaryInfo: first steps are primary, run is in the reference, summary is marked derived', () => {
  const r = policyApi.summaryInfo([row(1, 'Gemini', '37'), row(1, 'DeepSeek', '35'), row(2, 'Claude', 'итог 35')], 1, 'latest-summary', 2, 'run-9');
  assert.equal(r.source, 'last-step');
  assert.match(r.text, /\[cycle=1 run=run-9 step=2 model=Claude DERIVED-UNVERIFIED-SUMMARY\]\nитог 35/);
  assert.match(r.text, /\[cycle=1 run=run-9 step=1 model=Gemini PRIMARY\]\n37/);
  assert.match(r.text, /\[cycle=1 run=run-9 step=1 model=DeepSeek PRIMARY\]\n35/);
});

test('context: several rows in the last step no longer throw; earlier steps and cycles are carried as primary', async () => {
  const cycles = { 1: done([{ outcome: { Gemini: ok('G37'), DS: ok('D35') } }, { outcome: { C: ok('S-old') } }]),
    2: done([{ outcome: { Gemini: ok('G40') } }, { outcome: { C: ok('S1'), C2: ok('S2') } }]) };
  let meta;
  const out = await buildTask({ state: { researchId: 'r', task: 'T', nextCycle: 3, lastCommittedPacket: 2 }, store: mkStore(cycles), mode: 'latest-summary', maxChars: 16000, onContext: (m) => { meta = m; } });
  for (const t of ['G40', 'S1', 'S2', 'G37', 'D35']) assert.ok(out.includes(t), t);
  assert.ok(!out.includes('S-old'));
  assert.match(out, /cycle=2 run=run-2 step=1 model=Gemini PRIMARY/);
  assert.equal(meta.omitted.find((o) => o.cycleId === 1 && o.model === 'C').reason, 'derived-summary-of-earlier-cycle');
});

test('context: last cycle without answers falls back to the previous one; error only when nothing is usable', async () => {
  const cycles = { 1: done([{ outcome: { A: ok('a1') } }, { outcome: { S: ok('s1') } }]), 2: done([{ outcome: { A: { ok: false } } }]) };
  let meta;
  const out = await buildTask({ state: { researchId: 'r', task: 'T', nextCycle: 3, lastCommittedPacket: 2 }, store: mkStore(cycles), mode: 'latest-summary', onContext: (m) => { meta = m; } });
  assert.match(out, /cycle=1 run=run-1 step=2 model=S DERIVED-UNVERIFIED-SUMMARY\]\ns1/);
  assert.equal(meta.omitted.find((o) => o.cycleId === 2).status, 'unavailable');
  await assert.rejects(buildTask({ state: { researchId: 'r', task: 'T', nextCycle: 2, lastCommittedPacket: 1 }, store: mkStore({ 1: done([{ outcome: {} }]) }), mode: 'latest-summary' }), /CIRCLE_NO_ACCEPTED_EVIDENCE/);
});

test('context: a partial cycle is read and its rows are marked PARTIAL', async () => {
  const cycles = { 1: { status: 'PARTIAL', stopReason: 'x', unresolvedBatchIds: [], steps: [{ outcome: { A: ok('a1') } }, { outcome: { S: { ok: false } } }] } };
  const out = await buildTask({ state: { researchId: 'r', task: 'T', nextCycle: 2, lastCommittedPacket: 1 }, store: mkStore(cycles), mode: 'latest-summary' });
  assert.match(out, /step=1 model=A PARTIAL PRIMARY\]\na1/);
  assert.doesNotMatch(out, /DERIVED-UNVERIFIED-SUMMARY\]/);
});

test('context: what does not fit is listed in the manifest and in the text, with a reason; the summary is never cut', async () => {
  const big = 'x'.repeat(3000);
  const cycles = { 1: done([{ outcome: { A: ok(big), B: ok(big) } }, { outcome: { S: ok('sum') } }]) };
  let meta;
  const out = await buildTask({ state: { researchId: 'r', task: 'T', nextCycle: 2, lastCommittedPacket: 1 }, store: mkStore(cycles), mode: 'latest-summary', maxChars: 3600, onContext: (m) => { meta = m; } });
  assert.ok(out.includes('sum'));
  const states = [...meta.included.filter((i) => i.role === 'primary').map((i) => i.status), ...meta.omitted.map((o) => o.status)];
  assert.ok(states.includes('truncated') || states.includes('excluded'), JSON.stringify(states));
  assert.match(out, /не вошло в контекст/);
  assert.ok(out.length <= 3600);
});

test('context: a one-step round of several models is primary, nothing is a summary', async () => {
  const cycles = { 1: done([{ outcome: { Gemini: ok('значение 37'), DeepSeek: ok('значение 35') } }]) };
  const out = await buildTask({ state: { researchId: 'r', task: 'T', nextCycle: 2, lastCommittedPacket: 1 }, store: mkStore(cycles), mode: 'latest-summary' });
  assert.match(out, /step=1 model=Gemini PRIMARY\]\nзначение 37/);
  assert.match(out, /step=1 model=DeepSeek PRIMARY\]\nзначение 35/);
  assert.doesNotMatch(out, /DERIVED-UNVERIFIED-SUMMARY\]/);
});

test('context: without an explicit cycle list analyst and verification cycles are not primary evidence', async () => {
  const cycles = { 1: done([{ outcome: { A: ok('work 11') } }]), 2: done([{ outcome: { An: ok('analyst 22') } }]), 3: done([{ outcome: { V: ok('verify 33') } }]) };
  const refs = { 1: 'thecycle:circle:x:schema:c1', 2: 'thecycle:circle:x:analyst:1', 3: 'thecycle:circle:x:verify:c3' };
  const store = mkStore(cycles), getPacket = store.getPacket;
  store.getPacket = async (r, id) => { const p = await getPacket(r, id); return p && { ...p, pipelineRef: refs[id] }; };
  const out = await buildTask({ state: { researchId: 'r', task: 'T', nextCycle: 4, lastCommittedPacket: 3 }, store, mode: 'latest-summary' });
  assert.ok(out.includes('work 11'));
  assert.ok(!out.includes('analyst 22') && !out.includes('verify 33'));
});

test('context: tight limit keeps the primary answer that differs from the summary (or lists it with a reference)', async () => {
  const pad = 'x'.repeat(3000);
  const cycles = { 1: done([{ outcome: { DeepSeek: ok('35 ' + pad), Gemini: ok('37 ' + pad) } }, { outcome: { Claude: ok('итог 35') } }]) };
  let meta;
  const out = await buildTask({ state: { researchId: 'r', task: 'T', nextCycle: 2, lastCommittedPacket: 1 }, store: mkStore(cycles), mode: 'latest-summary', maxChars: 4200, onContext: (m) => { meta = m; } });
  assert.match(out, /step=1 model=Gemini PRIMARY\]\n37 /);
  const g = meta.included.find((i) => i.model === 'Gemini');
  assert.ok(g && g.cycleId === 1 && g.step === 1);
  const ds = [...meta.included, ...meta.omitted].find((i) => i.model === 'DeepSeek');
  assert.ok(ds, 'DeepSeek listed in the manifest');
  assert.match(out, /cycle=1 step=1 model=DeepSeek (excluded|truncated)/);
  assert.ok(out.length <= 4200);
});
