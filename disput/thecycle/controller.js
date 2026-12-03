// TheCycle C03: deterministic outer controller over C01/C02.
// One bounded transition per tick; scheduling and real browser transport are C04.
// Fixed pipeline only. No LLM policy, no automatic replay of uncertain dispatch.
(function initTheCycleController(root) {
  'use strict';

  const str = (v) => typeof v === 'string' && v.trim().length > 0;
  const pos = (v) => Number.isSafeInteger(v) && v > 0;
  class ControllerError extends Error {
    constructor(code, message) {
      super(message || code);
      this.name = 'TheCycleControllerError';
      this.code = code;
    }
  }
  const fail = (code, message) => new ControllerError(code, message);

  // One rule "the cycle is technically complete": PIPELINE_COMPLETE, or PARTIAL that ended normally (steps_done) with no
  // unresolved batch where every non-skipped step has at least one accepted answer (a dropped participant does not stop the work).
  function isCycleSettled(report) {
    if (!report || (report.unresolvedBatchIds || []).length) return false;
    if (report.status === 'PIPELINE_COMPLETE') return true;
    if (report.status !== 'PARTIAL' || report.stopReason !== 'steps_done' || !Array.isArray(report.steps)) return false;
    const steps = report.steps.filter((step) => !step?.skipped);
    return steps.length > 0 && steps.every((step) =>
      Object.values(step.outcome || {}).some((v) => v?.ok === true && str(v.text)));
  }

  // A completed pipeline is not a mathematical solution. Until the verification
  // module exists, continue only from a complete technical result; otherwise pause.
  function fixedPolicy({ state, packet, report }) {
    if (state.stopRequested) return { action: 'PAUSE', reason: 'OWNER_STOP' };
    if (state.budget.usedCalls >= state.budget.maxCalls) return { action: 'PAUSE', reason: 'BUDGET_EXHAUSTED' };
    if (!packet || packet.status !== 'RECORDED_RESULT' ||
        !isCycleSettled(report) ||
        !pos(packet.usedCalls)) {
      return { action: 'PAUSE', reason: 'PARTIAL_OR_UNCERTAIN' };
    }
    return { action: 'CONTINUE', reason: 'FIXED_PIPELINE' };
  }

  function createController({ store, makeAdapter, loadPipeline, maxCallsPerCycle, maxPromptChars,
    ownerId = root.crypto?.randomUUID?.(), backupGate = null, resolveTask = null, policy = fixedPolicy,
    recoverReport = null } = {}) {
    if (!store || !['load', 'acquire', 'release', 'prepareRun', 'journalFor', 'getRun', 'getEvents',
      'getPacket', 'commitPacket', 'decide', 'requestStop', 'getOwnership'].every((key) => typeof store[key] === 'function') ||
      typeof makeAdapter !== 'function' || typeof loadPipeline !== 'function' ||
      !str(ownerId) || !pos(maxCallsPerCycle) || !pos(maxPromptChars) ||
      (resolveTask !== null && typeof resolveTask !== 'function') || typeof policy !== 'function' ||
      (recoverReport !== null && typeof recoverReport !== 'function') ||
      (backupGate && (!['assertCanStartCycle', 'requireCommit', 'persist'].every((key) => typeof backupGate[key] === 'function') || typeof store.acknowledgePacketBackup !== 'function'))) {
      throw fail('INVALID_CONTROLLER_DEPENDENCIES');
    }
    // ownerId must be unique per live controller instance, not shared across tabs.
    let busy = false;
    let live = null;
    let token = null;
    const safeState = (researchId) => store.load(researchId);
    const result = (state, outcome, extra = {}) => ({ state, outcome, ...extra });

    async function owned(researchId, takeoverEpoch = null) {
      if (token && token.researchId !== researchId) throw fail('CONTROLLER_OWNS_OTHER_RESEARCH');
      const next = await store.acquire({ researchId, ownerId, takeoverEpoch });
      token = next;
      return next;
    }

    async function releaseIfSettled(state) {
      if (token && token.researchId === state.researchId && !state.activeRunId &&
          ['PAUSED', 'COMPLETED'].includes(state.phase)) {
        await store.release(token);
        token = null;
      }
    }

    async function ensurePacketBackup(researchId, fence, state) {
      if (!backupGate || state.lastCommittedPacket === null) return state;
      const commitId = researchId + ':cycle:' + state.lastCommittedPacket;
      if (state.backupRequiredCycleId !== null && state.backupRequiredCycleId !== undefined) {
        await backupGate.requireCommit(researchId, commitId);
        await backupGate.persist(researchId, 'cycle');
        state = await store.acknowledgePacketBackup(fence, {
          expectedVersion: state.stateVersion, cycleId: state.lastCommittedPacket
        });
      }
      await backupGate.assertCanStartCycle(researchId, commitId);
      return state;
    }

    // One tick executes at most one Basic pipeline, or one state transition.
    // Scheduler must not call tick recursively or continuously while WAITING.
    async function tick(researchId) {
      if (!str(researchId)) throw fail('INVALID_RESEARCH');
      if (busy) return { outcome: 'BUSY' };
      busy = true;
      try {
        try { return await tickBody(researchId); }
        catch (error) {
          // Stop landed between reading the state and writing the transition: the version moved.
          // Nothing was sent at this point, so re-read once; a stopped research pauses instead of throwing.
          if (error?.code !== 'STALE_STATE' || !(await safeState(researchId)).stopRequested) throw error;
          return await tickBody(researchId);
        }
      } finally {
        busy = false;
      }
    }

    async function tickBody(researchId) {
      {
        let state = await safeState(researchId);
        if (['PAUSED', 'COMPLETED'].includes(state.phase) &&
            !(backupGate && state.backupRequiredCycleId !== null &&
              state.backupRequiredCycleId !== undefined)) {
          await releaseIfSettled(state);
          return result(state, state.phase);
        }
        const fence = await owned(researchId);
        state = await safeState(researchId);

        // A stopped run may still carry an unacknowledged committed packet.
        // Discharge its durable backup obligation before releasing ownership.
        if (['PAUSED', 'COMPLETED'].includes(state.phase)) {
          try { state = await ensurePacketBackup(researchId, fence, state); }
          catch (error) { return result(state, 'BACKUP_REQUIRED', {
            error: { code: error?.code || 'BACKUP_REQUIRED', message: String(error?.message || error) }
          }); }
          await releaseIfSettled(state);
          return result(state, state.phase);
        }
        if (state.phase === 'RECONCILE') {
          return result(state, 'RECOVERY_REQUIRED', { runId: state.activeRunId });
        }
        // INTENT/RUNNING without a live adapter means interruption. Do not
        // recreate it; explicit takeover/reconciliation is required.
        if (['INTENT', 'RUNNING'].includes(state.phase)) {
          return result(state, 'RECOVERY_REQUIRED', { runId: state.activeRunId });
        }
        if (state.phase === 'COMMIT') {
          // Answers received before a Stop or a reload are not paid for again: an unfinished report is rebuilt from them.
          const report = recoverReport && typeof store.recordRecoveredResult === 'function'
            ? await recoverReport({ state, store }) : null;
          if (report) {
            state = await store.recordRecoveredResult(fence, {
              expectedVersion: state.stateVersion, runId: state.activeRunId, report
            });
          }
          const committed = await store.commitPacket(fence, {
            expectedVersion: state.stateVersion, runId: state.activeRunId
          });
          let backedState = committed.state;
          if (backupGate) {
            try { backedState = await ensurePacketBackup(researchId, fence, committed.state); }
            catch (error) {
              return result(committed.state, 'BACKUP_REQUIRED', {
                packet: committed.packet, error: { code: error?.code || 'BACKUP_REQUIRED', message: String(error?.message || error) }
              });
            }
          }
          await releaseIfSettled(backedState);
          return result(backedState, 'PACKET_COMMITTED', { packet: committed.packet });
        }
        if (state.phase === 'EVALUATE') {
          if (backupGate) {
            try { state = await ensurePacketBackup(researchId, fence, state); }
            catch (error) { return result(state, 'BACKUP_REQUIRED', { error: {
              code: error?.code || 'BACKUP_REQUIRED', message: String(error?.message || error)
            } }); }
          }
          const packet = await store.getPacket(researchId, state.lastCommittedPacket);
          const events = packet ? await store.getEvents(researchId, packet.runId) : [];
          const report = events.find((row) => row.eventId === packet?.resultEventId)?.payload?.report;
          let decision;
          try { decision = await policy({ state, packet, report, store }); }
          catch (error) { decision = { action: 'PAUSE', reason: 'POLICY_ERROR' }; }
          let next;
          try {
            next = await store.decide(fence, { expectedVersion: state.stateVersion, action: decision.action, reason: decision.reason,
              pipelineRef: decision.pipelineRef, detail: decision.detail, finalStatus: decision.finalStatus, verificationRecord: decision.verificationRecord,
              ...(decision.finalPublication ? { finalPublication: decision.finalPublication } : {}) });
          } catch (error) {
            if (!['INVALID_DECISION_DETAIL', 'INVALID_FINAL_STATUS'].includes(error?.code)) throw error;
            decision = { action: 'PAUSE', reason: 'DECISION_RECORD_INVALID' };
            next = await store.decide(fence, { expectedVersion: state.stateVersion, action: 'PAUSE', reason: decision.reason });
          }
          await releaseIfSettled(next);
          return result(next, 'DECISION', { decision });
        }
        if (state.phase !== 'READY') throw fail('UNKNOWN_PHASE', state.phase);
        if (backupGate) {
          try { state = await ensurePacketBackup(researchId, fence, state);
            if (state.lastCommittedPacket === null) await backupGate.assertCanStartCycle(researchId); }
          catch (error) {
            return result(state, 'BACKUP_REQUIRED', { error: {
              code: error?.code || 'BACKUP_REQUIRED', message: String(error?.message || error)
            } });
          }
        }
        const remaining = state.budget.maxCalls - state.budget.usedCalls;
        if (state.stopRequested || !pos(remaining)) {
          const next = await store.decide(fence, { expectedVersion: state.stateVersion, action: 'PAUSE' });
          await releaseIfSettled(next);
          return result(next, 'PAUSED', { reason: state.stopRequested ? 'OWNER_STOP' : 'BUDGET_EXHAUSTED' });
        }

        // The repository/registry must supply a version-pinned schema. There
        // is no mutation of the fixed plan in C03. Missing schema fails closed.
        const pipeline = await loadPipeline(state.pipelineRef);
        if (!pipeline || pipeline.ref !== state.pipelineRef || !pipeline.schema) {
          const next = await store.decide(fence, { expectedVersion: state.stateVersion, action: 'PAUSE' });
          await releaseIfSettled(next);
          return result(next, 'PAUSED', { reason: 'PIPELINE_UNAVAILABLE' });
        }
        const adapter = makeAdapter({ journal: store.journalFor(fence), fence });
        if (!adapter || typeof adapter.validate !== 'function' || typeof adapter.execute !== 'function' ||
            typeof adapter.cancel !== 'function') throw fail('INVALID_ADAPTER');
        const checked = adapter.validate(pipeline.schema);
        if (!checked.ok) {
          const next = await store.decide(fence, { expectedVersion: state.stateVersion, action: 'PAUSE' });
          await releaseIfSettled(next);
          return result(next, 'PAUSED', { reason: 'INVALID_PIPELINE', errors: checked.errors });
        }
        // F6: после паузы PARTIAL_OR_UNCERTAIN цикл по той же схеме продолжается: принятые шаги прошлого цикла не отправляются заново.
        let resumeFrom = null, resumeCycle = null;
        if (state.lastDecision?.reason === 'PARTIAL_OR_UNCERTAIN' && state.lastCommittedPacket != null) {
          const prior = await store.getPacket(researchId, state.lastCommittedPacket);
          if (prior && prior.status === 'RECORDED_RESULT' && prior.pipelineRef === state.pipelineRef) {
            const events = await store.getEvents(researchId, prior.runId);
            const report = events.find((row) => row.eventId === prior.resultEventId)?.payload?.report;
            if (report && !isCycleSettled(report) && !(report.unresolvedBatchIds || []).length &&
                !['UNKNOWN', 'BUDGET_EXHAUSTED'].includes(report.status) && report.stopReason !== 'UNKNOWN_DISPATCH') {
              resumeFrom = report; resumeCycle = prior.cycleId;
            }
          }
        }
        // The remaining budget must cover the whole next cycle: pause before any request when it cannot.
        // reserveCalls: calls kept for what must follow this cycle (the analyst after a work cycle).
        const reserve = Number.isSafeInteger(pipeline.reserveCalls) && pipeline.reserveCalls > 0 ? pipeline.reserveCalls : 0;
        if (typeof adapter.estimateCalls === 'function') {
          const need = adapter.estimateCalls(pipeline.schema, { resumeFrom });
          if (pos(need) && (need > Math.min(remaining, maxCallsPerCycle) || need + reserve > remaining)) {
            const next = await store.decide(fence, { expectedVersion: state.stateVersion, action: 'PAUSE', reason: 'BUDGET_INSUFFICIENT_FOR_CYCLE' });
            await releaseIfSettled(next);
            return result(next, 'PAUSED', { reason: 'BUDGET_INSUFFICIENT_FOR_CYCLE', required: need, remaining });
          }
          // №17: перед каждым новым рабочим циклом остаток покрывает цикл, аналитика и резерв (holdCalls); досылка незавершённого цикла (resumeFrom) не проверяется.
          const hold = Number.isSafeInteger(pipeline.holdCalls) && pipeline.holdCalls > 0 ? pipeline.holdCalls : 0;
          if (pos(need) && hold && !resumeFrom && need + reserve + hold > remaining) {
            const next = await store.decide(fence, { expectedVersion: state.stateVersion, action: 'PAUSE', reason: 'BUDGET_RESERVE' });
            await releaseIfSettled(next);
            return result(next, 'PAUSED', { reason: 'BUDGET_RESERVE', required: need + reserve + hold, remaining });
          }
        }
        // Circle may construct a bounded task from already committed evidence.
        // Classic execution and G1 retain the original task by default.
        let task = state.task;
        if (resolveTask) {
          try {
            task = await resolveTask({ state, store, pipeline, resumeCycle });
            if (!str(task) || task.length > maxPromptChars) throw fail('CONTEXT_INVALID');
          } catch (error) {
            // P7-R2 (P6): a divergent primary answer that did not fit into the context: the pause carries references to the source evidence.
            const conflict = error?.code === 'CONFLICT_OUT_OF_CONTEXT' && Array.isArray(error.refs);
            const reason = conflict ? 'CONFLICT_OUT_OF_CONTEXT' : 'CONTEXT_UNAVAILABLE';
            const next = await store.decide(fence, conflict
              ? { expectedVersion: state.stateVersion, action: 'PAUSE', reason, detail: { errors: error.refs } }
              : { expectedVersion: state.stateVersion, action: 'PAUSE', reason });
            await releaseIfSettled(next);
            return result(next, 'PAUSED', { reason, error: String(error?.message || error), ...(conflict ? { errors: error.refs } : {}) });
          }
        }
        const cycleId = state.nextCycle;
        const runId = researchId + ':cycle:' + cycleId;
        const maxCalls = Math.min(remaining - reserve > 0 ? remaining - reserve : remaining, maxCallsPerCycle);
        const aborter = new AbortController();
        live = { researchId, runId, adapter, aborter };
        try {
          await store.prepareRun(fence, { expectedVersion: state.stateVersion, runId, cycleId,
            pipelineRef: state.pipelineRef, maxCalls });
          const report = await adapter.execute({ researchId, cycleId, runId, schema: pipeline.schema,
            task, maxCalls, maxPromptChars, signal: aborter.signal, ...(resumeFrom ? { resumeFrom } : {}) });
          const next = await safeState(researchId);
          // Never use the return value as authority for continuation: the
          // durable journal and packet commit must be observed in later ticks.
          return result(next, next.phase === 'RECONCILE' ? 'RECOVERY_REQUIRED' : 'RUN_RETURNED', { report });
        } catch (error) {
          const next = await safeState(researchId);
          // Stop moved the state version before prepareRun: nothing was sent, the research is paused.
          if (error?.code === 'STALE_STATE' && next.stopRequested && !next.activeRunId) {
            await releaseIfSettled(next);
            return result(next, 'PAUSED', { reason: 'OWNER_STOP' });
          }
          return result(next, next.activeRunId ? 'RECOVERY_REQUIRED' : 'RUN_REJECTED',
            { error: { code: error?.code || 'RUN_ERROR', message: String(error?.message || error) } });
        } finally {
          live = null;
        }
      }
    }

    // Stop is durable, then best-effort abort of the in-process transport.
    // A late response is journaled; it does not authorize a new cycle.
    async function stop(researchId) {
      const state = await store.requestStop(researchId);
      if (live?.researchId === researchId) {
        live.aborter.abort();
        live.adapter.cancel(live.runId);
      }
      if (!busy) await releaseIfSettled(state);
      return result(state, 'STOP_REQUESTED');
    }

    // Owner Stop whose request is already out: close the research as unresolved (the batch stays UNKNOWN, nothing
    // is resent) and release the transport, so a new research starts without a reload.
    async function closeStopped(researchId, reason = 'OWNER_STOP_UNRESOLVED') {
      if (!str(researchId)) throw fail('INVALID_RESEARCH');
      if (busy) return { outcome: 'BUSY' };
      busy = true;
      try {
        if (typeof store.abandonRun !== 'function') throw fail('CLOSE_NOT_SUPPORTED');
        const state = await safeState(researchId);
        if (!state.stopRequested || !state.activeRunId || !['RECONCILE', 'RUNNING', 'INTENT'].includes(state.phase)) {
          throw fail('CLOSE_NOT_ALLOWED');
        }
        const fence = await owned(researchId);
        const next = await store.abandonRun(fence, { expectedVersion: state.stateVersion, runId: state.activeRunId, reason });
        await releaseIfSettled(next);
        return result(next, 'RUN_CLOSED', { reason, runId: state.activeRunId });
      } finally { busy = false; }
    }

    // Owner Stop whose request is already out: pause. The run stays open for a later continuation, nothing is resent,
    // and the transport is freed so another research can start without a reload.
    async function suspend(researchId) {
      if (!str(researchId)) throw fail('INVALID_RESEARCH');
      if (busy) return { outcome: 'BUSY' };
      busy = true;
      try {
        if (typeof store.suspendRun !== 'function') throw fail('SUSPEND_NOT_SUPPORTED');
        let state = await safeState(researchId);
        if (!state.stopRequested || !state.activeRunId || !['RECONCILE', 'RUNNING', 'INTENT'].includes(state.phase)) {
          throw fail('SUSPEND_NOT_ALLOWED');
        }
        const fence = await owned(researchId);
        state = await safeState(researchId);
        const next = await store.suspendRun(fence, { expectedVersion: state.stateVersion, runId: state.activeRunId });
        token = null;
        return result(next, 'RUN_SUSPENDED', { runId: next.activeRunId });
      } finally { busy = false; }
    }

    // Ownership of a research whose transport is free (a suspended run), before its outcome is settled.
    async function claim(researchId) {
      if (!str(researchId)) throw fail('INVALID_RESEARCH');
      if (busy) return { outcome: 'BUSY' };
      busy = true;
      try {
        await owned(researchId);
        return result(await safeState(researchId), 'OWNERSHIP_ACQUIRED');
      } finally { busy = false; }
    }

    // Clears the Stop flag of a run whose outcome is settled, so that it commits and the research goes on.
    async function resumeRun(researchId) {
      if (busy) return { outcome: 'BUSY' };
      busy = true;
      try {
        if (typeof store.resumeRun !== 'function') throw fail('RESUME_NOT_SUPPORTED');
        const fence = await owned(researchId);
        const state = await safeState(researchId);
        const next = await store.resumeRun(fence, { expectedVersion: state.stateVersion, runId: state.activeRunId });
        return result(next, 'RESUMED');
      } finally { busy = false; }
    }

    async function raiseBudget(researchId, maxCalls) {
      if (busy) return { outcome: 'BUSY' };
      busy = true;
      try {
        if (typeof store.raiseBudget !== 'function') throw fail('BUDGET_CHANGE_NOT_SUPPORTED');
        const fence = await owned(researchId);
        const state = await safeState(researchId);
        const next = await store.raiseBudget(fence, { expectedVersion: state.stateVersion, maxCalls });
        return result(next, 'BUDGET_RAISED');
      } finally { busy = false; }
    }

    // Frees the transport ownership of a settled research (no active run, nothing left to back up) using the
    // same release as the ticks; never frees a run that needs recovery.
    async function releaseSettled(researchId) {
      if (busy || !token || token.researchId !== researchId) return false;
      const state = await safeState(researchId);
      if (state.backupRequiredCycleId !== null && state.backupRequiredCycleId !== undefined) return false;
      await releaseIfSettled(state);
      return token === null;
    }

    // F5: пауза PARTIAL_COMPLETE закрывается только владельцем: прогон завершается с лучшим результатом (PARTIAL).
    async function closePartial(researchId) {
      if (!str(researchId)) throw fail('INVALID_RESEARCH');
      if (busy) return { outcome: 'BUSY' };
      busy = true;
      try {
        const state = await safeState(researchId);
        if (state.phase !== 'PAUSED' || state.activeRunId || state.lastDecision?.reason !== 'PARTIAL_COMPLETE') throw fail('CLOSE_NOT_ALLOWED');
        const fence = await owned(researchId);
        // S5: итог частичного закрытия собирает код по знаниям; не загрузились — закрытие не блокируется, итога нет.
        let finalPublication;
        try {
          const K = root.TheCycleKnowledge || (typeof require === 'function' ? require('./knowledge.js') : null);
          if (K && state.lastCommittedPacket) finalPublication = K.composePartial(await K.load(store, state, state.lastCommittedPacket), state.ownerEvidence, K.currentTaskVersion(state));
        } catch (_) { finalPublication = undefined; }
        const next = await store.decide(fence, { expectedVersion: state.stateVersion, action: 'COMPLETE', reason: 'OWNER_CLOSED_PARTIAL',
          finalStatus: 'PARTIAL', ...(finalPublication ? { finalPublication } : {}), ...(state.lastDecision.detail ? { detail: state.lastDecision.detail } : {}) });
        await releaseIfSettled(next);
        return result(next, 'COMPLETED', { reason: 'OWNER_CLOSED_PARTIAL' });
      } finally { busy = false; }
    }

    // Recovery takeover is explicit. It fences the former writer, never
    // resends a request. A new controller with a distinct ownerId is required
    // to take over a crashed instance. C04 must verify provider quiescence.
    async function takeOver(researchId, previousEpoch) {
      if (busy || !pos(previousEpoch)) throw fail('TAKEOVER_NOT_ALLOWED');
      busy = true;
      try {
        await owned(researchId, previousEpoch);
        return result(await safeState(researchId), 'OWNERSHIP_ACQUIRED');
      } finally { busy = false; }
    }

    async function resume(researchId, options = {}) {
      // S1: ввод владельца проверяется до любых изменений.
      const K = root.TheCycleKnowledge || (typeof require === 'function' ? require('./knowledge.js') : null);
      const ownerInput = K ? K.normalizeOwnerInput(options?.ownerInput) : null;
      if (busy) return { outcome: 'BUSY' };
      busy = true;
      try {
        let state = await safeState(researchId);
        if (state.phase !== 'PAUSED' || state.activeRunId) throw fail('RESUME_NOT_ALLOWED');
        const fence = await owned(researchId);
        state = await safeState(researchId);
        // The store returns to the saved step: a recorded packet is evaluated again, otherwise a new cycle starts.
        // F7: после DECISION_FORMAT_INVALID сначала перечитывается сохранённый ответ. Пригоден — решение принимается без нового запроса.
        let reevaluate = false;
        if (state.lastDecision?.reason === 'DECISION_FORMAT_INVALID' && state.lastCommittedPacket !== null) {
          try {
            const packet = await store.getPacket(researchId, state.lastCommittedPacket);
            const events = packet ? await store.getEvents(researchId, packet.runId) : [];
            const report = events.find((row) => row.eventId === packet?.resultEventId)?.payload?.report;
            const probe = await policy({ state, packet, report, store });
            reevaluate = !!probe && probe.reason !== 'DECISION_FORMAT_INVALID' && probe.reason !== 'POLICY_ERROR';
          } catch (_) { reevaluate = false; }
        }
        let next;
        try { next = await store.decide(fence, { expectedVersion: state.stateVersion, action: 'RESUME', ...(reevaluate ? { reevaluate } : {}), ...(ownerInput ? { ownerInput } : {}), ...(options?.acceptTruncation === true ? { acceptTruncation: true } : {}) }); }
        catch (error) { await releaseIfSettled(state); throw error; }
        return result(next, 'RESUMED');
      } finally { busy = false; }
    }

    // No automatic settlement or invented transport evidence. Explicit
    // verified evidence is passed to the store by the integration layer.
    async function reconcile(researchId, resolution) {
      if (busy) return { outcome: 'BUSY' };
      busy = true;
      try {
        const fence = await owned(researchId);
        const state = await safeState(researchId);
        if (state.phase !== 'RECONCILE' || !state.activeRunId) throw fail('RECONCILIATION_NOT_ALLOWED');
        const args = { ...resolution, runId: state.activeRunId, expectedVersion: state.stateVersion };
        const next = resolution?.batchId ?
          await store.reconcileBatch(fence, args) : await store.settleInterruptedRun(fence, args);
        return result(next, 'RECOVERY_RECORDED');
      } finally { busy = false; }
    }

    // Human decision "continue without the batch": the unknown dispatch is abandoned (never resent) and the run commits as a partial packet.
    async function abandonUnknown(researchId, reason = 'UNKNOWN_ABANDONED_BY_OWNER') {
      if (busy) return { outcome: 'BUSY' };
      busy = true;
      try {
        if (typeof store.abandonUnknown !== 'function') throw fail('ABANDON_NOT_SUPPORTED');
        const state = await safeState(researchId);
        if (state.phase !== 'RECONCILE' || !state.activeRunId) throw fail('ABANDON_NOT_ALLOWED');
        const fence = await owned(researchId);
        const next = await store.abandonUnknown(fence, { expectedVersion: state.stateVersion, runId: state.activeRunId, reason });
        return result(next, 'UNKNOWN_ABANDONED', { reason, runId: state.activeRunId });
      } finally { busy = false; }
    }

    return Object.freeze({ tick, stop, resume, takeOver, claim, reconcile, abandonUnknown, suspend, resumeRun, raiseBudget,
      closeStopped, closePartial, releaseSettled, ownerId });
  }

  const api = Object.freeze({ createController, fixedPolicy, isCycleSettled, ControllerError });
  root.TheCycleController = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
