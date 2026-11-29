'use strict';
const test = require('node:test');
const assert = require('node:assert');
const api = require('../disput/thecycle/circle-policy.js');
test('ANALYST_PROMPT: значение из проверки с CONTRADICTED вносится кандидатом', () => {
  assert.match(api.ANALYST_PROMPT, /После проверки с CONTRADICTED в том же решении внеси значение, полученное проверкой, утверждением-кандидатом \(CANDIDATE\) со ссылкой на запись проверки/);
});
