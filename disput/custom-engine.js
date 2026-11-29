// Custom engine: the shared pipeline workhorse. A run is one sequence of steps; the canvas shows
// them as round cards, the engine knows only steps. Meaning (answer, critique, improvement, check,
// synthesis) comes from the step's task and the models' roles; the engine executes and passes data.
// A synthesis is a round of one model with a role; the accepted answers of the last step are the result.
//
// Step: { kind: 'round' | 'owner', task, input, models, ref?, round? }
//   ref and round (the number of a round) come from the schema, so a switched-off round keeps its number
//   in labels, previews and the journal; without them the engine counts the steps it gets.
//   models: [{ id, name, extra, promptTemplate, maxWords, input? }] — card order is call order. A participant is its id
//   (the id is the name by default); two participants of one model are two entries with two ids.
//   promptTemplate replaces automatic assembly; maxWords reaches the caller on every attempt.
//   input: 'none' | 'previous' | 'all' | [sources]. The run's task is always sent. A participant's own input replaces
//          the shared one of the step.
//     previous — accepted answers of the last step that has any (a skipped step passes nothing on);
//     all      — every accepted answer of all earlier steps;
//     [sources] — a step ref (all its accepted answers), { step, participant, required? } (one answer);
//                a required source without an answer stops the run before the request (missing_input).
//   A round sends its request to all its models at once; they answer independently and the round waits for all of them.
//   A relay is rounds of one model in a row: the next round gets the answer of the previous one through its input.
// Transport: sendParticipants(requests, meta) → { byParticipant: { [participantId]: reply }, closedByOwner } when the
//   page gives it (requests: { participantId, modelName, prompt, chat, stepRef, visit, attempt }); otherwise the legacy
//   send(models, promptsByModel, meta) → { byModel: { [model]: reply }, closedByOwner }, which needs unique model names
//   in a step. A reply is { text, status, completion, answered, transportRequestId, sentPrompt, attribution }.
//   outcome is keyed by participant id. accept() judges the technical outcome; empty text (also a token-only
//   answer) is never accepted. A rejected answer gets a correction retry in the same chat, up to maxAttempts,
//   unless the owner closed the step. Only the participants that were not accepted are sent again.
// Output (basic-output.js): an answer is checked after the technical acceptance by the step's output (length, sections,
//   JSON fields, artifacts); a rejected participant is corrected with the reason and its detail. runStrictLength (run.strictLength)
//   gives the length check to every step whose output does not set output.strictLength itself.
// A step is complete when every participant has an accepted answer. Owner approval (owner: approve)
//   asks the owner after the step in every mode. Artifacts (basic-artifacts.js): an accepted answer is stored once
//   (putText) and its declared artifacts are registered; a source { artifact, version } gives only that content.
// Pointer: the run is at a position of the plan and only moves forward, step after step: there are no branches and no
//   transitions. A check is an ordinary round (its criteria are in the task); a decision is the owner's step (kind: owner).
// Transition: decide(problem) → 'continue' | 'retry' | 'skip' | 'stop'. Asked after every step in semi-automatic
//   mode, in Auto when a participant has no accepted answer, and after every step with approval. 'continue' is never
//   offered while a participant has no accepted answer. A prompt over maxPromptChars stops the run before sending.
// Owner (kind: owner, 8.1): the owner gives a text or a file through provideOwnerResult; no model is asked. A text goes through
// the step's output check and its declared artifacts; a binary file is kept as a reference and never given to a model as text.
// Stop keeps what was collected. [[ASK: …]] lines of accepted answers go to askOwner; the answers
// reach the prompts of the following steps.
(function initCustomEngine(root) {
  'use strict';

  const Output = root.BasicOutput || (typeof require === 'function' ? require('./basic-output') : null);
  const Artifacts = root.BasicArtifacts || (typeof require === 'function' ? require('./basic-artifacts') : null);
  const DEFAULT_ATTEMPTS = 2;
  // M-11: the rejections whose text may already be complete on the page: it is read again before the correction is sent.
  const PARTIAL_REREAD_REASONS = new Set(['capped_unproven', 'partial_unproven', 'unproven_status', 'incomplete_ending', 'truncation_marker']);
  const REASON_TEXT = Object.freeze({
    empty: 'пустой',
    not_sent: 'не отправлено',
    timeout: 'таймаут',
    token_only: 'без текста',
    too_short: 'слишком короткий и без признаков конца ответа (строка состояния?)',
    progress_only: 'строка прогресса с меткой доставки, а не ответ',
    capped_unproven: 'оборван по лимиту времени: нет метки доставки в конце ответа',
    truncation_marker: 'оборван',
    incomplete_ending: 'оборван на середине',
    partial_unproven: 'не завершён: нет подтверждения окончания',
    unproven_status: 'не подтверждено окончание:',
    prompt_echo: 'повторяет запрос вместо ответа',
    error_output: 'ошибка вместо ответа',
    closed_by_owner: 'раунд закрыт User',
    too_long: 'длиннее допустимого',
    missing_section: 'не содержит раздел',
    missing_sections: 'не содержит нужных разделов',
    invalid_json: 'не является корректным JSON',
    invalid_audit_verdict: 'вердикт аудита не в формате',
    rejected: 'не принят',
    invalid_output: 'не в формате ответа',
    invalid_form: 'опросник не по формату',
    missing_field: 'без обязательного поля',
    missing_artifact: 'без объявленного артефакта',
    usage_limit: 'лимит использования модели',
    captcha_required: 'модель просит пройти проверку (CAPTCHA) — пройдите её во вкладке'
  });
  const STOP_TEXT = Object.freeze({
    steps_done: 'все шаги пройдены',
    context_full: 'промпт не помещается в бюджет',
    stopped: 'остановлено User',
    cancelled: 'остановлено пользователем',
    no_decision: 'нет принятых ответов, решение User не получено',
    missing_input: 'обязательный вход не получен, запрос не отправлен',
    unsupported_input: 'двоичный файл не передаётся тексту модели; шаг не отправлен',
    stop_mark: 'остановлено по метке в ответе',
    no_answer: 'шаг остался без принятых ответов'
  });
  // run.stopMarks: the first line of an answer that starts with a mark. The markup at the start of a line (quote, bold, heading,
  // bullet) is not counted; the comparison is by case. Returns { mark, line } or null. The text is only compared, never judged.
  const MARK_MARKUP = /^[\s>*_#`~\-–—•]+/;
  function findStopMark(answer, marks) {
    if (!Array.isArray(marks) || !marks.length) return null;
    for (const raw of String(answer ?? '').split('\n')) {
      const line = raw.trim();
      const rest = line.replace(MARK_MARKUP, '');
      const mark = marks.find((item) => rest.startsWith(item));
      if (mark !== undefined) return { mark, line };
    }
    return null;
  }
  const text = (value) => String(value == null ? '' : value).trim();
  // The key of a step in the state of the run: its ref, or its position in the schema for a step without a ref.
  const refKey = (step) => step.ref ?? `#${step.index}`;
  const stepLabel = (step) => {
    if (step.kind === 'owner') return `User ${step.ref}`;
    return `Раунд ${step.round}`;
  };
  // The mode the prompt names: a list of sources is 'sources', the strings stay as they are.
  const modeOf = (spec) => (Array.isArray(spec) ? 'sources' : spec);
  // The output a participant answers with (3.2): its own declaration replaces the step's one as a whole, nothing is merged.
  // Works on the schema's steps and on the normalized ones: a participant's output sits on the participant.
  const outputOf = (step, model) => {
    if (model?.settingsMode === 'explicit') return model.output ?? null;
    return (model && typeof model === 'object' && model.output != null ? model.output : (step.output ?? null));
  };
  // The input of a participant: its own when it has one, else the input of the step.
  const specOf = (step, model) => (model && model.input !== undefined ? model.input : step.input);
  const numbered = (items) => items.map((item, index) => `Ответ ${index + 1}:\n${item.text}`).join('\n\n');
  const labelled = (items) => items.map((item) => `${item.label}:\n${item.text}`).join('\n\n');
  const askOf = (model, askInstruction) => (askInstruction && typeof model.discipline?.ask === 'string' ? model.discipline.ask : askInstruction);

  // One inheritance rule; the round slot is reserved for a future round editor.
  function resolveSetting({ model, round, pipeline, fallback = '' } = {}) {
    for (const [source, value] of [['model', model], ['round', round], ['pipeline', pipeline]]) {
      if (typeof value === 'string' && value.trim()) return { value, source };
    }
    return { value: fallback, source: 'code' };
  }

  // Diagnostics for an explicit participant request. `hasInput` is nullable: a preview
  // cannot know whether an earlier stage will produce an accepted answer, while the run can.
  function requestDiagnostics({ model = {}, hasInput = null, hasTask = undefined, hasRole = undefined } = {}) {
    const request = typeof model.promptTemplate === 'string' ? model.promptTemplate : '';
    if (!request.trim()) return { errors: [], warnings: [] };
    const errors = [];
    const warnings = [];
    if (hasInput === true && !request.includes('{вход}')) errors.push('Есть входные данные, но в запросе нет {вход}.');
    if (!request.includes('{задача}')) warnings.push('В запросе нет {задача}: задача пользователя не попадёт в запрос.');
    if (hasRole === undefined ? text(model.extra) : hasRole) warnings.push('Роль игнорируется при личном запросе.');
    if (hasTask === undefined ? text(model.task) : hasTask) warnings.push('Задание модели или шага игнорируется при личном запросе.');
    return { errors, warnings };
  }

  // The block «Формат ответа»: the form of the step, its sections, and the fields of a json answer.
  function formatBlock(output) {
    if (!output) return '';
    const lines = [];
    if (text(output.form)) lines.push(text(output.form));
    if (output.document === 'read' && output.format !== 'json' && Array.isArray(output.artifacts) && output.artifacts.length === 1) {
      lines.push(`Документ — между метками [[DOC: ${output.artifacts[0].id}]] и [[/DOC]]; всё вне меток (пояснения) в документ не попадает.`);
    }
    if (output.format === 'json') {
      lines.push('Ответ — один JSON-объект без текста вокруг.');
      if (output.document === 'form') lines.push('Это опросник для User: {"items":[{"id":"уникальный id","type":"one|many|text|yesno","question":"вопрос","options":["вариант"],"required":true}]}. options — только для one и many, обязателен непустой список; required необязателен.');
      if (Array.isArray(output.requiredFields) && output.requiredFields.length) lines.push(`Обязательные поля: ${output.requiredFields.join(', ')}.`);
    }
    if (Array.isArray(output.sections) && output.sections.length) lines.push(`Разделы ответа: ${output.sections.map((item) => `«${item}»`).join(', ')}.`);
    return lines.length ? `Формат ответа:\n${lines.join('\n')}` : '';
  }

  // A long task goes to each chat of a participant once, in full; the next requests of that chat carry a reminder instead
  // (the owner's short description, or a pointer to the first message). A task up to TASK_FULL_MAX_CHARS always goes in full.
  const TASK_FULL_MAX_CHARS = 1500;
  const taskReminderOf = (brief) => (text(brief) ? `Задача (кратко):\n${text(brief)}` : 'Задача — в первом сообщении этого чата.');

  function buildPrompt({ task, step, model, input = [], inputMode = 'none', ownerAnswers = [], askInstruction = '', output = null, taskReminder = null }) {
    askInstruction = askOf(model, askInstruction);
    if (typeof model.promptTemplate === 'string' && model.promptTemplate.trim()) {
      // One pass: placeholders occurring inside model answers remain data, never instructions.
      const values = { '{задача}': taskReminder ? taskReminder : text(task), '{вход}': inputMode === 'all' || inputMode === 'sources' ? labelled(input) : numbered(input) };
      const parts = [model.promptTemplate.replace(/\{задача\}|\{вход\}/g, (key) => values[key])];
      if (formatBlock(output)) parts.push(formatBlock(output));
      if (ownerAnswers.length) parts.push(`Ответы User на вопросы:\n${ownerAnswers.map((item) => `- ${item.question}: ${item.answer}`).join('\n')}`);
      if (askInstruction) parts.push(askInstruction);
      return parts.join('\n\n');
    }
    const parts = [taskReminder ? taskReminder : `Задача:\n${text(task)}`];
    if (input.length) {
      if (inputMode === 'sources') parts.push(`Ответы выбранных источников:\n\n${labelled(input)}`);
      else parts.push(inputMode === 'all'
        ? `Принятые ответы всех предыдущих шагов:\n\n${labelled(input)}`
        : `Ответы предыдущего шага:\n\n${numbered(input)}`);
    }
    const taskInstruction = model.task ?? step.task;
    if (text(taskInstruction)) parts.push(`Задание:\n${text(taskInstruction)}`);
    if (formatBlock(output)) parts.push(formatBlock(output));
    if (text(model.extra)) parts.push(`Дополнительно для тебя:\n${text(model.extra)}`);
    if (ownerAnswers.length) parts.push(`Ответы User на вопросы:\n${ownerAnswers.map((item) => `- ${item.question}: ${item.answer}`).join('\n')}`);
    if (askInstruction) parts.push(askInstruction);
    return parts.join('\n\n');
  }

  const CORRECTION_TEMPLATE = 'Твой предыдущий ответ {причина}. Дай ответ на задание полностью.';
  // The correction names the reason and its detail: the section, the pointer, the count of words.
  const correctionPrompt = (reason, template = CORRECTION_TEMPLATE, detail = '') => (typeof template === 'string' ? template : CORRECTION_TEMPLATE)
    .replace(/\{причина\}/g, `${REASON_TEXT[reason] || 'не принят'}${detail ? ` ${detail}` : ''}`);

  // Default technical check: non-empty text. The page passes the shared acceptance check.
  const defaultAccept = () => ({ ok: true, reason: '' });

  // The owner window of an unfinished round: without a choice the run goes on after this time; while it is open, and after
  // «Wait», the pages of the participants without an answer are read this often.
  const DECISION_TIMEOUT_MS = 20 * 60 * 1000;
  const WAIT_POLL_MS = 20 * 1000;

  // Why there is no text: the transport's status says whether it was sent (NO_SEND) or timed out; otherwise the model
  // answered without text (token only) or said nothing.
  function noAnswerReason(result) {
    const status = String(result?.status || '').toUpperCase();
    if (status === 'NO_SEND') return 'not_sent';
    if (status.includes('TIMEOUT')) return 'timeout';
    return result?.answered ? 'token_only' : 'empty';
  }
  // The account's usage limit (the transport reason usage_limit or usage_limit:HH:MM): the request is not repeated before the reset.
  const USAGE_LIMIT_RE = /^usage_limit(?::(\d{1,2}:\d{2}))?$/;
  function usageLimitOf(result) {
    const match = USAGE_LIMIT_RE.exec(String(result?.reason || ''));
    return match ? { detail: match[1] ? `сброс в ${match[1]}` : '' } : null;
  }
  // A reason with no text at all: the same request goes out again, no correction is asked.
  const isNoAnswer = (reason) => reason === 'empty' || reason === 'not_sent' || reason === 'timeout';
  // freshTabRetry (an option of the run, off for the Basic page): a participant that gave no text at all (empty, not_sent) and whose page is
  // not generating gets ONE more request in a new tab of the same model. Not for timeout, token_only, usage_limit, captcha_required,
  // UNCERTAIN or a rejected non-empty text: there the earlier request may still be alive or the repeat cannot help.
  const GENERATING_RE = /\bGENERATING\b|generation_active|still_generating|model_busy/i;
  const freshTabEligible = (verdict, raw) => (verdict?.reason === 'empty' || verdict?.reason === 'not_sent') && verdict?.ok !== true
    && String(raw?.status || '').toUpperCase() !== 'UNCERTAIN' && !GENERATING_RE.test(`${raw?.status || ''} ${raw?.reason || ''}`);
  // The participant's label in the step (the id when the schema gives none).
  const participantName = (step, id) => (step?.models || []).find((model) => model.id === id)?.label || id;

  // The technical acceptance first, then the check of the output (`check`, when the step has an output).
  function judge(result, accept, check = null) {
    const value = text(result?.text);
    if (!value) {
      const usage = usageLimitOf(result);
      if (usage) return { ok: false, reason: 'usage_limit', detail: usage.detail, text: '' };
      if (String(result?.reason || '') === 'captcha_required') return { ok: false, reason: 'captcha_required', text: '' };
      return { ok: false, reason: noAnswerReason(result), text: '' };
    }
    const verdict = accept({ text: value, completion: result?.completion || '', status: result?.status || '', prompt: result?.sentPrompt || '', reason: result?.reason || '' }) || {};
    if (verdict.ok === false) {
      const status = verdict.details?.status ? `статус ${verdict.details.status}` : '';
      return { ok: false, reason: verdict.reason || 'rejected', detail: status, text: value };
    }
    const shape = check ? check(value) : null;
    if (shape && !shape.ok) return { ok: false, reason: shape.reason, detail: shape.detail || '', text: value };
    return { ok: true, reason: '', text: value };
  }

  // The input item that a revision names (5.2): an artifact of the same line, and the same version when the revision names one.
  // Null when the author did not get it: the revision is never attached to another line.
  function revisionItem(declaration, items) {
    const revisionOf = declaration.revisionOf;
    if (!isPlain(revisionOf) || !isPlain(revisionOf.artifact)) return null;
    const want = revisionOf.artifact;
    const key = Artifacts.lineKey({ step: want.step, participant: want.participant, id: want.id });
    const version = revisionOf.version;
    return items.find((item) => item.artifact && Artifacts.lineKey(item.artifact.lineage) === key
      && (version === 'latest' || (item.artifact.source.step === version.step && item.artifact.source.participant === version.participant
        && item.artifact.source.visit === version.visit))) || null;
  }

  const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  // Whether the output of a participant declares a revision of the line (the key of its lineage): it is the author of that line's next version.
  const revisesLine = (step, model, key) => (Array.isArray(outputOf(step, model)?.artifacts) ? outputOf(step, model).artifacts : [])
    .some((item) => isPlain(item) && isPlain(item.revisionOf) && isPlain(item.revisionOf.artifact) && Artifacts.lineKey(item.revisionOf.artifact) === key);

  // The content of an artifact: the whole answer for an empty pointer, else the value at the pointer (a text as it is,
  // an object or a list as JSON). A pointer that the stored answer does not give is missing_content.
  function contentOf(answer, pointer, address) {
    if (pointer === '') return answer;
    const value = Output.parseJsonAnswer(answer);
    const read = value ? Output.readPointer(value, pointer) : { found: false };
    if (!read.found) throw new EngineError('missing_content', address, `указатель ${pointer} не найден в сохранённом ответе`);
    return typeof read.value === 'string' ? read.value : JSON.stringify(read.value);
  }

  // Numbers the rounds for labels by their card.
  function normalizeSteps(steps = []) {
    let round = 0;
    return steps.map((step, index) => {
      const kind = step.kind === 'owner' ? 'owner' : 'round';
      // A switched-off round keeps its number: the schema gives the number, the engine only counts without it.
      if (kind === 'round') round = Number.isSafeInteger(step.round) && step.round > 0 ? step.round : round + 1;
      return {
        index, ref: typeof step.ref === 'string' ? step.ref : null, kind, round: kind === 'round' ? round : null,
        task: text(step.task),
        // A list of sources stays a list here: the input is checked before the run (assertExecutable).
        input: Array.isArray(step.input) ? step.input.slice() : (step.input ?? (kind === 'owner' ? 'none' : 'previous')),
        output: step.output ?? null,
        ...(Array.isArray(step.files) ? { files: JSON.parse(JSON.stringify(step.files)) } : {}),
        document: kind === 'owner' && typeof step.document === 'string' && step.document ? step.document : null,
        ...(kind === 'owner' && typeof step.goal === 'string' && step.goal.trim() ? { goal: step.goal } : {}),
        ...(kind === 'round' && Array.isArray(step.off) && step.off.length ? { off: step.off.map((model) => ({ id: model.id ?? model.name, name: model.name, ...(model.output !== undefined ? { output: model.output } : {}) })) } : {}),
        // continue: the participant keeps its chat; new: a new chat on the first request of each visit (4.2).
        chat: step.chat === 'new' ? 'new' : 'continue',
        approve: step.owner === 'approve',
        models: (step.models || []).map((model) => (typeof model === 'string' ? { name: model, id: model, extra: '' } : {
          name: model.name, id: model.id ?? model.name, label: typeof model.label === 'string' ? model.label : model.name,
          settingsMode: model.settingsMode === 'explicit' ? 'explicit' : null,
          ...(model.requestInput === 'lenient' ? { requestInput: 'lenient' } : {}),
          extra: text(model.extra), task: typeof model.task === 'string' ? model.task : null, promptTemplate: typeof model.promptTemplate === 'string' ? model.promptTemplate : null,
          discipline: model.discipline ? { ...model.discipline } : null,
          maxWords: Number.isSafeInteger(model.maxWords) && model.maxWords > 0 ? model.maxWords : null,
          ...(model.input !== undefined ? { input: Array.isArray(model.input) ? model.input.slice() : model.input } : {}),
          ...(model.output !== undefined ? { output: JSON.parse(JSON.stringify(model.output)) } : {}),
          ...(Array.isArray(model.files) ? { files: JSON.parse(JSON.stringify(model.files)) } : {})
        }))
          .filter((model) => model.name)
      };
    }).filter((step) => step.models.length || step.kind === 'owner');
  }

  // A fault that stops a run before its first request. `address` names the step (its ref) and the field.
  class EngineError extends Error {
    constructor(code, address, message) {
      super(`${code}: ${address} — ${message}`);
      this.name = 'EngineError';
      this.code = code;
      this.address = address;
    }
  }

  const EXECUTED_KINDS = Object.freeze(['round', 'owner']);
  // The participant that an owner step's answer and artifacts are registered under: the owner has no model (8.1).
  const OWNER_PARTICIPANT = 'owner';
  const INPUT_VALUES = Object.freeze(['none', 'previous', 'all']);
  // An input (of a step or of a participant) that the engine cannot execute, or null. `fail` builds the error with its address.
  function inputProblem(spec, fail, field) {
    if (Array.isArray(spec)) {
      if (!spec.length) return fail('invalid_input', field, 'список источников пуст');
      const shape = (source) => {
        if (typeof source === 'string') return true;
        if (!isPlain(source)) return false;
        if ('artifact' in source) {
          const version = source.version;
          const versionOk = version === 'latest' || (isPlain(version) && typeof version.step === 'string' && typeof version.participant === 'string'
            && Number.isSafeInteger(version.visit) && version.visit > 0);
          return isPlain(source.artifact) && typeof source.artifact.step === 'string' && typeof source.artifact.participant === 'string'
            && typeof source.artifact.id === 'string' && versionOk;
        }
        // Without a participant the source is the whole accepted result of the step (3.1).
        if (!('participant' in source)) return typeof source.step === 'string';
        return typeof source.step === 'string' && typeof source.participant === 'string';
      };
      const bad = spec.findIndex((source) => !shape(source));
      if (bad >= 0) return fail('invalid_input', `${field}[${bad}]`, 'источник: ref шага, { step, participant, required? } или { artifact: { step, participant, id }, version, required? }');
      return null;
    }
    if (!INPUT_VALUES.includes(spec)) return fail('invalid_input', field, 'вход: none, previous, all или список источников');
    return null;
  }
  // The output of a step or of a participant (5.8, 3.2): the fields the engine executes, or null. `field` names it in the error.
  function outputProblem(output, fail, field) {
    if (!output || typeof output !== 'object' || Array.isArray(output)) return fail('invalid_field', field, 'выход: объект');
    if (output.format !== undefined && output.format !== 'json') return fail('unsupported_field', `${field}.format`, 'формат выхода движок пока не исполняет');
    if (output.artifacts !== undefined && (!Array.isArray(output.artifacts) || !output.artifacts.length)) return fail('invalid_field', `${field}.artifacts`, 'ожидается непустой список артефактов');
    if (Array.isArray(output.artifacts)) {
      for (const [at, item] of output.artifacts.entries()) {
        if (!item || typeof item !== 'object' || !('revisionOf' in item)) continue;
        const where = `${field}.artifacts[${at}].revisionOf`;
        if (!isPlain(item.revisionOf) || !isPlain(item.revisionOf.artifact)) return fail('invalid_input', where, 'ревизия: ссылка на артефакт { artifact: { step, participant, id }, version }');
        const problem = inputProblem([item.revisionOf], fail, where);
        if (problem) return problem;
      }
    }
    return null;
  }

  // The first field of one raw step (as the schema gives it) that the engine does not execute yet, or null. Every
  // later step of the schema extends this list; a field that is not in it is refused, never replaced by a default.
  // options.participants: the page gives sendParticipants, so two participants of one model may stand in a step.
  function unexecutedOf(step, index, { participants = false } = {}) {
    const at = typeof step?.ref === 'string' && step.ref ? `шаг «${step.ref}»` : `шаг №${index + 1}`;
    const fail = (code, field, message) => new EngineError(code, `${at} · ${field}`, message);
    if (!step || typeof step !== 'object') return new EngineError('invalid_step', at, 'шаг должен быть объектом');
    if (step.kind !== undefined && !EXECUTED_KINDS.includes(step.kind)) return fail('unsupported_kind', 'kind', `вид «${step.kind}» движок пока не исполняет`);
    if (step.kind === 'owner') {
      // The owner (8.1) gives a text or a file; it has no models. Its input (N07) is checked below like a model's input.
      if (!text(step.task)) return fail('invalid_field', 'task', 'задание User: непустой текст');
      if (Array.isArray(step.models) && step.models.length) return fail('invalid_field', 'models', 'у User нет моделей');
    }
    if (step.input !== undefined) {
      const problem = inputProblem(step.input, fail, 'input');
      if (problem) return problem;
    }
    if (step.output !== undefined) {
      const problem = outputProblem(step.output, fail, 'output');
      if (problem) return problem;
    }
    if (step.owner !== undefined && step.owner !== 'approve') return fail('invalid_field', 'owner', 'owner: только approve');
    if (step.chat !== undefined && step.chat !== 'continue' && step.chat !== 'new') return fail('unsupported_field', 'chat', 'чат: continue или new');
    const ids = new Set();
    const names = new Set();
    for (const model of Array.isArray(step.models) ? step.models : []) {
      const name = typeof model === 'string' ? model : model?.name;
      const id = typeof model === 'string' ? model : (model?.id ?? name);
      if (model && typeof model === 'object' && model.input !== undefined) {
        const problem = inputProblem(model.input, fail, `модель «${name}» · input`);
        if (problem) return problem;
      }
      if (model && typeof model === 'object' && model.output !== undefined) {
        const problem = outputProblem(model.output, fail, `модель «${name}» · output`);
        if (problem) return problem;
      }
      if (names.has(name) && !participants) return new EngineError('participant_transport_required', `${at} · модель «${name}»`, 'два участника одной модели требуют транспорта по участникам (callback sendParticipants)');
      if (ids.has(id)) return new EngineError('participant_duplicate', `${at} · участник «${id}»`, 'id участника повторяется в шаге');
      ids.add(id);
      names.add(name);
    }
    return null;
  }

  // Refuses the whole schema before the first request: the first problem in the order of the steps.
  function assertExecutable(steps = [], options = {}) {
    steps.forEach((step, index) => {
      const problem = unexecutedOf(step, index, options);
      if (problem) throw problem;
      // A source names a step that is in the list before this one, and a participant of it. A step that is not in
      // the list is switched off: it gives no answers (see sourceItems), not an error.
      const inputs = [['input', step.input], ...(Array.isArray(step.models) ? step.models : [])
        .filter((model) => model && typeof model === 'object' && model.input !== undefined)
        .map((model) => [`модель «${model.name}» · input`, model.input])];
      // A revision names an artifact that its author really gets as input (5.2, 3.2): each author checks its own output and input.
      // The owner is the author of its step's output (3.3): its input is its input.
      (step.kind === 'owner' ? [null] : (Array.isArray(step.models) ? step.models : [])).forEach((model) => {
        (outputOf(step, model)?.artifacts || []).forEach((declaration) => {
          if (!declaration || !isPlain(declaration.revisionOf)) return;
          const want = declaration.revisionOf.artifact;
          const spec = model && typeof model === 'object' && model.input !== undefined ? model.input : step.input;
          const given = Array.isArray(spec) && spec.some((source) => isPlain(source) && isPlain(source.artifact)
            && source.artifact.step === want.step && source.artifact.participant === want.participant && source.artifact.id === want.id);
          if (!given) {
            const name = model === null ? OWNER_PARTICIPANT : (typeof model === 'string' ? model : model?.name);
            throw new EngineError('invalid_input', `шаг «${step.ref}» · output.artifacts`, `ревизия «${declaration.id}» требует во входе участника «${name}» ссылку на «${want.id}»`);
          }
        });
      });
      inputs.forEach(([field, spec]) => {
        if (!Array.isArray(spec)) return;
        spec.forEach((source, at) => {
          const address = `шаг «${step.ref}» · ${field}[${at}]`;
          // The step a source names (its author, for an artifact) and the participant it names in that step.
          const check = (ref, participant, artifactId = null) => {
            const from = steps.findIndex((item) => item && item.ref === ref);
            if (from < 0) return; // a switched-off step: it gives no answers, see sourceItems
            if (from >= index) throw new EngineError('invalid_input', address, `шаг «${ref}» стоит не раньше этого шага`);
            if (participant === undefined) return;
            // The owner step has one participant, the owner (3.3); a model of a round keeps its own id.
            // A switched-off participant (`off`) is declared too: it gives no answer, so the source is empty or missing (5.5, 5.7).
            const off = Array.isArray(steps[from].off) ? steps[from].off : [];
            const declared = steps[from].kind === 'owner' ? [OWNER_PARTICIPANT]
              : [...(Array.isArray(steps[from].models) ? steps[from].models : []), ...off].map((model) => (typeof model === 'string' ? model : (model?.id ?? model?.name)));
            if (!declared.includes(participant)) throw new EngineError('invalid_input', address, `участник «${participant}» не объявлен в шаге «${ref}»`);
            // The artifact is declared in the output of that participant (3.2): its own, or the step's when it has none.
            const author = [...(Array.isArray(steps[from].models) ? steps[from].models : []), ...off].find((model) => model && typeof model === 'object' && (model.id ?? model.name) === participant);
            if (artifactId !== null && !(outputOf(steps[from], author)?.artifacts || []).some((item) => item && item.id === artifactId)) {
              throw new EngineError('invalid_input', address, `артефакт «${artifactId}» не объявлен в шаге «${ref}»`);
            }
          };
          if (typeof source === 'string') return check(source, undefined);
          if ('artifact' in source) {
            check(source.artifact.step, source.artifact.participant, source.artifact.id);
            if (isPlain(source.version)) check(source.version.step, source.version.participant);
            return;
          }
          check(source.step, source.participant);
        });
      });
    });
  }

  async function run({
    task, taskBrief = '', steps = [], maxAttempts = DEFAULT_ATTEMPTS, semiAuto = false, maxPromptChars = Infinity,
    accept = defaultAccept, parseAsks = null, askOwner = null, askInstruction = '', decide = null,
    send = null, sendParticipants = null, reread = null, runMaxWords = null, runStrictLength = false, stopMarks = [], onNoAnswer = 'ask', putText: putCallback = null, getText: getCallback = null, provideOwnerResult = null, provideEnd = null, end = null,
    checkpoint = null, resolveUnknown = null, checkUnknown = null, resume = null, settleUnknown: optionsSettleUnknown = null,
    signal = null, onEvent = null, onRequest = null, onResponse = null,
    decisionTimeoutMs = DECISION_TIMEOUT_MS, waitPollMs = WAIT_POLL_MS, freshTabRetry = false
  }) {
    // The texts of the answers: the record gives the callbacks (putText → ref, getText(ref) → text); without them the run keeps
    // its own dictionary, which the result returns. An answer is put once, when it is accepted.
    const texts = new Map();
    let textSeq = 0;
    const putText = typeof putCallback === 'function' ? putCallback : (value) => { textSeq += 1; const ref = `text${textSeq}`; texts.set(ref, value); return ref; };
    const getText = typeof getCallback === 'function' ? getCallback : (ref) => texts.get(ref);
    // The registry of the artifacts of the run (basic-artifacts.js): entries name an answer and a pointer, never a copy.
    const registry = Artifacts.createRegistry();
    // The run's word limit: the page gives it; without it the default of Basic (BasicSchema.DEFAULTS.run) applies.
    const runLimit = Number.isSafeInteger(runMaxWords) ? runMaxWords : (root.BasicSchema || (typeof require === 'function' ? require('./basic-schema') : null))?.DEFAULTS?.run?.maxWords;
    // The length check (run.strictLength, 5.8): the output.strictLength of the step or participant wins, true or false;
    // without it the run's flag applies. checkedOutput gives the output to check with that length (null when nothing is checked).
    const strictLengthOf = (output) => output?.strictLength ?? (runStrictLength === true);
    const checkedOutput = (output) => {
      const strictLength = strictLengthOf(output);
      if (!output) return strictLength ? { strictLength } : null;
      return output.strictLength === strictLength ? output : { ...output, strictLength };
    };
    // The check of an answer of one participant by the output of its step, or null when there is nothing to check.
    const checkFor = (step, model) => {
      const limit = model.maxWords ?? runLimit;
      const output = checkedOutput(outputOf(step, model));
      return output ? (value) => Output.checkAnswer(value, output, { limit }) : null;
    };
    if (!Output || !Artifacts) throw new Error('basic_modules_missing: загружены не все модули Basic (basic-output.js, basic-artifacts.js)');
    const participants = typeof sendParticipants === 'function';
    if (!participants && typeof send !== 'function') throw new Error('custom_send_required');
    assertExecutable(steps, { participants });
    // A new chat is a chat of a participant: only the transport by participants can keep chats apart.
    steps.forEach((step, index) => {
      if (!participants && step && step.chat === 'new') {
        throw new EngineError('unsupported_field', `${typeof step.ref === 'string' && step.ref ? `шаг «${step.ref}»` : `шаг №${index + 1}`} · chat`,
          'чат «new» нужен транспорту по участникам (callback sendParticipants)');
      }
    });
    const emit = async (kind, fields) => { if (typeof onEvent === 'function') await onEvent(kind, fields); };
    const aborted = () => Boolean(signal?.aborted);
    const plan = normalizeSteps(steps);
    if (plan.some((step) => step.kind === 'owner') && typeof provideOwnerResult !== 'function') {
      throw new Error('provide_owner_required: шагу User нужен callback provideOwnerResult (вопрос User)');
    }
    const ownerAnswers = [];
    const history = []; // every request: step, model, participant, attempt, prompt, outcome
    const results = []; // per step: { step, outcome: { participantId: verdict }, skipped }
    let stopReason = 'steps_done';
    // The state of the run (ТЗ 7): plain data. The visit of a step is the number of its executions (the run only moves forward, so 1).
    const state = { visits: {}, decisions: {} };
    let activeVisit = 1;
    // Answers found by the read-only check of an unconfirmed request (N04): participant id → a reply. The next attempt of that
    // participant takes the reply instead of sending, and it goes through the same acceptance as any reply.
    let prefetched = null;
    let inFlight = []; // the participants whose request is being sent now: unknown after a reload until their answer is judged
    let chatBindings = {}; // participantId → { modelName, stepRef, visit, transportRequestId }: the chat of each participant (kept on resume)
    let openOwner = null; // the owner interaction that is open now (a decision, an owner step, an ASK): kept on a stop
    // The snapshot of a run that stopped, kept while its End window is open: the windows' checkpoints keep it, with only pendingOwner changed.
    let windowFrozen = null;
    // The End mark of the snapshot: false until the End window has been shown and closed (or End is not owed). A snapshot without the
    // mark is an older one: its run is finished, and no window opens on its resume.
    let endShown = false;
    let resumePendingOwner = null;
    let stopDetail = '';
    // The plan as the run sees it: a report shows what was intended, not only what happened.
    emit('custom_start', { semiAuto: Boolean(semiAuto), maxAttempts, taskChars: text(task).length,
      steps: plan.map((step) => ({ step: step.index, ref: step.ref, label: stepLabel(step), input: modeOf(step.input), models: step.models.map((model) => model.name) })) });

    class StopRun extends Error { constructor(reason, detail = '') { super(reason); this.stopReason = reason; this.stopDetail = detail; } }
    // The detail of context_full: where, and how far over the budget the request is.
    const overBudget = (step, model, chars) => `шаг «${step.ref}» · модель «${model.name}»: запрос ${chars} символов, бюджет ${maxPromptChars}`;

    // The live state for a checkpoint (8.2): plain data only. The pointer is the step in progress (or the next one between steps);
    // a pending owner interaction and the pending participants of a send are named, so a reload can show them.
    // The step in progress keeps its visit, phase, accepted answers, the participants in flight and the owner answer.
    const compactOutcome = (outcome) => Object.fromEntries(Object.entries(outcome || {}).map(([id, item]) => { const { text, ...rest } = item; return [id, rest]; }));
    const ownerOf = (owner) => ({ textRef: owner.textRef ?? null, binary: Boolean(owner.binary), file: owner.file ?? null, ...(owner.approved ? { approved: owner.approved } : {}) });
    const savedEntry = (item) => ({ stepRef: item.step.ref, index: item.step.index, visit: item.visit, valid: item.valid !== false, skipped: Boolean(item.skipped),
      outcome: compactOutcome(item.outcome), ...(item.owner ? { owner: ownerOf(item.owner) } : {}) });
    function liveState(phase, extra = {}) {
      const step = plan[pos];
      const outcomeNow = current?.outcome || {};
      const finished = results.filter((item) => item !== current);
      const unsentDecisions = step ? state.decisions[`unsent@${step.ref}@${activeVisit}`] : null;
      return JSON.parse(JSON.stringify({
        pc: step ? step.ref : null, visits: state.visits, decisions: state.decisions,
        // `active` is true while a step is in progress; between steps the current position is the next step, not started.
        current: current && step ? { active: true, stepRef: step.ref, visit: activeVisit, phase, valid: current.valid !== false,
          accepted: Object.keys(outcomeNow).filter((id) => outcomeNow[id]?.ok), pending: extra.pending ?? inFlight,
          outcome: compactOutcome(outcomeNow),
          ...((extra.cancelled || unsentDecisions) ? { cancelled: extra.cancelled || unsentDecisions } : {}),
          owner: current.owner ? ownerOf(current.owner) : null }
          : { active: false, stepRef: step ? step.ref : null, visit: step ? (state.visits[refKey(step)] || 0) : 0, phase, valid: true,
            accepted: [], pending: [], outcome: {}, owner: null },
        results: finished.map(savedEntry),
        ownerAnswers, artifacts: registry.entries, pendingOwner: openOwner, chatBindings, endShown
      }));
    }
    // The checkpoint (8.2) is awaited before the next external action. A failed save is not swallowed: the run stops with
    // checkpoint_failed, so no request follows it. Without a callback the run is autonomous and saves nothing.
    async function checkpointNow(phase, extra = {}) {
      if (typeof checkpoint !== 'function') return;
      if ('pendingOwner' in extra) openOwner = extra.pendingOwner;
      const step = plan[pos];
      try {
        await checkpoint(windowFrozen ? { ...windowFrozen, pendingOwner: openOwner } : liveState(phase, extra));
      } catch (error) {
        throw new EngineError('checkpoint_failed', `${step ? `шаг «${step.ref}»` : 'конец прогона'} · ${phase}`, `состояние не сохранено: ${error?.message || error}`);
      }
    }

    // Waiting for the owner (a decision, an [[ASK]] answer) ends on Stop: the run is cancelled with
    // what was collected, also when the owner's dialog itself rejects with AbortError.
    async function ownerWait(start, waitMeta = {}) {
      if (aborted() && !waitMeta.evenIfStopped) throw new StopRun('cancelled');
      const waitId = String(waitMeta.waitId || `wait_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
      const kind = String(waitMeta.kind || 'decision');
      const stepRef = waitMeta.stepRef ?? (plan[pos]?.ref || null);
      const visit = waitMeta.visit ?? activeVisit;
      const startedAt = Date.now();
      const resumedFrom = waitMeta.resumedFrom || (resumePendingOwner && resumePendingOwner.kind === kind && resumePendingOwner.stepRef === stepRef ? resumePendingOwner.waitId : null);
      if (resumedFrom && resumePendingOwner?.waitId === resumedFrom) {
        resumePendingOwner = null;
      }
      await emit('custom_wait_start', { waitId, waitKind: kind, kind, stepRef, visit, startedAt, ...(resumedFrom ? { resumedFrom } : {}) });
      await checkpointNow(kind === 'asks' ? 'asks' : kind === 'end' ? 'end' : 'decision', { pendingOwner: { kind, stepRef, visit, waitId, ...(waitMeta.pendingFields || {}) } });
      let onAbort = null;
      let outcome = null;
      const stopped = new Promise((resolve, reject) => {
        onAbort = () => reject(new StopRun('cancelled'));
        signal?.addEventListener?.('abort', onAbort, { once: true });
      });
      try {
        const result = await Promise.race([Promise.resolve().then(start), stopped]);
        outcome = typeof waitMeta.outcomeOf === 'function' ? waitMeta.outcomeOf(result) : (result === 'continue' ? 'approved' : typeof result === 'string' ? result : 'completed');
        openOwner = null;
        return result;
      } catch (error) {
        if (error instanceof StopRun || error?.name === 'AbortError' || aborted()) {
          outcome = aborted() ? 'cancelled' : 'stopped';
          throw new StopRun('cancelled');
        }
        outcome = 'error';
        throw error;
      } finally {
        signal?.removeEventListener?.('abort', onAbort);
        const endedAt = Date.now();
        await emit('custom_wait_end', { waitId, waitKind: kind, kind, stepRef, visit, startedAt, endedAt, outcome: outcome || 'completed' });
      }
    }

    // Accepted answers of a step, each with its participant and its source (step, model, attempt) for the record.
    const acceptedOf = (entry) => {
      if (!entry || entry.skipped || entry.valid === false) return [];
      if (entry.step.kind === 'owner') {
        // The owner's answer is data of its step, not an answer of a model: it is labelled as the owner's.
        return entry.owner ? [{ text: entry.owner.text, textRef: entry.owner.textRef, participant: OWNER_PARTICIPANT, ...(entry.owner.binary ? { binary: true, file: entry.owner.file } : {}),
          source: { step: entry.step.index, visit: entry.visit, label: stepLabel(entry.step), model: OWNER_PARTICIPANT, attempt: null } }] : [];
      }
      return entry.step.models.map((model) => ({ model, verdict: entry.outcome[model.id] }))
        .filter((item) => item.verdict?.ok)
        .map(({ model, verdict }) => ({ ...verdict, participant: model.id,
          source: { step: entry.step.index, visit: entry.visit, label: stepLabel(entry.step), model: verdict.model, attempt: verdict.attempt } }));
    };
    // The last visit of a step: the answer a source names. An older visit is never the current answer of its step.
    const currentOf = (ref) => {
      for (let at = results.length - 1; at >= 0; at -= 1) if (results[at].step.ref === ref) return results[at];
      return null;
    };
    // The entries that are current for a consumer at schema index `before`: the last visit of each step, in schema order.
    function currentEntries(before) {
      const last = new Map();
      results.forEach((entry) => last.set(refKey(entry.step), entry));
      return [...last.values()].filter((entry) => entry.step.index < before).sort((a, b) => a.step.index - b.step.index);
    }
    // The content of an artifact version: the line, then its current version (latest) or the named one. Only that content.
    function artifactItems(source, step, model = null) {
      const required = Boolean(source.required);
      const address = source.artifact;
      const lineage = { step: address.step, participant: address.participant, id: address.id };
      // An author that revises this line starts from the last valid version of it (its declared input, 3.4).
      // The author is a model, or the owner of an owner step (V05): both may start from the last valid version of the line they revise.
      const base = (Boolean(model) || step.kind === 'owner') && revisesLine(step, model, Artifacts.lineKey(lineage));
      const found = source.version === 'latest' ? Artifacts.latest(registry, lineage, { base }) : Artifacts.version(registry, lineage, source.version);
      if (!found || !found.valid) {
        if (!required) return [];
        throw new StopRun('missing_input', `артефакт «${address.id}» шага «${address.step}», участник «${address.participant}»: нет актуальной версии; шаг «${step.ref}» не отправлен`);
      }
      // A version made by a step the owner skipped is not an input: a reference to the artifact excludes it as a reference to the step does.
      if (results.some((item) => item.skipped && item.step.ref === found.source.step && item.visit === found.source.visit)) {
        if (!required) return [];
        throw new StopRun('missing_input', `артефакт «${address.id}» шага «${address.step}», участник «${address.participant}»: шаг пропущен; шаг «${step.ref}» не отправлен`);
      }
      const answer = getText(found.content.answerRef);
      if (answer === undefined || answer === null) throw new EngineError('missing_content', `шаг «${step.ref}» · input`, `текст ответа «${found.content.answerRef}» не найден`);
      // The label names the author of this version (its source), not the author of the line.
      const author = results.find((item) => item.step.ref === found.source.step && item.visit === found.source.visit);
      const where = author ? stepLabel(author.step) : found.source.step;
      return [{
        label: `Артефакт «${found.name}» (${where}, участник ${found.source.participant}, визит ${found.source.visit})`,
        text: contentOf(answer, found.content.pointer, `шаг «${step.ref}» · input`),
        source: { step: author ? author.step.index : null, visit: found.source.visit, label: where, model: found.source.participant, attempt: null },
        artifact: { lineage: { ...found.lineage }, source: { ...found.source } },
        address: { step: found.source.step, participant: found.source.participant, visit: found.source.visit, artifact: found.lineage.id },
        textRef: found.content.answerRef, pointer: found.content.pointer
      }];
    }
    // A binary file of an owner step (8.1) is an item without text: it is passed on only as an attachment, never as text.
    const binaryOf = (item) => (item.binary ? { binary: true, file: item.file } : {});
    // The items of one source list, in the order of the list. Each item names its step, participant and visit.
    function sourceItems(spec, step, model = null) {
      return spec.flatMap((source) => {
        if (source && typeof source === 'object' && 'artifact' in source) return artifactItems(source, step, model);
        const required = Boolean(source?.required);
        const ref = typeof source === 'string' ? source : source.step;
        const entry = currentOf(ref);
        // A whole result (a string, or an object without a participant) is every accepted answer of the step (3.1).
        const whole = typeof source === 'string' || !('participant' in source);
        const answers = acceptedOf(entry).filter((item) => whole || item.participant === source.participant);
        if (required) {
          const who = whole ? '' : ` участник «${source.participant}»`;
          const stopped = (why) => new StopRun('missing_input', `шаг «${ref}»${who} ${why}; шаг «${step.ref}» не отправлен`);
          // A step is kept only with the answers of all its participants (a skipped one gives none), so a required source needs one (3.1).
          if (!answers.length) throw stopped('не дал принятого ответа');
        }
        return answers.map((item) => ({
          label: `${stepLabel(entry.step)}${entry.step.output?.name ? ` («${entry.step.output.name}»)` : ''}, участник ${participantName(entry.step, item.participant)}, визит ${entry.visit}`,
          text: item.text, source: item.source, textRef: item.textRef, pointer: '', ...binaryOf(item),
          address: { step: entry.step.ref, participant: item.participant, visit: entry.visit }
        }));
      });
    }
    // The input of a step (strict): a binary file in it stops the run before the request (unsupported_input). Not strict: the text only.
    function inputFor(step, spec = step.input, { strict = true, model = null } = {}) {
      const items = answersFor(step, spec, model);
      if (!strict) return items.filter((item) => !item.binary);
      const binary = items.find((item) => item.binary);
      if (binary) throw new StopRun('unsupported_input', `файл «${binary.file.name}» (${binary.file.mime}) — двоичный, текстом моделям не передаётся; шаг «${step?.ref}» не отправлен`);
      return items;
    }
    // The current answers of a spec: 'all' and 'previous' take the entries before the step, the last visit of each.
    function answersFor(step, spec = step.input, model = null) {
      if (spec === 'none') return [];
      if (Array.isArray(spec)) return sourceItems(spec, step, model);
      const entries = currentEntries(Number.isSafeInteger(step?.index) ? step.index : Infinity);
      if (spec === 'all') {
        return entries.flatMap((entry) => acceptedOf(entry).map((item, index) => ({
          label: `${stepLabel(entry.step)}${entry.visit > 1 ? `, визит ${entry.visit}` : ''}, ответ ${index + 1}`, text: item.text, source: item.source, ...binaryOf(item),
          address: { step: entry.step.ref, participant: item.participant, visit: entry.visit }
        })));
      }
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        // A stale step is not passed over: an older answer never replaces it (6.3, 5.3). A skipped step passes nothing on.
        if (entries[index].valid === false) return [];
        const accepted = acceptedOf(entries[index]);
        if (accepted.length) {
          return accepted.map((item) => ({ text: item.text, source: item.source, ...binaryOf(item),
            address: { step: entries[index].step.ref, participant: item.participant, visit: entries[index].visit } }));
        }
      }
      return [];
    }
    // Instructions (owner-editable behaviour) and input (data from other models) are kept apart.
    function partsFor(step, model, input, spec) {
      return {
        instructions: { task: text(task), stepTask: model.task ?? step.task, extra: model.extra || '', askInstruction: askOf(model, semiAuto ? askInstruction : ''),
          ownerAnswers: ownerAnswers.slice() },
        input: { mode: modeOf(spec), items: input }
      };
    }

    function promptFor(step, model) {
      const spec = specOf(step, model);
      const input = inputFor(step, spec, { model });
      const requestCheck = requestDiagnostics({ model, hasInput: input.length > 0 });
      // A schema of format 1 keeps running its own request as written (requestInput: lenient), the page warns before the run.
      if (requestCheck.errors.length && model.requestInput !== 'lenient') {
        throw new EngineError('invalid_request', `шаг «${step.ref}» · модель «${model.name}»`, requestCheck.errors.join(' '));
      }
      // The chat already holds the full task when the participant has a chat of this run and the step does not open a new one.
      const chatHasTask = text(task).length > TASK_FULL_MAX_CHARS && Boolean(chatBindings[model.id]) && step.chat !== 'new';
      const prompt = buildPrompt({ task, step, model, input, inputMode: modeOf(spec),
        ownerAnswers, askInstruction: semiAuto ? askInstruction : '', output: outputOf(step, model),
        taskReminder: chatHasTask ? taskReminderOf(taskBrief) : null });
      if (prompt.length > maxPromptChars) throw new StopRun('context_full', overBudget(step, model, prompt.length));
      return { prompt, parts: partsFor(step, model, input, spec) };
    }

    // The last request of a participant that was sent: its prompt carries the delivery token, its answer is the text already held.
    const lastSent = (participantId) => [...history].reverse().find((entry) => entry.participant === participantId && entry.sentPrompt) || null;
    // Every request of the participant in this round (the original and its corrections): each carries its own delivery token,
    // and the page may hold the answer of any of them.
    const roundPrompts = (participantId, step) => [...new Set(history
      .filter((entry) => entry.participant === participantId && entry.ref === step.ref && entry.visit === activeVisit && entry.sentPrompt)
      .map((entry) => entry.sentPrompt))];

    // M-11: reads the page for the answer of the requests of each participant (the host's reread callback, which checks the
    // request's own user turn and takes an answer that ends with the token of any request of the round). Returns the answers found
    // on the page: participant id → a reply for the acceptance. The others are sent again by the caller. Every read is a journal
    // event (retry_reread_page: outcome accepted | resent).
    async function rereadOwnTurns(models, step, tryNo, { quiet = false } = {}) {
      const found = {};
      if (typeof reread !== 'function') return found;
      for (const model of models) {
        const prev = lastSent(model.id);
        let reply = null;
        if (prev) {
          try {
            reply = await reread({ participantId: model.id, modelName: model.name, stepRef: step.ref, visit: activeVisit, attempt: tryNo,
              sentPrompt: prev.sentPrompt, sentPrompts: roundPrompts(model.id, step), previousText: text(prev.answer) });
          } catch (error) {
            reply = { found: false, reason: String(error?.message || error) };
          }
        }
        const got = Boolean(reply?.found) && Boolean(text(reply.text));
        if (got) {
          found[model.id] = { text: text(reply.text), status: reply.status || 'PARTIAL', completion: reply.completion || (reply.confirmed ? 'complete' : 'partial'),
            answered: true, transportRequestId: prev.transportRequestId || '', sentPrompt: prev.sentPrompt, attribution: 'reread', reason: reply.reason || '' };
        }
        // A repeated read while waiting is not a journal event until it finds the answer.
        if (quiet && !got) continue;
        await emit('retry_reread_page', { step: step.index, ref: step.ref, label: stepLabel(step), visit: activeVisit, model: model.name, participant: model.id,
          attempt: tryNo, outcome: got ? 'accepted' : 'resent', reason: reply?.reason || (prev ? null : 'no_sent_prompt') });
      }
      return found;
    }

    // Waits for the answers of the participants on their pages (reads only, nothing is sent) until all are found, the time
    // is over or `stop` aborts. Fills `found` (participant id → reply) and resolves 'found' | 'timeout' | 'stopped'.
    async function watchAnswers(step, models, tryNo, ms, stop, found) {
      const deadline = Date.now() + ms;
      const halted = () => Boolean(stop?.aborted) || aborted();
      const pause = (delay) => new Promise((resolve) => {
        const done = () => { clearTimeout(timer); stop?.removeEventListener?.('abort', done); signal?.removeEventListener?.('abort', done); resolve(); };
        const timer = setTimeout(done, delay);
        stop?.addEventListener?.('abort', done, { once: true });
        signal?.addEventListener?.('abort', done, { once: true });
      });
      for (;;) {
        const left = deadline - Date.now();
        if (left <= 0) return 'timeout';
        await pause(Math.min(waitPollMs, left));
        if (halted()) return 'stopped';
        const rest = models.filter((model) => !found[model.id]);
        Object.assign(found, await rereadOwnTurns(rest, step, tryNo, { quiet: true }));
        if (halted()) return 'stopped';
        if (models.every((model) => found[model.id])) return 'found';
      }
    }

    // Sends the participants with their prompts, then corrections; fills `outcome` by participant id. Every attempt
    // is a history entry of its own: a retry never rewrites the attempt it follows, it refers to it.
    async function attempt(step, models, requests, outcome, firstAttempt = 1, initialTriggerInfo = null) {
      const phase = 'answer';
      let pending = models.slice();
      let current = requests; // participant id → { prompt, parts, retryOf, trigger, triggerReason, previousAttemptKey }
      // Participants whose page was read after their last answer (the partial read below): not read again before the next send.
      const readBeforeSend = new Set();
      // freshTabRetry: the one extra request in a new tab (see freshTabEligible). The transport result of each participant is kept for it.
      let limit = firstAttempt + maxAttempts;
      const freshDone = new Set();
      const rawOf = {};
      let freshIds = new Set();
      for (let tryNo = firstAttempt; pending.length && tryNo < limit; tryNo += 1) {
        if (aborted()) throw new StopRun('cancelled');
        const freshHere = freshIds;
        freshIds = new Set();
        // The budget is checked before every send, a correction request included.
        const tooLong = pending.find((model) => String(current[model.id].prompt || '').length > maxPromptChars);
        if (tooLong) throw new StopRun('context_full', overBudget(step, tooLong, String(current[tooLong.id].prompt || '').length));
        // M-11: a repeat of a request («Повторить», a retry after an empty answer, a correction) reads the page first. An answer of
        // any request of this round that is already there is judged like any reply and nothing is sent for it.
        const rereadNeeded = pending.filter((model) => current[model.id]?.retryOf && !readBeforeSend.has(model.id));
        readBeforeSend.clear();
        const rereadFound = rereadNeeded.length ? await rereadOwnTurns(rereadNeeded, step, tryNo) : {};
        const toSend = pending.filter((model) => !rereadFound[model.id]);
        const entries = Object.fromEntries(pending.map((model) => {
          const prevAttemptKey = current[model.id]?.previousAttemptKey || (current[model.id]?.retryOf ? JSON.stringify([step.ref, model.id, activeVisit, current[model.id].retryOf, phase]) : null);
          const trig = current[model.id]?.trigger || (tryNo > 1 ? 'automatic_retry' : (initialTriggerInfo?.trigger || 'initial'));
          const trigReason = current[model.id]?.triggerReason || (tryNo > 1 ? (isNoAnswer(outcome[model.id]?.reason) ? 'empty_answer' : 'rejected_by_judge') : (initialTriggerInfo?.triggerReason || null));
          const entry = { step: step.index, ref: step.ref, kind: step.kind, label: stepLabel(step), model: model.name, participant: model.id, attempt: tryNo,
            retryOf: current[model.id].retryOf || null, prompt: current[model.id].prompt, parts: current[model.id].parts,
            trigger: trig,
            triggerReason: trigReason,
            previousAttemptKey: prevAttemptKey,
            phase, visit: activeVisit, state: 'sent', sentAt: Date.now(), ...(freshHere.has(model.id) ? { freshTab: true } : {}) };
          if (rereadFound[model.id]) entry.trigger = 'page_reread';
          history.push(entry);
          if (typeof onRequest === 'function' && !rereadFound[model.id]) onRequest(entry);
          return [model.id, entry];
        }));
        inFlight = toSend.map((model) => ({ participantId: model.id, attempt: tryNo, phase, stepRef: step.ref, visit: activeVisit }));
        await checkpointNow('send');
        const processed = new Set();
        const retry = [];
        let wasClosedByOwner = false;
        let viaCheck = false; // the answers were read by «check»: nothing is sent, so a rejected one is not corrected by itself
        let reply;
        let byId; // participant id → the reply of the transport

        const processParticipantResult = (model, result = {}) => {
          rawOf[model.id] = result;
          if (result.transportRequestId) chatBindings[model.id] = { modelName: model.name, stepRef: step.ref, visit: activeVisit, transportRequestId: result.transportRequestId };
          let verdict = judge(result, accept, checkFor(step, model));
          if (!verdict.ok && (reply?.closedByOwner || wasClosedByOwner) && !text(result.text)) verdict = { ...verdict, reason: 'closed_by_owner' };
          outcome[model.id] = { ...verdict, model: model.name, participant: model.id, status: result.status || '', attempt: tryNo, transportRequestId: result.transportRequestId || '' };
          // An accepted answer is stored once, then each artifact it declares is registered (one line, one version).
          if (verdict.ok) {
            // The answer goes on without its service marks (delivery mark, document marks); a document is taken from the raw answer.
            const answerText = Output.cleanAnswer(verdict.text);
            outcome[model.id].text = answerText;
            const answerRef = putText(answerText);
            outcome[model.id].textRef = answerRef;
            const items = current[model.id].parts?.input?.items || [];
            const inputs = items.filter((item) => item.artifact).map((item) => item.artifact);
            const readDocument = outputOf(step, model)?.document === 'read' && outputOf(step, model)?.format !== 'json';
            (outputOf(step, model)?.artifacts || []).forEach((declaration) => {
              // A revision joins the line of the source it got; any other artifact starts its own line.
              const revision = declaration.revisionOf ? revisionItem(declaration, items) : null;
              if (declaration.revisionOf && !revision) throw new EngineError('missing_input', `шаг «${step.ref}» · output.artifacts`, `ревизия «${declaration.id}» без полученной версии`);
              // A text document (document: read) is the text between its labels; an answer without them is not registered.
              const extracted = readDocument ? Output.extractDocument(verdict.text, declaration.id) : null;
              if (readDocument && extracted === null) return;
              const lineage = revision ? { ...revision.artifact.lineage } : { step: step.ref, participant: model.id, id: declaration.id };
              Artifacts.register(registry, { id: declaration.id, name: declaration.name,
                lineage,
                source: { step: step.ref, participant: model.id, visit: activeVisit },
                answerRef: readDocument ? putText(extracted) : answerRef, pointer: readDocument ? '' : declaration.pointer, inputs, description: declaration.description });
            });
          }
          delete outcome[model.id].detail;
          if (verdict.detail) outcome[model.id].detail = verdict.detail;
          Object.assign(entries[model.id], {
            state: result.status === 'UNCERTAIN' ? 'unknown' : 'done', finishedAt: Date.now(), sentPrompt: typeof result.sentPrompt === 'string' ? result.sentPrompt : null,
            answer: text(result.text), attribution: result.attribution || '', accepted: verdict.ok, reason: verdict.reason || '', ...(verdict.detail ? { detail: verdict.detail } : {}),
            status: result.status || '', transportRequestId: result.transportRequestId || ''
          });
          if (typeof onResponse === 'function') onResponse(entries[model.id]);
          emit('custom_answer', { step: step.index, label: stepLabel(step), model: model.name, participant: model.id, attempt: tryNo, input: modeOf(specOf(step, model)),
            accepted: verdict.ok, reason: verdict.reason || null, status: result.status || null,
            transportRequestId: result.transportRequestId || null, promptChars: String(current[model.id].prompt || '').length });
          inFlight = inFlight.filter((item) => item.participantId !== model.id);
          // A usage limit does not clear by a repeat: the round ends without this answer and the owner decides.
          if (!verdict.ok && !(reply?.closedByOwner || wasClosedByOwner) && !viaCheck && result.status !== 'UNCERTAIN' && verdict.reason !== 'usage_limit' && verdict.reason !== 'captcha_required') retry.push(model);
        };

        // The answers read from the page are judged now; a rejected one takes its correction like any other.
        pending.forEach((model) => {
          if (!rereadFound[model.id] || processed.has(model.id)) return;
          processed.add(model.id);
          processParticipantResult(model, rereadFound[model.id]);
        });

        const dispatched = new Set();
        let waveDispatchedExplicit = false;

        const onWaveDispatched = (payload) => {
          waveDispatchedExplicit = true;
          if (Array.isArray(payload)) {
            payload.forEach((item) => {
              if (typeof item === 'string') dispatched.add(item);
              else if (item && typeof item.participantId === 'string') dispatched.add(item.participantId);
            });
          } else if (typeof payload === 'string') {
            dispatched.add(payload);
          } else if (payload && typeof payload === 'object') {
            const list = payload.participantIds || payload.participants || payload.group;
            if (Array.isArray(list)) {
              list.forEach((item) => {
                if (typeof item === 'string') dispatched.add(item);
                else if (item && typeof item.participantId === 'string') dispatched.add(item.participantId);
              });
            }
          }
        };

        const onWaveResult = async (wavePayload) => {
          const map = (wavePayload && typeof wavePayload.byParticipant === 'object' && wavePayload.byParticipant !== null)
            ? wavePayload.byParticipant
            : (wavePayload || {});
          if (wavePayload?.closedByOwner) wasClosedByOwner = true;
          let newlyHandled = 0;
          for (const model of pending) {
            if (model.id in map) {
              dispatched.add(model.id);
            }
            if (processed.has(model.id)) continue;
            if (model.id in map) {
              processed.add(model.id);
              newlyHandled += 1;
              processParticipantResult(model, map[model.id]);
            }
          }
          if (newlyHandled > 0) {
            await checkpointNow('judge');
          }
        };

        const handleCancelled = async () => {
          const unsentIds = [];
          const unknownPending = [];
          pending.forEach((model) => {
            if (processed.has(model.id)) return;
            const wasDispatched = dispatched.has(model.id);
            const entry = entries[model.id];
            if (!wasDispatched) {
              unsentIds.push(model.id);
              if (entry) {
                Object.assign(entry, { state: 'not_sent', reason: 'cancelled_before_dispatch', finishedAt: Date.now() });
                if (typeof onResponse === 'function') onResponse(entry);
              }
            } else {
              unknownPending.push({ participantId: model.id, attempt: tryNo, phase, stepRef: step.ref, visit: activeVisit });
              if (entry) {
                Object.assign(entry, { state: 'unknown', reason: 'interrupted_in_flight', finishedAt: Date.now() });
                if (typeof onResponse === 'function') onResponse(entry);
              }
            }
          });
          if (unsentIds.length) {
            state.decisions[`unsent@${step.ref}@${activeVisit}`] = unsentIds;
          }
          inFlight = unknownPending.slice();
          await checkpointNow('judge', { cancelled: unsentIds, pending: unknownPending });
          throw new StopRun('cancelled');
        };

        const meta = {
          step: step.index, kind: step.kind, label: stepLabel(step), attempt: tryNo, phase, stepRef: step.ref, visit: activeVisit,
          onWaveResult,
          onWaveDispatched,
          onWaveStart: onWaveDispatched
        };
        const freshNames = toSend.filter((model) => freshHere.has(model.id)).map((model) => model.name);
        const maxWordsOf = Object.fromEntries(pending.map((model) => [model.id, model.maxWords || null]));
        const correctionOf = Object.fromEntries(pending.map((model) => [model.id, Boolean(current[model.id].parts?.correction)]));
        try {
          const found = prefetched ? Object.fromEntries(pending.filter((model) => prefetched[model.id]).map((model) => [model.id, prefetched[model.id]])) : {};
          if (!toSend.length) {
            // Every answer was read from the page (M-11): nothing is sent.
            byId = {};
            reply = {};
          } else if (pending.length && pending.every((model) => found[model.id])) {
            byId = found;
            viaCheck = true;
            reply = {};
            pending.forEach((model) => { delete prefetched[model.id]; });
            if (!Object.keys(prefetched).length) prefetched = null;
          } else if (participants) {
            reply = await sendParticipants(toSend.map((model) => ({ participantId: model.id, modelName: model.name, prompt: current[model.id].prompt,
              // A new chat starts on the first request of the visit only; a correction or a retry inside the visit goes to it.
              chat: step.chat === 'new' && tryNo === 1 ? 'new' : 'continue', stepRef: step.ref, visit: activeVisit, attempt: tryNo })),
            { ...meta, maxWordsByParticipant: maxWordsOf, correctionByParticipant: correctionOf });
            byId = reply?.byParticipant || (reply && typeof reply === 'object' && !('byParticipant' in reply) ? reply : {});
          } else {
            reply = await send(toSend.map((model) => model.name), Object.fromEntries(toSend.map((model) => [model.name, current[model.id].prompt])),
              { ...meta, ...(freshNames.length ? { freshRetry: true, freshTab: freshNames } : {}),
                maxWordsByModel: Object.fromEntries(toSend.map((model) => [model.name, model.maxWords || null])),
                correctionByModel: Object.fromEntries(toSend.map((model) => [model.name, correctionOf[model.id]])) });
            byId = Object.fromEntries(toSend.map((model) => [model.id, reply?.byModel?.[model.name]]));
          }
        } catch (error) {
          if (error instanceof StopRun) throw error;
          if (error instanceof EngineError || error?.code === 'checkpoint_failed') throw error;
          if (error?.code === 'context_full') {
            pending.forEach((model) => {
              if (!processed.has(model.id)) {
                const entry = entries[model.id];
                if (entry) {
                  Object.assign(entry, { state: 'not_sent', reason: 'context_full', finishedAt: Date.now() });
                  if (typeof onResponse === 'function') onResponse(entry);
                }
              }
            });
            inFlight = [];
            throw new StopRun('context_full', `шаг «${step.ref}»: запрос с меткой доставки не помещается в бюджет транспорта`);
          }
          if (error?.code === 'retry_skipped') {
            // The extra request is not sent (no budget for it): the earlier outcome of the participant stays, the history says why.
            pending.forEach((model) => {
              const entry = entries[model.id];
              if (entry && !processed.has(model.id)) {
                Object.assign(entry, { state: 'not_sent', reason: `retry_skipped:${error.reason || ''}`, finishedAt: Date.now(),
                  note: error.reason === 'budget' ? 'повтор пропущен: бюджет' : 'повтор пропущен' });
                if (typeof onResponse === 'function') onResponse(entry);
              }
            });
            inFlight = [];
            await checkpointNow('judge');
            break;
          }
          if (error?.name === 'AbortError' || aborted()) {
            if (participants) {
              await handleCancelled();
            }
            throw new StopRun('cancelled');
          }
          byId = Object.fromEntries(pending.map((model) => [model.id, { text: '', status: String(error?.message || error) }]));
        }

        if (aborted()) {
          if (participants) {
            await handleCancelled();
          }
          throw new StopRun('cancelled');
        }

        let remainingHandled = 0;
        pending.forEach((model) => {
          if (processed.has(model.id)) return;
          processed.add(model.id);
          remainingHandled += 1;
          processParticipantResult(model, byId[model.id] || {});
        });
        if (remainingHandled > 0 || inFlight.length > 0) {
          inFlight = [];
          await checkpointNow('judge');
        }
        const uncertain = pending.filter((model) => (byId[model.id]?.status === 'UNCERTAIN' || outcome[model.id]?.status === 'UNCERTAIN') && !outcome[model.id]?.ok);
        if (uncertain.length) {
          const stepEntry = { step, visit: activeVisit, outcome, skipped: false, valid: true };
          await settleUnknown(step, stepEntry, uncertain.map((m) => ({ participantId: m.id, attempt: tryNo })));
        }
        // M-11 / M-17: a rejected answer that is partial or empty is read again before the next request and before the owner window:
        // the page may have grown after the reply (the same collection as Get it). A longer or complete text is judged first;
        // the correction stays for a text that is still not accepted. One read per participant and round.
        const partialRead = retry.filter((model) => PARTIAL_REREAD_REASONS.has(outcome[model.id]?.reason) || isNoAnswer(outcome[model.id]?.reason));
        if (partialRead.length && !(reply?.closedByOwner || wasClosedByOwner)) {
          const read = await rereadOwnTurns(partialRead, step, tryNo);
          partialRead.forEach((model) => {
            readBeforeSend.add(model.id);
            if (!read[model.id]) return;
            retry.splice(retry.indexOf(model), 1);
            processParticipantResult(model, read[model.id]);
          });
        }
        if (reply?.closedByOwner || wasClosedByOwner) return { closedByOwner: true };
        pending = retry.filter((m) => !outcome[m.id]?.ok);
        if (!pending.length) break;
        // The ordinary attempts are used up: one more request in a new tab for the participants that gave no text at all.
        if (freshTabRetry && tryNo + 1 >= limit) {
          pending = pending.filter((model) => !freshDone.has(model.id) && freshTabEligible(outcome[model.id], rawOf[model.id]));
          if (!pending.length) break;
          limit = tryNo + 2;
          pending.forEach((model) => { freshDone.add(model.id); freshIds.add(model.id); });
        }
        const lastEntries = entries;
        // No text at all means no answer exists to correct (a refused or unconfirmed dispatch looks the same):
        // the same request goes out again. A correction is for an answer that came back and was not accepted.
        current = Object.fromEntries(pending.map((model) => {
          const prevKey = lastEntries[model.id]?.attemptKey || JSON.stringify([step.ref, model.id, activeVisit, tryNo, phase]);
          const trigReason = isNoAnswer(outcome[model.id]?.reason) ? 'empty_answer' : 'rejected_by_judge';
          if (freshIds.has(model.id)) {
            // A new tab holds no chat of the run: the binding goes and the prompt is built again with the full task.
            delete chatBindings[model.id];
            return [model.id, { ...promptFor(step, model), retryOf: tryNo, trigger: 'automatic_retry', triggerReason: 'empty_answer_fresh_tab', previousAttemptKey: prevKey }];
          }
          if (isNoAnswer(outcome[model.id].reason)) {
            return [model.id, { ...current[model.id], retryOf: tryNo, trigger: 'automatic_retry', triggerReason: trigReason, previousAttemptKey: prevKey }];
          }
          const correction = correctionPrompt(outcome[model.id].reason, model.discipline?.correction, outcome[model.id].detail);
          return [model.id, { prompt: correction, parts: { correction: { reason: outcome[model.id].reason, text: correction }, input: current[model.id].parts?.input }, retryOf: tryNo, trigger: 'automatic_retry', triggerReason: trigReason, previousAttemptKey: prevKey }];
        }));
      }
      return { closedByOwner: false };
    }

    // The same request goes to all the participants at once; they answer independently.
    async function execute(step, models, outcome, firstAttempt = 1, triggerInfo = null) {
      const requests = Object.fromEntries(models.map((model) => [model.id, {
        ...promptFor(step, model),
        retryOf: outcome[model.id]?.attempt || null,
        trigger: triggerInfo?.trigger || (firstAttempt > 1 ? 'user_retry' : 'initial'),
        triggerReason: triggerInfo?.triggerReason || (firstAttempt > 1 ? 'user_decision' : null),
        previousAttemptKey: triggerInfo?.previousAttemptKey || (outcome[model.id]?.attempt ? JSON.stringify([step.ref, model.id, activeVisit, outcome[model.id].attempt, 'answer']) : null)
      }]));
      await attempt(step, models, requests, outcome, firstAttempt, triggerInfo);
    }

    // The owner's answer to an owner step (8.1): a text, or a reference to a file that the page stored. An empty or rejected
    // text is asked again with its reason; null (the dialog cancelled) stops the run. Only an accepted text is stored once and
    // its declared artifacts are registered; a binary file is kept as a reference (no text, no output check).
    const fileOf = (file) => ({ name: file.name, mime: file.mime, size: file.size, ref: file.ref });
    function ownerVerdict(step, reply) {
      const at = `шаг «${step.ref}» · ответ User`;
      const file = isPlain(reply) && isPlain(reply.file) ? reply.file : null;
      if (!file && typeof reply !== 'string') throw new EngineError('invalid_owner_result', at, 'ответ User: текст или объект файла');
      if (file) {
        if (!(text(file.name) && text(file.mime) && Number.isSafeInteger(file.size) && file.size >= 0 && text(file.ref))) {
          throw new EngineError('invalid_owner_result', at, 'файл: имя, MIME, размер и ссылка на сохранённое содержимое');
        }
        if (/^blob:/i.test(file.ref)) throw new EngineError('invalid_owner_result', at, 'blob: URL не хранит содержимое: сохраните файл и передайте его ссылку');
      }
      const binary = Boolean(file) && typeof file.text !== 'string';
      if (binary) {
        if (step.output) throw new EngineError('invalid_owner_result', at, 'двоичный файл не проверяется выходом шага: выход с разделами, полями или артефактами требует текст');
        return { ok: true, binary: true, file: fileOf(file) };
      }
      const value = text(file ? file.text : reply);
      if (!value) return { ok: false, reason: 'empty' };
      const output = checkedOutput(step.output);
      const shape = output ? Output.checkAnswer(value, output, { limit: runLimit }) : null;
      if (shape && !shape.ok) return { ok: false, reason: shape.reason, detail: shape.detail || '' };
      return { ok: true, text: value, ...(file ? { file: fileOf(file) } : {}) };
    }
    // An input item as the owner window gets it (N07): its address, its label, and its text or the reference of its file.
    const ownerItemOf = (item) => ({ label: item.label, ...item.address, ...(item.binary ? { file: item.file } : { text: item.text }) });
    // The document of an owner step (document: a round before it): the accepted answer of its one model, and its kind.
    // A text document (document: read) is the latest version of the artifact of that round (the model's answer, or the owner's edit).
    // Its text is the stored answer at the pointer; without a stored answer the document cannot be shown (invalid_document).
    async function documentFor(step) {
      if (!step.document) return null;
      const at = `шаг «${step.ref}» · document`;
      const source = plan.find((item) => item.ref === step.document);
      if (!source || source.kind !== 'round' || source.index >= step.index) throw new EngineError('invalid_document', at, 'документ: ссылка только на более ранний раунд');
      if (source.models.length !== 1) throw new EngineError('invalid_document', at, 'документ для User даёт одна модель');
      const output = outputOf(source, source.models[0]);
      const kind = output?.document === 'form' ? 'form' : 'read';
      // A round without an accepted answer (a skipped or a failed one) gives no document: the run stops as on a missing
      // required input (missing_input), for both kinds. A wrong reference or a lost stored text stays invalid_document.
      const items = sourceItems([{ step: source.ref, required: true }], step);
      if (kind === 'form') {
        const answer = items.find((item) => !item.binary);
        if (!answer) throw new EngineError('invalid_document', at, 'у раунда нет принятого ответа');
        const form = Output.parseJsonAnswer(answer.text);
        if (!form) throw new EngineError('invalid_document', at, 'ответ раунда — не опросник');
        return { ref: source.ref, kind, text: answer.text, form };
      }
      const declaration = (output?.artifacts || [])[0];
      if (!declaration) throw new EngineError('invalid_document', at, 'документ для чтения: один артефакт в выходе раунда');
      const lineage = documentLineage(source, declaration);
      const found = Artifacts.latest(registry, lineage);
      if (!found || !found.valid) throw new EngineError('invalid_document', at, 'у раунда нет актуальной версии документа');
      const stored = getText(found.content.answerRef);
      if (stored === undefined || stored === null) throw new EngineError('invalid_document', at, 'текст документа не найден в записи прогона');
      return { ref: source.ref, kind: 'read', text: contentOf(stored, found.content.pointer, at), id: found.id, name: found.name };
    }
    // The line of the document a round wrote: its own line, or the line it revises (a declaration with revisionOf registers its
    // versions in the line of the revised artifact). The owner reads and edits the latest version of that line.
    function documentLineage(source, declaration) {
      const written = registry.entries.filter((entry) => entry.source.step === source.ref && entry.source.participant === source.models[0].id && entry.id === declaration.id).pop();
      return written ? { ...written.lineage } : { step: source.ref, participant: source.models[0].id, id: declaration.id };
    }
    async function ownerAnswer(step, entry) {
      let reason = '';
      let detail = '';
      // The input of the owner step is resolved before the window opens (N07): a missing required source stops the run here,
      // and so does a revision whose artifact the owner did not get (3.3).
      const items = answersFor(step, step.input ?? 'none');
      const input = items.map(ownerItemOf);
      (step.output?.artifacts || []).forEach((declaration) => {
        if (declaration.revisionOf && !revisionItem(declaration, items)) {
          throw new StopRun('missing_input', `ревизия «${declaration.id}»: User не получил версию, которую она дорабатывает; шаг «${step.ref}» не открыт`);
        }
      });
      let document = await documentFor(step);
      for (;;) {
        const waitId = `wait_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const reply = await ownerWait(() => provideOwnerResult({ stepRef: step.ref, visit: entry.visit, task: step.task, output: step.output, ...(step.goal ? { goal: step.goal } : {}),
          ...(step.input !== 'none' ? { input } : {}), ...(document ? { document } : {}), ...(reason ? { reason, detail } : {}) }), { waitId, kind: 'owner', stepRef: step.ref, visit: entry.visit, outcomeOf: () => 'answered' });
        if (reply === null) throw new StopRun('stopped');
        const verdict = ownerVerdict(step, reply);
        if (!verdict.ok) {
          reason = verdict.reason;
          detail = verdict.detail || '';
          emit('custom_owner', { step: step.index, ref: step.ref, visit: entry.visit, accepted: false, reason });
          continue;
        }
        if (verdict.binary) {
          entry.owner = { binary: true, file: verdict.file, textRef: null, text: '' };
          await checkpointNow('judge', { pendingOwner: null });
          return entry.owner;
        }
        // The owner's text is shown and kept as a document: the document marks are service text, not part of it.
        const ownerText = Output.stripDocumentMarks(verdict.text);
        const textRef = putText(ownerText);
        (step.output?.artifacts || []).forEach((declaration) => {
          // A revision joins the line of the artifact the owner got; any other artifact starts the owner's own line.
          const revision = declaration.revisionOf ? revisionItem(declaration, items) : null;
          Artifacts.register(registry, { id: declaration.id, name: declaration.name,
            lineage: revision ? { ...revision.artifact.lineage } : { step: step.ref, participant: OWNER_PARTICIPANT, id: declaration.id },
            source: { step: step.ref, participant: OWNER_PARTICIPANT, visit: entry.visit }, answerRef: textRef, pointer: declaration.pointer,
            inputs: items.filter((item) => item.artifact).map((item) => item.artifact), description: declaration.description });
        });
        // A text document: the owner's text is the approved text. A changed text is a new version of the line, by the user.
        // A changed text is a new version of the line, by the user.
        let approved = null;
        if (document?.kind === 'read') {
          approved = { id: document.id };
          if (verdict.text !== document.text) {
            const source = plan.find((item) => item.ref === step.document);
            const declared = (outputOf(source, source.models[0])?.artifacts || [])[0];
            const lineage = declared ? documentLineage(source, declared) : { step: source.ref, participant: source.models[0].id, id: document.id };
            const previous = Artifacts.latest(registry, lineage);
            Artifacts.register(registry, { id: document.id, name: document.name, lineage,
              source: { step: step.ref, participant: OWNER_PARTICIPANT, visit: entry.visit }, answerRef: textRef, pointer: '',
              inputs: previous ? [{ lineage: { ...previous.lineage }, source: { ...previous.source } }] : [], description: '' });
          }
        }
        entry.owner = { text: ownerText, textRef, ...(verdict.file ? { file: verdict.file } : {}), ...(approved ? { approved } : {}) };
        emit('custom_owner', { step: step.index, ref: step.ref, visit: entry.visit, accepted: true, reason: null });
        await checkpointNow('judge', { pendingOwner: null });
        return entry.owner;
      }
    }

    // The End window (Basic «Шаг End»): its sources are the run's `end` (ready, by BasicSchema.endSources); without it the last
    // round with accepted answers. A source gives one item per accepted answer: the document of that answer (the last valid
    // version of its line, a revision by the owner included) when there is one, else the cleaned answer. `artifact` names one document.
    function endSourcesNow() {
      if (Array.isArray(end)) return end;
      const last = results.slice().reverse().find((item) => item.step.kind === 'round' && acceptedOf(item).length > 0);
      return last ? [{ step: last.step.ref }] : [];
    }
    // The human name of a participant in the End window: its label in the schema, else the provider name, else its id.
    function participantLabelOf(stepRef, participantId) {
      const raw = (Array.isArray(steps) ? steps : []).find((item) => item && item.ref === stepRef);
      const model = (raw?.models || []).find((item) => item && typeof item === 'object' && (item.id ?? item.name) === participantId);
      if (typeof model?.label === 'string' && model.label.trim()) return model.label.trim();
      if (typeof model?.name === 'string' && model.name.trim()) return model.name;
      // A version the owner wrote (an edit of a document) is the User's.
      return participantId === OWNER_PARTICIPANT ? 'User' : participantId;
    }
    function endItems() {
      const documents = Artifacts.finalDocuments(steps, registry.entries);
      const items = [];
      endSourcesNow().forEach((source) => {
        const entry = currentOf(source.step);
        if (!entry) return;
        acceptedOf(entry).filter((answer) => !source.participant || answer.participant === source.participant).forEach((answer) => {
          const heads = source.artifact
            ? registry.entries.filter((item) => item.id === source.artifact).map((item) => Artifacts.latest(registry, item.lineage))
            : documents;
          const lines = new Map(heads.filter(Boolean).map((head) => [Artifacts.lineKey(head.lineage), head]));
          const own = [...lines.values()].filter((head) => (head.lineage.step === entry.step.ref || head.source.step === entry.step.ref)
            && (head.lineage.participant === answer.participant || head.source.participant === answer.participant));
          if (own.length) {
            own.forEach((head) => items.push({ step: entry.step.ref, participant: answer.participant, label: participantLabelOf(entry.step.ref, answer.participant), title: head.name || stepLabel(entry.step),
              version: registry.entries.filter((item) => Artifacts.lineKey(item.lineage) === Artifacts.lineKey(head.lineage)).length,
              text: contentOf(restoredText(head.content.answerRef, `документ «${head.name || head.id}»`), head.content.pointer, `шаг «${entry.step.ref}»`) }));
          } else if (!source.artifact) {
            items.push({ step: entry.step.ref, participant: answer.participant, label: participantLabelOf(entry.step.ref, answer.participant), title: stepLabel(entry.step), version: entry.visit, text: Output.cleanAnswer(answer.text) });
          }
        });
      });
      return items;
    }

    // The step in progress: on Stop its accepted answers are kept like those of finished steps.
    let current = null;
    let pos = 0; // the pointer (pc): the position of the step the run is at
    let resumePoint = null; // the step that the saved state was in: its visit, phase, outcome and owner

    // Resume (8.3): the saved state is taken back as it was. The steps are the ones the caller gives (the saved schema);
    // the finished steps are not sent again, the accepted answers of the interrupted visit stay, the validity is restored, not reset.
    // Texts come back through getText. A state saved by an older version may hold fields that no longer exist (the counters of
    // transitions, the stack, the feedback, the dependencies, the routes, a route or an applied transition): they are ignored.
    const pointAt = (ref) => plan.findIndex((item) => item.ref === ref);
    const restoredText = (ref, where) => {
      const value = getText(ref);
      if (value === undefined || value === null) throw new EngineError('missing_content', where, `текст ответа «${ref}» не найден`);
      return value;
    };
    const restoredOutcome = (saved = {}) => Object.fromEntries(Object.entries(saved).map(([id, item]) => [id, {
      ...item, text: item.ok ? restoredText(item.textRef, `участник «${id}»`) : '' }]));
    const restoredOwner = (saved) => ({
      ...(saved.binary
        ? { binary: true, file: saved.file, textRef: null, text: '' }
        : { text: restoredText(saved.textRef, 'ответ User'), textRef: saved.textRef, ...(saved.file ? { file: saved.file } : {}) }),
      ...(saved.approved ? { approved: { id: saved.approved.id } } : {})
    });
    function restoreRun(saved) {
      if (!isPlain(saved)) throw new EngineError('resume_invalid', 'resume', 'состояние для продолжения: объект снимка');
      // A complete checkpoint holds every field of the state (V07). A missing `pc` would read as "the run is over" and end the
      // run with no work done, so a partial snapshot is refused, not guessed.
      const lacking = [
        ...['visits', 'decisions'].filter((field) => !isPlain(saved[field])),
        ...['results'].filter((field) => !Array.isArray(saved[field])),
        ...('pc' in saved ? [] : ['pc'])
      ];
      if (lacking.length) throw new EngineError('resume_invalid', 'resume', `в снимке состояния нет полей: ${lacking.join(', ')}`);
      ['visits', 'decisions'].forEach((field) => { state[field] = isPlain(saved[field]) ? JSON.parse(JSON.stringify(saved[field])) : {}; });
      ownerAnswers.push(...(Array.isArray(saved.ownerAnswers) ? saved.ownerAnswers : []));
      // A list (an old snapshot) is no bindings: the chats are taken from the next reply of each participant.
      chatBindings = isPlain(saved.chatBindings) ? JSON.parse(JSON.stringify(saved.chatBindings)) : {};
      registry.entries.push(...(Array.isArray(saved.artifacts) ? saved.artifacts : []).map((entry) => ({ ...entry, lineage: { ...entry.lineage }, source: { ...entry.source }, content: { ...entry.content } })));
      (Array.isArray(saved.results) ? saved.results : []).forEach((item) => {
        const step = plan[pointAt(item.stepRef)];
        if (!step) throw new EngineError('resume_mismatch', `шаг «${item.stepRef}»`, 'шага сохранённого состояния нет в схеме продолжения');
        const entry = { step, visit: item.visit, outcome: restoredOutcome(item.outcome), skipped: Boolean(item.skipped), valid: item.valid !== false };
        if (item.owner) entry.owner = restoredOwner(item.owner);
        results.push(entry);
      });
      if (saved.pendingOwner && typeof saved.pendingOwner === 'object') {
        resumePendingOwner = { ...saved.pendingOwner };
      }
      endShown = saved.endShown === true;
      const at = saved.pc == null ? -1 : pointAt(saved.pc);
      if (saved.pc != null && at < 0) throw new EngineError('resume_mismatch', `шаг «${saved.pc}»`, 'шага сохранённого состояния нет в схеме продолжения');
      pos = at < 0 ? plan.length : at;
      // An open End window (pendingOwner kind end): no step runs; the snapshot, its pointer included, stays as it was saved,
      // and the stop reason of the run is the one the window was opened with.
      if (resumePendingOwner?.kind === 'end') {
        windowFrozen = { ...JSON.parse(JSON.stringify(saved)), pendingOwner: null };
        pos = plan.length;
        // The step that was in progress at the stop keeps its accepted answers for the window's items (as after a live stop).
        const stopped = saved.current;
        if (stopped && stopped.active && at >= 0 && stopped.stepRef === saved.pc) {
          const entry = { step: plan[at], visit: stopped.visit, outcome: restoredOutcome(stopped.outcome), skipped: false, valid: stopped.valid !== false };
          if (stopped.owner) entry.owner = restoredOwner(stopped.owner);
          if (acceptedOf(entry).length || entry.owner) results.push(entry);
        }
        stopReason = resumePendingOwner.stopReason || stopReason;
        stopDetail = resumePendingOwner.stopDetail || stopDetail;
      }
      const cur = saved.current;
      if (cur && cur.active && at >= 0 && cur.stepRef === saved.pc) {
        const unsent = new Set([
          ...(Array.isArray(cur.cancelled) ? cur.cancelled : []),
          ...(Array.isArray(state.decisions[`unsent@${cur.stepRef}@${cur.visit}`]) ? state.decisions[`unsent@${cur.stepRef}@${cur.visit}`] : [])
        ]);
        const pending = (Array.isArray(cur.pending) ? cur.pending : []).filter((item) => !unsent.has(item.participantId));
        resumePoint = { index: at, visit: cur.visit, phase: cur.phase, pending, outcome: restoredOutcome(cur.outcome),
          valid: cur.valid !== false,
          owner: cur.owner ? restoredOwner(cur.owner) : null };
      }
    }
    // A request that may have been sent before the reload has no known answer: the owner decides, and the request is never
    // sent again on its own. The accepted answers of the visit stay. Resend is a new attempt; skip is recorded for it only.
    async function settleUnknown(step, entry, pending = []) {
      const unsent = new Set([
        ...(Array.isArray(state.decisions[`unsent@${step.ref}@${entry.visit}`]) ? state.decisions[`unsent@${step.ref}@${entry.visit}`] : [])
      ]);
      let items = pending.filter((item) => !entry.outcome[item.participantId]?.ok && !unsent.has(item.participantId));
      if (!items.length) return;
      // Until the owner decides, the requests stay in flight: a Stop keeps them unknown in the saved state.
      const markInFlight = () => {
        inFlight = items.map((item) => ({ participantId: item.participantId, attempt: item.attempt, phase: 'answer', stepRef: step.ref, visit: entry.visit }));
      };
      const waitId = `wait_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      markInFlight();
      // The answer a participant gave before: a read of its chat must not take it for the answer of the unknown request (V03).
      const previousAnswerOf = (participantId) => {
        for (let at = results.length - 1; at >= 0; at -= 1) {
          const outcome = results[at].outcome?.[participantId];
          if (outcome?.ok && outcome.text) return outcome.text;
        }
        return '';
      };
      for (;;) {
        const canCheck = typeof checkUnknown === 'function' || typeof optionsSettleUnknown === 'function';
        const choices = canCheck ? ['check', 'resend', 'skip'] : ['resend', 'skip'];
        let choice;
        let checkedAnswers = null;
        if (typeof optionsSettleUnknown === 'function') {
          const res = await ownerWait(() => optionsSettleUnknown({ stepRef: step.ref, visit: entry.visit, items: items.map((item) => ({ participantId: item.participantId, attempt: item.attempt })), choices }), { waitId, kind: 'unknown', stepRef: step.ref, visit: entry.visit, outcomeOf: (r) => (typeof r === 'object' && r?.choice ? r.choice : r) });
          if (typeof res === 'object' && res !== null) {
            choice = res.choice;
            checkedAnswers = res.checkedAnswers || null;
          } else {
            choice = res;
          }
        } else if (typeof resolveUnknown === 'function') {
          choice = await ownerWait(() => resolveUnknown({ stepRef: step.ref, visit: entry.visit, items: items.map((item) => ({ participantId: item.participantId, attempt: item.attempt })), choices }), { waitId, kind: 'unknown', stepRef: step.ref, visit: entry.visit, outcomeOf: (r) => (typeof r === 'object' && r?.choice ? r.choice : r) });
        }
        if (choice === null) throw new StopRun('stopped');
        if (!choices.includes(choice)) throw new StopRun('no_decision', `шаг «${step.ref}»: нет решения о неизвестном ответе (${canCheck ? 'проверить, ' : ''}отправить заново или пропустить)`);
        if (choice === 'check') {
          // A read only: nothing is sent. A found answer is judged like any reply; the others stay unknown and the owner decides again.
          const foundNow = {};
          for (const item of items) {
            const model = step.models.find((candidate) => candidate.id === item.participantId);
            if (!model) continue;
            let read;
            if (checkedAnswers && checkedAnswers[model.id]) {
              read = { ok: true, status: 'found', text: checkedAnswers[model.id] };
            } else if (typeof checkUnknown === 'function') {
              read = await ownerWait(() => checkUnknown({ participantId: model.id, modelName: model.name, transportRequestId: null, excludeText: previousAnswerOf(model.id) }), { kind: 'unknown', stepRef: step.ref, visit: entry.visit, outcomeOf: () => 'checked' });
            } else {
              read = { ok: false, status: 'chat_unavailable', text: '' };
            }
            emit('custom_unknown_check', { step: step.index, label: stepLabel(step), participant: model.id, attempt: item.attempt, status: read?.status || 'chat_unavailable', reason: read?.reason || null });
            if (read?.ok && read.status === 'found' && text(read.text)) {
              foundNow[model.id] = { text: read.text, status: 'SUCCESS', attribution: 'checked', transportRequestId: '' };
            }
          }
          const foundModels = step.models.filter((model) => foundNow[model.id]);
          if (!foundModels.length) continue;
          inFlight = [];
          for (const model of foundModels) {
            const result = foundNow[model.id];
            const item = items.find((it) => it.participantId === model.id);
            const verdict = judge(result, accept, checkFor(step, model));
            entry.outcome[model.id] = { ...verdict, model: model.name, participant: model.id, status: 'SUCCESS', attempt: item.attempt, transportRequestId: '', recoveredBy: 'check' };
            let answerRef = null;
            if (verdict.ok) {
              answerRef = putText(verdict.text);
              entry.outcome[model.id].textRef = answerRef;
            }
            const existingEntry = history.find((h) => h.ref === step.ref && h.participant === model.id && h.attempt === item.attempt && h.visit === entry.visit) || {
              step: step.index, ref: step.ref, kind: step.kind, label: stepLabel(step), model: model.name, participant: model.id, attempt: item.attempt,
              phase: 'answer', visit: entry.visit
            };
            Object.assign(existingEntry, {
              state: 'done', finishedAt: Date.now(), answer: text(result.text), accepted: verdict.ok, reason: verdict.reason || '',
              status: 'SUCCESS', recoveredBy: 'check', ...(answerRef ? { answerRef } : {})
            });
            if (typeof onResponse === 'function') onResponse(existingEntry);
          }
          await checkpointNow('judge');
          items = items.filter((item) => !entry.outcome[item.participantId]?.ok);
          if (!items.length) { await checkpointNow('decision', { pendingOwner: null }); return; }
          markInFlight();
          continue;
        }
        inFlight = [];
        await checkpointNow('decision', { pendingOwner: null });
        const models = step.models.filter((model) => items.some((item) => item.participantId === model.id));
        models.forEach((model) => {
          const item = items.find((candidate) => candidate.participantId === model.id);
          entry.outcome[model.id] = { ok: false, reason: choice === 'skip' ? 'skipped' : 'unknown', text: '', model: model.name, participant: model.id, attempt: item.attempt || 0, status: '', transportRequestId: '' };
        });
        if (choice === 'resend') await execute(step, models, entry.outcome, Math.max(...items.map((item) => item.attempt || 0)) + 1, { trigger: 'user_resend', triggerReason: 'resend_unknown' });
        return;
      }
    }

    let endOwed = false; // the End window opens after the steps (Basic «Шаг End»)
    try {
      if (resume) restoreRun(resume);
      // A finished run (no step left) gets its End window on resume only when the snapshot says the End was not shown yet.
      endOwed = typeof provideEnd === 'function' && (!(resume && pos >= plan.length) || resumePendingOwner?.kind === 'end' || resume.endShown === false);
      while (pos < plan.length) {
        const step = plan[pos];
        const key = refKey(step);
        const resumed = resumePoint && resumePoint.index === pos ? resumePoint : null;
        resumePoint = null;
        if (resumed) {
          // The visit goes on: it is not a new execution, so its visit number is kept.
          activeVisit = resumed.visit;
        } else {
          // Every input of the step is resolved before its first request: a missing required one sends nothing, and
          // a revision whose source an author did not get stops the step (its line would be unknown).
          step.models.forEach((model) => {
            const items = inputFor(step, specOf(step, model), { model });
            (outputOf(step, model)?.artifacts || []).forEach((declaration) => {
              if (declaration.revisionOf && !revisionItem(declaration, items)) {
                throw new StopRun('missing_input', `ревизия «${declaration.id}»: участник «${model.id}» не получил версию, которую она дорабатывает; шаг «${step.ref}» не отправлен`);
              }
            });
          });
          // A new execution of the step is a new visit; a technical retry is not.
          state.visits[key] = (state.visits[key] || 0) + 1;
          activeVisit = state.visits[key];
        }
        const decidedKey = `${key}@${activeVisit}`;
        const outcome = resumed ? resumed.outcome : {};
        const entry = { step, visit: activeVisit, outcome, skipped: false, valid: resumed ? resumed.valid : true };
        if (resumed?.owner) entry.owner = resumed.owner;
        current = entry;
        if (resumed) {
          emit('custom_step_resumed', { step: step.index, ref: step.ref, stepKind: step.kind, kind: step.kind, label: stepLabel(step), visit: activeVisit });
        } else {
          emit('custom_step_start', { step: step.index, ref: step.ref, stepKind: step.kind, kind: step.kind, label: stepLabel(step), visit: activeVisit, startedAt: Date.now() });
        }
        if (step.kind === 'owner') {
          // The owner's answer is asked until it is accepted; an accepted one (also one found after a reload) is not asked again.
          if (!entry.owner) await ownerAnswer(step, entry);
          emit('custom_step_end', { step: step.index, ref: step.ref, stepKind: step.kind, kind: step.kind, label: stepLabel(step), visit: entry.visit, outcome: 'completed', skipped: false, accepted: entry.owner ? 1 : 0, failed: entry.owner ? 0 : 1, endedAt: Date.now() });
          results.push(entry);
          pos += 1;
          current = null;
          continue;
        }
        if (resumed) await settleUnknown(step, entry, resumed.pending);
        // The participants that were never sent (a reload in the middle of a step) are sent now; a sent one is not sent again.
        const never = step.models.filter((model) => !outcome[model.id]);
        if (never.length) await execute(step, never, outcome, 1, resumed ? { trigger: 'resume_unsent', triggerReason: 'resumed_after_stop' } : null);
        const last = step === plan[plan.length - 1];
        // A visit whose decision is saved, or that has passed its decision (asks), is not asked again.
        const decided = Boolean(resumed) && (resumed.phase === 'asks' || state.decisions[decidedKey] !== undefined);
        if (decided) entry.skipped = state.decisions[decidedKey] === 'skip';
        if (!decided) {
          for (;;) {
            const accepted = step.models.filter((model) => outcome[model.id]?.ok).map((model) => model.id);
            const failed = step.models.filter((model) => !outcome[model.id]?.ok).map((model) => model.id);
            // The round waits for the answers of all its participants.
            const required = step.models.length;
            const enough = !failed.length;
            // An owner approval (owner: approve) is asked after the step in every mode, also on the last step.
            const approve = step.approve === true;
            emit('custom_step', { step: step.index, label: stepLabel(step), accepted: accepted.length, failed: failed.length, required, approve });
            if (enough && !semiAuto && !approve) break;
            if (enough && semiAuto && last && !failed.length && !approve) break;
            // run.onNoAnswer "skip": the owner is not asked. The participants without an answer are skipped (the accepted answers go on);
            // a step with no accepted answer stops the run. A step with an owner approval keeps its question.
            if (onNoAnswer === 'skip' && !enough && !approve) {
              if (!accepted.length) throw new StopRun('no_answer', `шаг «${step.ref}»: нет принятых ответов; без ответа: ${failed.join(', ')}`);
              state.decisions[decidedKey] = 'continue';
              await checkpointNow('decision', { pendingOwner: null });
              emit('custom_decision', { step: step.index, action: 'skip_participant', auto: true, skipped: failed });
              break;
            }
            // Without every answer "continue" is not offered: the owner repeats, skips the participants without an answer
            // (the accepted answers stay), skips the whole step (it passes nothing on) or stops the step.
            const canWait = !enough && typeof reread === 'function';
            const choices = enough ? ['continue', ...(failed.length ? ['retry'] : []), 'stop'] : ['retry', 'skip_participant', 'skip', 'stop', ...(canWait ? ['wait'] : [])];
            const waitId = `wait_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            const failedModels = step.models.filter((model) => failed.includes(model.id));
            const nextTry = Math.max(0, ...failed.map((id) => outcome[id]?.attempt || 0)) + 1;
            const found = {};
            // The answers found on the pages are judged like any reply; nothing is sent for them.
            const takeFound = async () => {
              const models = failedModels.filter((model) => found[model.id] && !outcome[model.id]?.ok);
              if (!models.length) return;
              prefetched = Object.fromEntries(models.map((model) => [model.id, found[model.id]]));
              await execute(step, models, outcome, nextTry, { trigger: 'page_reread', triggerReason: 'user_wait' });
            };
            let action = null;
            let auto = '';
            if (typeof decide === 'function') {
              const control = new AbortController();
              let watched = null;
              action = await ownerWait(() => {
                const asked = Promise.resolve().then(() => decide({ step: step.index, label: stepLabel(step), accepted, failed, choices, last, required, approve,
                  reasons: Object.fromEntries(failed.map((id) => [id, outcome[id]?.reason || ''])),
                  details: Object.fromEntries(failed.map((id) => [id, outcome[id]?.detail || ''])),
                  ...(canWait ? { signal: control.signal, timeoutMs: decisionTimeoutMs } : {}) }));
                if (!canWait) return asked;
                // The window stays open while the pages are watched: the answers or the time end it.
                watched = watchAnswers(step, failedModels, nextTry, decisionTimeoutMs, control.signal, found);
                return Promise.race([asked, watched.then((end) => {
                  if (end === 'stopped') return asked;
                  auto = end;
                  return end === 'found' ? 'resume' : 'skip_participant';
                })]).finally(() => control.abort());
              }, { waitId, kind: 'decision', stepRef: step.ref, visit: entry.visit, outcomeOf: (res) => (res === 'continue' ? 'approved' : res?.action || res) })
                .finally(() => control.abort());
              await watched;
              // «Wait»: the pages are watched for the chosen time; without the answer the participant is skipped.
              if (canWait && (action === 'wait' || action?.action === 'wait')) {
                const minutes = Number(action?.minutes) > 0 ? Number(action.minutes) : decisionTimeoutMs / 60000;
                emit('custom_decision', { step: step.index, action: 'wait', minutes });
                auto = await ownerWait(() => watchAnswers(step, failedModels, nextTry, Math.min(minutes * 60000, DECISION_TIMEOUT_MS), null, found),
                  { waitId: `${waitId}_w`, kind: 'decision', stepRef: step.ref, visit: entry.visit, outcomeOf: (end) => end });
                action = auto === 'found' ? 'resume' : 'skip_participant';
              }
              await takeFound();
              if (action === 'resume') { await checkpointNow('decision', { pendingOwner: null }); continue; }
              // The skip decided by the time keeps the answers that came meanwhile.
              if (auto && action === 'skip_participant') {
                const now = step.models.filter((model) => outcome[model.id]?.ok).map((model) => model.id);
                accepted.splice(0, accepted.length, ...now);
                failed.splice(0, failed.length, ...step.models.map((model) => model.id).filter((id) => !now.includes(id)));
                if (!failed.length) continue;
              }
            }
            // The fallback "the answers go on" holds only when every answer is accepted and no approval is asked.
            if (!choices.includes(action)) { if (enough && !approve) break; throw new StopRun('no_decision'); }
            // Skipping the participants without an answer goes on with the accepted answers; with none it is the whole step.
            const skipParticipants = action === 'skip_participant' && accepted.length > 0;
            const effective = action === 'skip_participant' && !skipParticipants ? 'skip' : action;
            // A decision that ends the step is saved before the checkpoint: a reload does not ask it again.
            if (skipParticipants) state.decisions[decidedKey] = 'continue';
            else if (effective === 'continue' || effective === 'skip') state.decisions[decidedKey] = effective;
            if (typeof decide === 'function') await checkpointNow('decision', { pendingOwner: null });
            emit('custom_decision', { step: step.index, action, ...(auto ? { auto: true, skipped: failed.slice() } : {}) });
            if (effective === 'continue' || skipParticipants) break;
            if (effective === 'stop') throw new StopRun('stopped');
            if (effective === 'skip') { entry.skipped = true; break; }
            const firstAttempt = Math.max(0, ...failed.map((id) => outcome[id]?.attempt || 0)) + 1;
            await execute(step, step.models.filter((model) => failed.includes(model.id)), outcome, firstAttempt, { trigger: 'user_retry', triggerReason: 'user_decision' });
          }
        }
        if (typeof parseAsks === 'function' && typeof askOwner === 'function' && !entry.skipped) {
          const asks = acceptedOf(entry).flatMap((item) => parseAsks(item.text) || []);
          if (asks.length) {
            const waitId = `wait_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            ownerAnswers.push(...((await ownerWait(() => askOwner(asks, { step: step.index, label: stepLabel(step) }), { waitId, kind: 'asks', stepRef: step.ref, visit: entry.visit, outcomeOf: () => 'answered' })) || []));
            await checkpointNow('asks', { pendingOwner: null });
          }
        }
        // The end of the round: after the decision of the owner and after ASK.
        emit('custom_step_end', { step: step.index, ref: step.ref, stepKind: step.kind, kind: step.kind, label: stepLabel(step), visit: entry.visit, outcome: entry.skipped ? 'skipped' : 'completed', skipped: entry.skipped === true,
          accepted: step.models.filter((model) => outcome[model.id]?.ok).length, failed: step.models.filter((model) => !outcome[model.id]?.ok).length, endedAt: Date.now() });
        results.push(entry);
        pos += 1;
        current = null;
        // run.stopMarks: a mark at the start of a line of an accepted answer stops the run after this step, which is kept.
        // The owner steps and the skipped steps have no answers to check.
        if (stopMarks.length && step.kind !== 'owner' && !entry.skipped) {
          for (const model of step.models) {
            const hit = outcome[model.id]?.ok ? findStopMark(outcome[model.id].text, stopMarks) : null;
            if (hit) throw new StopRun('stop_mark', `шаг «${step.ref}», участник «${model.id}»: ${hit.line.slice(0, 120)}`);
          }
        }
      }
    } catch (error) {
      if (current) {
        const step = current.step;
        const outcome = (error instanceof StopRun)
          ? (error.stopReason === 'stopped' ? 'stopped' : error.stopReason === 'cancelled' ? 'cancelled' : 'interrupted')
          : (error?.name === 'AbortError' || aborted() ? 'cancelled' : 'failed');
        const reason = (error instanceof StopRun) ? error.stopReason : (error?.message || String(error));
        emit('custom_step_interrupted', { step: step.index, ref: step.ref, stepKind: step.kind, kind: step.kind, label: stepLabel(step), visit: current.visit, outcome, reason, at: Date.now() });
      }
      if (!(error instanceof StopRun)) throw error;
      stopReason = error.stopReason;
      stopDetail = error.stopDetail || '';
      // The step in progress keeps its accepted answers (and its owner answer) when it was not kept yet.
      if (current && !results.includes(current) && (acceptedOf(current).length || current.owner)) results.push(current);
    }

    if (aborted() && stopReason === 'steps_done') stopReason = 'cancelled';
    if (endOwed) {
      // The window opens at any stop reason; Stop only closes it and the reason stays. Its state has no step in progress: the
      // pointer and the current step are put back before the closing checkpoint, so a stopped run stays resumable.
      // The snapshot as it stood at the stop (pointer, current step, accepted answers): the window keeps it and the closing checkpoint restores it.
      if (!windowFrozen) windowFrozen = JSON.parse(JSON.stringify(liveState('done')));
      const stoppedAt = pos;
      const stoppedCurrent = current;
      const items = endItems();
      pos = plan.length;
      current = null;
      try {
        await ownerWait(() => provideEnd({ items, stopReason, stopDetail }), { waitId: `wait_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          kind: 'end', stepRef: null, outcomeOf: () => 'closed', evenIfStopped: true, pendingFields: { stopReason, stopDetail } });
      } catch (error) {
        if (!(error instanceof StopRun)) throw error;
      } finally {
        pos = stoppedAt;
        current = stoppedCurrent;
      }
      endShown = true;
      windowFrozen.endShown = true;
      await checkpointNow('done', { pendingOwner: null });
      windowFrozen = null;
    } else {
      // No window is owed (no provideEnd, or the End was shown before): the End is settled for this snapshot.
      endShown = true;
      await checkpointNow('done');
    }
    emit('custom_end', { stopReason, stopDetail, steps: results.length });
    return {
      steps: results.map((entry) => ({ index: entry.step.index, ref: entry.step.ref, kind: entry.step.kind, label: stepLabel(entry.step), visit: entry.visit, valid: entry.valid, skipped: entry.skipped, outcome: entry.outcome, ...(entry.owner?.file ? { file: entry.owner.file } : {}) })),
      // The state of the run as plain data (ТЗ 7): the pointer, the visits and the decisions.
      state: liveState('done'),
      answers: inputFor({ input: 'previous' }, 'previous', { strict: false }).map((item) => item.text),
      history, ownerAnswers, stopReason, stopDetail, checkpointed: typeof checkpoint === 'function',
      artifacts: registry.entries.map((entry) => ({ ...entry, lineage: { ...entry.lineage }, source: { ...entry.source }, content: { ...entry.content } })),
      texts: Object.fromEntries(texts)
    };
  }

  // Before a run there is no exact prompt yet: the template shows what is known and marks the data
  // that will come from other models. Transport instructions are edited separately from the main request.
  const PLACEHOLDER = Object.freeze({
    previous: '‹ответы предыдущего шага появятся при запуске›',
    sources: '‹ответы выбранных этапов появятся при запуске›',
    all: '‹все принятые ответы предыдущих шагов появятся при запуске›'
  });
  const TRANSPORT_LINES = Object.freeze([
    'Предел длины ответа — по настройке модели или pipeline.',
    'Метка доставки создаётся транспортом; инструкцию можно изменить у модели.'
  ]);
  function previewPrompt({ task, steps = [], stepIndex = 0, modelName = '', participantId = null, semiAuto = false, askInstruction = '' }) {
    const plan = normalizeSteps(steps);
    const step = plan.find((item) => item.index === stepIndex) || plan[stepIndex];
    if (!step) return null;
    // A step the run would refuse, and an owner step (it sends nothing to a model), have no prompt to show.
    if (unexecutedOf(steps[stepIndex], stepIndex, { participants: participantId != null }) || step.kind === 'owner') return null;
    const model = step.models.find((item) => participantId != null
      ? (item.id ?? item.participantId ?? item.name) === participantId
      : item.name === modelName) || { name: modelName, extra: '' };
    const spec = specOf(step, model);
    const input = spec === 'none' || !plan.some((item) => item.index < step.index) ? []
      : [{ label: 'Вход', text: PLACEHOLDER[modeOf(spec)] || PLACEHOLDER.previous }];
    const prompt = buildPrompt({ task, step, model, input, inputMode: modeOf(spec), ownerAnswers: [],
      askInstruction: semiAuto ? askInstruction : '', output: outputOf(step, model) });
    const template = typeof model.promptTemplate === 'string' && model.promptTemplate.trim() ? model.promptTemplate
      : buildPrompt({ task: '{задача}', step, model, input: input.length ? [{ label: 'Вход', text: '{вход}' }] : [],
        inputMode: modeOf(spec), output: outputOf(step, model) });
    return { label: stepLabel(step), inputMode: modeOf(spec), prompt, template, transportLines: TRANSPORT_LINES.slice(),
      requestDiagnostics: requestDiagnostics({ model, hasInput: null }),
      instructions: { task: text(task), stepTask: model.task ?? step.task, extra: model.extra || '', askInstruction: askOf(model, semiAuto ? askInstruction : '') } };
  }

  const api = Object.freeze({ DECISION_TIMEOUT_MS, WAIT_POLL_MS, TASK_FULL_MAX_CHARS, taskReminderOf, EngineError, unexecutedOf, formatBlock, DEFAULT_ATTEMPTS, CORRECTION_TEMPLATE, STOP_TEXT, REASON_TEXT, resolveSetting, requestDiagnostics, PLACEHOLDER, TRANSPORT_LINES, buildPrompt, correctionPrompt, normalizeSteps, previewPrompt, findStopMark, run });
  root.CustomEngine = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
