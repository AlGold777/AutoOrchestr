const Engine = require('../disput/custom-engine');
const Schema = require('../disput/basic-schema');

// A run from round R<n> (BasicSchema.fromRound): the assembled steps are cut, then the real engine runs them.
const replies = (answers) => {
  const calls = [];
  const used = {};
  const send = async (models, prompts) => {
    calls.push({ models: models.slice(), prompts: { ...prompts } });
    const byModel = {};
    models.forEach((model) => {
      const index = used[model] || 0;
      used[model] = index + 1;
      const reply = (answers[model] || [])[index];
      byModel[model] = { text: reply || '', status: reply ? 'SUCCESS' : 'TIMEOUT' };
    });
    return { byModel, closedByOwner: false };
  };
  return { send, calls };
};
const runFrom = async (schema, round, answers, extra = {}) => {
  expect(Schema.validate(schema)).toEqual([]);
  const steps = Schema.assemble(schema);
  const before = JSON.stringify(steps);
  const cut = Schema.fromRound(schema, steps, round);
  expect(JSON.stringify(steps)).toBe(before);
  const { send, calls } = replies(answers);
  const result = await Engine.run({ task: 'Мой запрос {вход}', steps: cut.steps, end: cut.end, send, maxAttempts: 1, ...extra });
  return { cut, calls, result };
};

const own = (name) => ({ format: 'json', requiredFields: ['/map'], artifacts: [{ id: 'draft', name, pointer: '/map' }] });
const revision = (name) => ({ format: 'json', requiredFields: ['/map'], artifacts: [{ id: 'draft', name, pointer: '/map',
  revisionOf: { artifact: { step: 'r1', participant: 'A', id: 'draft' }, version: 'latest', required: true } }] });
const line = { artifact: { step: 'r1', participant: 'A', id: 'draft' }, version: 'latest', required: true };

const schema = {
  schemaVersion: 2,
  origin: 'user',
  steps: [
    { ref: 'r1', kind: 'round', task: 'Старое задание 1', files: [{ id: 'f1', name: 'artifact.pdf' }],
      models: [{ name: 'A', id: 'A', output: own('Черновик') }] },
    { ref: 'r2', kind: 'round', task: 'Старое задание 2', input: [{ step: 'r1', required: true }, line],
      models: [{ name: 'B', id: 'B', output: revision('Правка') }, { name: 'C', id: 'C' }] },
    { ref: 'r3', kind: 'round', task: 'Проверь', input: [{ step: 'r2', required: true }, line], models: [{ name: 'D', id: 'D' }] }
  ],
  end: { from: [{ artifact: { step: 'r1', participant: 'A', id: 'draft' }, version: 'latest' }] }
};

describe('Basic: a run from a chosen round', () => {
  test('the earlier rounds are neither run nor read; the first round gets the typed request and the files before it', async () => {
    const { cut, calls, result } = await runFrom(schema, 2, { B: ['{"map":"правка B"}'], C: ['ответ C'], D: ['ответ D'] });
    expect(result.stopReason).toBe('steps_done');
    expect(calls.map((call) => call.models)).toEqual([['B', 'C'], ['D']]);
    // The typed text is the whole request: no task of the schema, no inputs; braces in it stay as typed.
    expect(calls[0].prompts.C).toBe('Мой запрос {вход}');
    expect(calls[0].prompts.B.startsWith('Мой запрос {вход}\n\n')).toBe(true);
    expect(calls[0].prompts.B).not.toContain('Старое задание');
    expect(cut.steps[0].files).toEqual([{ id: 'f1', name: 'artifact.pdf' }]);
    expect(cut.steps.map((step) => step.round)).toEqual([2, 3]);
  });

  test('a line that began in a dropped round begins at its revision; later sources and the End follow it', async () => {
    const { cut, calls, result } = await runFrom(schema, 2, { B: ['{"map":"правка B"}'], C: ['ответ C'], D: ['ответ D'] });
    const moved = { artifact: { step: 'r2', participant: 'B', id: 'draft' }, version: 'latest', required: true };
    expect(cut.steps[0].models[0].output.artifacts[0].revisionOf).toBeUndefined();
    expect(cut.steps[1].input).toEqual([{ step: 'r2', required: true }, moved]);
    expect(cut.end).toEqual([{ step: 'r2', participant: 'B', artifact: 'draft' }]);
    expect(calls[1].prompts.D).toContain('правка B');
    expect(result.artifacts.map((entry) => entry.lineage.step)).toEqual(['r2']);
  });

  test('a start after the last revision drops the line; an End left without sources is left to the engine', async () => {
    const { cut, result, calls } = await runFrom(schema, 3, { D: ['ответ D'] });
    expect(result.stopReason).toBe('steps_done');
    expect(calls).toHaveLength(1);
    expect(cut.steps[0].input).toBe('none');
    expect(cut.end).toBeNull();
    expect(cut.files).toEqual([]);
  });

  test('an owner step loses the document and the sources of a dropped round', () => {
    const owned = { schemaVersion: 2, steps: [
      { ref: 'r1', kind: 'round', models: [{ name: 'A' }] },
      { ref: 'r2', kind: 'round', input: 'none', models: [{ name: 'B' }] },
      { ref: 'o1', kind: 'owner', input: [{ step: 'r1' }, { step: 'r2' }], document: 'r1' }
    ] };
    const cut = Schema.fromRound(owned, Schema.assemble(owned), 2);
    expect(cut.steps[1].input).toEqual([{ step: 'r2' }]);
    expect(cut.steps[1].document).toBeNull();
  });

  test('a round with nothing to run has no cut', () => {
    expect(Schema.fromRound(schema, Schema.assemble(schema), 4)).toBeNull();
  });
});
