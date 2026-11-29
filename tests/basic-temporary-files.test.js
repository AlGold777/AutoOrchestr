const Files = require('../disput/basic-input-files');
const ChoiceDialog = require('../results/choice-dialog');

// A file added for one working session («No» in «Save artefact in "Name" ?»).
const area = () => {
  const data = {};
  return {
    data,
    get: async (key) => (key in data ? { [key]: JSON.parse(JSON.stringify(data[key])) } : {}),
    set: async (values) => { Object.assign(data, JSON.parse(JSON.stringify(values))); }
  };
};

describe('Basic: files added for one session', () => {
  test('a file expires only after the session storage is cleared', async () => {
    const local = area();
    const session = area();
    const list = Files.createTemporaryList({ local, session });
    await list.add(['a']);
    await list.add(['a', 'b']);
    expect(await list.all()).toEqual(['a', 'b']);
    expect(await list.expired()).toEqual([]);

    // A reload of the extension: the session storage is empty, the local one stays.
    const reloaded = Files.createTemporaryList({ local, session: area() });
    expect(await reloaded.expired()).toEqual(['a', 'b']);
    await reloaded.add(['c']);
    expect(await reloaded.expired()).toEqual(['a', 'b']);
    await reloaded.drop(['a', 'b']);
    expect(await reloaded.all()).toEqual(['c']);
  });

  test('without the storage of the extension nothing is marked', () => {
    expect(() => Files.createTemporaryList({ local: area(), session: null })).toThrow('Хранилище расширения недоступно');
  });

  test('the files are taken out of every list of the saved pipelines, the other files stay', () => {
    const pipelines = { Mine: { schema: { steps: [
      { ref: 'r1', files: [{ id: 'keep', name: 'k.txt' }, { id: 'tmp', name: 't.txt' }], models: [{ name: 'A', files: [{ id: 'tmp', name: 't.txt' }] }] },
      { ref: 'o1', kind: 'owner', files: [{ id: 'other', name: 'o.txt' }] }
    ] } } };
    expect(Files.removeFiles(pipelines, ['tmp'])).toBe(2);
    const [round, owner] = pipelines.Mine.schema.steps;
    expect(round.files).toEqual([{ id: 'keep', name: 'k.txt' }]);
    expect('files' in round.models[0]).toBe(false);
    expect(owner.files).toEqual([{ id: 'other', name: 'o.txt' }]);
    expect(Files.removeFiles(pipelines, ['tmp'])).toBe(0);
  });

  test('the question has two buttons, «No» first; Escape answers nothing', async () => {
    const asked = ChoiceDialog.ask({ title: 'Save artefact in "Mine" ?', choices: [{ value: 'no', label: 'No' }, { value: 'add', label: 'Add' }], cancelText: false });
    const buttons = [...document.querySelectorAll('.choice-dialog button')];
    expect(buttons.map((button) => button.textContent)).toEqual(['No', 'Add']);
    buttons[1].click();
    expect(await asked).toBe('add');

    const escaped = ChoiceDialog.ask({ title: 'x', choices: [{ value: 'no', label: 'No' }], cancelText: false });
    document.querySelector('.choice-dialog').dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(await escaped).toBeNull();
  });
});
