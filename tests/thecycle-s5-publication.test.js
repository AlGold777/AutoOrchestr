'use strict';
// S5: публикуемый результат (№12, №2). Итог собирает код, нового запроса модели нет.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { closePartial, fixture, json } = require('./thecycle-g3-fixture.js');
const { createFakeIndexedDB } = require('./thecycle-fake-idb.js');
const { createStateStore } = require('../disput/thecycle/state-store.js');
const { restore, validate } = require('../disput/thecycle/restore-service.js');
const K = require('../disput/thecycle/knowledge.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const REF = 'cycle=1 step=1 model=GPT';
const proc = [{ id: 'p1', check: 'пересчитать' }, { id: 'p2', check: 'найти контрпример' }];
const cover = { id: 'COVERS_TASK', result: 'PASS', evidence: 'covers' };
const verdict = () => json({ verdict: 'VERIFIED', checks: [{ id: 'p1', result: 'PASS', evidence: 'e' }, { id: 'p2', result: 'PASS', evidence: 'e' }], limitations: [], coverage: { result: 'PASS', evidence: 'covers' } });
const work2 = { schemaVersion: 1, origin: 'user', run: { policy: 'manual' }, steps: [{ ref: 'r1', kind: 'round', models: [{ name: 'GPT' }, { name: 'DeepSeek' }] }] };
const THREE = ['GPT', 'DeepSeek', 'Qwen'];
const claim = (rev, status = 'CANDIDATE', basis = []) => ({ id: 'k1', rev, statement: 'x=1', status, basisRefs: basis });
const sup = (rev, cycle) => ({ bases: [{ id: 'b' + cycle, kind: 'EXPERT_CONFIRMATION', ref: { cycleId: cycle, step: 1, model: 'Qwen' }, provenance: { model: 'Qwen', role: 'verify' } }], claims: [claim(rev, 'SUPPORTED', ['b' + cycle])] });
const verifyDS = (knowledge = { claims: [claim(1)] }) => json({ action: 'VERIFY', reason: 'r', refs: ['cycle=1 step=1 model=DeepSeek'], claim: 'x=1', procedure: proc, knowledge });
const complete = (knowledge) => json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1', knowledge });
const waitOwner = (extra = {}) => json({ action: 'WAIT_OWNER', reason: 'нужен метод', refs: [REF], question: 'запусти метод', ...extra });
const GOOD = { procedureRef: 'pytest tests/test_x.py', result: 'PASS' };
const HASH = K.textHash('x=1');
const OBL = { id: 'o1', rev: 1, requirementRef: 'R1', statement: 'доказать границу X', status: 'OPEN' };

const mk = (analystAnswers, extra = {}) => fixture({ models: THREE, workSchema: work2, verifierAnswers: [verdict()], analystAnswers, ...extra });

test('хеш: детерминирован, 8 hex, нормализует пробелы', () => {
  assert.match(K.textHash('x=1'), /^[0-9a-f]{8}$/);
  assert.equal(K.textHash('a  b\n'), K.textHash(' a b'));
  assert.notEqual(K.textHash('a'), K.textHash('b'));
});

test('VERIFIED_SOLUTION, экспертный уровень: текст, composedFrom, без метода', async () => {
  const x = await mk([verifyDS(), complete(sup(2, 3))]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  assert.equal(r.state.finalStatus, 'VERIFIED_SOLUTION');
  assert.deepEqual(r.state.finalPublication, { text: 'x=1', composedFrom: [{ claimId: 'k1', rev: 2, hash: HASH }], unverifiedParts: [], level: 'EXPERT_SUPPORTED' });
});

test('VERIFIED_SOLUTION, формальный уровень: метод — procedureRef записи владельца', async () => {
  const x = await mk([verifyDS(), waitOwner({ claimRef: 'k1@1' }), complete(sup(2, 3))]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30, standard: 'formal' });
  const res = await x.runner.resume(r.researchId, { ownerInput: GOOD });
  assert.equal(res.state.finalStatus, 'VERIFIED_SOLUTION');
  assert.deepEqual(res.state.finalPublication, { text: 'x=1', composedFrom: [{ claimId: 'k1', rev: 2, hash: HASH }], unverifiedParts: [], level: 'FORMALLY_VERIFIED', method: GOOD.procedureRef });
});

test('частичное закрытие: SUPPORTED попадает в «Проверено»', async () => {
  const x = await mk([verifyDS(), complete(sup(2, 3))]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30, standard: 'formal' });
  const closed = await closePartial(x.runner, r);
  assert.deepEqual(closed.state.finalPublication, { text: 'x=1', composedFrom: [{ claimId: 'k1', rev: 2, hash: HASH }], unverifiedParts: [] });
});

test('сборка: открытое обязательство — в «Не проверено»', () => {
  const pk = (o) => [{ cycleId: 1, knowledge: { knowledgeFormat: 1, claims: [claim(1)], obligations: [o] } }];
  const open = K.composePartial(K.fold(pk(OBL), [], []), []);
  assert.deepEqual(open.unverifiedParts, [{ kind: 'claim', id: 'k1', rev: 1, status: 'CANDIDATE', text: 'x=1' }, { kind: 'obligation', id: 'o1', rev: 1, text: 'доказать границу X' }]);
});

test('частичное закрытие: без SUPPORTED текст пуст, утверждение в «Не проверено»', async () => {
  const x = await mk([json({ action: 'COMPLETE', reason: 'ok', refs: [REF], knowledge: { claims: [claim(1)] } })]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30 });
  const closed = await closePartial(x.runner, r);
  assert.deepEqual(closed.state.finalPublication, { text: '', composedFrom: [], unverifiedParts: [{ kind: 'claim', id: 'k1', rev: 1, status: 'CANDIDATE', text: 'x=1' }] });
});

// Сборка по свёрнутым знаниям: needsReassessment и последний вывод владельца.
const ownerBasis = (id) => ({ id, kind: 'OWNER_EVIDENCE', ref: { cycleId: 1 }, provenance: { role: 'owner' } });
const ev = (basisId, result) => ({ basisId, claimId: 'k1', claimRev: 2, claim: 'x=1', result });
const packets = (extra = {}) => [
  { cycleId: 1, knowledge: { knowledgeFormat: 1, claims: [claim(1)] } },
  { cycleId: 2, knowledge: { knowledgeFormat: 1, bases: [ownerBasis('owner-1')], claims: [claim(2, 'SUPPORTED', ['owner-1'])], ...extra } }];

test('сборка: SUPPORTED с needsReassessment и с последним FAIL владельца не попадает в «Проверено»', () => {
  const owner = [ev('owner-1', 'PASS')];
  const ok = K.composePartial(K.fold(packets(), [], owner), owner);
  assert.deepEqual(ok.composedFrom, [{ claimId: 'k1', rev: 2, hash: HASH }]);
  const reassess = K.composePartial(K.fold(packets(), [{ taskVersion: 2, atCycle: 3 }], owner), owner);
  assert.deepEqual(reassess.composedFrom, []);
  assert.equal(reassess.text, '');
  assert.deepEqual(reassess.unverifiedParts, [{ kind: 'claim', id: 'k1', rev: 2, status: 'SUPPORTED', text: 'x=1' }]);
  const failed = [ev('owner-1', 'PASS'), ev('owner-2', 'FAIL')];
  const f = K.composePartial(K.fold(packets(), [], failed), failed);
  assert.deepEqual(f.composedFrom, []);
  assert.equal(f.unverifiedParts[0].status, 'SUPPORTED');
  const back = [ev('owner-2', 'FAIL'), ev('owner-1', 'PASS')];
  assert.equal(K.composePartial(K.fold(packets(), [], back), back).composedFrom.length, 1);
});

test('восстановление: итог сохраняется, копия без него принимается, неверная форма отклоняется', () => {
  const pub = { text: 'x=1', composedFrom: [{ claimId: 'k1', rev: 1, hash: HASH }], unverifiedParts: [{ kind: 'obligation', id: 'o1', rev: 1, text: 't' }], level: 'FORMALLY_VERIFIED', method: 'm' };
  const snap = (patch) => ({ format: 'thecycle-idb-snapshot', version: 1, databaseVersion: 1,
    stores: { research: [{ researchId: 'r', stateVersion: 0, phase: 'COMPLETED', finalStatus: 'VERIFIED_SOLUTION', activeRunId: null, ...patch }], control: [], runs: [], events: [], packets: [{ researchId: 'r', cycleId: 1, knowledge: { knowledgeFormat: 1, claims: [{ id: 'k1', rev: 1, statement: 'x=1', status: 'CANDIDATE', basisRefs: [] }] } }] } });
  assert.deepEqual(validate(snap({ finalPublication: pub })).stores.research[0].finalPublication, pub);
  assert.equal(validate(snap({})).stores.research.length, 1);
  for (const patch of [{ phase: 'PAUSED' }, { finalStatus: 'CANCELLED' }, { finalStatus: undefined }]) {
    assert.throws(() => validate(snap({ finalPublication: pub, ...patch })), /RESTORE_REFERENCE_INVALID/);
  }
  assert.throws(() => validate(snap({ ownerEvidence: [{ basisId: 'o', taskVersion: 0 }] })), /RESTORE_REFERENCE_INVALID/);
  assert.equal(validate(snap({ ownerEvidence: [{ basisId: 'o', taskVersion: 2 }, { basisId: 'p' }] })).stores.research.length, 1);
  for (const bad of [null, 'x', { ...pub, text: 5 }, { ...pub, composedFrom: [{ claimId: 'k1', rev: 1, hash: 'zz' }] }, { ...pub, unverifiedParts: [{ kind: 'x', id: 'a', rev: 1, text: '' }] }, { ...pub, level: 'MAGIC' }, { ...pub, method: 5 }]) {
    assert.throws(() => validate(snap({ finalPublication: bad })), /RESTORE_REFERENCE_INVALID/);
  }
});

test('восстановление из реальной копии сохраняет итог', async () => {
  const x = await mk([verifyDS(), complete(sup(2, 3))]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  const envelope = await x.store.exportVerifiedBackup();
  const idb = createFakeIndexedDB();
  const holder = await createStateStore({ indexedDB: idb });
  const out = await restore({ backupService: { async getVerifiedEnvelope() { return envelope; } }, stateStore: holder, indexedDB: idb,
    key: 'b1', targetName: 'auto-orchestr-thecycle-restore-abcdef12', transportQuiescent: true });
  assert.equal(out.status, 'RESTORED_PAUSED');
  const back = await (await createStateStore({ indexedDB: idb, name: 'auto-orchestr-thecycle-restore-abcdef12' })).load(r.researchId);
  assert.deepEqual(back.finalPublication, r.state.finalPublication);
});

test('итог пишется один раз и только вместе с финальным статусом', async () => {
  const x = await mk([verifyDS(), complete(sup(2, 3))]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  const state = await x.store.load(r.researchId);
  const before = JSON.stringify(state.finalPublication);
  assert.ok(before);
  const token = state.activeFence || null;
  await assert.rejects(() => x.store.decide(token, { expectedVersion: state.stateVersion, action: 'COMPLETE', reason: 'r', finalPublication: { text: '', composedFrom: [], unverifiedParts: [] } }));
  assert.equal(JSON.stringify((await x.store.load(r.researchId)).finalPublication), before);
});

test('число вызовов модели не растёт: COMPLETE и закрытие не отправляют запросов', async () => {
  const x = await mk([verifyDS(), complete(sup(2, 3))]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 12 });
  const y = await mk([verifyDS(), complete(sup(2, 3))]);
  const p = await y.runner.start({ task: 'Solve it', maxCalls: 30, standard: 'formal' });
  const sent = y.sent.length, used = (await y.store.load(p.researchId)).budget.usedCalls;
  await closePartial(y.runner, p);
  assert.equal(y.sent.length, sent);
  assert.equal((await y.store.load(p.researchId)).budget.usedCalls, used);
  assert.ok(r.state.finalPublication);
});

test('страницы: итог показывается через textContent, подпись метода просит повторяемое описание', () => {
  const js = read('results.js');
  assert.match(js, /finalPublication/);
  assert.match(js, /Проверено: /);
  assert.match(js, /Не проверено/);
  // P7-R5: раздел «Опровергнуто» и подпись «противоречие» работают на реальной функции results.js (она вынута из файла и выполнена).
  const m = /const circlePublicationText = (\(state\) => \{[\s\S]*?\n        \});/.exec(js);
  assert.ok(m, 'circlePublicationText найдена');
  const text = new Function('return ' + m[1])()({ finalStatus: 'PARTIAL', finalPublication: { text: 'ok', composedFrom: [],
    unverifiedParts: [{ kind: 'claim', id: 'k4', text: 'cand' }, { kind: 'contradiction', id: 'x1', text: 'огр' }], refutedParts: [{ kind: 'claim', id: 'k3', text: 'refuted', textTruncated: true }] } });
  assert.match(text, /Не проверено:\n- утверждение k4: cand\n- противоречие x1: огр/);
  assert.match(text, /Опровергнуто:\n- утверждение k3: refuted \[текст сокращён\]/);
  for (const f of ['pipeline_panel.html', 'result_new.html']) {
    const html = read(f);
    assert.match(html, /<label for="circle-owner-method">Метод проверки \(команда, файл или ссылка на результат, чтобы повторить\)<\/label>/, f);
  }
});

test('формальный уровень: владельца спросили после перевода в SUPPORTED (ревизия 2) — VERIFIED_SOLUTION', async () => {
  const x = await mk([verifyDS(), waitOwner({ claimRef: 'k1@2', knowledge: sup(2, 3) }), json({ action: 'COMPLETE', reason: 'ok', refs: [REF], verifies: 'k1' })]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30, standard: 'formal' });
  assert.equal(r.state.lastDecision.reason, 'WAIT_OWNER');
  const res = await x.runner.resume(r.researchId, { ownerInput: GOOD });
  assert.equal(res.state.finalStatus, 'VERIFIED_SOLUTION');
  assert.equal(res.state.finalPublication.level, 'FORMALLY_VERIFIED');
  assert.equal(res.state.finalPublication.method, GOOD.procedureRef);
  assert.equal((await x.store.load(r.researchId)).ownerEvidence[0].taskVersion, 1);
});

test('FAIL владельца на ревизии 1 действует для того же текста на ревизии 2', async () => {
  const x = await mk([verifyDS(), waitOwner({ claimRef: 'k1@1' }), complete(sup(2, 3))]);
  const r = await x.runner.start({ task: 'Solve it', maxCalls: 30 });
  const res = await x.runner.resume(r.researchId, { ownerInput: { result: 'FAIL' } });
  assert.equal(res.state.lastDecision.reason, 'PARTIAL_COMPLETE');
  assert.match((res.state.lastDecision.detail.errors || []).join(' '), /опровергает/);
  const owner = [ev('owner-1', 'PASS'), { ...ev('owner-2', 'FAIL'), claimRev: 1 }];
  assert.deepEqual(K.composePartial(K.fold(packets(), [], owner), owner).composedFrom, []);
});

test('запись владельца другой версии задачи не засчитывается; версия пишется в запись', () => {
  const e = (taskVersion, result) => ({ claimId: 'k1', claim: 'x=1', result, ...(taskVersion ? { taskVersion } : {}) });
  assert.equal(K.lastOwnerResult([e(1, 'PASS')], 'k1', 'x=1', 1).result, 'PASS');
  assert.equal(K.lastOwnerResult([e(0, 'PASS')], 'k1', 'x=1', 1).result, 'PASS');
  assert.equal(K.lastOwnerResult([e(1, 'PASS')], 'k1', 'x=1', 2), null);
  assert.equal(K.lastOwnerResult([e(1, 'FAIL'), e(2, 'PASS')], 'k1', ' x=1 ', 2).result, 'PASS');
  assert.equal(K.currentTaskVersion({}), 1);
  assert.equal(K.currentTaskVersion({ taskVersions: [{ taskVersion: 2 }, { taskVersion: 3 }] }), 3);
});
