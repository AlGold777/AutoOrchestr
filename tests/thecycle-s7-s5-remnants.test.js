'use strict';
// S7: остатки S5 — один источник версии задачи, строгая форма итога, предел текста, ключ выбора утверждения, хеш при восстановлении.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const K = require('../disput/thecycle/knowledge.js');
const { validate } = require('../disput/thecycle/restore-service.js');

const HASH = K.textHash('x=1');
const stateWith = (taskVersion) => ({ ...K.emptyState(), taskVersion, claims: { k1: { id: 'k1', rev: 1, statement: 'x=1', status: 'SUPPORTED' } } });
const failV2 = [{ claimId: 'k1', claim: 'x=1', taskVersion: 2, result: 'FAIL' }];

test('версия задачи: composePartial берёт ту, что передана, а не из свёрнутых знаний', () => {
  const s = stateWith(1);
  assert.equal(K.composePartial(s, failV2).composedFrom.length, 1);
  assert.equal(K.composePartial(s, failV2, 2).composedFrom.length, 0);
  assert.equal(K.claimStands(s, s.claims.k1, failV2, 2), false);
  assert.equal(K.claimStands(s, s.claims.k1, failV2), true);
});

test('контроллер передаёт версию задачи из состояния исследования', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'disput/thecycle/controller.js'), 'utf8');
  assert.match(src, /K\.composePartial\([^)]*\), state\.ownerEvidence, K\.currentTaskVersion\(state\)\)/);
});

const pub = { text: 'x=1', composedFrom: [{ claimId: 'k1', rev: 1, hash: HASH }], unverifiedParts: [{ kind: 'obligation', id: 'o1', rev: 1, text: 't' }] };

test('isPublication отклоняет лишние ключи на всех уровнях', () => {
  assert.equal(K.isPublication(pub), true);
  assert.equal(K.isPublication({ ...pub, extra: 1 }), false);
  assert.equal(K.isPublication({ ...pub, composedFrom: [{ ...pub.composedFrom[0], x: 1 }] }), false);
  assert.equal(K.isPublication({ ...pub, unverifiedParts: [{ ...pub.unverifiedParts[0], x: 1 }] }), false);
});

test('общий предел текста: непроверенные части и проверенный текст', () => {
  const big = 'a'.repeat(4000);
  const s = { ...K.emptyState(), claims: {} };
  for (let i = 0; i < 80; i++) s.claims['c' + String(i).padStart(2, '0')] = { id: 'c' + String(i).padStart(2, '0'), rev: 1, statement: big, status: 'CANDIDATE' };
  const p = K.composePartial(s, [], 1);
  assert.ok(p.unverifiedParts.reduce((n, u) => n + u.text.length, 0) <= 200000);
  assert.equal(K.isPublication(p), true);
  assert.equal(K.isPublication({ ...pub, unverifiedParts: [{ kind: 'obligation', id: 'o', rev: 1, text: 'a'.repeat(4001) }] }), false);
  assert.equal(K.isPublication({ ...pub, text: 'a'.repeat(200001) }), false);
});

test('выбор утверждения в интерфейсе включает researchId', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'results.js'), 'utf8');
  assert.match(js, /const claimNow = bound \? `\$\{result\.researchId \|\| ''\}\|\$\{result\.lastDecision\.detail\.claimRef\}` : ''/);
});

const snap = (packets, patch = {}) => ({ format: 'thecycle-idb-snapshot', version: 1, databaseVersion: 1,
  stores: { research: [{ researchId: 'r', stateVersion: 0, phase: 'COMPLETED', finalStatus: 'VERIFIED_SOLUTION', activeRunId: null, finalPublication: pub, ...patch }], control: [], runs: [], events: [], packets } });
const packet = (statement, rev = 1) => ({ researchId: 'r', cycleId: 1, knowledge: { knowledgeFormat: K.FORMAT, claims: [{ id: 'k1', rev, statement, status: 'CANDIDATE', basisRefs: [] }] } });

test('восстановление сверяет хеш и ревизию composedFrom с утверждением', () => {
  assert.equal(validate(snap([packet('x=1')])).stores.research.length, 1);
  assert.throws(() => validate(snap([packet('x=2')])), /RESTORE_REFERENCE_INVALID/);
  assert.throws(() => validate(snap([packet('x=1')], { finalPublication: { ...pub, composedFrom: [{ claimId: 'k1', rev: 2, hash: HASH }] } })), /RESTORE_REFERENCE_INVALID/);
  assert.throws(() => validate(snap([])), /RESTORE_REFERENCE_INVALID/);
});
