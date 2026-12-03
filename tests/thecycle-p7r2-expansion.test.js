'use strict';
// P7-R2 (расширение): P3 полный coverageSet, P4 тип основания по источнику, P6 противоречия и производные шаги, P7 источник запроса.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const K = require('../disput/thecycle/knowledge.js');
const policyApi = require('../disput/thecycle/circle-policy.js');
const { buildTask } = require('../disput/thecycle/circle-context.js');
const { fixture, json } = require('./thecycle-g3-fixture.js');

const basis = (id, cycle, kind, ref = {}, extra = {}) => ({ id, kind, ref: { cycleId: cycle, runId: 'r' + cycle, eventId: 'e', ...ref }, provenance: { model: 'M', role: 'work' }, ...extra });
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const T = 'A верно';
const o1 = { id: 'o1', rev: 1, requirementRef: 'R1', status: 'OPEN' };
const close = (rev, refs) => ({ id: 'o1', rev, status: 'CLOSED', closeBasisRefs: refs });
const rec = (cycleId, knowledge, verdict, claimRef, extra = {}) => ({ fresh: true, cycleId, pipelineRef: 'p:verify:c' + (cycleId - 1), decision: { detail: { verificationRecord: { verdict, claimRef, independence: 'DIFFERENT_MODEL', claim: T, coverageSet: (() => { const m = /^(.+)@(\d+)$/.exec(claimRef || ''); return m ? { taskVersion: 1, claims: [{ id: m[1], rev: Number(m[2]), covers: ['o1'] }], obligations: [] } : undefined; })(), ...extra } } }, knowledge });
const c1 = () => rec(1, { bases: [basis('b1', 1, 'EXPERT_CONFIRMATION', { claimId: 'k1' })], obligations: [o1],
  claims: [{ id: 'k1', rev: 1, statement: T, status: 'SUPPORTED', basisRefs: ['b1'], covers: ['o1'] }] }, 'VERIFIED', 'k1@1');
const closeWith = (b, packet2) => K.fold([c1(), packet2 || { fresh: true, cycleId: 2, knowledge: { bases: [b], obligations: [close(2, [b.id])] } }]);

// ---------- P4: тип основания определяет источник ----------
test('P4-R2: EXPERT_CONFIRMATION с привязкой к утверждению, но без записи проверки этого утверждения, обязательство не закрывает', () => {
  // замена теста P7-R1 «linked»: obligationId/claimId без записи проверки не доказательство
  assert.equal(code(() => closeWith(basis('b2', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1', obligationId: 'o1' }))), 'KNOWLEDGE_NO_BASIS');
});
test('P4-R2: основание без записи проверки отклоняется; с записью проверки того же утверждения принимается', () => {
  const b = basis('b2', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1' });
  assert.equal(code(() => K.fold([c1(), { fresh: true, cycleId: 2, knowledge: { bases: [b], obligations: [close(2, ['b2'])] } }])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(K.fold([c1(), rec(2, { bases: [b], obligations: [close(2, ['b2'])] }, 'VERIFIED', 'k1@1')]).obligations.o1.status, 'CLOSED');
});
test('P4-R2: запись проверки другого утверждения, слабая независимость или не VERIFIED закрытие не обосновывают', () => {
  const b = basis('b2', 2, 'EXPERT_CONFIRMATION', { claimId: 'k1' });
  const k = { bases: [b], obligations: [close(2, ['b2'])] };
  assert.equal(code(() => K.fold([c1(), rec(2, k, 'VERIFIED', 'k9@1')])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(() => K.fold([c1(), rec(2, k, 'VERIFIED', 'k1@1', { independence: 'UNPROVEN' })])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(() => K.fold([c1(), rec(2, k, 'INSUFFICIENT', 'k1@1')])), 'KNOWLEDGE_NO_BASIS');
});
test('P4-R2: REPRODUCIBLE_CHECK принимается только с методом INDEPENDENT_REPRODUCTION; TARGETED_AUDIT за него не идёт', () => {
  const b = basis('b2', 2, 'REPRODUCIBLE_CHECK', { claimId: 'k1' });
  const k = { bases: [b], obligations: [close(2, ['b2'])] };
  assert.equal(code(() => K.fold([c1(), rec(2, k, 'VERIFIED', 'k1@1', { method: 'TARGETED_AUDIT' })])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(() => K.fold([c1(), rec(2, k, 'VERIFIED', 'k1@1', { method: 'UNKNOWN_LEGACY_METHOD' })])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(() => K.fold([c1(), rec(2, k, 'VERIFIED', 'k1@1')])), 'KNOWLEDGE_NO_BASIS');
  // метод, которого пока нет, принимался бы: он задаётся только записью проверки, а не словом аналитика
  assert.equal(K.fold([c1(), rec(2, k, 'VERIFIED', 'k1@1', { method: 'INDEPENDENT_REPRODUCTION' })]).obligations.o1.status, 'CLOSED');
});
test('P4-R2: OWNER_EVIDENCE закрывает только при записи владельца ownerEvidence', () => {
  const b = basis('b2', 2, 'OWNER_EVIDENCE', { claimId: 'k1' });
  const p2 = { fresh: true, cycleId: 2, knowledge: { bases: [b], obligations: [close(2, ['b2'])] } };
  assert.equal(code(() => K.fold([c1(), p2], [], [])), 'KNOWLEDGE_NO_BASIS');
  const owner = [{ basisId: 'b2', claimId: 'k1', result: 'PASS', claim: T, claimRev: 1 }];
  assert.equal(K.fold([c1(), p2], [], owner).obligations.o1.status, 'CLOSED');
});

// ---------- P6 (б): противоречия ----------
const kc = (status, basisRefs, bases = []) => ({ fresh: true, cycleId: 2, knowledge: { bases, contradictions: [{ id: 'x1', rev: 1, status, claimRefs: ['k1', 'k2'], ...(basisRefs ? { basisRefs } : {}) }] } });
const two = () => ({ fresh: true, cycleId: 1, knowledge: { claims: [{ id: 'k1', rev: 1, statement: 'a', status: 'CANDIDATE', basisRefs: [] }, { id: 'k2', rev: 1, statement: 'b', status: 'CANDIDATE', basisRefs: [] }] } });
test('P6-R2: RESOLVED требует ссылку на существующее основание; ответ модели не разрешает', () => {
  assert.equal(code(() => K.fold([two(), kc('RESOLVED', undefined)])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(() => K.fold([two(), kc('RESOLVED', [])])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(() => K.fold([two(), kc('RESOLVED', ['нет'])])), 'KNOWLEDGE_NO_BASIS');
  // замена прежнего теста: RESOLVED по ответу модели (MODEL_ANSWER) больше не принимается
  assert.equal(code(() => K.fold([two(), kc('RESOLVED', ['bm'], [basis('bm', 2, 'MODEL_ANSWER')])])), 'KNOWLEDGE_NO_BASIS');
});
test('P6-R2: RESOLVED принимается с записью проверки VERIFIED одного из утверждений противоречия либо с записью владельца', () => {
  const bv = basis('bv', 3, 'EXPERT_CONFIRMATION', { claimId: 'k1' });
  const resolved = (claimRef, extra) => [two(), rec(3, { bases: [bv], contradictions: [{ id: 'x1', rev: 1, status: 'RESOLVED', claimRefs: ['k1', 'k2'], basisRefs: ['bv'] }] }, 'VERIFIED', claimRef, { claim: 'a', ...extra })];
  assert.equal(K.fold(resolved('k1@1')).contradictions.x1.status, 'RESOLVED');
  assert.equal(code(() => K.fold(resolved('k9@1'))), 'KNOWLEDGE_NO_BASIS'); // проверка постороннего утверждения
  assert.equal(code(() => K.fold(resolved('k1@1', { independence: 'UNPROVEN' }))), 'KNOWLEDGE_NO_BASIS');
  const bo = basis('bo', 2, 'OWNER_EVIDENCE');
  assert.equal(K.fold([two(), kc('RESOLVED', ['bo'], [bo])], [], [{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x1', decision: 'RESOLVED', text: 'разрешено' }]).contradictions.x1.status, 'RESOLVED');
});
test('P6-R2: ACCEPTED_LIMIT только с записью владельца по этому противоречию, с его выводом', () => {
  assert.equal(code(() => K.fold([two(), kc('ACCEPTED_LIMIT', ['bm'], [basis('bm', 2, 'MODEL_ANSWER')])])), 'KNOWLEDGE_NO_BASIS');
  const bo = basis('bo', 2, 'OWNER_EVIDENCE');
  const run = (owner) => () => K.fold([two(), kc('ACCEPTED_LIMIT', ['bo'], [bo])], [], owner);
  assert.equal(code(run([])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, text: 'принимаю' }])), 'KNOWLEDGE_NO_BASIS', 'запись без привязки к этому противоречию не годится');
  assert.equal(code(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, claimId: 'k77', text: 'принимаю' }])), 'KNOWLEDGE_NO_BASIS', 'запись о другом вопросе не годится');
  assert.equal(code(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x9', text: 'принимаю' }])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, claimId: 'k1', text: '  ' }])), 'KNOWLEDGE_NO_BASIS', 'нет вывода владельца');
  assert.equal(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, claimId: 'k1', decision: 'ACCEPT_LIMIT', contradictionId: 'x1', text: 'принимаю ограничение' }])().contradictions.x1.status, 'ACCEPTED_LIMIT');
  assert.equal(run([{ basisId: 'bo', taskVersion: 1, revs: { k1: 1, k2: 1 }, contradictionId: 'x1', decision: 'ACCEPT_LIMIT', text: 'принимаю ограничение' }])().contradictions.x1.status, 'ACCEPTED_LIMIT');
});

// ---------- живые сценарии: P3, P6 (а), P7 ----------
const REF = 'cycle=1 step=1 model=GPT';
const MODELS = ['GPT', 'Claude', 'Qwen'];
const proc = [{ id: 'p1', check: 'пересчитать' }];
const PASS = { id: 'p1', result: 'PASS', evidence: 'e1' };
const work = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }] }] };
const ans = (v = 'VERIFIED') => json({ verdict: v, checks: [PASS], limitations: [], coverage: { result: 'PASS', evidence: 'всё' } });
const k0 = { claims: [{ id: 'k1', rev: 1, statement: 'x=1', status: 'CANDIDATE', basisRefs: [], covers: ['o1'] }, { id: 'k2', rev: 1, statement: 'y=2', status: 'CANDIDATE', basisRefs: [] }],
  obligations: [{ id: 'o1', rev: 1, requirementRef: 'R1', statement: 'граница', status: 'OPEN' }] };
const verify1 = json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'x=1', procedure: proc, knowledge: k0 });
const b2 = { id: 'b2', kind: 'EXPERT_CONFIRMATION', ref: { cycleId: 3, step: 1, model: 'Claude', claimId: 'k1' }, provenance: { model: 'Claude', role: 'verify' } };
const k1sup = (extra = {}) => ({ id: 'k1', rev: 2, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['b2'], covers: ['o1'], ...extra });
const complete = (knowledge) => json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge });
const go = async (knowledge) => {
  const x = await fixture({ models: MODELS, workSchema: work, analystAnswers: [verify1, complete(knowledge)], verifierAnswers: [ans()] });
  const r = await x.runner.start({ task: 'Solve the whole task', maxCalls: 20 });
  return { x, r };
};
test('P3-R2: набор тех же утверждений и обязательство, закрытое этой проверкой, VERIFIED_SOLUTION не мешает', async () => {
  const { r } = await go({ bases: [b2], claims: [k1sup()], obligations: [{ id: 'o1', rev: 2, status: 'CLOSED', closeBasisRefs: ['b2'] }] });
  assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
});
test('P3-R2: утверждение, сменившее статус после оценки полноты, делает полноту недействительной', async () => {
  const bm = { id: 'bm', kind: 'MODEL_ANSWER', ref: { cycleId: 4 }, provenance: { model: 'GPT', role: 'analyst' } };
  const { r } = await go({ bases: [b2, bm], claims: [k1sup(), { id: 'k2', rev: 2, statement: 'y=2', status: 'DISPUTED', basisRefs: ['bm'] }], obligations: [{ id: 'o1', rev: 2, status: 'CLOSED', closeBasisRefs: ['b2'] }] });
  assert.notEqual(r.state.finalStatus, 'VERIFIED_SOLUTION');
});
test('P3-R2: изменённый текст обязательства или смена его статуса недействительны; запись хранит все утверждения и обязательства', async () => {
  const { x, r } = await go({ bases: [b2], claims: [k1sup()], obligations: [{ id: 'o1', rev: 2, status: 'WITHDRAWN', reason: 'лишнее' }] });
  assert.notEqual(r.state.finalStatus, 'VERIFIED_SOLUTION');
  const cs = (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord.coverageSet;
  assert.deepEqual(cs.claims.map((c) => [c.id, c.status, c.rev]), [['k1', 'CANDIDATE', 1], ['k2', 'CANDIDATE', 1]]);
  assert.deepEqual(cs.obligations.map((o) => [o.id, o.status, o.rev]), [['o1', 'OPEN', 1]]);
  assert.ok(cs.claims.every((c) => /^[0-9a-f]+$/.test(c.hash)) && cs.obligations.every((o) => /^[0-9a-f]+$/.test(o.hash)));
});
test('P3-R2: новое обязательство после оценки полноты и смена текста обязательства делают полноту недействительной', async () => {
  const closed = { id: 'o1', rev: 2, status: 'CLOSED', closeBasisRefs: ['b2'] };
  const added = await go({ bases: [b2], claims: [k1sup()], obligations: [closed, { id: 'o9', rev: 1, requirementRef: 'R9', status: 'OPEN' }] });
  assert.notEqual(added.r.state.finalStatus, 'VERIFIED_SOLUTION');
  assert.match(JSON.stringify(added.r.state.lastDecision), /после оценки полноты|o9/);
  const edited = await go({ bases: [b2], claims: [k1sup()], obligations: [{ id: 'o1', rev: 2, status: 'OPEN', statement: 'совсем другая граница' }] });
  assert.notEqual(edited.r.state.finalStatus, 'VERIFIED_SOLUTION');
  assert.match(JSON.stringify(edited.r.state.lastDecision), /после оценки полноты|o1/);
});
test('P3-R2: проверяющий получает и закрытые обязательства с основанием закрытия, и опровергнутые утверждения', () => {
  const sol = { taskVersion: 1, truncated: false,
    claims: [{ id: 'k1', rev: 2, status: 'SUPPORTED', statement: 'x' }, { id: 'k3', rev: 2, status: 'REFUTED', statement: 'z' }],
    obligations: [{ id: 'o1', status: 'CLOSED', text: 'граница', closeBasisRefs: ['b2'] }, { id: 'o2', status: 'OPEN', text: 'ещё', closeBasisRefs: [] }] };
  const t = policyApi.buildVerifierTask({ task: 'T', claim: 'C', procedure: proc, solution: sol });
  assert.match(t, /k3@2 \[REFUTED\]: z/);
  assert.match(t, /o1 \[CLOSED\]: граница \| основание закрытия: b2/);
  assert.match(t, /o2 \[OPEN\]: ещё/);
});
test('P6-R2 (а): COMPLETE с открытым противоречием даёт PAUSE CONTRADICTION_OPEN', async () => {
  const { r } = await go({ bases: [b2], claims: [k1sup()], obligations: [{ id: 'o1', rev: 2, status: 'CLOSED', closeBasisRefs: ['b2'] }],
    contradictions: [{ id: 'x1', rev: 1, status: 'OPEN', claimRefs: ['k1', 'k2'] }] });
  assert.equal(r.state.phase, 'PAUSED'); assert.equal(r.state.lastDecision.reason, 'CONTRADICTION_OPEN');
  assert.deepEqual(r.state.lastDecision.detail.errors, ['x1']);
});

// ---------- P7 ----------
test('P7-R2: sha256 совпадает с эталоном (в том числе для кириллицы и длинного текста)', () => {
  for (const t of ['', 'abc', 'Проверка запроса', 'я'.repeat(1000), '😀 emoji', 'a\ud800b', '\udc00', 'x\ud83d']) assert.equal(policyApi.sha256Hex(t), crypto.createHash('sha256').update(t, 'utf8').digest('hex'));
});
test('P7-R2: запрос, разрезанный на два события отправки, не засчитывается (сверка по событию, а не по склейке)', async () => {
  const split = (store) => {
    const out = {};
    for (const k of Object.keys(store)) out[k] = typeof store[k] === 'function' ? store[k].bind(store) : store[k];
    out.getEvents = async (...a) => {
      const events = await store.getEvents(...a);
      const res = [];
      for (const e of events) {
        const pr = e.payload?.type === 'DISPATCH_PROMPT' ? e.payload.prompts : null;
        const model = pr && typeof pr === 'object' ? Object.keys(pr)[0] : null;
        if (model && /независимый проверяющий/.test(pr[model])) {
          const t = pr[model], h = Math.floor(t.length / 2);
          res.push({ ...e, eventId: e.eventId + ':a', payload: { ...e.payload, prompts: { [model]: t.slice(0, h) } } });
          res.push({ ...e, eventId: e.eventId + ':b', payload: { ...e.payload, prompts: { [model]: t.slice(h) } } });
        } else res.push(e);
      }
      return res;
    };
    return out;
  };
  const x = await fixture({ models: MODELS, workSchema: work, analystAnswers: [verify1, complete({ bases: [b2], claims: [k1sup()] })], verifierAnswers: [ans()], storeWrap: split });
  const r = await x.runner.start({ task: 'Solve the whole task', maxCalls: 20 });
  const rc = (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord;
  assert.equal(rc.requestSource, undefined);
  assert.equal(rc.independence, 'UNPROVEN');
  assert.match(rc.downgrades.join(' '), /не совпадает/);
});

// ---------- P6 (в), (г): производные шаги и граница эвристики расхождения ----------
const ctxFixture = ({ schema, rows }) => {
  const store = {
    async getPacket(r, id) { return { researchId: r, cycleId: id, runId: 'run-' + id, status: 'RECORDED_RESULT', resultEventId: 'result-' + id }; },
    async getEvents() { return [...(schema ? [{ eventId: 'start-1', payload: { type: 'RUN_INTENT', schema } }] : []), { eventId: 'result-1', payload: { report: { status: 'PIPELINE_COMPLETE', unresolvedBatchIds: [], steps: rows.map((o) => ({ outcome: o })) } } }]; }
  };
  return { store, state: { researchId: 'r1', task: 'Solve task', nextCycle: 2, lastCommittedPacket: 1, } };
};
test('P6-R2 (в): шаг со входом previous помечается DERIVED по структуре схемы, а не PRIMARY', async () => {
  const schema = { steps: [{ kind: 'round', models: [{ name: 'A' }] }, { kind: 'round', input: 'previous', models: [{ name: 'B' }] }, { kind: 'round', input: 'previous', models: [{ name: 'S' }] }] };
  const f = ctxFixture({ schema, rows: [{ A: { ok: true, text: 'первичный ответ A с цифрой 41' } }, { B: { ok: true, text: 'пересказ шага B' } }, { S: { ok: true, text: 'итог S' } }] });
  let meta;
  const out = await buildTask({ ...f, mode: 'latest-summary', onContext: (v) => (meta = v) });
  assert.match(out, /step=2 model=B DERIVED-UNVERIFIED-SUMMARY/);
  assert.match(out, /step=3 model=S DERIVED-UNVERIFIED-SUMMARY/);
  assert.match(out, /step=1 model=A PRIMARY/);
  assert.doesNotMatch(out, /step=2 model=B PRIMARY/);
  assert.deepEqual(meta.included.filter((i) => i.role === 'derived-summary').map((i) => i.step), [2, 3]);
});
test('P6-R2 (в): число шагов схемы не совпало с отчётом, либо схема не записана — производным остаётся только последний шаг', async () => {
  const rows = [{ A: { ok: true, text: 'первичный ответ A с цифрой 41' } }, { B: { ok: true, text: 'пересказ шага B' } }, { S: { ok: true, text: 'итог S' } }];
  const two = { steps: [{ kind: 'round', models: [{ name: 'A' }] }, { kind: 'round', input: 'previous', models: [{ name: 'B' }] }] };
  for (const schema of [two, null]) {
    const out = await buildTask({ ...ctxFixture({ schema, rows }), mode: 'latest-summary' });
    assert.match(out, /step=3 model=S DERIVED-UNVERIFIED-SUMMARY/);
    assert.match(out, /step=2 model=B PRIMARY/, 'шаг, который нельзя установить производным, не считается им');
  }
});
test('P6-R2: безобидное различие (те же числа, те же слова с небольшим добавлением) конфликта не даёт', async () => {
  const sum = 'Результат расчёта получен корректно и совпадает с ожидаемым значением по всем контрольным примерам таблицы 12 и 7';
  const f = ctxFixture({ schema: { steps: [{ kind: 'round', models: [{ name: 'A' }] }, { kind: 'round', input: 'previous', models: [{ name: 'S' }] }] },
    rows: [{ A: { ok: true, text: sum + ' дополнительно' } }, { S: { ok: true, text: sum } }] });
  let meta;
  await buildTask({ ...f, mode: 'latest-summary', maxChars: 3000, onContext: (v) => (meta = v) });
  assert.deepEqual(meta.conflicts, []);
});
test('P6-R2 (г): смысловое расхождение при совпадающих числах и словах эвристикой не ловится (граница, ловит проверка)', async () => {
  const base = 'Результат расчёта получен корректно и совпадает с ожидаемым значением по всем контрольным примерам таблицы 12 и 7';
  const f = ctxFixture({ schema: { steps: [{ kind: 'round', models: [{ name: 'A' }] }, { kind: 'round', input: 'previous', models: [{ name: 'S' }] }] },
    rows: [{ A: { ok: true, text: base.replace('корректно', 'не корректно') } }, { S: { ok: true, text: base } }] });
  let meta;
  await buildTask({ ...f, mode: 'latest-summary', maxChars: 3000, onContext: (v) => (meta = v) });
  assert.deepEqual(meta.conflicts, []);
});
