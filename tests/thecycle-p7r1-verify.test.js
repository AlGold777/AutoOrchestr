'use strict';
// P7-R1: дефекты аудита c60e34aa (P1 FAIL/CONTRADICTED, P2 ссылка на проверку, P3 TASK_COVERAGE, P5 публикация, P7 источник запроса).
const test = require('node:test');
const assert = require('node:assert/strict');
const { closePartial, fixture, json, isAnalyst, isVerifier } = require('./thecycle-g3-fixture.js');
const policyApi = require('../disput/thecycle/circle-policy.js');
const K = require('../disput/thecycle/knowledge.js');
const { parseVerification, VERIFIER_PROMPT, buildVerifierTask } = policyApi;

const REF = 'cycle=1 step=1 model=GPT';
const proc = [{ id: 'p1', check: 'пересчитать' }];
const opt = { procedure: proc, independence: 'FRESH_TAB_OTHER_MODEL' };
const ans = (v, checks, extra = {}) => json({ verdict: v, checks, limitations: [], ...extra });
const PASS = { id: 'p1', result: 'PASS', evidence: 'e1' };
const COV = { coverage: { result: 'PASS', evidence: 'всё' } };
const work = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }] }] };
const MODELS = ['GPT', 'Claude', 'Qwen'];

// ---------- P1 ----------
test('P1: пустой FAIL (без evidence) не даёт CONTRADICTED', () => {
  const r = parseVerification(ans('CONTRADICTED', [{ id: 'p1', result: 'FAIL', evidence: '  ' }]), opt);
  assert.equal(r.verdict, 'INSUFFICIENT');
  assert.match(r.downgrades.join(), /FAIL без evidence/);
});
test('P1: конкретный контрпример даёт CONTRADICTED', () => {
  const r = parseVerification(ans('CONTRADICTED', [{ id: 'p1', result: 'FAIL', evidence: 'при n=4 равенство неверно: 16≠15', counterexample: { input: 'x=2', expected: '4', actual: '3' } }]), opt);
  assert.equal(r.verdict, 'CONTRADICTED');
});
test('P1: инструкция проверяющему — FAIL только прямое опровержение; нет данных / не выполнено = INSUFFICIENT', () => {
  assert.doesNotMatch(VERIFIER_PROMPT, /выполнение не удалось подтвердить/);
  assert.match(VERIFIER_PROMPT, /FAIL — только прямое опровержение/);
  assert.match(VERIFIER_PROMPT, /нет данных[^.]*INSUFFICIENT/i);
  assert.match(VERIFIER_PROMPT, /не выполнена[^.]*INSUFFICIENT/i);
});
test('P1: проверка не выполнена — INSUFFICIENT не превращается в опровержение; REFUTED не создаётся без контрпримера', async () => {
  // Проверяющий вернул CONTRADICTED с пустым FAIL: запись INSUFFICIENT, а дельта REFUTED отвергается (основание слабое).
  const kn = { claims: [{ id: 'k1', rev: 1, statement: 'x=1', status: 'CANDIDATE', basisRefs: [] }] };
  const verify = json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'x=1', procedure: proc, knowledge: kn });
  const refute = json({ action: 'CONTINUE', reason: 'r', refs: [REF], knowledge: { bases: [{ id: 'b3', kind: 'EXPERT_CONFIRMATION', ref: { cycleId: 3, step: 1, model: 'Claude' }, provenance: { model: 'Claude', role: 'verify' } }], claims: [{ id: 'k1', rev: 2, statement: 'x=1', status: 'REFUTED', basisRefs: ['b3'] }] } });
  const x = await fixture({ models: MODELS, workSchema: work, analystAnswers: [verify, refute, refute], verifierAnswers: [ans('CONTRADICTED', [{ id: 'p1', result: 'FAIL', evidence: '' }], COV)] });
  const r = await x.runner.start({ task: 'T', maxCalls: 20 });
  const rec = (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord;
  assert.equal(rec.verdict, 'INSUFFICIENT');
  const k = await K.load(x.store, r.state, r.state.lastCommittedPacket);
  assert.notEqual(k.claims.k1?.status, 'REFUTED');
});

// ---------- P2 ----------
const kn1 = { claims: [{ id: 'k1', rev: 1, statement: 'x=1', status: 'CANDIDATE', basisRefs: [] }, { id: 'k2', rev: 1, statement: 'список целиком', status: 'CANDIDATE', basisRefs: [] }] };
const verify1 = json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'x=1', procedure: proc, knowledge: kn1 });
const cont = json({ action: 'CONTINUE', reason: 'r', refs: [REF] });
test('P2: следующий запрос аналитику содержит цикл проверки, claimRef id@rev, точный текст, verdict, method, scope, запись', async () => {
  const x = await fixture({ models: MODELS, workSchema: work, analystAnswers: [verify1, cont, cont], verifierAnswers: [ans('VERIFIED', [PASS], COV)] });
  await x.runner.start({ task: 'Solve', maxCalls: 20 });
  const after = x.sent.filter((s) => isAnalyst(s.text) && s.text.includes('РЕЗУЛЬТАТ ПРОВЕРКИ'));
  assert.ok(after.length >= 1);
  const t = after[0].text;
  assert.match(t, /цикл проверки: 3\b/);
  assert.match(t, /claimRef: k1@1/);
  assert.match(t, /утверждение \(дословно\): x=1\n/);
  assert.match(t, /вердикт: VERIFIED/);
  assert.match(t, /метод: TARGETED_AUDIT/);
  assert.match(t, /область: CLAIM/);
  assert.match(t, /запись проверки: цикл 3/);
  assert.match(t, /ref\.cycleId=3/);
});

// ---------- P3 ----------
test('P3: проверяющий получает версию задачи, результаты решения и обязательства; запись хранит набор и taskVersion', async () => {
  const kn = { claims: kn1.claims, obligations: [{ id: 'o1', rev: 1, requirementRef: 'R1', statement: 'доказать границу', status: 'OPEN' }] };
  const v = json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'x=1', procedure: proc, knowledge: kn });
  const x = await fixture({ models: MODELS, workSchema: work, analystAnswers: [v, cont, cont], verifierAnswers: [ans('VERIFIED', [PASS], COV)] });
  const r = await x.runner.start({ task: 'Solve the whole task', maxCalls: 20 });
  const sent = x.sent.find((s) => isVerifier(s.text)).text;
  assert.match(sent, /ВЕСЬ НАБОР РЕЗУЛЬТАТОВ РЕШЕНИЯ/);
  assert.match(sent, /версия задачи: 1/);
  assert.match(sent, /k1@1 \[CANDIDATE\]: x=1/);
  assert.match(sent, /k2@1 \[CANDIDATE\]: список целиком/);
  assert.match(sent, /o1 \[OPEN\]: доказать границу/);
  const rec = (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord;
  assert.equal(rec.coverageSet.taskVersion, 1);
  assert.deepEqual(rec.coverageSet.claims.map((c) => c.id), ['k1', 'k2']);
  assert.deepEqual(rec.coverageSet.obligations.map((o) => [o.id, o.status, o.rev]), [['o1', 'OPEN', 1]]);
  assert.deepEqual(rec.coverageSet.claims.map((c) => c.status), ['CANDIDATE', 'CANDIDATE']);
});
test('P3: запись без привязки полноты к набору результатов (coverageSet) — fail-closed: VERIFIED_SOLUTION не присваивается', async () => {
  const sup = { bases: [{ id: 'b2', kind: 'EXPERT_CONFIRMATION', ref: { cycleId: 3, step: 1, model: 'Claude' }, provenance: { model: 'Claude', role: 'verify' } }], claims: [{ id: 'k1', rev: 2, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['b2'] }] };
  const complete = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: sup });
  const strip = (store) => {
    const out = {};
    for (const k of Object.keys(store)) out[k] = typeof store[k] === 'function' ? store[k].bind(store) : store[k];
    out.getPacket = async (...a) => {
      const p = await store.getPacket(...a);
      if (!p?.decision?.detail?.verificationRecord) return p;
      const q = JSON.parse(JSON.stringify(p)); delete q.decision.detail.verificationRecord.coverageSet; return q;
    };
    return out;
  };
  const x = await fixture({ models: MODELS, workSchema: work, analystAnswers: [verify1, complete], verifierAnswers: [ans('VERIFIED', [PASS], COV)], storeWrap: strip });
  const r = await x.runner.start({ task: 'Solve', maxCalls: 20 });
  assert.equal(r.state.phase, 'PAUSED');
  assert.equal(r.state.lastDecision.reason, 'PARTIAL_COMPLETE');
  assert.notEqual(r.state.finalStatus, 'VERIFIED_SOLUTION');
});
test('P3: полнота, выданная для набора без проверяемого утверждения, VERIFIED_SOLUTION не даёт', async () => {
  const sup = { bases: [{ id: 'b2', kind: 'EXPERT_CONFIRMATION', ref: { cycleId: 3, step: 1, model: 'Claude' }, provenance: { model: 'Claude', role: 'verify' } }], claims: [{ id: 'k1', rev: 2, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['b2'] }] };
  const complete = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: sup });
  const wrap = (store) => {
    const out = {};
    for (const k of Object.keys(store)) out[k] = typeof store[k] === 'function' ? store[k].bind(store) : store[k];
    out.getPacket = async (...a) => {
      const p = await store.getPacket(...a);
      if (!p?.decision?.detail?.verificationRecord) return p;
      const q = JSON.parse(JSON.stringify(p)); q.decision.detail.verificationRecord.coverageSet.claims = q.decision.detail.verificationRecord.coverageSet.claims.filter((c) => c.id !== 'k1'); return q;
    };
    return out;
  };
  const x = await fixture({ models: MODELS, workSchema: work, analystAnswers: [verify1, complete], verifierAnswers: [ans('VERIFIED', [PASS], COV)], storeWrap: wrap });
  const r = await x.runner.start({ task: 'Solve', maxCalls: 20 });
  assert.equal(r.state.lastDecision.reason, 'PARTIAL_COMPLETE');
});

test('ревью 2 (3): coverageSet без covers у утверждения с covers — «старый формат», а не «не входит в набор»; без covers у утверждения без covers — сверка проходит', async () => {
  const kn = { claims: [{ id: 'k3', rev: 1, statement: 'без покрытия', status: 'CANDIDATE', basisRefs: [] }, { id: 'k1', rev: 1, statement: 'x=1', status: 'CANDIDATE', basisRefs: [], dependsOn: ['k3:1'] }, { id: 'k2', rev: 1, statement: 'список целиком', status: 'CANDIDATE', basisRefs: [], dependsOn: ['k3:1'] }] };
  const v = json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'x=1', procedure: proc, knowledge: kn });
  const sup = { bases: [{ id: 'b2', kind: 'EXPERT_CONFIRMATION', ref: { cycleId: 3, step: 1, model: 'Claude' }, provenance: { model: 'Claude', role: 'verify' } }], claims: [{ id: 'k1', rev: 2, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['b2'], dependsOn: ['k3:1'] }] };
  const complete = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: sup });
  const run = async (ids) => {
    const wrap = (store) => {
      const out = {};
      for (const k of Object.keys(store)) out[k] = typeof store[k] === 'function' ? store[k].bind(store) : store[k];
      out.getPacket = async (...a) => {
        const p = await store.getPacket(...a);
        if (!p?.decision?.detail?.verificationRecord) return p;
        const q = JSON.parse(JSON.stringify(p));
        for (const c of q.decision.detail.verificationRecord.coverageSet.claims) if (ids.includes(c.id)) { delete c.covers; delete c.dependsOn; }
        return q;
      };
      return out;
    };
    const x = await fixture({ models: MODELS, workSchema: work, analystAnswers: [v, complete], verifierAnswers: [ans('VERIFIED', [PASS], COV)], storeWrap: wrap });
    return x.runner.start({ task: 'Solve', maxCalls: 20 });
  };
  for (const ids of [['k1'], ['k2']]) {
    const r = await run(ids);
    const errs = JSON.stringify(r.state.lastDecision.detail?.errors || []);
    assert.equal(r.state.lastDecision.reason, 'PARTIAL_COMPLETE', ids.join() + errs);
    assert.match(errs, /старый формат coverageSet, нужна повторная проверка/, ids.join());
    assert.doesNotMatch(errs, /не входит в набор/, ids.join());
  }
  // поле отсутствует и у утверждения пусто (k3): причина «старый формат» не возникает
  const r3 = await run(['k3']);
  assert.doesNotMatch(JSON.stringify(r3.state.lastDecision.detail?.errors || []), /старый формат coverageSet/);
});

test('P7-R4 (1): проверяющий получает dependsOn утверждений в тексте запроса', async () => {
  const kn = { claims: [{ id: 'k3', rev: 1, statement: 'опора', status: 'CANDIDATE', basisRefs: [] }, { id: 'k1', rev: 1, statement: 'x=1', status: 'CANDIDATE', basisRefs: [], dependsOn: ['k3:1'] }] };
  const v = json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'x=1', procedure: proc, knowledge: kn });
  const x = await fixture({ models: MODELS, workSchema: work, analystAnswers: [v, cont, cont], verifierAnswers: [ans('VERIFIED', [PASS], COV)] });
  await x.runner.start({ task: 'Solve', maxCalls: 20 });
  const sent = x.sent.find((s) => isVerifier(s.text)).text;
  assert.match(sent, /k1@1 \[CANDIDATE\] \(зависит от: k3:1\): x=1/);
  assert.doesNotMatch(sent, /k3@1 \[CANDIDATE\] \(зависит/);
});

// ---------- P5 ----------
const cl = (id, status, extra = {}) => ({ id, rev: 1, statement: 'текст ' + id, status, basisRefs: [], ...extra });
test('P5: composePartial — проверенное, SUPPORTED непроверенное, REFUTED, CANDIDATE/DISPUTED, needsReassessment; ничего не теряется', () => {
  const s = { taskVersion: 1, needsReassessment: ['claim:k6'], obligations: {}, claims: Object.fromEntries([cl('k1', 'SUPPORTED'), cl('k2', 'SUPPORTED'), cl('k3', 'REFUTED'), cl('k4', 'CANDIDATE'), cl('k5', 'DISPUTED'), cl('k6', 'SUPPORTED')].map((c) => [c.id, c])) };
  const p = K.composePartial(s, [], 1, new Set(['k1', 'k6']));
  assert.deepEqual(p.composedFrom.map((e) => e.claimId), ['k1']);
  assert.deepEqual(p.unverifiedParts.map((u) => u.id).sort(), ['k2', 'k4', 'k5', 'k6']);
  assert.deepEqual(p.refutedParts.map((u) => u.id), ['k3']);
  assert.ok(!p.unverifiedParts.some((u) => u.id === 'k3'));
  assert.equal(p.composedFrom.length + p.unverifiedParts.length + p.refutedParts.length, 6);
  assert.ok(K.isPublication({ text: p.text, composedFrom: p.composedFrom, unverifiedParts: p.unverifiedParts, refutedParts: p.refutedParts }));
});
test('P5: в живом цикле публикация включает все проверенные утверждения; REFUTED — отдельно', async () => {
  const claims0 = ['x=1', 'y=2', 'z=3'].map((t, i) => ({ id: 'k' + (i + 1), rev: 1, statement: t, status: 'CANDIDATE', basisRefs: [] }));
  const v = (claim, knowledge) => json({ action: 'VERIFY', reason: 'r', refs: [REF], claim, procedure: proc, ...(knowledge ? { knowledge } : {}) });
  const base = (id, c) => ({ id, kind: 'EXPERT_CONFIRMATION', ref: { cycleId: c, step: 1, model: 'Claude' }, provenance: { model: 'Claude', role: 'verify' } });
  // P7-R2 (P3): статусы утверждений определяются до последней оценки полноты: каждое решение вносится в дельте сразу после своей проверки.
  const complete = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k2', knowledge: { bases: [base('b7', 7)],
    claims: [{ id: 'k2', rev: 2, statement: 'y=2', status: 'SUPPORTED', basisRefs: ['b7'] }] } });
  const x = await fixture({ models: MODELS, workSchema: work, analystAnswers: [v('z=3', { claims: claims0 }),
    v('x=1', { bases: [base('b3', 3)], claims: [{ id: 'k3', rev: 2, statement: 'z=3', status: 'REFUTED', basisRefs: ['b3'] }] }),
    v('y=2', { bases: [base('b5', 5)], claims: [{ id: 'k1', rev: 2, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['b5'] }] }), complete],
    verifierAnswers: [ans('CONTRADICTED', [{ id: 'p1', result: 'FAIL', evidence: 'контрпример z=4', counterexample: { input: 'x=2', expected: '4', actual: '3' } }], COV), ans('VERIFIED', [PASS], COV), ans('VERIFIED', [PASS], COV)] });
  const r = await x.runner.start({ task: 'Solve', maxCalls: 40 });
  assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
  const pub = r.state.finalPublication;
  assert.deepEqual(pub.composedFrom.map((e) => e.claimId), ['k1', 'k2']);
  assert.equal(pub.text, 'x=1\ny=2');
  assert.deepEqual(pub.refutedParts.map((u) => u.id), ['k3']);
  assert.deepEqual(pub.unverifiedParts, []);
});

// ---------- P7 ----------
test('P7: запись проверки ссылается на журнал отправки, из которого восстанавливается запрос; INDEPENDENT_REPRODUCTION не объявляется', async () => {
  const x = await fixture({ models: MODELS, workSchema: work, analystAnswers: [verify1, cont, cont], verifierAnswers: [ans('VERIFIED', [PASS], COV)] });
  const r = await x.runner.start({ task: 'Solve', maxCalls: 20 });
  const p = await x.store.getPacket(r.researchId, 3);
  const rec = p.decision.detail.verificationRecord;
  const rs = rec.requestSource;
  assert.deepEqual(Object.keys(rs).sort(), ['cycleId', 'event', 'eventId', 'model', 'procedureVersion', 'runId', 'sha256']);
  assert.equal(rs.runId, p.runId); assert.equal(rs.event, 'DISPATCH_PROMPT'); assert.equal(rs.cycleId, 3);
  // P7-R2: eventId конкретного события отправки, модель и sha256 точного запроса
  const ev = (await x.store.getEvents(r.researchId, p.runId)).find((e) => e.eventId === rs.eventId);
  assert.ok(ev && ev.payload.type === 'DISPATCH_PROMPT');
  assert.equal(rs.model, 'Claude');
  const sentText = typeof ev.payload.prompts === 'string' ? ev.payload.prompts : ev.payload.prompts[rs.model];
  assert.equal(rs.sha256, require('crypto').createHash('sha256').update(sentText, 'utf8').digest('hex'));
  assert.equal(rs.procedureVersion, require('../disput/thecycle/circle-policy.js').VERIFIER_PROCEDURE_VERSION);
  assert.equal(rec.method, 'TARGETED_AUDIT');
  assert.equal(rec.scope, 'CLAIM');
  assert.equal(buildVerifierTask({ task: 'T', claim: 'C', procedure: proc }).includes('INDEPENDENT_REPRODUCTION'), false);
});
test('P7: без журнала отправки ссылка на источник не пишется', async () => {
  const x = await fixture({ models: MODELS, workSchema: work, analystAnswers: [verify1, cont, cont], verifierAnswers: [ans('VERIFIED', [PASS], COV)], noJournal: true });
  const r = await x.runner.start({ task: 'Solve', maxCalls: 20 });
  const rec = (await x.store.getPacket(r.researchId, 3)).decision.detail.verificationRecord;
  assert.equal(rec.requestSource, undefined);
});

test('P7-R4 (3): ACCEPTED_LIMIT — сохранённое ограничение: итог не VERIFIED_SOLUTION, PARTIAL_COMPLETE, запись kind:contradiction в unverifiedParts и в lacks', async () => {
  const cl = (id, st) => ({ id, rev: 1, statement: st, status: 'CANDIDATE', basisRefs: [] });
  const kn = { claims: [cl('k1', 'x=1'), cl('k2', 'a'), cl('k3', 'b')] };
  const v = json({ action: 'VERIFY', reason: 'r', refs: [REF], claim: 'x=1', procedure: proc, knowledge: kn });
  const own = { id: 'bo', kind: 'OWNER_EVIDENCE', ref: { cycleId: 3, runId: 'r3', eventId: 'e' }, provenance: { model: 'M', role: 'work' } };
  const sup = (withLimit) => ({ bases: [{ id: 'b2', kind: 'EXPERT_CONFIRMATION', ref: { cycleId: 3, step: 1, model: 'Claude' }, provenance: { model: 'Claude', role: 'verify' } }, ...(withLimit ? [own] : [])],
    claims: [{ id: 'k1', rev: 2, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['b2'] }],
    ...(withLimit ? { contradictions: [{ id: 'x1', rev: 1, status: 'ACCEPTED_LIMIT', claimRefs: ['k2', 'k3'], basisRefs: ['bo'] }] } : {}) });
  const entry = { basisId: 'bo', taskVersion: 1, revs: { k2: 1, k3: 1 }, contradictionId: 'x1', decision: 'ACCEPT_LIMIT', text: 'принимаю ограничение' };
  const run = async (withLimit) => {
    const wrap = (store) => {
      const out = {};
      for (const k of Object.keys(store)) out[k] = typeof store[k] === 'function' ? store[k].bind(store) : store[k];
      out.load = async (...a) => { const s = await store.load(...a); return s && withLimit ? { ...s, ownerEvidence: [...(s.ownerEvidence || []), entry] } : s; };
      return out;
    };
    const complete = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: sup(withLimit) });
    const x = await fixture({ models: MODELS, workSchema: work, analystAnswers: [v, complete], verifierAnswers: [ans('VERIFIED', [PASS], COV)], storeWrap: wrap });
    return x.runner.start({ task: 'Solve', maxCalls: 20 });
  };
  const ctl = await run(false);
  assert.equal(ctl.state.finalStatus, 'VERIFIED_SOLUTION', 'контроль: без ограничения решение проверено');
  const r = await run(true);
  assert.equal(r.state.lastDecision.reason, 'PARTIAL_COMPLETE', JSON.stringify(r.state.lastDecision));
  assert.match(JSON.stringify(r.state.lastDecision.detail.errors), /x1.*ограничени/);
  assert.notEqual(r.state.finalStatus, 'VERIFIED_SOLUTION');
  // публикация содержит явную запись
  const part = K.composePartial({ ...K.emptyState(), claims: {}, contradictions: { x1: { id: 'x1', rev: 1, status: 'ACCEPTED_LIMIT', claimRefs: ['k2', 'k3'] } } }, [entry], 1);
  assert.deepEqual(part.unverifiedParts.map((u) => [u.kind, u.id]), [['contradiction', 'x1']]);
  assert.ok(K.isPublication(part));
});

test('P7-R5: composePartial — REFUTED всегда в refutedParts (с verifiedIds и без), CANDIDATE и ACCEPTED_LIMIT остаются в unverifiedParts', () => {
  const s = { taskVersion: 1, needsReassessment: [], obligations: {}, contradictions: { x1: { id: 'x1', rev: 1, status: 'ACCEPTED_LIMIT', claimRefs: ['k1', 'k4'] } },
    claims: Object.fromEntries([cl('k1', 'SUPPORTED'), cl('k3', 'REFUTED'), cl('k4', 'CANDIDATE')].map((c) => [c.id, c])) };
  for (const ids of [undefined, new Set(['k1'])]) {
    const p = K.composePartial(s, [{ decision: 'ACCEPT_LIMIT', contradictionId: 'x1', text: 'принято', taskVersion: 1 }], 1, ids);
    assert.deepEqual(p.refutedParts.map((u) => u.id), ['k3'], String(!!ids));
    assert.ok(!p.unverifiedParts.some((u) => u.id === 'k3'));
    assert.ok(p.unverifiedParts.some((u) => u.id === 'k4' && u.kind === 'claim'));
    assert.ok(p.unverifiedParts.some((u) => u.id === 'x1' && u.kind === 'contradiction'));
    assert.ok(K.isPublication(p));
  }
});
test('P7-R5: через controller.closePartial REFUTED попадает в finalPublication.refutedParts, а не в unverifiedParts; CANDIDATE остаётся непроверенным', async () => {
  const claims0 = ['x=1', 'z=3', 'w=4'].map((t, i) => ({ id: 'k' + (i + 1), rev: 1, statement: t, status: 'CANDIDATE', basisRefs: [] }));
  const base = (id, c) => ({ id, kind: 'EXPERT_CONFIRMATION', ref: { cycleId: c, step: 1, model: 'Claude' }, provenance: { model: 'Claude', role: 'verify' } });
  const v = (claim, knowledge) => json({ action: 'VERIFY', reason: 'r', refs: [REF], claim, procedure: proc, ...(knowledge ? { knowledge } : {}) });
  const wrap = (store) => {
    const out = {};
    for (const k of Object.keys(store)) out[k] = typeof store[k] === 'function' ? store[k].bind(store) : store[k];
    out.getPacket = async (...a) => { const p = await store.getPacket(...a); if (!p?.decision?.detail?.verificationRecord) return p; const q = JSON.parse(JSON.stringify(p)); delete q.decision.detail.verificationRecord.coverageSet; return q; };
    return out;
  };
  const complete = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: { bases: [base('b5', 5)], claims: [{ id: 'k1', rev: 2, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['b5'] }] } });
  const x = await fixture({ models: MODELS, workSchema: work, storeWrap: wrap,
    analystAnswers: [v('z=3', { claims: claims0 }), v('x=1', { bases: [base('b3', 3)], claims: [{ id: 'k2', rev: 2, statement: 'z=3', status: 'REFUTED', basisRefs: ['b3'] }] }), complete],
    verifierAnswers: [ans('CONTRADICTED', [{ id: 'p1', result: 'FAIL', evidence: 'контрпример z=4', counterexample: { input: 'x=2', expected: '4', actual: '3' } }], COV), ans('VERIFIED', [PASS], COV)] });
  const r = await x.runner.start({ task: 'Solve', maxCalls: 40 });
  const closed = await closePartial(x.runner, r);
  const pub = closed.state.finalPublication;
  assert.deepEqual(pub.refutedParts.map((u) => u.id), ['k2'], JSON.stringify(pub));
  assert.ok(!pub.unverifiedParts.some((u) => u.id === 'k2'));
  assert.ok(pub.unverifiedParts.some((u) => u.id === 'k3'), 'CANDIDATE остаётся в «Не проверено»');
});

test('P7-R5.1: бюджет публикации — REFUTED не теряет текст при заполнении unverifiedParts; PUB_CAP/PUB_TOTAL соблюдаются; isPublication проходит', () => {
  const big = (id, status, ch) => ({ id, rev: 1, statement: ch.repeat(4000), status, basisRefs: [] });
  const mk = (cs) => ({ taskVersion: 1, needsReassessment: [], obligations: {}, claims: Object.fromEntries(cs.map((c) => [c.id, c])) });
  const total = (p) => [...p.unverifiedParts, ...(p.refutedParts || [])].reduce((n, u) => n + u.text.length, 0);
  // 51 непроверенное по 4000 + одно REFUTED (последнее по id)
  const cs = [...Array.from({ length: 51 }, (_, i) => big('a' + String(i).padStart(2, '0'), 'CANDIDATE', 'c')), big('z1', 'REFUTED', 'r')];
  for (const ids of [undefined, new Set()]) {
    const p = K.composePartial(mk(cs), [], 1, ids);
    assert.equal(p.refutedParts.length, 1);
    assert.equal(p.refutedParts[0].text.length, 4000, 'REFUTED без потери текста');
    assert.equal(p.unverifiedParts.length, 51, 'ни одна запись не потеряна');
    assert.ok(total(p) <= 200000);
    assert.ok(K.isPublication(p));
  }
  // несколько REFUTED и CANDIDATE при ограниченном бюджете: 60 REFUTED по 4000 (больше половины бюджета) и 60 CANDIDATE
  const many = [...Array.from({ length: 60 }, (_, i) => big('r' + String(i).padStart(2, '0'), 'REFUTED', 'r')), ...Array.from({ length: 60 }, (_, i) => big('c' + String(i).padStart(2, '0'), 'CANDIDATE', 'c'))];
  const p = K.composePartial(mk(many), [], 1);
  assert.equal(p.refutedParts.length, 60);
  assert.ok(p.refutedParts.every((u) => u.text.length > 0 && u.text.length <= 4000 && u.status === 'REFUTED'), 'у REFUTED нет пустого текста, статусы сохранены');
  assert.equal(p.unverifiedParts.length, 60);
  assert.ok(p.unverifiedParts.every((u) => u.status === 'CANDIDATE'));
  assert.ok(total(p) <= 200000);
  assert.ok(K.isPublication(p));
  assert.deepEqual(p, K.composePartial(mk(many), [], 1), 'детерминированно');
});

// ---------- P7-R5.2 ----------
const mkS = (cs) => ({ taskVersion: 1, needsReassessment: [], obligations: {}, claims: Object.fromEntries(cs.map((c) => [c.id, c])) });
const sumLen = (p) => [...p.unverifiedParts, ...(p.refutedParts || [])].reduce((n, u) => n + u.text.length, 0);
const inv = (p, nRef) => {
  assert.ok(K.isPublication(p), 'isPublication');
  assert.ok(sumLen(p) <= 200000, 'сумма');
  assert.ok([...p.unverifiedParts, ...(p.refutedParts || [])].every((u) => u.text.length <= 4000));
  assert.equal((p.refutedParts || []).length, nRef);
  assert.ok((p.refutedParts || []).every((u) => u.status === 'REFUTED' && u.id && Number.isSafeInteger(u.rev)));
  assert.ok(!p.unverifiedParts.some((u) => u.status === 'REFUTED'));
};
const idn = (pre, i) => pre + String(i).padStart(7, '0');
const gen = (n, pre, status, len) => Array.from({ length: n }, (_, i) => ({ id: idn(pre, i), rev: 1, statement: 'x'.repeat(typeof len === 'function' ? len(i) : len), status, basisRefs: [] }));

test('P7-R5.2: граничные случаи бюджета — REFUTED всегда в refutedParts, id/status целы, сумма и PUB_CAP соблюдены, усечение помечено', () => {
  // 51 CANDIDATE x4000 + 1 REFUTED: REFUTED цел, без пометки
  let p = K.composePartial(mkS([...gen(51, 'a', 'CANDIDATE', 4000), ...gen(1, 'z', 'REFUTED', 4000)]), [], 1);
  inv(p, 1); assert.equal(p.refutedParts[0].text.length, 4000); assert.equal(p.refutedParts[0].textTruncated, undefined);
  assert.equal(p.unverifiedParts.length, 51); assert.ok(p.unverifiedParts.slice(0, 25).every((u) => u.text.length === 4000));
  assert.ok(p.unverifiedParts.some((u) => u.textTruncated === true), 'непроверенные, не вошедшие в бюджет, помечены');
  // 60 REFUTED + 60 CANDIDATE
  p = K.composePartial(mkS([...gen(60, 'r', 'REFUTED', 4000), ...gen(60, 'c', 'CANDIDATE', 4000)]), [], 1);
  inv(p, 60); assert.equal(p.unverifiedParts.length, 60);
  assert.ok(p.refutedParts.every((u) => u.text.length > 0));
  assert.ok(p.unverifiedParts.reduce((n, u) => n + u.text.length, 0) >= 100000, 'непроверенным гарантирована половина бюджета по потребности');
  // ровно 200000 коротких REFUTED: всё помещается, без пометок
  p = K.composePartial(mkS(gen(200000, 'r', 'REFUTED', 1)), [], 1);
  inv(p, 200000); assert.ok(p.refutedParts.every((u) => u.text.length === 1 && u.textTruncated === undefined));
  // 200001: текст опускается у части/всех, записи целы, помечены
  p = K.composePartial(mkS(gen(200001, 'r', 'REFUTED', 1)), [], 1);
  inv(p, 200001); assert.ok(p.refutedParts.every((u) => u.textTruncated === true || u.text.length === 1));
  assert.ok(p.refutedParts.some((u) => u.text === '' && u.textTruncated === true), 'полностью опущенный текст: id/status целы');
  // много REFUTED с разной длиной: короткие остаются целыми (уравнивание), длинные усечены
  p = K.composePartial(mkS(gen(195000, 'r', 'REFUTED', (i) => (i % 39 === 0 ? 4000 : 1))), [], 1);
  inv(p, 195000);
  assert.ok(p.refutedParts.filter((u) => u.text.length === 1 && u.textTruncated === undefined).length >= 190000, 'короткие целы');
  assert.ok(p.refutedParts.some((u) => u.text.length > 0 && u.text.length < 4000 && u.textTruncated === true), 'длинные усечены');
  // частично усечённый REFUTED
  p = K.composePartial(mkS([...gen(60, 'r', 'REFUTED', 4000)]), [], 1);
  inv(p, 60); assert.ok(p.refutedParts.every((u) => u.text.length < 4000 && u.text.length > 0 && u.textTruncated === true));
  // полное исчерпание бюджета непроверенными: REFUTED сохранены
  p = K.composePartial(mkS([...gen(100, 'a', 'CANDIDATE', 4000), ...gen(3, 'z', 'REFUTED', 100)]), [], 1);
  inv(p, 3); assert.ok(p.refutedParts.every((u) => u.text.length === 100));
  assert.equal(p.unverifiedParts.length, 100); assert.ok(p.unverifiedParts.some((u) => u.text === '' && u.textTruncated === true));
  // детерминизм
  const s2 = mkS([...gen(60, 'r', 'REFUTED', 4000), ...gen(60, 'c', 'CANDIDATE', 4000)]);
  assert.deepEqual(K.composePartial(s2, [], 1), K.composePartial(s2, [], 1));
  // с verifiedIds то же
  inv(K.composePartial(s2, [], 1, new Set()), 60);
});
test('P7-R5.2: старая публикация без textTruncated читается; textTruncated допустим, но только true', () => {
  const old = { text: 'a', composedFrom: [], unverifiedParts: [{ kind: 'claim', id: 'k1', rev: 1, status: 'CANDIDATE', text: 'x' }], refutedParts: [{ kind: 'claim', id: 'k2', rev: 1, status: 'REFUTED', text: 'y' }] };
  assert.ok(K.isPublication(old));
  const nw = JSON.parse(JSON.stringify(old)); nw.refutedParts[0].textTruncated = true; nw.unverifiedParts[0].textTruncated = true;
  assert.ok(K.isPublication(nw));
  nw.refutedParts[0].textTruncated = 'yes';
  assert.ok(!K.isPublication(nw));
});
test('P7-R5.2: через controller.closePartial итог с исчерпанным бюджетом не блокирует закрытие; REFUTED в refutedParts', async () => {
  const big = Array.from({ length: 51 }, (_, i) => ({ id: 'c' + String(i).padStart(2, '0'), rev: 1, statement: 'у'.repeat(4000), status: 'CANDIDATE', basisRefs: [] }));
  const cand = [{ id: 'k1', rev: 1, statement: 'x=1', status: 'CANDIDATE', basisRefs: [] }, { id: 'r1', rev: 1, statement: 'z=3', status: 'CANDIDATE', basisRefs: [] }, ...big];
  const base = (id, c) => ({ id, kind: 'EXPERT_CONFIRMATION', ref: { cycleId: c, step: 1, model: 'Claude' }, provenance: { model: 'Claude', role: 'verify' } });
  const v = (claim, knowledge) => json({ action: 'VERIFY', reason: 'r', refs: [REF], claim, procedure: proc, ...(knowledge ? { knowledge } : {}) });
  const wrap = (store) => {
    const out = {};
    for (const k of Object.keys(store)) out[k] = typeof store[k] === 'function' ? store[k].bind(store) : store[k];
    out.getPacket = async (...a) => { const p = await store.getPacket(...a); if (!p?.decision?.detail?.verificationRecord) return p; const q = JSON.parse(JSON.stringify(p)); delete q.decision.detail.verificationRecord.coverageSet; return q; };
    return out;
  };
  const complete = json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: { bases: [base('b5', 5)], claims: [{ id: 'k1', rev: 2, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['b5'] }] } });
  const x = await fixture({ models: MODELS, workSchema: work, storeWrap: wrap,
    analystAnswers: [v('z=3', { claims: cand }), v('x=1', { bases: [base('b3', 3)], claims: [{ id: 'r1', rev: 2, statement: 'z=3', status: 'REFUTED', basisRefs: ['b3'] }] }), complete],
    verifierAnswers: [ans('CONTRADICTED', [{ id: 'p1', result: 'FAIL', evidence: 'контрпример z=4', counterexample: { input: 'x=2', expected: '4', actual: '3' } }], COV), ans('VERIFIED', [PASS], COV)] });
  const r = await x.runner.start({ task: 'Solve', maxCalls: 40 });
  const closed = await closePartial(x.runner, r);
  const pub = closed.state.finalPublication;
  assert.ok(pub && K.isPublication(pub), JSON.stringify(closed.state.lastDecision));
  assert.deepEqual(pub.refutedParts.map((u) => [u.id, u.text]), [['r1', 'z=3']]);
  assert.ok(!pub.unverifiedParts.some((u) => u.id === 'r1'));
  assert.equal(pub.unverifiedParts.length, 51);
  assert.ok(pub.unverifiedParts.some((u) => u.textTruncated === true));
  assert.ok(sumLen(pub) <= 200000);
});

test('P7-R5.3: через controller.closePartial при исчерпанном бюджете REFUTED+CANDIDATE закрытие проходит, все REFUTED в refutedParts', async () => {
  const N = 52;
  const st = (i) => 'q' + String(i).padStart(3, '0') + '='.repeat(1996);
  const cands = (arr) => arr.map((x) => ({ ...x, basisRefs: x.basisRefs || [] }));
  const refs = Array.from({ length: N }, (_, i) => ({ id: 'r' + String(i).padStart(3, '0'), rev: 1, statement: st(i), status: 'CANDIDATE' }));
  const bulk = Array.from({ length: 60 }, (_, i) => ({ id: 'c' + String(i).padStart(3, '0'), rev: 1, statement: 'у'.repeat(4000), status: 'CANDIDATE' }));
  const base = (id, c) => ({ id, kind: 'EXPERT_CONFIRMATION', ref: { cycleId: c, step: 1, model: 'Claude' }, provenance: { model: 'Claude', role: 'verify' } });
  const v = (claim, knowledge) => json({ action: 'VERIFY', reason: 'r', refs: [REF], claim, procedure: proc, ...(knowledge ? { knowledge } : {}) });
  const wrap = (store) => {
    const out = {};
    for (const k of Object.keys(store)) out[k] = typeof store[k] === 'function' ? store[k].bind(store) : store[k];
    out.getPacket = async (...a) => { const p = await store.getPacket(...a); if (!p?.decision?.detail?.verificationRecord) return p; const q = JSON.parse(JSON.stringify(p)); delete q.decision.detail.verificationRecord.coverageSet; return q; };
    return out;
  };
  const answers = [v(st(0), { claims: cands([{ id: 'k1', rev: 1, statement: 'x=1', status: 'CANDIDATE' }, ...refs, ...bulk]) })];
  for (let i = 1; i <= N; i++) {
    const cyc = 2 * i + 1;
    answers.push(v(i < N ? st(i) : 'x=1', { bases: [base('b' + cyc, cyc)], claims: cands([{ ...refs[i - 1], rev: 2, status: 'REFUTED', basisRefs: ['b' + cyc] }]) }));
  }
  const cb = 2 * (N + 1) + 1;
  answers.push(json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge: { bases: [base('b' + cb, cb)], claims: [{ id: 'k1', rev: 2, statement: 'x=1', status: 'SUPPORTED', basisRefs: ['b' + cb] }] } }));
  const fail = ans('CONTRADICTED', [{ id: 'p1', result: 'FAIL', evidence: 'контрпример', counterexample: { input: 'x=2', expected: '4', actual: '3' } }], COV);
  const x = await fixture({ models: MODELS, workSchema: work, storeWrap: wrap, analystAnswers: answers,
    verifierAnswers: [...Array.from({ length: N }, () => fail), ans('VERIFIED', [PASS], COV)] });
  const r = await x.runner.start({ task: 'Solve', maxCalls: 1000 });
  const closed = await closePartial(x.runner, r);
  const pub = closed.state.finalPublication;
  assert.ok(pub && K.isPublication(pub), JSON.stringify(closed.state.lastDecision));
  assert.equal(pub.refutedParts.length, N);
  assert.ok(pub.refutedParts.every((u) => u.status === 'REFUTED' && u.id && Number.isSafeInteger(u.rev)));
  assert.ok(pub.unverifiedParts.every((u) => u.status !== 'REFUTED'));
  assert.ok(sumLen(pub) <= 200000);
  assert.equal(pub.refutedParts.reduce((n, u) => n + u.text.length, 0), 100000, 'бюджет REFUTED исчерпан и отдан целиком');
});

test('P7-R5.2: обязательство, усечение контекста и принятое противоречие с текстом 9000 знаков усекаются до PUB_CAP и помечаются textTruncated', () => {
  const long = 'ж'.repeat(9000);
  const s = { taskVersion: 1, needsReassessment: [], claims: {}, obligations: { o1: { id: 'o1', rev: 1, status: 'OPEN', statement: long } },
    contradictions: { x1: { id: 'x1', rev: 1, status: 'ACCEPTED_LIMIT', claimRefs: ['k1', 'k2'] } } };
  const owner = [{ decision: 'ACCEPT_TRUNCATION', basisId: 'bt', taskVersion: 1, text: long }, { decision: 'ACCEPT_LIMIT', contradictionId: 'x1', taskVersion: 1, text: long }];
  const p = K.composePartial(s, owner, 1);
  assert.deepEqual(p.unverifiedParts.map((u) => u.kind).sort(), ['conflict', 'contradiction', 'obligation']);
  for (const u of p.unverifiedParts) { assert.equal(u.text.length, 4000, u.kind); assert.equal(u.textTruncated, true, u.kind); }
  assert.ok(K.isPublication(p));
  // короткие тексты без пометки
  const q = K.composePartial({ ...s, obligations: { o1: { id: 'o1', rev: 1, status: 'OPEN', statement: 'коротко' } } }, [], 1);
  assert.equal(q.unverifiedParts[0].textTruncated, undefined);
});

test('P7-R5.3: остаток бюджета раздаётся — сохранённый текст REFUTED = min(потребность, бюджет); isPublication во всех вариантах', () => {
  const refSum = (p) => p.refutedParts.reduce((n, u) => n + u.text.length, 0);
  // 200001 по 1 символу: сохранено ровно 200000
  let p = K.composePartial(mkS(gen(200001, 'r', 'REFUTED', 1)), [], 1);
  inv(p, 200001); assert.equal(refSum(p), 200000);
  assert.equal(p.refutedParts.filter((u) => u.text === '' && u.textTruncated === true).length, 1);
  // 200001 по 4000: бюджет использован полностью
  p = K.composePartial(mkS(gen(200001, 'r', 'REFUTED', 4000)), [], 1);
  inv(p, 200001); assert.equal(refSum(p), 200000);
  // 60 по 4000 без непроверенных: B=200000, D=240000 → 200000
  p = K.composePartial(mkS(gen(60, 'r', 'REFUTED', 4000)), [], 1);
  inv(p, 60); assert.equal(refSum(p), 200000);
  // меньше бюджета: текст целиком
  p = K.composePartial(mkS(gen(30, 'r', 'REFUTED', 4000)), [], 1);
  inv(p, 30); assert.equal(refSum(p), 120000); assert.ok(p.refutedParts.every((u) => u.textTruncated === undefined));
  // смесь коротких и длинных: D=1000*1 + 100*4000 > B
  p = K.composePartial(mkS([...gen(1000, 'a', 'REFUTED', 1), ...gen(100, 'b', 'REFUTED', 4000)]), [], 1);
  inv(p, 1100); assert.equal(refSum(p), 200000); assert.ok(p.refutedParts.filter((u) => u.id.startsWith('a')).every((u) => u.text.length === 1));
  // REFUTED + CANDIDATE: B = PUB_TOTAL - min(половина, потребность); сумма REFUTED = min(D, B), всего не больше PUB_TOTAL
  const cs = mkS([...gen(60, 'r', 'REFUTED', 4000), ...gen(60, 'c', 'CANDIDATE', 4000)]);
  p = K.composePartial(cs, [], 1);
  inv(p, 60); assert.equal(refSum(p), 100000); assert.equal(sumLen(p), 200000);
  assert.deepEqual(p, K.composePartial(cs, [], 1), 'детерминированно');
  // остаток отдаётся по порядку id
  const q = K.composePartial(mkS(gen(3, 'r', 'REFUTED', 4000)), [], 1);
  assert.equal(refSum(q), 12000);
});
test('P7-R5.3: isPublication — строгие refutedParts/unverifiedParts', () => {
  const ok = { text: 'a', composedFrom: [], unverifiedParts: [{ kind: 'claim', id: 'k1', rev: 1, status: 'CANDIDATE', text: 'x' }], refutedParts: [{ kind: 'claim', id: 'k2', rev: 1, status: 'REFUTED', text: 'y' }] };
  assert.ok(K.isPublication(ok), 'корректная старая публикация');
  const mod = (f) => { const c = JSON.parse(JSON.stringify(ok)); f(c); return K.isPublication(c); };
  assert.ok(!mod((c) => { c.refutedParts[0].status = 'CANDIDATE'; }), 'CANDIDATE в refutedParts');
  assert.ok(!mod((c) => { delete c.refutedParts[0].status; }), 'refutedParts без status');
  assert.ok(!mod((c) => { c.unverifiedParts[0].status = 'REFUTED'; }), 'REFUTED в unverifiedParts');
  assert.ok(!mod((c) => { c.refutedParts[0].id = ''; }), 'пустой id');
  assert.ok(!mod((c) => { c.refutedParts[0].rev = 1.5; }), 'rev');
  assert.ok(!mod((c) => { c.refutedParts[0].kind = 'obligation'; }), 'kind');
  assert.ok(!mod((c) => { c.refutedParts[0].textTruncated = false; }), 'textTruncated только true');
});
