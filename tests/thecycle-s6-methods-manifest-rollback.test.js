'use strict';
// S6: методы (№5), манифест проекции знаний (№10), точка возврата (№11).
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, json, isAnalyst } = require('./thecycle-g3-fixture.js');
const K = require('../disput/thecycle/knowledge.js');
const policyApi = require('../disput/thecycle/circle-policy.js');

const REF = 'cycle=1 step=1 model=GPT';
const stratSchema = (task) => ({ schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }], input: 'none', task }] });
const change = (extra = {}) => json({ action: 'CHANGE_STRATEGY', reason: 'смена', refs: [REF], ...extra });
const OBL = { id: 'o1', rev: 1, requirementRef: 'R1', statement: 'доказать границу X', status: 'OPEN' };
const cl = (n) => ({ id: 'k' + n, rev: 1, statement: 'утверждение номер ' + n, status: 'CANDIDATE', basisRefs: [] });
const stateOf = (delta) => K.fold([{ cycleId: 1, knowledge: { knowledgeFormat: K.FORMAT, ...delta } }]);
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const keyOf = (schema) => { const c = JSON.parse(JSON.stringify(schema)); if (c.run) { delete c.run.policy; if (!Object.keys(c.run).length) delete c.run; } return JSON.stringify(canon(c)); };
const ORIGINAL = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }] }] };

// ---------- №5: методы ----------
test('№5: запись метода проверяет expected и outcome', () => {
  const ok = K.applyDelta(K.emptyState(), { knowledgeFormat: K.FORMAT, methods: [{ method: 'перебор', expected: 'найдём', outcome: 'не нашли' }] }, 1);
  assert.equal(ok.methods[0].outcome, 'не нашли');
  K.applyDelta(K.emptyState(), { knowledgeFormat: K.FORMAT, methods: [{ method: 'перебор' }] }, 1);
  for (const bad of [{ method: 'm', expected: 5 }, { method: 'm', outcome: {} }, { method: '' }]) {
    assert.throws(() => K.applyDelta(K.emptyState(), { knowledgeFormat: K.FORMAT, methods: [bad] }, 1), (e) => e.code === 'KNOWLEDGE_SHAPE_INVALID' && /method/.test(e.message));
  }
});

test('№5: проекция — последний раздел «Методы», новые сверху, отсутствующие части не выводятся', () => {
  const s = K.fold([
    { cycleId: 2, knowledge: { knowledgeFormat: K.FORMAT, obligations: [OBL], methods: [{ method: 'первый', expected: 'ждали', outcome: 'получили' }] } },
    { cycleId: 4, knowledge: { knowledgeFormat: K.FORMAT, methods: [{ method: 'второй' }] } }]);
  const p = K.projection(s, Infinity);
  const lines = p.text.split('\n');
  const at = lines.indexOf('Методы (что пробовали):');
  assert.ok(at > lines.findIndex((l) => l.startsWith('Открытые обязательства')));
  assert.equal(lines[at + 1], '- цикл 4: второй');
  assert.equal(lines[at + 2], '- цикл 2: первый — ожидалось: ждали — получено: получили');
  assert.match(p.text, /methods 2/);
});

test('№5: строка динамики «последний метод», каждое поле до 200 знаков; нет методов — нет строки', async () => {
  const long = 'я'.repeat(300);
  const x = await fixture({ analystAnswers: [json({ action: 'CONTINUE', reason: 'r', refs: [REF], knowledge: { methods: [{ method: 'перебор', expected: long, outcome: 'не нашли' }] } }), json({ action: 'COMPLETE', reason: 'стоп', refs: [REF] })] });
  await x.runner.start({ task: 'Solve it', maxCalls: 20 });
  const analysts = x.sent.filter((s) => isAnalyst(s.text)).map((s) => s.text);
  assert.doesNotMatch(analysts[0], /последний метод/);
  assert.match(analysts[1], new RegExp('- последний метод \\(цикл 2\\): перебор — ожидалось: ' + 'я'.repeat(200) + ' — получено: не нашли'));
  const line = analysts[1].split('\n').find((l) => l.startsWith('- последний метод'));
  assert.doesNotMatch(line, /я{201}/);
  assert.match(policyApi.ANALYST_PROMPT, /methods: \[\{"method"/);
});

// ---------- №10: манифест ----------
test('№10: усечение даёт строку манифеста с исключёнными id и text ≤ maxChars', () => {
  const s = stateOf({ obligations: [OBL], claims: [1, 2, 3, 4, 5, 6, 7, 8].map(cl) });
  const full = K.projection(s, Infinity);
  const p = K.projection(s, full.text.length - 120);
  assert.ok(p.text.length <= full.text.length - 120);
  assert.match(p.text, /\[МАНИФЕСТ ЗНАНИЙ: показано: obligations 1, claims \d+/);
  assert.match(p.text, /исключено: claims \d+ \(limit\): k\d/);
  assert.ok(p.manifest.omitted > 0 && p.manifest.lists.claims.omitted === p.manifest.omitted);
  assert.equal(p.manifest.lists.claims.shown + p.manifest.lists.claims.omitted, 8);
  assert.doesNotMatch(p.text, /не показано записей/);
  assert.match(full.text, /исключено: нет/);
  assert.equal(full.manifest.omitted, 0);
});

test('№10: больше 20 исключённых id — «ещё N»; обрезанные строки считаются', () => {
  const claims = Array.from({ length: 30 }, (_, i) => cl(i + 1));
  claims[0].statement = 'д'.repeat(400);
  const s = stateOf({ claims });
  const p = K.projection(s, 900);
  assert.ok(p.text.length <= 900);
  assert.match(p.text, /исключено: claims \d+ \(limit\): (k\d+, ){19}k\d+, ещё \d+/);
  assert.match(p.text, /обрезано текстом \(300 знаков\): 1/);
  const none = K.projection(stateOf({ claims: [cl(1)] }), Infinity);
  assert.doesNotMatch(none.text, /обрезано/);
});

test('№10: совсем тесный лимит — без id, потом без текста; объект manifest несёт числа', () => {
  const s = stateOf({ claims: Array.from({ length: 12 }, (_, i) => cl(i + 1)) });
  const tight = K.projection(s, 250);
  assert.ok(tight.text.length <= 250);
  assert.equal(tight.manifest.lists.claims.shown + tight.manifest.lists.claims.omitted, 12);
  const none = K.projection(s, 40);
  assert.equal(none.text, '');
  assert.equal(none.manifest.lists.claims.omitted, 12);
});

test('№10: запрос аналитика содержит строку манифеста', async () => {
  const x = await fixture({ analystAnswers: [json({ action: 'CONTINUE', reason: 'r', refs: [REF], knowledge: { obligations: [OBL] } }), json({ action: 'COMPLETE', reason: 'стоп', refs: [REF] })] });
  await x.runner.start({ task: 'Solve it', maxCalls: 20 });
  const analysts = x.sent.filter((s) => isAnalyst(s.text)).map((s) => s.text);
  assert.match(analysts[1], /\[МАНИФЕСТ ЗНАНИЙ: показано: obligations 1; исключено: нет\]/);
});

// ---------- №11: точка возврата ----------
const strategyRun = async (answers) => {
  const x = await fixture({ analystAnswers: answers });
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 40 });
  return { x, r, packet: (n) => x.store.getPacket(r.researchId, n) };
};

test('№11: разбор rollbackTo', () => {
  const ctx = { lastCommittedPacket: 4, packets: new Map(), roles: new Map() };
  const parse = (o) => policyApi.parseDecision(json({ reason: 'r', refs: [], ...o }), ctx);
  assert.equal(parse({ action: 'CHANGE_STRATEGY', rollbackTo: 3 }).ok, true);
  assert.match(parse({ action: 'CHANGE_STRATEGY', rollbackTo: 3, schema: stratSchema('x') }).errors.join('|'), /либо schema, либо rollbackTo/);
  assert.match(parse({ action: 'CHANGE_STRATEGY' }).errors.join('|'), /CHANGE_STRATEGY требует schema или rollbackTo/);
  assert.match(parse({ action: 'CONTINUE', rollbackTo: 3 }).errors.join('|'), /rollbackTo допустим только при CHANGE_STRATEGY/);
  for (const bad of [1.5, '3', 0, 5]) assert.match(parse({ action: 'CHANGE_STRATEGY', rollbackTo: bad }).errors.join('|'), /rollbackTo/);
});

test('№11: rollbackPoint пишется, динамика показывает точку возврата', async () => {
  const { x, packet } = await strategyRun([change({ schema: stratSchema('A') }), change({ schema: stratSchema('B') }), json({ action: 'COMPLETE', reason: 'стоп', refs: [REF] })]);
  assert.equal((await packet(2)).decision.detail.rollbackPoint, 1);
  assert.equal((await packet(4)).decision.detail.rollbackPoint, 3);
  const analysts = x.sent.filter((s) => isAnalyst(s.text)).map((s) => s.text);
  assert.doesNotMatch(analysts[0], /- точка возврата:/);
  assert.match(analysts[1], /- точка возврата: цикл 1 \(вернуться к схеме этого цикла: CHANGE_STRATEGY с rollbackTo: 1\)/);
  assert.match(analysts[2], /- точка возврата: цикл 3 \(вернуться к схеме этого цикла: CHANGE_STRATEGY с rollbackTo: 3\)/);
  assert.match(policyApi.ANALYST_PROMPT, /rollbackTo/);
});

test('№11: rollbackTo на исходную схему при изменившихся знаниях принят', async () => {
  const { packet } = await strategyRun([change({ schema: stratSchema('A') }), change({ rollbackTo: 1, knowledge: { obligations: [OBL] } }), json({ action: 'COMPLETE', reason: 'стоп', refs: [REF] })]);
  const p4 = await packet(4);
  assert.equal(p4.decision.action, 'CONTINUE');
  assert.equal(p4.decision.reason, 'STRATEGY_CHANGED');
  assert.match((await packet(5)).pipelineRef, /:schema:c4$/);
  assert.equal(p4.decision.detail.rollbackTo, 1);
  assert.equal(keyOf(p4.decision.detail.schema), keyOf(ORIGINAL));
  assert.equal(p4.decision.detail.schema.run.policy, 'auto');
});

test('№11: rollbackTo без изменений знаний — STRATEGY_REPEATED', async () => {
  const { r } = await strategyRun([change({ schema: stratSchema('A') }), change({ rollbackTo: 1 })]);
  assert.equal(r.state.lastDecision.reason, 'STRATEGY_REJECTED');
  assert.match(r.state.lastDecision.detail.errors[0], /STRATEGY_REPEATED: исходная схема уже применялась, знания с тех пор не изменились/);
});

test('№11: возврат к исходной схеме полным schema без изменений знаний — STRATEGY_REPEATED', async () => {
  const { r } = await strategyRun([change({ schema: stratSchema('A') }), change({ schema: ORIGINAL })]);
  assert.equal(r.state.lastDecision.reason, 'STRATEGY_REJECTED');
  assert.match(r.state.lastDecision.detail.errors[0], /STRATEGY_REPEATED: исходная схема/);
});

test('№11: rollbackTo на цикл аналитика — STRATEGY_REJECTED', async () => {
  const { r } = await strategyRun([change({ schema: stratSchema('A') }), change({ rollbackTo: 2, knowledge: { obligations: [OBL] } })]);
  assert.equal(r.state.lastDecision.reason, 'STRATEGY_REJECTED');
  assert.match(r.state.lastDecision.detail.errors[0], /rollbackTo: цикл 2 не рабочий/);
});

test('№11: rollbackTo больше последнего цикла — формат решения неверен', async () => {
  const { r } = await strategyRun([change({ rollbackTo: 9 })]);
  assert.equal(r.state.lastDecision.reason, 'DECISION_FORMAT_INVALID');
});
