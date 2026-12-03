'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../disput/thecycle/knowledge.js');

const basis = (id, cycle, kind = 'MODEL_ANSWER', extra = {}) => ({ id, kind, ref: { cycleId: cycle, runId: 'r' + cycle, eventId: 'e' }, provenance: { model: 'M', role: 'work' }, ...extra });
const pk = (cycleId, knowledge) => ({ cycleId, knowledge });
// Пакет цикла роли verify с записью вердикта: только на такие циклы может ссылаться сильное основание (F1).
const pkv = (cycleId, knowledge, verdict = 'VERIFIED', claimRef = 'k1@1', independence = 'FRESH_TAB_OTHER_MODEL') => ({ fresh: true, cycleId, pipelineRef: 'p:verify:c' + (cycleId - 1), decision: { detail: { verificationRecord: { verdict, claimRef, independence, claim: knowledge?.claims?.[0]?.statement || 'A верно', coverageSet: { taskVersion: 1, claims: [{ id: 'k1', rev: Number((/@(\d+)$/.exec(claimRef) || [])[1]) || 1, covers: ['o1'] }], obligations: [] }, checks: [{ id: 'p1', result: verdict === 'CONTRADICTED' ? 'FAIL' : 'PASS', evidence: 'контрпример', ...(verdict === 'CONTRADICTED' ? { counterexample: { input: '1', expected: 'A', actual: 'B' } } : {}) }] } } }, knowledge });
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

const c1 = pkv(1, {
  knowledgeFormat: 1,
  bases: [basis('b1', 1, 'EXPERT_CONFIRMATION')],
  obligations: [{ id: 'o1', rev: 1, requirementRef: 'R1', status: 'OPEN' }],
  claims: [{ id: 'k1', rev: 1, statement: 'A верно', status: 'SUPPORTED', basisRefs: ['b1'], covers: ['o1'] }]
});

test('старое исследование без knowledge читается как пустое состояние', () => {
  const s = K.fold([{ cycleId: 1 }, { cycleId: 2, knowledge: null }]);
  assert.deepEqual(s.claims, {});
  assert.equal(K.openObligations(s).length, 0);
});

test('верный результат сохраняется при null/молчании/ответе модели без основания', () => {
  const s = K.fold([c1, pk(2, {}), pk(3, { claims: [{ id: 'k1', rev: 2, statement: 'A верно', status: 'REFUTED', basisRefs: [] }] }).knowledge === undefined ? pk(3, {}) : pk(3, {})]);
  assert.equal(s.claims.k1.status, 'SUPPORTED');
  assert.equal(code(() => K.fold([c1, pk(2, { claims: [{ id: 'k1', rev: 2, statement: 'A верно', status: 'REFUTED', basisRefs: [] }] })])), 'KNOWLEDGE_NO_BASIS');
});

test('ложное опровержение ответом модели даёт максимум спор; прежнее основание остаётся', () => {
  const refute = pk(2, { bases: [basis('b2', 2)], claims: [{ id: 'k1', rev: 2, statement: 'A верно', status: 'REFUTED', basisRefs: ['b2'] }] });
  assert.equal(code(() => K.fold([c1, refute])), 'KNOWLEDGE_WEAK_BASIS');
  const dispute = pk(2, { bases: [basis('b2', 2)], claims: [{ id: 'k1', rev: 2, statement: 'A верно', status: 'DISPUTED', basisRefs: ['b2'] }] });
  const s = K.fold([c1, dispute]);
  assert.equal(s.claims.k1.status, 'DISPUTED');
  assert.deepEqual(s.claims.k1.basisRefs, ['b1', 'b2']);
});

test('реальное опровержение (воспроизводимая проверка) принимается', () => {
  const real = pkv(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k1', rev: 2, statement: 'A верно', status: 'REFUTED', basisRefs: ['b2'] }] }, 'CONTRADICTED');
  assert.equal(K.fold([c1, real]).claims.k1.status, 'REFUTED');
});

test('повторное основание из прошлого цикла не обосновывает смену статуса', () => {
  const again = pk(2, { claims: [{ id: 'k1', rev: 2, statement: 'A верно', status: 'DISPUTED', basisRefs: ['b1'] }] });
  assert.equal(code(() => K.fold([c1, again])), 'KNOWLEDGE_NO_BASIS');
});

test('открытое обязательство не исчезает; закрытие требует основание; исходное нельзя снять', () => {
  assert.equal(K.openObligations(K.fold([c1, pk(2, {}), pk(3, {})])).length, 1);
  assert.equal(code(() => K.fold([c1, pk(2, { obligations: [{ id: 'o1', rev: 2, status: 'CLOSED', closeBasisRefs: [] }] })])), 'KNOWLEDGE_NO_BASIS');
  assert.equal(code(() => K.fold([c1, pk(2, { obligations: [{ id: 'o1', rev: 2, status: 'WITHDRAWN', reason: 'лишнее' }] })])), 'KNOWLEDGE_OWNER_ONLY');
  const closed = pkv(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', { ref: { cycleId: 2, claimId: 'k1' } })], obligations: [{ id: 'o1', rev: 2, status: 'CLOSED', closeBasisRefs: ['b2'] }] });
  assert.equal(K.openObligations(K.fold([c1, closed])).length, 0);
  // P7-R2 (P4): то же основание без записи проверки этого утверждения обязательство не закрывает.
  const noRecord = pk(2, closed.knowledge);
  assert.equal(code(() => K.fold([c1, { ...noRecord, fresh: true }])), 'KNOWLEDGE_NO_BASIS');
  // Записанный ранее пакет (не fresh) с закрытием по одному obligationId загружается: правила привязки действуют только для нового решения.
  const old = pk(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION', { ref: { cycleId: 2, obligationId: 'o1' } })], obligations: [{ id: 'o1', rev: 2, status: 'CLOSED', closeBasisRefs: ['b2'] }] });
  assert.equal(K.openObligations(K.fold([c1, old])).length, 0);
});

test('производное обязательство требует происхождение; модель может снять только своё производное', () => {
  const bad = pk(2, { obligations: [{ id: 'o2', rev: 1, status: 'OPEN' }] });
  assert.equal(code(() => K.fold([c1, bad])), 'KNOWLEDGE_BAD_REF');
  const derived = pk(2, { obligations: [{ id: 'o2', rev: 1, status: 'OPEN', derivedFrom: 'o1', derivationReason: 'нужна проверка границ' }] });
  const w = pk(3, { obligations: [{ id: 'o2', rev: 2, status: 'WITHDRAWN', reason: 'дубль o1' }] });
  assert.equal(K.fold([c1, derived, w]).obligations.o2.status, 'WITHDRAWN');
});

test('частичное основание сохраняется как частичное и не поддерживает SUPPORTED', () => {
  const partial = pk(2, { bases: [basis('p1', 2, 'EXPERT_CONFIRMATION', { partial: true })] });
  const s = K.fold([c1, partial]);
  assert.equal(K.partialBases(s).length, 1);
  const weak = pk(2, { bases: [basis('p1', 2, 'EXPERT_CONFIRMATION', { partial: true })], claims: [{ id: 'k2', rev: 1, statement: 'B', status: 'SUPPORTED', basisRefs: ['p1'] }] });
  // Новое утверждение с частичным основанием не получает SUPPORTED: оно кандидат.
  assert.equal(K.fold([c1, weak]).claims.k2.status, 'CANDIDATE');
});

test('висящие ссылки, ревизии и будущие циклы отклоняются', () => {
  assert.equal(code(() => K.fold([pk(1, { claims: [{ id: 'k', rev: 1, statement: 'x', status: 'CANDIDATE', basisRefs: ['нет'] }] })])), 'KNOWLEDGE_BAD_REF');
  assert.equal(code(() => K.fold([pk(1, { bases: [basis('b', 5)] })])), 'KNOWLEDGE_BAD_REF');
  assert.equal(code(() => K.fold([c1, pk(2, { claims: [{ id: 'k1', rev: 5, statement: 'x', status: 'SUPPORTED', basisRefs: ['b1'] }] })])), 'KNOWLEDGE_REV_INVALID');
});

test('новая ревизия утверждения помечает зависимые; смена версии задачи помечает, но не стирает', () => {
  const dep = pk(2, { claims: [{ id: 'k2', rev: 1, statement: 'B из A', status: 'CANDIDATE', basisRefs: [], dependsOn: ['k1:1'] }] });
  const rev = pkv(3, { bases: [basis('b3', 3, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k1', rev: 2, statement: 'A верно при X', status: 'SUPPORTED', basisRefs: ['b3'] }] });
  const s = K.fold([c1, dep, rev]);
  assert.deepEqual(s.needsReassessment, ['claim:k2']);
  const v = K.fold([c1, dep], [{ taskVersion: 2, atCycle: 2 }]);
  assert.equal(v.taskVersion, 2);
  assert.ok(v.needsReassessment.includes('obligation:o1') && v.needsReassessment.includes('claim:k1'));
  assert.equal(v.claims.k1.status, 'SUPPORTED');
});

test('формат новее известного не активируется; неизвестные ключи отклоняются', () => {
  assert.equal(code(() => K.fold([pk(1, { knowledgeFormat: 2 })])), 'KNOWLEDGE_FORMAT_UNSUPPORTED');
  assert.equal(code(() => K.fold([pk(1, { лишнее: [] })])), 'KNOWLEDGE_SHAPE_INVALID');
});

test('F1: заявленный kind не делает основание сильным; сильным его делает журнал', () => {
  const lie = pk(1, { bases: [basis('b1', 1, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k', rev: 1, statement: '2+2=5', status: 'SUPPORTED', basisRefs: ['b1'] }] });
  const k = K.fold([lie]).claims.k;
  assert.equal(k.status, 'CANDIDATE'); assert.equal(k.downgrade, 'KNOWLEDGE_WEAK_BASIS');
  // OWNER_EVIDENCE без записи владельца в состоянии — не основание
  const own = pk(2, { bases: [basis('b2', 2, 'OWNER_EVIDENCE', { ref: { cycleId: 1 } })], claims: [{ id: 'k1', rev: 2, statement: 'A верно', status: 'REFUTED', basisRefs: ['b2'] }] });
  assert.equal(code(() => K.fold([c1, own])), 'KNOWLEDGE_WEAK_BASIS');
  // запись владельца про другое утверждение не годится
  assert.equal(code(() => K.fold([c1, own], [], [{ basisId: 'b2', claimId: 'k9' }])), 'KNOWLEDGE_WEAK_BASIS');
  // S1: без текста и ревизии запись сильным основанием не бывает
  assert.equal(code(() => K.fold([c1, own], [], [{ basisId: 'b2', claimId: 'k1' }])), 'KNOWLEDGE_WEAK_BASIS');
  assert.equal(code(() => K.fold([c1, own], [], [{ basisId: 'b2', claimId: 'k1', claimRev: 1, claim: 'другой текст' }])), 'KNOWLEDGE_WEAK_BASIS');
  assert.equal(K.fold([c1, own], [], [{ basisId: 'b2', claimId: 'k1', claimRev: 1, claim: 'A верно', result: 'FAIL' }]).claims.k1.status, 'REFUTED'); // запись владельца
  // ссылка на цикл verify с неподходящим вердиктом не годится
  const insufficient = pkv(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k1', rev: 2, statement: 'A верно', status: 'REFUTED', basisRefs: ['b2'] }] }, 'INSUFFICIENT');
  assert.equal(code(() => K.fold([c1, insufficient])), 'KNOWLEDGE_WEAK_BASIS');
  // ссылка на цикл не-verify (работа/аналитик) не годится, даже если вердикт у чужого пакета есть
  const work = { cycleId: 2, pipelineRef: 'p:work', decision: { detail: { verificationRecord: { verdict: 'VERIFIED' } } }, knowledge: { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k1', rev: 2, statement: 'A верно', status: 'REFUTED', basisRefs: ['b2'] }] } };
  assert.equal(code(() => K.fold([c1, work])), 'KNOWLEDGE_WEAK_BASIS');
});

test('F2: изменённый текст без свежего подтверждённого сильного основания сбрасывает статус в CANDIDATE', () => {
  const swap = pk(2, { claims: [{ id: 'k1', rev: 2, statement: 'совсем другое', status: 'SUPPORTED', basisRefs: [] }] });
  const s = K.fold([c1, swap]).claims.k1;
  assert.equal(s.status, 'CANDIDATE'); assert.equal(s.statement, 'совсем другое');
  // пробельные отличия текстом не считаются
  assert.equal(K.fold([c1, pk(2, { claims: [{ id: 'k1', rev: 2, statement: 'A  верно ', status: 'SUPPORTED', basisRefs: [] }] })]).claims.k1.status, 'SUPPORTED');
  // со свежим подтверждённым основанием статус сохраняется
  const fresh = pkv(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k1', rev: 2, statement: 'новое', status: 'SUPPORTED', basisRefs: ['b2'] }] });
  assert.equal(K.fold([c1, fresh]).claims.k1.status, 'SUPPORTED');
});

test('F9: длинный текст режется с меткой и считается в манифесте; противоречия и обязательства идут раньше утверждений', () => {
  const K = require('../disput/thecycle/knowledge.js');
  const s = K.emptyState();
  s.claims.k1 = { id: 'k1', rev: 1, status: 'CANDIDATE', statement: 'Я'.repeat(500), basisRefs: [] };
  s.contradictions.d1 = { id: 'd1', status: 'OPEN', statement: 'противоречие' };
  s.obligations.o1 = { id: 'o1', rev: 1, status: 'OPEN', statement: 'обязательство' };
  const full = K.projection(s, 5000);
  assert.match(full.text, /…\[обрезано\]/);
  assert.equal(full.manifest.truncated, 1);
  assert.ok(full.text.indexOf('обязательство') < full.text.indexOf('противоречие') && full.text.indexOf('противоречие') < full.text.indexOf('k1 r1'));
  // места мало: утверждение не влезает, противоречие и обязательство остаются
  const tight = K.projection(s, 330);
  assert.match(tight.text, /обязательство/); assert.match(tight.text, /противоречие/);
  assert.doesNotMatch(tight.text, /k1 r1/); assert.equal(tight.manifest.omitted, 1);
});

test('F1+: основание привязано к утверждению, направлению и независимости', () => {
  const bs = (st) => ({ bases: [basis('b2', 2, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k1', rev: 2, statement: 'A верно', status: st, basisRefs: ['b2'] }] });
  // проверка другого утверждения не обосновывает это
  assert.equal(code(() => K.fold([c1, pkv(2, bs('REFUTED'), 'CONTRADICTED', 'k2@1')])), 'KNOWLEDGE_WEAK_BASIS');
  // подтверждающий вердикт не годится для REFUTED, опровергающий — для SUPPORTED
  assert.equal(code(() => K.fold([c1, pkv(2, bs('REFUTED'), 'VERIFIED')])), 'KNOWLEDGE_WEAK_BASIS');
  const c0 = pk(1, { claims: [{ id: 'k1', rev: 1, statement: 'A верно', status: 'CANDIDATE', basisRefs: [] }] });
  assert.equal(code(() => K.fold([c0, pkv(2, bs('SUPPORTED'), 'CONTRADICTED')])), 'KNOWLEDGE_WEAK_BASIS');
  assert.equal(K.fold([c0, pkv(2, bs('SUPPORTED'), 'VERIFIED')]).claims.k1.status, 'SUPPORTED');
  // независимость не доказана
  assert.equal(code(() => K.fold([c0, pkv(2, bs('SUPPORTED'), 'VERIFIED', 'k1@1', 'UNPROVEN')])), 'KNOWLEDGE_WEAK_BASIS');
  // запись без claimRef не привязана ни к чему
  assert.equal(code(() => K.fold([c0, pkv(2, bs('SUPPORTED'), 'VERIFIED', null)])), 'KNOWLEDGE_WEAK_BASIS');
});

test('F1++: основание не засчитывается, если текст утверждения сменили после проверки', () => {
  const c0 = pk(1, { claims: [{ id: 'k1', rev: 1, statement: 'A верно', status: 'CANDIDATE', basisRefs: [] }] });
  const v = (statement) => pkv(2, { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k1', rev: 2, statement, status: 'SUPPORTED', basisRefs: ['b2'] }] });
  const withClaim = (p, claim) => { p.decision.detail.verificationRecord.claim = claim; return p; };
  // проверен «A верно», а статус ставится под «СОВСЕМ ДРУГОЕ верно»
  const s1 = K.fold([c0, withClaim(v('СОВСЕМ ДРУГОЕ верно'), 'A верно')]).claims.k1;
  assert.equal(s1.status, 'CANDIDATE');
  // тот же текст (с иными пробелами) принимается
  assert.equal(K.fold([c0, withClaim(v('A  верно'), 'A верно')]).claims.k1.status, 'SUPPORTED');
});

// S3 (№1, №9): засчитывается запись проверки с наблюдаемой независимостью (новая вкладка или нет); число оснований статус не меняет.
test('S3: DIFFERENT_MODEL засчитывается, UNPROVEN нет; два основания одной модели не поднимают статус выше одного', () => {
  const c0 = pk(1, { claims: [{ id: 'k1', rev: 1, statement: 'A верно', status: 'CANDIDATE', basisRefs: [] }] });
  const one = (st) => ({ bases: [basis('b2', 2, 'EXPERT_CONFIRMATION')], claims: [{ id: 'k1', rev: 2, statement: 'A верно', status: st, basisRefs: ['b2'] }] });
  assert.equal(K.fold([c0, pkv(2, one('SUPPORTED'), 'VERIFIED', 'k1@1', 'DIFFERENT_MODEL')]).claims.k1.status, 'SUPPORTED');
  assert.equal(code(() => K.fold([c0, pkv(2, one('SUPPORTED'), 'VERIFIED', 'k1@1', 'UNPROVEN')])), 'KNOWLEDGE_WEAK_BASIS');
  // два слабых основания одной модели (ответы модели) без действующей записи проверки статус SUPPORTED не дают, как и одно
  const twoWeak = { bases: [basis('b2', 2), basis('b3', 2)], claims: [{ id: 'k1', rev: 2, statement: 'A верно', status: 'SUPPORTED', basisRefs: ['b2', 'b3'] }] };
  assert.equal(code(() => K.fold([c0, pk(2, twoWeak)])), 'KNOWLEDGE_WEAK_BASIS');
  assert.equal(code(() => K.fold([c0, pk(2, { ...twoWeak, bases: [twoWeak.bases[0]], claims: [{ ...twoWeak.claims[0], basisRefs: ['b2'] }] })])), 'KNOWLEDGE_WEAK_BASIS');
  // одна действующая запись проверки достаточна; добавление второго основания той же модели ничего не меняет
  const withExtra = { bases: [basis('b2', 2, 'EXPERT_CONFIRMATION'), basis('b3', 2)], claims: [{ id: 'k1', rev: 2, statement: 'A верно', status: 'SUPPORTED', basisRefs: ['b2', 'b3'] }] };
  assert.equal(K.fold([c0, pkv(2, withExtra, 'VERIFIED')]).claims.k1.status, 'SUPPORTED');
});
