// TheCycle C01: bridge to the finite Basic engine in main.
// This module does not dispatch by itself, persist storage, or schedule cycles.
// All external effects are injected; the caller owns durable state and transport.
(function initTheCycleBasicAdapter(root) {
  'use strict';

  class AdapterError extends Error {
    constructor(code, message, cause) {
      super(message || code);
      this.name = 'TheCycleAdapterError';
      this.code = code;
      if (cause) this.cause = cause;
    }
  }

  const fail = (code, message, cause) => new AdapterError(code, message, cause);
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const positiveInt = (value) => Number.isSafeInteger(value) && value > 0;
  const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
  const activeModels = (step) => (step.models || []).filter((model) => model.enabled !== false);

  function createBasicAdapter({
    schemaApi = root.BasicSchema || (typeof require === 'function' ? require('../basic-schema') : null),
    engine = root.CustomEngine || (typeof require === 'function' ? require('../custom-engine') : null),
    send, accept, journal, availableModels, isRole, roleText, reconcileTransport = null,
    // Optional, as in the Basic page: reread the model page for a missing answer; settings() gives {waitMinutes, skipNoAnswer}.
    reread = null, settings: runSettingsOf = null
  } = {}) {
    if (!schemaApi || !['validate', 'toCanvas', 'assemble', 'resolveRun'].every((key) => typeof schemaApi[key] === 'function') ||
        !engine || typeof engine.run !== 'function') {
      throw fail('BASIC_API_UNAVAILABLE');
    }
    if (![send, accept, journal].every((fn) => typeof fn === 'function')) {
      throw fail('MISSING_DEPENDENCY', 'send, accept and durable journal are mandatory');
    }
    if (!Array.isArray(availableModels) || !availableModels.length || !availableModels.every(nonempty)) {
      throw fail('MISSING_MODELS', 'Explicit available model list is mandatory');
    }
    const modelList = [...new Set(availableModels)];
    const active = new Map();

    // Conservative capabilities for main, not the unmerged PR3.
    const capabilities = Object.freeze({
      finiteBasic: true,
      automaticPolicy: true,
      checkpointBeforeDispatch: true,
      checkpointInsideBasic: false,
      resumeInsideBasic: false,
      independentParticipantChats: false,
      dynamicRoutes: false,
      unknownReconciliation: typeof reconcileTransport === 'function'
    });

    function validate(schema) {
      const errors = schemaApi.validate(schema);
      if (errors.length) return { ok: false, errors };
      const canvas = schemaApi.toCanvas(schema, {
        models: modelList,
        isRole: (role) => typeof isRole === 'function' && typeof roleText === 'function' && isRole(role)
      });
      if (canvas.errors.length) return { ok: false, errors: canvas.errors };
      const reject = (path, message) => errors.push({ path, message });
      const settings = schemaApi.resolveRun(schema);
      if (settings.policy !== 'auto') reject('run.policy', 'C01 supports auto only; manual owner interaction is not wired');
      if (!schema.steps.some((step) => step.kind === 'round' && activeModels(step).length)) {
        reject('steps', 'At least one enabled round is required');
      }
      if (Array.isArray(settings.stopMarks) && settings.stopMarks.length) reject('run.stopMarks', 'Circle не поддерживает метки остановки (run.stopMarks): уберите их из схемы');
      if (settings.repeat) reject('run.repeat', 'Circle не поддерживает повтор прогона (run.repeat): цикл повторяет сам Circle, уберите run.repeat');
      const hasFiles = (value) => value !== undefined && !(Array.isArray(value) && !value.length);
      let roundIndex = 0;
      for (const step of schema.steps) {
        if (step.kind === 'owner') {
          reject('steps.' + step.ref, 'Circle runs without the owner: remove the owner step (kind "owner") from the schema');
          continue;
        }
        if (step.kind !== 'round') continue;
        if (hasFiles(step.files)) reject('steps.' + step.ref + '.files', 'Circle не передаёт файлы (step.files): уберите файлы из шага');
        if (step.chat === 'new') reject('steps.' + step.ref + '.chat', 'Circle не поддерживает новый чат в шаге (chat: "new"): уберите chat или поставьте "continue"');
        const seenNames = new Set();
        for (const model of activeModels(step)) {
          if (hasFiles(model.files)) reject('steps.' + step.ref + '.models.' + model.name + '.files', 'Circle не передаёт файлы (model.files): уберите файлы у участника');
          if (seenNames.has(model.name)) reject('steps.' + step.ref + '.models.' + model.name, 'Circle не поддерживает две роли одной модели в одном шаге: «' + model.name + '» повторяется');
          seenNames.add(model.name);
        }
        const input = step.input || (roundIndex++ === 0 ? 'none' : 'previous');
        // The counter must advance even when input is explicitly set.
        if (step.input) roundIndex += 1;
        // Basic drops only the pipeline-level defaults.roundTask on input:none; a task written
        // on the step or on the participant is kept. Refuse what Basic would silently drop.
        if (input === 'none' && nonempty(schema.defaults?.roundTask) &&
            activeModels(step).some((model) => model.settingsMode !== 'explicit' &&
              typeof model.task !== 'string' && typeof step.task !== 'string')) {
          reject('steps.' + step.ref + '.task', 'Basic drops defaults.roundTask on input:none; write the task on the step or the participant');
        }
      }
      return { ok: !errors.length, errors };
    }

    // Upper bound of the model requests of one execution: every enabled participant of every round,
    // once per attempt (execute runs Basic with maxAttempts 1, so a rejected answer is not resent). The one extra request
    // for an empty answer (freshTabRetry) is not counted here: it takes only what is left of maxCalls after the calls of the later steps.
    const ATTEMPTS = 1;
    function estimateCalls(schema, { resumeFrom = null } = {}) {
      const reused = resumeFrom ? resumeSnapshot(resumeFrom, schemaApi.assemble(clone(schema), { roleText: () => '' })).count : 0;
      let skip = reused;
      return (schema?.steps || []).filter((step) => step.kind === 'round')
        .reduce((sum, step) => (skip-- > 0 ? sum : sum + activeModels(step).length), 0) * ATTEMPTS;
    }

    // F6: принятые ответы неполного цикла не оплачиваются снова. Из отчёта прошлого цикла берётся начало плана, которое движок
    // уже прошёл: шаги до последнего целиком, последний шаг только если ответили все его участники. Остальное выполняется заново.
    function resumeSnapshot(report, plan) {
      const prior = Array.isArray(report?.steps) ? report.steps : [];
      const texts = new Map();
      const results = [];
      const visits = {};
      for (let index = 0; index < prior.length; index += 1) {
        const item = prior[index];
        const step = plan[index];
        if (!step || step.kind !== 'round' || item?.ref !== step.ref || item.skipped) break;
        const outcome = item.outcome || {};
        const answered = (value) => value?.ok === true && nonempty(value.text);
        const done = Object.values(outcome).some(answered) &&
          (index < prior.length - 1 || step.models.every((model) => answered(outcome[model.id ?? model.name])));
        if (!done) break;
        const saved = {};
        for (const [id, value] of Object.entries(outcome)) {
          const { text, ...rest } = value || {};
          if (answered(value)) {
            const ref = 'resume:' + index + ':' + id;
            texts.set(ref, text);
            saved[id] = { ...rest, textRef: ref };
          } else saved[id] = rest;
        }
        results.push({ stepRef: step.ref, index: step.index, visit: item.visit || 1, valid: item.valid !== false, skipped: false, outcome: saved });
        visits[step.ref ?? '#' + step.index] = item.visit || 1;
      }
      const next = plan[results.length];
      return { count: results.length, texts,
        snapshot: results.length ? { pc: next ? next.ref : null, visits, decisions: {}, results, ownerAnswers: [] } : null };
    }

    async function execute({ researchId, cycleId, runId, schema, task, maxCalls, maxPromptChars, signal, resumeFrom = null } = {}) {
      if (![researchId, runId, task].every(nonempty) || !positiveInt(cycleId) ||
          !positiveInt(maxCalls) || !positiveInt(maxPromptChars)) {
        throw fail('INVALID_RUN', 'researchId, runId, task, positive cycleId, maxCalls and maxPromptChars are required');
      }
      if (active.size) throw fail('RUN_ALREADY_ACTIVE', 'This adapter permits one active Basic run');
      const schemaCopy = clone(schema);
      const checked = validate(schemaCopy);
      if (!checked.ok) throw fail('INVALID_SCHEMA', schemaApi.describeErrors(checked.errors));
      const settings = schemaApi.resolveRun(schemaCopy);
      // The text of the «Custom» role is part of the recorded schema: the research keeps it where the page settings
      // differ (another browser after a restore, an edited pipeline).
      const recordedRoleText = (role, ref) => {
        const own = role === 'custom' ? schemaCopy.defaults?.roundPrompts?.[ref] : undefined;
        return typeof own === 'string' ? own.trim() : (roleText ? roleText(role, ref) : '');
      };
      const steps = schemaApi.assemble(schemaCopy, { roleText: recordedRoleText });
      // Match the shared answer limit when a participant has no own override.
      for (const step of steps) {
        for (const model of step.models) if (model.maxWords == null) model.maxWords = settings.maxWords;
      }
      const resumed = resumeFrom ? resumeSnapshot(resumeFrom, steps) : null;
      const texts = resumed ? new Map(resumed.texts) : null;
      let textSeq = 0;
      const aborter = new AbortController();
      const propagateAbort = () => aborter.abort();
      if (signal?.aborted) aborter.abort();
      signal?.addEventListener?.('abort', propagateAbort, { once: true });
      active.set(runId, aborter);
      let batchSeq = 0;
      let reservedCalls = 0;
      let blockedReason = null;
      const unresolved = new Set();
      const identity = { researchId, cycleId, runId };
      const persist = async (event) => {
        try {
          await journal(clone({ ...identity, ...event }));
        } catch (error) {
          aborter.abort();
          blockedReason = 'CHECKPOINT_FAILED';
          throw fail('CHECKPOINT_FAILED', 'Durable journal rejected a write', error);
        }
      };
      const stop = (reason) => {
        blockedReason = blockedReason || reason;
        aborter.abort();
        return fail(reason);
      };

      // Basic main catches ordinary send errors. Abort on an uncertain transport
      // outcome so its retry/next-step logic cannot dispatch a second request.
      async function guardedSend(models, prompts, meta) {
        if (aborter.signal.aborted) throw stop('CANCELLED');
        // B: the one extra request for an empty answer (a new tab) uses only the budget that is left: without it the request is
        // not made and the run goes on (the engine writes «повтор пропущен: бюджет» into the history). The reserve of the analyst
        // is outside maxCalls already.
        // The steps after the current one are paid first: the repeat must not take their calls.
        const laterCalls = meta?.freshRetry
          ? steps.filter((later, at) => later.kind === 'round' && at > meta.step).reduce((sum, later) => sum + activeModels(later).length * ATTEMPTS, 0) : 0;
        if (meta?.freshRetry && reservedCalls + models.length + laterCalls > maxCalls) throw Object.assign(new Error('retry_skipped'), { code: 'retry_skipped', reason: 'budget' });
        if (reservedCalls + models.length > maxCalls) throw stop('BUDGET_EXHAUSTED');
        const batchId = runId + ':batch:' + (++batchSeq);
        const request = { batchId, models: [...models], prompts, meta };
        await persist({ type: 'DISPATCH_INTENT', ...request, reservedCalls: reservedCalls + models.length });
        if (aborter.signal.aborted) {
          await persist({ type: 'NOT_SENT', batchId, reason: 'cancelled_before_dispatch' });
          throw stop('CANCELLED');
        }
        reservedCalls += models.length;
        unresolved.add(batchId);
        let response;
        try {
          response = await send(models, prompts, { ...meta, ...identity, batchId, signal: aborter.signal });
          // A missing response cannot prove non-delivery. Preserve the returned
          // evidence, but block automatic continuation if any outcome is unclear.
          // Only an absent item (or an explicit UNCERTAIN/unknown mark) leaves the outcome unknown. A
          // delivered failure (the request finished without a usable answer) is a "no answer" of that
          // model, as in Basic: the engine drops it and the batch is settled.
          const missing = models.filter((name) => {
            const item = response?.byModel?.[name];
            return !item || item.unknown === true || String(item.status || '').toUpperCase() === 'UNCERTAIN';
          });
          if (missing.length) {
            await persist({ type: 'DISPATCH_UNKNOWN', batchId, missing, response: response ?? null });
            stop('UNKNOWN_DISPATCH');
          } else {
            await persist({ type: 'DISPATCH_RESPONSE', batchId, response });
            unresolved.delete(batchId);
          }
          return response;
        } catch (error) {
          // Failed journal writes after dispatch must not be disguised as a
          // transport failure or a successful checkpoint.
          if (error?.code === 'CHECKPOINT_FAILED') throw error;
          // The transport has nothing to answer the extra request with (a replay of a journal): the batch is settled as not sent
          // and the run goes on without it.
          if (error?.code === 'retry_skipped') {
            reservedCalls -= models.length;
            unresolved.delete(batchId);
            await persist({ type: 'NOT_SENT', batchId, reason: 'retry_skipped:' + String(error.reason || '') });
            throw error;
          }
          // The error was raised before the transport was called (stale owner, abort before
          // the send, bridge failure): nothing left the page, so the batch is NOT_SENT.
          if (error?.notSent === true) {
            aborter.abort();
            blockedReason = blockedReason || 'NOT_SENT';
            reservedCalls -= models.length;
            unresolved.delete(batchId);
            await persist({ type: 'NOT_SENT', batchId, reason: String(error?.code || error?.message || error) });
            throw fail('NOT_SENT', 'Request was not sent: ' + String(error?.message || error), error);
          }
          aborter.abort();
          blockedReason = blockedReason || 'UNKNOWN_DISPATCH';
          await persist({ type: 'DISPATCH_UNKNOWN', batchId, reason: String(error?.message || error) });
          throw fail('UNKNOWN_DISPATCH', 'Transport outcome needs reconciliation', error);
        }
      }

      try {
        if (aborter.signal.aborted) throw fail('CANCELLED');
        await persist({ type: 'RUN_INTENT', schema: schemaCopy, task, maxCalls, maxPromptChars, ...(resumed?.count ? { reusedSteps: resumed.count } : {}) });
        // A participant without an answer is handled as in Basic: the page is read again, the time of the Basic settings
        // is waited, then the participant is skipped and the rounds go on without it. Nothing is sent again (ATTEMPTS = 1).
        // Without a reread callback the old behaviour stays: the run stops.
        const noAnswer = {};
        if (typeof reread === 'function') {
          const basic = (typeof runSettingsOf === 'function' ? runSettingsOf() : null) || {};
          const waitMinutes = Number(basic.waitMinutes) > 0 ? Number(basic.waitMinutes) : 20;
          Object.assign(noAnswer, {
            reread,
            onNoAnswer: basic.skipNoAnswer === true ? 'skip' : 'ask',
            decisionTimeoutMs: waitMinutes * 60000,
            decide: (request) => (request?.choices?.includes('wait') ? { action: 'wait', minutes: waitMinutes } : 'skip_participant')
          });
        }
        const result = await engine.run({
          task, steps, accept, send: guardedSend, signal: aborter.signal,
          maxAttempts: ATTEMPTS, freshTabRetry: true, maxPromptChars, semiAuto: false,
          runMaxWords: settings.maxWords, runStrictLength: settings.strictLength,
          decide: () => 'stop',
          ...(resumed?.snapshot ? { resume: resumed.snapshot,
            putText: (value) => { const ref = 'new:' + (++textSeq); texts.set(ref, value); return ref; },
            getText: (ref) => texts.get(ref) } : {}),
          ...noAnswer
        });
        if (blockedReason === 'CHECKPOINT_FAILED') throw fail('CHECKPOINT_FAILED');
        const allAccepted = result.steps.length === steps.length && result.steps.every((step, index) =>
          !step.skipped && steps[index].models.every((model) => step.outcome?.[model.id ?? model.name]?.ok === true));
        const status = unresolved.size ? 'UNKNOWN' :
          blockedReason === 'BUDGET_EXHAUSTED' ? 'BUDGET_EXHAUSTED' :
          aborter.signal.aborted || result.stopReason === 'cancelled' ? 'CANCELLED' :
          result.stopReason === 'steps_done' && allAccepted ? 'PIPELINE_COMPLETE' : 'PARTIAL';
        const report = clone({
          ...identity, status, stopReason: blockedReason || result.stopReason,
          basicStopReason: result.stopReason, reservedCalls, unresolvedBatchIds: [...unresolved],
          steps: result.steps, history: result.history, answers: result.answers,
          ownerAnswers: result.ownerAnswers
        });
        // A completed Basic run is never a claim of a verified research solution.
        await persist({ type: 'RUN_RESULT', report });
        return report;
      } catch (error) {
        if (error?.code !== 'CHECKPOINT_FAILED' && blockedReason !== 'CHECKPOINT_FAILED') {
          await persist({ type: 'RUN_ERROR', code: error?.code || 'ENGINE_ERROR',
            message: String(error?.message || error), unresolvedBatchIds: [...unresolved], reservedCalls });
        }
        throw error;
      } finally {
        signal?.removeEventListener?.('abort', propagateAbort);
        active.delete(runId);
      }
    }

    // Cancellation is local/best effort: the injected transport must honor signal.
    function cancel(runId) {
      const aborter = active.get(runId);
      if (!aborter) return false;
      aborter.abort();
      return true;
    }

    // Read-only reconciliation hook. It must not send a new model request.
    async function reconcile(request) {
      if (!nonempty(request?.runId) || !nonempty(request?.batchId)) throw fail('INVALID_RECONCILIATION');
      if (typeof reconcileTransport !== 'function') return { status: 'UNKNOWN' };
      const outcome = await reconcileTransport(clone(request));
      return clone(outcome ?? { status: 'UNKNOWN' });
    }

    return Object.freeze({ capabilities, validate, estimateCalls, execute, cancel, reconcile });
  }

  // S3 (№1): признак «ответ пришёл из новой вкладки» для ответа моста. openedBefore — модели, чья вкладка в прогоне уже была открыта
  // до этого запроса, openedAfter — после него (newPagesModels того же прогона). Новая вкладка — модель появилась в множестве именно этим запросом.
  function newTabByModel(models, openedBefore, openedAfter) {
    const before = new Set(openedBefore || []), after = new Set(openedAfter || []);
    return Object.fromEntries((models || []).map((model) => [model, after.has(model) && !before.has(model)]));
  }

  const api = Object.freeze({ createBasicAdapter, AdapterError, newTabByModel });
  root.TheCycleBasicAdapter = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
