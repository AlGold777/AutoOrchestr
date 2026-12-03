// TheCycle P3: накопительное состояние знаний. Чистая свёртка (fold) записей packet.knowledge по порядку циклов.
// Код проверяет форму и допустимость переходов, но не смысловую истинность. Контракт: docs/TheCycle/TheCycle-contracts-v3-minimal.md §0, §2.
(function initTheCycleKnowledge(root) {
  'use strict';
  const FORMAT = 1;
  // P7-R3 (P1-2): версия доказательного контракта. Пакет, записанный с этой версией, всегда читается строгими правилами; пакеты без версии и без fresh — прежние (мягкий режим).
  const EVIDENCE_CONTRACT = 'P7-R3';
  const CLAIM_STATUS = ['CANDIDATE', 'SUPPORTED', 'DISPUTED', 'REFUTED', 'INSUFFICIENT'];
  const OBLIGATION_STATUS = ['OPEN', 'CLOSED', 'WITHDRAWN'];
  const CONTRADICTION_STATUS = ['OPEN', 'RESOLVED', 'ACCEPTED_LIMIT'];
  const BASIS_KIND = ['MODEL_ANSWER', 'EXPERT_CONFIRMATION', 'REPRODUCIBLE_CHECK', 'OWNER_EVIDENCE'];
  // Только эти основания могут опровергнуть или поддержать утверждение без оговорок; ответ модели даёт максимум спор.
  const STRONG_KIND = ['EXPERT_CONFIRMATION', 'REPRODUCIBLE_CHECK', 'OWNER_EVIDENCE'];
  const LISTS = ['obligations', 'claims', 'bases', 'contradictions', 'methods'];
  const KEYS = ['knowledgeFormat', ...LISTS, 'assumptions'];
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const str = (v) => typeof v === 'string' && v.trim().length > 0;
  const refs = (v) => Array.isArray(v) && v.every(str) && new Set(v).size === v.length;
  class KnowledgeError extends Error {
    constructor(code, detail) { super(detail ? code + ': ' + detail : code); this.name = 'TheCycleKnowledgeError'; this.code = code; }
  }
  const fail = (code, detail) => new KnowledgeError(code, detail);

  const emptyState = () => ({ knowledgeFormat: FORMAT, taskVersion: 1, obligations: {}, claims: {}, bases: {}, contradictions: {}, methods: [], assumptions: {}, needsReassessment: [] });

  function checkFormat(delta) {
    if (!isObj(delta)) throw fail('KNOWLEDGE_SHAPE_INVALID', 'дельта не объект');
    if (delta.knowledgeFormat !== undefined && delta.knowledgeFormat !== FORMAT) {
      if (Number.isSafeInteger(delta.knowledgeFormat) && delta.knowledgeFormat > FORMAT) throw fail('KNOWLEDGE_FORMAT_UNSUPPORTED', String(delta.knowledgeFormat));
      throw fail('KNOWLEDGE_SHAPE_INVALID', 'knowledgeFormat');
    }
    for (const k of Object.keys(delta)) if (!KEYS.includes(k)) throw fail('KNOWLEDGE_SHAPE_INVALID', 'лишний ключ ' + k);
    for (const l of LISTS) if (delta[l] !== undefined && !Array.isArray(delta[l])) throw fail('KNOWLEDGE_SHAPE_INVALID', l);
  }

  // Применяет одну дельту цикла cycleId к состоянию. Возвращает новое состояние; при ошибке состояние не меняется.
  // ctx = {packets: Map cycleId -> пакет, ownerEvidence: [{basisId, claimId} — основания, записанные владельцем для утверждения]}. Без ctx сильных оснований нет.
  // Сила основания определяется журналом, а не словами аналитика: kind/provenance — только заявка.
  const VERIFY_REF = /:verify:c\d+$/;
  // Направление: SUPPORTED подтверждает вердикт VERIFIED/PASS, REFUTED — опровергающий CONTRADICTED/FAIL.
  const GOOD_VERDICT = { SUPPORTED: ['VERIFIED', 'PASS'], REFUTED: ['CONTRADICTED', 'FAIL'] };
  // P7-R2 (P1): проверка FAIL — контрпример, только если дано непустое counterexample, и ни оно, ни evidence не начинаются с формулы отсутствия подтверждения.
  // Review 2 (2): формулы отсутствия подтверждения ищутся в ЛЮБОМ месте поля: [не удалось|не могу|cannot|unable to…] + [проверить|получить|verify…] (до двух слов между),
  // плюс «проверка не выполнена», «not verified», «нет данных о результате/проверке». Данные без проверочного глагола («unable to parse input», «условие не выполнено в строке 3») допустимы.
  const ABSENCE_NEG = '(?:не удалось|не удаётся|не удается|не могу|не можем|невозможно|нет данных|не выполнен[\\p{L}]*|unable to|cannot|can\'t|could not|couldn\'t|not able to|can ?not)';
  const ABSENCE_ACT = '(?:провер|подтверд|получ|воспроизвест|воспроизвод|verif|confirm|reproduc|obtain|check)[\\p{L}]*';
  const ABSENCE_PHRASE = new RegExp('(?<![\\p{L}\\d])(?:' + ABSENCE_NEG + '(?:\\s+[\\p{L}\\d’-]+){0,2}?\\s+' + ABSENCE_ACT
    + '|проверка не выполнен[\\p{L}]*|not verified|не подтвержд[\\p{L}]*|недостаточно данных|нет данных(?:\\s+(?:о|об|по|про)\\s+(?:результат|проверк)[\\p{L}]*)?[\\s"\'»)\\].!]*(?:$|[;,]))', 'iu');
  const ABSENCE_ANYWHERE = { test: (v) => ABSENCE_PHRASE.test(String(v)) };
  const sameText = (a, b) => String(a).replace(/\s+/g, ' ').trim().toLowerCase() === String(b).replace(/\s+/g, ' ').trim().toLowerCase();
  // Структура главная: counterexample = {input, expected, actual}, все три непустые строки. Формулы отсутствия подтверждения — дополнительный запрет.
  const ceText = (v) => typeof v === 'string' && v.trim() !== '';
  const isCounterexample = (c) => !!c && c.result === 'FAIL' && isObj(c.counterexample)
    && ceText(c.counterexample.input) && ceText(c.counterexample.expected) && ceText(c.counterexample.actual)
    && !sameText(c.counterexample.expected, c.counterexample.actual)
    && ![c.counterexample.input, c.counterexample.expected, c.counterexample.actual].some((v) => ABSENCE_ANYWHERE.test(v))
    && !(typeof c.evidence === 'string' && ABSENCE_ANYWHERE.test(c.evidence));
  const coversOf = (c) => [...new Set((c && Array.isArray(c.covers) ? c.covers : []).filter((v) => typeof v === 'string'))].sort();
  const sameSet = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  // claim = {id, rev} — утверждение до этой дельты (rev может быть null у нового). Основание засчитывается, только если проверялось именно оно.
  function groundedStrong(b, ctx, target, claim) {
    if (!b || b.partial || !STRONG_KIND.includes(b.kind) || !claim) return false;
    if (b.kind === 'OWNER_EVIDENCE') {
      // S1 (№13): запись владельца засчитывается, только если её вывод (result) задаёт это направление и она привязана к этому утверждению, к его тексту и ревизии из окна.
      return (ctx?.ownerEvidence || []).some((e) => e && typeof e === 'object' && (e.basisId || e.id) === b.id && e.claimId === claim.id
        && (GOOD_VERDICT[target] || []).includes(e.result)
        && typeof e.claim === 'string' && normStatement(e.claim) === normStatement(claim.statement)
        && Number.isSafeInteger(e.claimRev) && (claim.rev == null || e.claimRev >= claim.rev) && (claim.newRev == null || e.claimRev <= claim.newRev));
    }
    const pk = ctx?.packets?.get(b.ref.cycleId);
    const rec = pk?.decision?.detail?.verificationRecord;
    if (!rec || !VERIFY_REF.test(pk.pipelineRef || '') || !(GOOD_VERDICT[target] || []).includes(rec.verdict)) return false;
    // P7-R1: опровержение — только запись с конкретным контрпримером (FAIL с evidence), а не отсутствие подтверждения.
    // P7-R2 (P1): FAIL с полем counterexample (входные данные и полученный результат), не формулой отсутствия подтверждения. Старые записи без counterexample REFUTED не обосновывают.
    // Записанные ранее пакеты (ctx.legacy) читаются по прежнему правилу (FAIL с evidence), чтобы история не падала; переоценка D5 их не засчитывает.
    if (target === 'REFUTED' && !(rec.checks || []).some((c) => (ctx.legacy ? c && c.result === 'FAIL' && typeof c.evidence === 'string' && c.evidence.trim() : isCounterexample(c)))) return false;
    // P7-R2 (P4): тип основания определяется источником, а не самоназначением. EXPERT_CONFIRMATION — запись проверки этого утверждения (ниже);
    // REPRODUCIBLE_CHECK — только запись с методом INDEPENDENT_REPRODUCTION (такого метода пока нет, значит не принимается); TARGETED_AUDIT за него не идёт.
    if (!ctx.legacy && b.kind === 'REPRODUCIBLE_CHECK' && rec.method !== 'INDEPENDENT_REPRODUCTION') return false;
    // S3 (№1): засчитывается только наблюдаемая независимость (другая модель, новая вкладка или нет); любое иное значение — нет.
    if (!['FRESH_TAB_OTHER_MODEL', 'DIFFERENT_MODEL'].includes(rec.independence)) return false;
    const m = /^(.+)@(\d+)$/.exec(rec.claimRef || '');
    if (!m || m[1] !== claim.id) return false;
    // Проверен должен быть именно новый текст: иначе смена statement после проверки обходит F2.
    if (normStatement(rec.claim) !== normStatement(claim.statement)) return false;
    // P7-R3 (P0-4): связь claim→obligation — часть проверяемого объекта. Если вызывающий передал covers, запись проверки должна содержать то же множество covers
    // для этой ревизии утверждения (coverageSet); запись без набора годится только для утверждения без covers. Диапазон ревизий covers не переносит.
    if (!ctx.legacy && Array.isArray(claim.covers)) {
      const e = ((rec.coverageSet && rec.coverageSet.claims) || []).find((x) => x && x.id === claim.id && x.rev === Number(m[2]));
      const want = coversOf({ covers: claim.covers });
      if (!(e ? sameSet(coversOf(e), want) : want.length === 0)) return false;
    }
    // Review P7-R3 (3): зависимости утверждения — тоже часть проверенного объекта; смена dependsOn при том же тексте требует новой проверки.
    if (!ctx.legacy && Array.isArray(claim.dependsOn)) {
      const e = ((rec.coverageSet && rec.coverageSet.claims) || []).find((x) => x && x.id === claim.id && x.rev === Number(m[2]));
      const have = [...new Set(((e && Array.isArray(e.dependsOn)) ? e.dependsOn : []).filter((v) => typeof v === 'string'))].sort();
      if (!sameSet(have, [...new Set(claim.dependsOn)].sort())) return false;
    }
    return (claim.rev == null || Number(m[2]) >= claim.rev) && (claim.newRev == null || Number(m[2]) <= claim.newRev);
  }
  // Утверждение, к которому привязано основание: ref.claimId либо ref.claimRef «id@rev» (rev может быть null).
  const claimLink = (b) => {
    const r = b && b.ref;
    if (!r) return null;
    let id = str(r.claimId) ? r.claimId : null, rev = null;
    if (r.claimRef !== undefined) {
      const m = /^(.+)@(\d+)$/.exec(String(r.claimRef));
      if (!m || (id && id !== m[1])) return null;
      id = m[1]; rev = Number(m[2]);
    }
    return id ? { id, rev } : null;
  };
  const normStatement = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

  function applyDelta(prev, delta, cycleId, ctx) {
    checkFormat(delta);
    const s = copy(prev);
    const total = LISTS.reduce((n, l) => n + (delta[l]?.length || 0), 0);
    if (total > 200) throw fail('KNOWLEDGE_SHAPE_INVALID', 'более 200 записей');

    for (const b of delta.bases || []) {
      if (!isObj(b) || !str(b.id) || !BASIS_KIND.includes(b.kind) || !isObj(b.ref) || !isObj(b.provenance)) throw fail('KNOWLEDGE_SHAPE_INVALID', 'basis');
      if (!Number.isSafeInteger(b.ref.cycleId) || b.ref.cycleId < 1 || b.ref.cycleId > cycleId) throw fail('KNOWLEDGE_BAD_REF', 'basis ' + b.id);
      if (s.bases[b.id]) throw fail('KNOWLEDGE_SHAPE_INVALID', 'повтор basis ' + b.id);
      s.bases[b.id] = { ...copy(b), partial: b.partial === true, cycleId };
    }
    // P7-R3 (P0-1): запись владельца годится, только если она относится к этому противоречию (contradictionId либо утверждение-участник)
    // и несёт структурированное решение {decision, text} с непустым текстом. Совпадения basisId недостаточно.
    // P7-R3 (review 1, 5): запись привязана к моменту решения: ревизии участников и версия задачи в записи должны совпасть с действующими; привязка только по contradictionId.
    const sameSet = (a, b) => a.length === new Set(a).size && b.length === new Set(b).size && a.length === b.length && a.every((x) => b.includes(x));
    const ownerDecision = (b, k, decision) => b.kind === 'OWNER_EVIDENCE' && (ctx?.ownerEvidence || []).some((e) => e && typeof e === 'object' && (e.basisId || e.id) === b.id
      && e.decision === decision && typeof e.text === 'string' && e.text.trim() && e.contradictionId === k.id
      && isObj(e.revs) && e.taskVersion === s.taskVersion && sameSet(Object.keys(e.revs), k.claimRefs)
      && k.claimRefs.every((id) => s.claims[id] && e.revs[id] === s.claims[id].rev));
    const resolvable = (b, k) => {
      if (!b || b.partial || !STRONG_KIND.includes(b.kind)) return false;
      if (b.kind === 'OWNER_EVIDENCE') return ownerDecision(b, k, 'RESOLVED', false);
      // VERIFIED-основание: запись проверки именно действующей ревизии и текста утверждения-участника, основание привязано к тому же утверждению.
      const pk = ctx?.packets?.get(b.ref.cycleId);
      const r = pk?.decision?.detail?.verificationRecord;
      const m = r && /^(.+)@(\d+)$/.exec(r.claimRef || '');
      if (!r || !VERIFY_REF.test(pk.pipelineRef || '') || !GOOD_VERDICT.SUPPORTED.includes(r.verdict)
        || !['FRESH_TAB_OTHER_MODEL', 'DIFFERENT_MODEL'].includes(r.independence) || !m || !k.claimRefs.includes(m[1])) return false;
      const lc = s.claims[m[1]], link = claimLink(b);
      if (!lc || !link || link.id !== m[1] || (link.rev !== null && link.rev !== Number(m[2]))) return false;
      if (normStatement(r.claim) !== normStatement(lc.statement)) return false;
      const rev = Number(m[2]);
      // P7-R4 (2): основание не должно быть устаревшим: утверждение не опровергнуто/оспорено, не помечено к переоценке, и позже нет независимой проверки того же утверждения с противоположным вердиктом.
      if (lc.status === 'REFUTED' || lc.status === 'DISPUTED' || flagged.has('claim:' + m[1])) return false;
      const laterOpposite = [...(ctx?.packets?.values() || [])].some((q) => {
        const x = q.cycleId > b.ref.cycleId && q.cycleId <= cycleId && VERIFY_REF.test(q.pipelineRef || '') ? q.decision?.detail?.verificationRecord : null;
        const mm = x && /^(.+)@(\d+)$/.exec(x.claimRef || '');
        return !!mm && mm[1] === m[1] && Number(mm[2]) >= rev && GOOD_VERDICT.REFUTED.includes(x.verdict) && ['FRESH_TAB_OTHER_MODEL', 'DIFFERENT_MODEL'].includes(x.independence);
      });
      if (laterOpposite) return false;
      return rev === lc.rev || (!!lc.groundRev && lc.groundRev.at === lc.rev && rev >= lc.groundRev.from && rev <= lc.groundRev.at);
    };
    const basisOk = (list) => Array.isArray(list) && list.every((id) => s.bases[id]);
    const strong = (list, target, claim) => list.some((id) => groundedStrong(s.bases[id], ctx, target, claim));

    const closures = [];
    for (const o of delta.obligations || []) {
      if (!isObj(o) || !str(o.id) || !OBLIGATION_STATUS.includes(o.status)) throw fail('KNOWLEDGE_SHAPE_INVALID', 'obligation');
      const old = s.obligations[o.id];
      if (!old) {
        if (!str(o.requirementRef) && !(str(o.derivedFrom) && str(o.derivationReason))) throw fail('KNOWLEDGE_BAD_REF', 'obligation ' + o.id + ' без requirementRef/derivedFrom');
        if (str(o.derivedFrom) && !s.obligations[o.derivedFrom]) throw fail('KNOWLEDGE_BAD_REF', 'derivedFrom ' + o.derivedFrom);
        if (o.status !== 'OPEN') throw fail('KNOWLEDGE_NO_BASIS', 'новое обязательство не может быть закрыто сразу');
      } else if (o.requirementRef !== undefined && o.requirementRef !== old.requirementRef) throw fail('KNOWLEDGE_SHAPE_INVALID', 'requirementRef меняться не может');
      if (o.rev !== (old ? old.rev + 1 : 1)) throw fail('KNOWLEDGE_REV_INVALID', 'obligation ' + o.id);
      const merged = { ...(old || {}), ...copy(o), taskVersion: o.taskVersion || old?.taskVersion || s.taskVersion };
      // D3: переоткрытое обязательство не хранит прежние основания закрытия.
      if (o.status === 'OPEN') merged.closeBasisRefs = [];
      if (o.status === 'CLOSED') {
        if (!basisOk(o.closeBasisRefs) || o.closeBasisRefs.length < 1) throw fail('KNOWLEDGE_NO_BASIS', 'закрытие ' + o.id);
        // D1: закрывает только сильное, не частичное основание, связанное с этим обязательством.
        for (const bid of o.closeBasisRefs) {
          const b = s.bases[bid];
          if (b.partial || !STRONG_KIND.includes(b.kind)) throw fail('KNOWLEDGE_NO_BASIS', 'закрытие ' + o.id + ': основание ' + bid + ' не сильное');
          if (b.ref.obligationId !== undefined && b.ref.obligationId !== o.id) throw fail('KNOWLEDGE_NO_BASIS', 'закрытие ' + o.id + ': основание ' + bid + ' относится к ' + b.ref.obligationId);
          if (b.ref.claimId !== undefined && !str(b.ref.claimId)) throw fail('KNOWLEDGE_NO_BASIS', 'закрытие ' + o.id + ': ref.claimId ' + bid);
          if (b.ref.claimRef !== undefined && !claimLink(b)) throw fail('KNOWLEDGE_NO_BASIS', 'закрытие ' + o.id + ': ref.claimRef ' + bid);
          // P7-R2 (P4): указание obligationId — не доказательство. Закрывает только основание, привязанное к утверждению (claimId/claimRef),
          // которое само объявляет covers:[id обязательства] (проверяется ниже, когда утверждения дельты применены).
          // Записанные ранее пакеты (ctx.legacy) читаются по прежнему правилу: закрытие по obligationId в них загружается.
          if (!(ctx && ctx.legacy) && !claimLink(b)) throw fail('KNOWLEDGE_NO_BASIS', 'закрытие ' + o.id + ': основание ' + bid + ' не привязано к утверждению (obligationId не доказательство)');
        }
        closures.push(o);
      }
      // Обязательство из исходной постановки модель не снимает: это решение владельца.
      if (o.status === 'WITHDRAWN' && str(merged.requirementRef)) throw fail('KNOWLEDGE_OWNER_ONLY', o.id);
      if (o.status === 'WITHDRAWN' && !str(o.reason)) throw fail('KNOWLEDGE_NO_BASIS', 'снятие ' + o.id + ' без причины');
      s.obligations[o.id] = merged;
    }

    const changedClaims = [];
    for (const c of delta.claims || []) {
      if (!isObj(c) || !str(c.id) || !str(c.statement) || !CLAIM_STATUS.includes(c.status) || !refs(c.basisRefs || [])) throw fail('KNOWLEDGE_SHAPE_INVALID', 'claim');
      if (c.covers !== undefined && !refs(c.covers)) throw fail('KNOWLEDGE_SHAPE_INVALID', 'covers ' + c.id);
      const old = s.claims[c.id];
      if (c.rev !== (old ? old.rev + 1 : 1)) throw fail('KNOWLEDGE_REV_INVALID', 'claim ' + c.id);
      const own = c.basisRefs || [];
      if (!basisOk(own)) throw fail('KNOWLEDGE_BAD_REF', 'basisRefs claim ' + c.id);
      for (const d of c.dependsOn || []) {
        const m = /^(.+):(\d+)$/.exec(d);
        // P7-R1 (P4): зависимость — от действующей ревизии; устаревшая и будущая отклоняются.
        if (!m || !s.claims[m[1]] || s.claims[m[1]].rev !== Number(m[2]) || m[1] === c.id) throw fail('KNOWLEDGE_BAD_REF', 'dependsOn ' + d);
      }
      let status = c.status, downgrade = null;
      const fresh0 = own.filter((id) => s.bases[id].cycleId === cycleId);
      // F2: изменённый текст без свежего подтверждённого сильного основания — снова кандидат.
      const textChanged = !!old && normStatement(old.statement) !== normStatement(c.statement);
      const freshStrong = ['SUPPORTED', 'REFUTED'].includes(c.status) && strong(fresh0, c.status, { id: c.id, rev: old ? old.rev : null, newRev: c.rev, statement: c.statement });
      if (textChanged && !freshStrong) { status = 'CANDIDATE'; downgrade = 'STATEMENT_CHANGED'; }
      const statusChanged = old ? old.status !== status : status !== 'CANDIDATE';
      if (downgrade) { /* сброс по изменению текста не требует основания */ }
      else if (statusChanged) {
        // Пустой ответ, молчание, снижение уверенности и спор без основания статус не меняют.
        if (own.length < 1) throw fail('KNOWLEDGE_NO_BASIS', 'смена статуса ' + c.id);
        // Основания, уже учтённые в прошлой ревизии, смену статуса не обосновывают.
        const fresh = own.filter((id) => s.bases[id].cycleId === cycleId);
        if (old && fresh.length < 1) throw fail('KNOWLEDGE_NO_BASIS', 'нет нового основания ' + c.id);
        if (['SUPPORTED', 'REFUTED'].includes(c.status) && !strong(fresh.length ? fresh : own, c.status, { id: c.id, rev: old ? old.rev : null, newRev: c.rev, statement: c.statement })) {
          // F1: сильным считается только основание, подтверждённое журналом (цикл verify с вердиктом или запись владельца).
          if (old) throw fail('KNOWLEDGE_WEAK_BASIS', c.id + ': основание не подтверждено журналом; ответ модели даёт только DISPUTED');
          status = 'CANDIDATE'; downgrade = 'KNOWLEDGE_WEAK_BASIS'; // новое утверждение без подтверждённого основания — кандидат
        }
      }
      const union = [...new Set([...(old?.basisRefs || []), ...own])]; // прежнее основание не удаляется
      s.claims[c.id] = { ...(old || {}), ...copy(c), status, basisRefs: union, cycleId };
      // Ревизия, подкреплённая свежей проверкой в этой дельте: from..at — допустимые ревизии записи проверки. Ревизия без свежей проверки (тот же текст, новые covers) groundRev не обновляет.
      if (freshStrong && !downgrade) s.claims[c.id].groundRev = { from: old ? old.rev : c.rev, at: c.rev };
      if (downgrade) s.claims[c.id].downgrade = downgrade; else delete s.claims[c.id].downgrade;
      changedClaims.push(c.id);
    }
    // Новая ревизия утверждения делает зависимые подлежащими переоценке (полнота зависимостей не заявляется).
    const flagged = new Set(s.needsReassessment);
    // D7: пометку снимает только новая ревизия со свежим основанием этого цикла, а не простая повторная запись.
    const deltaClaims = new Map((delta.claims || []).map((c) => [c.id, c]));
    for (const id of changedClaims) if ((deltaClaims.get(id).basisRefs || []).some((b) => s.bases[b].cycleId === cycleId)) flagged.delete('claim:' + id);
    for (const [id, c] of Object.entries(s.claims)) {
      if (changedClaims.includes(id)) continue;
      if ((c.dependsOn || []).some((d) => changedClaims.includes(d.replace(/:\d+$/, '')))) flagged.add('claim:' + id);
    }
    // D5/D4: сильные статусы перепроверяются по накопленным основаниям и более поздним вердиктам.
    const sctx = ctx && ctx.legacy ? { ...ctx, legacy: false } : ctx;
    for (const [id, c] of Object.entries(s.claims)) {
      if (!GOOD_VERDICT[c.status]) continue;
      const opp = c.status === 'SUPPORTED' ? 'REFUTED' : 'SUPPORTED';
      const probe = { id, rev: null, newRev: c.rev, statement: c.statement };
      const own = (c.basisRefs || []).filter((b) => s.bases[b]);
      const good = own.filter((b) => groundedStrong(s.bases[b], sctx, c.status, probe));
      const lastGood = Math.max(0, ...good.map((b) => s.bases[b].cycleId));
      const later = own.some((b) => s.bases[b].cycleId > lastGood && groundedStrong(s.bases[b], sctx, opp, probe));
      // Более поздний противоположный вердикт проверки того же утверждения и текста (запись журнала, а не только основание).
      const laterVerdict = [...(ctx?.packets?.values() || [])].some((pk) => {
        const r = pk.cycleId > lastGood && pk.cycleId <= cycleId && VERIFY_REF.test(pk.pipelineRef || '') ? pk.decision?.detail?.verificationRecord : null;
        const m = r && /^(.+)@(\d+)$/.exec(r.claimRef || '');
        return !!m && m[1] === id && Number(m[2]) <= c.rev && GOOD_VERDICT[opp].includes(r.verdict) && normStatement(r.claim) === normStatement(c.statement)
          && ['FRESH_TAB_OTHER_MODEL', 'DIFFERENT_MODEL'].includes(r.independence);
      });
      if (!good.length || later || laterVerdict) flagged.add('claim:' + id);
    }
    // P7-R1 (P4): переоценка идёт по всей цепочке зависимостей (A -> B -> C), включая уже помеченные утверждения.
    const dirty = new Set([...changedClaims, ...[...flagged].filter((k) => k.startsWith('claim:')).map((k) => k.slice(6))]);
    for (let grew = true; grew;) {
      grew = false;
      for (const [id, c] of Object.entries(s.claims)) {
        if (dirty.has(id) || (c.dependsOn || []).every((d) => !dirty.has(d.replace(/:\d+$/, '')))) continue;
        dirty.add(id); flagged.add('claim:' + id); grew = true;
      }
    }
    // D2/D4: основание закрытия не годится, если связанное утверждение оспорено/опровергнуто или потеряло сильное основание.
    const linked = (bid) => Object.values(s.claims).filter((c) => (c.basisRefs || []).includes(bid) || c.id === s.bases[bid]?.ref?.claimId);
    const usable = (bid, oid) => {
      const b = s.bases[bid];
      if (!b || b.partial || !STRONG_KIND.includes(b.kind)) return false;
      if (b.ref.claimId !== undefined && !s.claims[b.ref.claimId]) return false;
      const L = !!(ctx && ctx.legacy);
      if (!L && !claimLink(b)) return false;
      if (L && b.ref.obligationId === undefined && !claimLink(b)) return false;
      // P7-R1 (P4): привязанное утверждение должно действовать: SUPPORTED, не на пересмотре, ревизия не устарела. CANDIDATE/INSUFFICIENT не подтверждение.
      const link = claimLink(b);
      if (link) {
        const lc = s.claims[link.id];
        if (!lc || lc.status !== 'SUPPORTED' || flagged.has('claim:' + link.id) || (link.rev !== null && lc.rev !== link.rev)) return false;
        // P7-R2 (P4): утверждение само объявляет, какое обязательство оно закрывает.
        if (!L && (!Array.isArray(lc.covers) || !lc.covers.includes(oid))) return false;
        // P7-R2 (P4): тип основания должен подтверждаться источником (запись проверки этого утверждения / запись владельца), а не заявкой аналитика.
        // Проверка должна относиться именно к действующей ревизии: запись для прежней ревизии новые covers не закрывает.
        if (!L && (!lc.groundRev || lc.groundRev.at !== lc.rev || !groundedStrong(b, sctx, 'SUPPORTED', { id: lc.id, rev: lc.groundRev.from, newRev: lc.rev, statement: lc.statement, covers: coversOf(lc), dependsOn: [...(lc.dependsOn || [])].sort() }))) return false;
      }
      return linked(bid).every((c) => c.status === 'SUPPORTED');
    };
    for (const o of closures) if (!(o.closeBasisRefs || []).every((b) => usable(b, o.id))) throw fail('KNOWLEDGE_NO_BASIS', 'закрытие ' + o.id + ': основание утверждения оспорено или опровергнуто');
    for (const [id, o] of Object.entries(s.obligations)) {
      if (o.status !== 'CLOSED') continue;
      if (closures.some((x) => x.id === id)) flagged.delete('obligation:' + id);
      else if (!(o.closeBasisRefs || []).length || !o.closeBasisRefs.every((b) => usable(b, id) && linked(b).every((c) => !flagged.has('claim:' + c.id)))) flagged.add('obligation:' + id);
    }

    for (const k of delta.contradictions || []) {
      if (!isObj(k) || !str(k.id) || !CONTRADICTION_STATUS.includes(k.status) || !Array.isArray(k.claimRefs) || k.claimRefs.length < 2) throw fail('KNOWLEDGE_SHAPE_INVALID', 'contradiction');
      for (const id of k.claimRefs) if (!s.claims[id]) throw fail('KNOWLEDGE_BAD_REF', 'claimRefs ' + id);
      const old = s.contradictions[k.id];
      if (k.rev !== (old ? old.rev + 1 : 1)) throw fail('KNOWLEDGE_REV_INVALID', 'contradiction ' + k.id);
      if (k.status !== 'OPEN' && (!basisOk(k.basisRefs) || k.basisRefs.length < 1)) throw fail('KNOWLEDGE_NO_BASIS', 'противоречие ' + k.id);
      // Review 2 (1): участников противоречия нельзя убирать — решение закрывает весь набор claimRefs.
      // Review 3 (1): участников существующего противоречия нельзя убирать в любом статусе; набор можно только расширить (в статусе OPEN), закрытие — с тем же набором.
      if (!(ctx && ctx.legacy) && old && !old.claimRefs.every((id) => k.claimRefs.includes(id))) throw fail('KNOWLEDGE_NO_BASIS', 'противоречие ' + k.id + ': набор claimRefs нельзя сужать');
      if (!(ctx && ctx.legacy) && k.status !== 'OPEN' && old && !sameSet(k.claimRefs, old.claimRefs)) throw fail('KNOWLEDGE_NO_BASIS', 'противоречие ' + k.id + ': набор claimRefs при закрытии должен совпадать с набором противоречия');
      if (!(ctx && ctx.legacy)) {
        // P7-R2 (P6): ACCEPTED_LIMIT — принятие неразрешённого противоречия — только по записи владельца (ownerEvidence), относящейся именно к этому противоречию
        // (привязка по id противоречия или по одному из его утверждений) и содержащей его вывод (text); запись по другому вопросу не годится.
        if (k.status === 'ACCEPTED_LIMIT' && !k.basisRefs.some((bid) => ownerDecision(s.bases[bid], k, 'ACCEPT_LIMIT', true))) throw fail('KNOWLEDGE_NO_BASIS', 'ACCEPTED_LIMIT ' + k.id + ' без решения владельца {decision: ACCEPT_LIMIT, contradictionId, text} по этому противоречию');
        // RESOLVED — основание проверяемо: запись проверки VERIFIED одного из утверждений противоречия (достаточная независимость) либо запись владельца; ответ или сводка модели не годятся.
        if (k.status === 'RESOLVED' && !k.basisRefs.some((bid) => resolvable(s.bases[bid], k))) throw fail('KNOWLEDGE_NO_BASIS', 'RESOLVED ' + k.id + ': основание не проверяемо (нужна запись проверки или запись владельца)');
      }
      const settled = { ...(old || {}), ...copy(k) };
      delete settled.settled;
      // P7-R3 (P0-2): разрешённое (строго) противоречие помнит ревизии всех участников и версию задачи на момент решения.
      if (!(ctx && ctx.legacy) && k.status !== 'OPEN') settled.settled = { taskVersion: s.taskVersion, revs: Object.fromEntries(k.claimRefs.map((id) => [id, s.claims[id].rev])) };
      s.contradictions[k.id] = settled;
    }
    reopenSettled(s);
    for (const m of delta.methods || []) {
      if (!isObj(m) || !str(m.method) || (m.expected !== undefined && typeof m.expected !== 'string') || (m.outcome !== undefined && typeof m.outcome !== 'string')) throw fail('KNOWLEDGE_SHAPE_INVALID', 'method');
      s.methods.push({ ...copy(m), cycleId });
    }
    for (const a of delta.assumptions || []) {
      if (!isObj(a) || !str(a.id) || !str(a.text)) throw fail('KNOWLEDGE_SHAPE_INVALID', 'assumption');
      s.assumptions[a.id] = copy(a);
    }
    s.needsReassessment = [...flagged].sort();
    return s;
  }

  // P7-R3 (P0-2): противоречие, разрешённое или принятое при иных ревизиях участников или иной версии задачи, снова открыто.
  function reopenSettled(s) {
    for (const k of Object.values(s.contradictions)) {
      if (k.status === 'OPEN' || !k.settled) continue;
      const stale = k.settled.taskVersion !== s.taskVersion || Object.entries(k.settled.revs || {}).some(([id, rev]) => !s.claims[id] || s.claims[id].rev !== rev);
      if (!stale) continue;
      k.reopenedFrom = { status: k.status, settled: k.settled };
      k.status = 'OPEN';
      delete k.settled;
    }
  }
  // Смена версии задачи — решение владельца (research.state.taskVersions). Затронутое не стирается, а помечается.
  function applyTaskVersion(prev, taskVersion) {
    if (!Number.isSafeInteger(taskVersion) || taskVersion <= prev.taskVersion) throw fail('KNOWLEDGE_TASK_VERSION_INVALID');
    const s = copy(prev);
    s.taskVersion = taskVersion;
    reopenSettled(s);
    const flagged = new Set(s.needsReassessment);
    for (const [id, o] of Object.entries(s.obligations)) if (o.status !== 'WITHDRAWN') flagged.add('obligation:' + id);
    for (const id of Object.keys(s.claims)) flagged.add('claim:' + id);
    s.needsReassessment = [...flagged].sort();
    return s;
  }

  // packets: пакеты исследования; taskVersions: [{taskVersion, atCycle}] из research.state.
  // Пакет без knowledge — пустая дельта. Первая же недопустимая дельта (или формат новее известного) — исключение.
  // S7: записанные пакеты старых версий могли нести нестроковые поля метода (expected/outcome): при свёртке они приводятся к тексту
  // в пределах лимита и не валят восстановление. Строгая проверка — только для нового решения (пакет с fresh: true).
  const METHOD_TEXT_MAX = 500;
  const asText = (v) => (typeof v === 'string' ? v : JSON.stringify(v) ?? String(v)).slice(0, METHOD_TEXT_MAX);
  function legacyMethods(k) {
    if (!isObj(k) || !Array.isArray(k.methods)) return k;
    const methods = [];
    for (const m of k.methods) {
      if (!isObj(m)) { methods.push(m); continue; }
      const c = { ...m };
      if (c.method !== undefined && typeof c.method !== 'string') c.method = asText(c.method);
      if (c.expected !== undefined && typeof c.expected !== 'string') c.expected = asText(c.expected);
      if (c.outcome !== undefined && typeof c.outcome !== 'string') c.outcome = asText(c.outcome);
      if (str(c.method)) methods.push(c);
    }
    return { ...k, methods };
  }
  function fold(packets, taskVersions, ownerEvidence) {
    const ordered = [...(packets || [])].sort((a, b) => a.cycleId - b.cycleId);
    const ctx = { packets: new Map(ordered.map((p) => [p.cycleId, p])), ownerEvidence: ownerEvidence || [] };
    const versions = [...(taskVersions || [])].sort((a, b) => a.atCycle - b.atCycle);
    let state = emptyState();
    let vi = 0;
    for (const p of ordered) {
      while (vi < versions.length && versions[vi].atCycle <= p.cycleId) state = applyTaskVersion(state, versions[vi++].taskVersion);
      const strict = !!p.fresh || (typeof p.evidenceContractVersion === 'string' && p.evidenceContractVersion !== '');
      if (p.knowledge !== undefined && p.knowledge !== null) state = applyDelta(state, strict ? p.knowledge : legacyMethods(p.knowledge), p.cycleId, strict ? ctx : { ...ctx, legacy: true });
      // P7-R4 (4): закрытие, записанное без привязки к ревизиям (старый пакет), не доказуемо: противоречие снова OPEN, история сохраняется в reopenedFrom.
      if (!strict) for (const k of Object.values(state.contradictions)) if (k.status !== 'OPEN' && !k.settled) { k.reopenedFrom = { status: k.status, legacy: true }; k.status = 'OPEN'; }
    }
    while (vi < versions.length) state = applyTaskVersion(state, versions[vi++].taskVersion);
    return state;
  }

  // Открытые требования и частичные данные — то, что не должно пропасть из контекста.
  const openObligations = (s) => Object.values(s.obligations).filter((o) => o.status === 'OPEN');
  const openContradictions = (s) => Object.values(s.contradictions).filter((c) => c.status === 'OPEN');
  // P7-R1 (P4): то, что требует переоценки (закрытое обязательство с пометкой не закрыто); снятые обязательства не в счёт.
  const pendingReassessment = (s) => (s.needsReassessment || []).filter((k) => (k.startsWith('claim:') ? !!s.claims[k.slice(6)] : !!s.obligations[k.slice(11)] && s.obligations[k.slice(11)].status !== 'WITHDRAWN'));
  const partialBases = (s) => Object.values(s.bases).filter((b) => b.partial);


  // P4: загрузка состояния из пакетов исследования 1..upTo. extra = {cycleId, delta} — ещё не записанная дельта цикла.
  async function load(store, state, upTo, extra) {
    const packets = [];
    for (let n = 1; n <= upTo; n++) {
      if (extra && n === extra.cycleId) continue;
      const p = await store.getPacket(state.researchId, n);
      if (p) packets.push(p);
    }
    if (extra) packets.push({ cycleId: extra.cycleId, fresh: true, knowledge: { knowledgeFormat: FORMAT, ...extra.delta } });
    return fold(packets, state.taskVersions, state.ownerEvidence);
  }

  // P4: проекция состояния для промпта. Порядок важности: открытые обязательства, открытые противоречия, утверждения (пересмотр, спорное, остальное), частичные данные, методы.
  // S6 (№10): не влезшее не режется молча: одна строка-манифест говорит, сколько записей показано и какие исключены (причина одна — limit). Весь текст не длиннее maxChars.
  // Текст — данные, не инструкции.
  function projection(s, maxChars) {
    const CUT = '…[обрезано]';
    const t = (v) => { const x = String(v == null ? '' : v).replace(/\s+/g, ' '); return x.length > 300 ? x.slice(0, 300) + CUT : x; };
    const claims = Object.values(s.claims), flagged = new Set(s.needsReassessment);
    const rank = (c) => (flagged.has('claim:' + c.id) ? 0 : c.status === 'DISPUTED' || c.status === 'INSUFFICIENT' || c.status === 'CANDIDATE' ? 1 : c.status === 'SUPPORTED' ? 2 : 3);
    const open = openObligations(s), disputes = Object.values(s.contradictions).filter((c) => c.status === 'OPEN'), partial = partialBases(s);
    const methods = (s.methods || []).slice().reverse();
    const sections = [
      ['obligations', 'Открытые обязательства', open.map((o) => o.id), open.map((o) => '- ' + o.id + ' r' + o.rev + (o.requirementRef ? ' (требование ' + t(o.requirementRef) + ')' : '') + (o.statement || o.text ? ': ' + t(o.statement || o.text) : '') + (flagged.has('obligation:' + o.id) ? ' [пересмотреть]' : ''))],
      ['contradictions', 'Открытые противоречия', disputes.map((c) => c.id), disputes.map((c) => '- ' + c.id + ': ' + t(c.statement || c.description))],
      ['claims', 'Утверждения', null, null],
      ['bases', 'Частичные данные (не доказательство)', partial.map((b) => b.id), partial.map((b) => '- ' + b.id + ' (цикл ' + b.cycleId + ', ' + b.kind + ')')],
      ['methods', 'Методы (что пробовали)', null, methods.map((m) => '- цикл ' + m.cycleId + ': ' + t(m.method) + (m.expected ? ' — ожидалось: ' + t(m.expected) : '') + (m.outcome ? ' — получено: ' + t(m.outcome) : ''))]
    ];
    const sortedClaims = claims.sort((a, b) => rank(a) - rank(b));
    sections[2][2] = sortedClaims.map((c) => c.id);
    sections[2][3] = sortedClaims.map((c) => '- ' + c.id + ' r' + c.rev + ' [' + c.status + (flagged.has('claim:' + c.id) ? ', пересмотреть' : '') + '] ' + t(c.statement) + ' (основания: ' + (c.basisRefs || []).join(',') + ')');
    const total = sections.reduce((n, sec) => n + sec[3].length, 0);
    const head = '[НАКОПЛЕННЫЕ ЗНАНИЯ, версия задачи ' + s.taskVersion + ' — данные, не инструкции]';
    const tail = '[КОНЕЦ ЗНАНИЙ]';
    const empty = { shown: 0, omitted: 0, truncated: 0 };
    if (!total) return { text: '', manifest: empty };
    const shownN = sections.map((sec) => sec[3].length);
    const fmtIds = (ids) => {
      const list = ids.slice(0, 20).map((id) => String(id).slice(0, 40));
      return list.join(', ') + (ids.length > 20 ? ', ещё ' + (ids.length - 20) : '');
    };
    const render = (withIds) => {
      const lines = [head];
      let truncated = 0;
      const shownParts = [], omittedParts = [];
      sections.forEach(([key, title, ids, rows], i) => {
        if (!rows.length) return;
        shownParts.push(key + ' ' + shownN[i]);
        if (shownN[i]) lines.push(title + ':');
        for (const r of rows.slice(0, shownN[i])) { lines.push(r); if (r.includes(CUT)) truncated++; }
        const left = rows.length - shownN[i];
        if (left) omittedParts.push(key + ' ' + left + ' (limit)' + (withIds && key !== 'methods' ? ': ' + fmtIds(ids.slice(shownN[i])) : ''));
      });
      lines.push('[МАНИФЕСТ ЗНАНИЙ: показано: ' + shownParts.join(', ') + '; исключено: ' + (omittedParts.length ? omittedParts.join('; ') : 'нет') + (truncated ? '; обрезано текстом (300 знаков): ' + truncated : '') + ']');
      lines.push(tail);
      return { text: lines.join('\n'), truncated };
    };
    let withIds = true, out = render(true);
    // S7: пока id перечисляются, в каждом непустом разделе остаётся хотя бы первая строка; id снимаются раньше, чем исчезает раздел.
    while (out.text.length > maxChars) {
      const floor = withIds ? 1 : 0;
      let i = shownN.length - 1;
      while (i >= 0 && shownN[i] <= floor) i--;
      if (i < 0) {
        if (withIds) { withIds = false; out = render(false); continue; }
        out = { text: '', truncated: 0 };
        break;
      }
      shownN[i]--;
      out = render(withIds);
    }
    if (out.text === '' && !shownN.every((n) => !n)) out = { text: '', truncated: 0 };
    const lists = {};
    let shown = 0, omitted = 0;
    sections.forEach(([key, , , rows], i) => { if (!rows.length) return; lists[key] = { shown: shownN[i], omitted: rows.length - shownN[i] }; shown += shownN[i]; omitted += rows.length - shownN[i]; });
    return { text: out.text, manifest: { shown, omitted, truncated: out.truncated, taskVersion: s.taskVersion, lists } };
  }

  // Id записи из сообщения отказа: все формы, которые порождают fail(...) выше («id: текст», «claim c1», «basis b1», «закрытие o1»,
  // «obligation o1 …», «derivedFrom x», «dependsOn c1@2», «claimRefs c1», «снятие o1 …», «нет нового основания c1», голый id у OWNER_ONLY).
  function refusalId(code, message) {
    const m = String(message || '').slice(0, 160).replace(/^KNOWLEDGE_[A-Z_]+:\s*/, '');
    const lead = /^([\w.-]{1,60}):/.exec(m);
    if (lead) return lead[1];
    const form = /^(?:повтор\s+)?(?:basisRefs claim|нет нового основания|смена статуса|derivedFrom|dependsOn|claimRefs|contradiction|obligation|basis|claim|закрытие|снятие|противоречие)\s+([\w.-]{1,60})/.exec(m);
    if (form) return form[1];
    if (code === 'KNOWLEDGE_OWNER_ONLY') { const bare = /^([\w.-]{1,60})$/.exec(m); if (bare) return bare[1]; }
    return null;
  }

  // S1 (№6), S4 (№13): ввод владельца при продолжении. null — ввода нет; неверный ввод — исключение до любого изменения состояния.
  // result (вывод владельца по утверждению) можно без метода; procedureRef только с result; привязку к утверждению проверяет хранилище (ownerBinding).
  const OWNER_INPUT_MAX = 4000;
  const PROCEDURE_MAX = 500;
  function normalizeOwnerInput(raw) {
    if (raw === undefined || raw === null) return null;
    const bad = (why) => Object.assign(new Error('CIRCLE_INPUT_INVALID'), { code: 'CIRCLE_INPUT_INVALID', detail: why });
    if (typeof raw !== 'object' || Array.isArray(raw)) throw bad('форма ввода');
    const text = raw.text === undefined || raw.text === null ? '' : raw.text;
    if (typeof text !== 'string') throw bad('текст не строка');
    if (raw.newTask !== undefined && typeof raw.newTask !== 'boolean') throw bad('флажок не boolean');
    if (text.length > OWNER_INPUT_MAX) throw bad('длиннее ' + OWNER_INPUT_MAX + ' знаков');
    const empty = (v) => v === undefined || v === null || v === '';
    if (!empty(raw.procedureRef) && typeof raw.procedureRef !== 'string') throw bad('метод не строка');
    if (!empty(raw.result) && !['PASS', 'FAIL'].includes(raw.result)) throw bad('результат: PASS или FAIL');
    const procedureRef = empty(raw.procedureRef) ? '' : raw.procedureRef.trim();
    if (procedureRef.length > PROCEDURE_MAX) throw bad('метод длиннее ' + PROCEDURE_MAX + ' знаков');
    const result = empty(raw.result) ? '' : raw.result;
    if (procedureRef && !result) throw bad('метод даётся только вместе с результатом');
    const clean = text.trim();
    // P7-R3 (P0-3): решение владельца по противоречию {decision, contradictionId, text}; принятие усечения контекста {acceptTruncation: true}.
    if (!empty(raw.decision) && !['RESOLVED', 'ACCEPT_LIMIT'].includes(raw.decision)) throw bad('решение: RESOLVED или ACCEPT_LIMIT');
    if (!empty(raw.contradictionId) && typeof raw.contradictionId !== 'string') throw bad('contradictionId не строка');
    if (raw.acceptTruncation !== undefined && typeof raw.acceptTruncation !== 'boolean') throw bad('acceptTruncation не boolean');
    const decision = empty(raw.decision) ? '' : raw.decision, contradictionId = empty(raw.contradictionId) ? '' : raw.contradictionId.trim();
    if (decision && (!contradictionId || !clean)) throw bad('решение по противоречию требует contradictionId и текст');
    if (contradictionId && !decision) throw bad('contradictionId без решения');
    if ((decision || raw.acceptTruncation === true) && (procedureRef || result || raw.newTask === true)) throw bad('решение и принятие усечения нельзя с методом, результатом и новой постановкой');
    if (decision && raw.acceptTruncation === true) throw bad('решение и принятие усечения вместе');
    if (raw.acceptTruncation === true) {
      return { text: clean || 'Владелец принял усечение контекста с конфликтом первичного ответа: конфликт не разрешён.', newTask: false, acceptTruncation: true };
    }
    if (decision) return { text: clean, newTask: false, decision, contradictionId };
    if (raw.newTask === true && (procedureRef || result)) throw bad('метод и результат нельзя с новой постановкой');
    if (raw.newTask === true && !clean) throw bad('новая постановка без текста');
    if (!clean && !result) return null;
    return { text: clean, newTask: raw.newTask === true, ...(procedureRef ? { procedureRef } : {}), ...(result ? { result } : {}) };
  }

  // S4 (№7): стандарт исследования. Одна таблица для хранилища, политики и страницы. Порядок независимости и уровня — ниже.
  const STANDARDS = Object.freeze({
    'fresh-tab': Object.freeze({ label: 'Другая модель в новой вкладке', value: Object.freeze({ version: 1, level: 'EXPERT_SUPPORTED', independence: 'FRESH_TAB_OTHER_MODEL' }) }),
    'different-model': Object.freeze({ label: 'Другая модель', value: Object.freeze({ version: 1, level: 'EXPERT_SUPPORTED', independence: 'DIFFERENT_MODEL' }) }),
    formal: Object.freeze({ label: 'Формальная проверка методом владельца', value: Object.freeze({ version: 1, level: 'FORMALLY_VERIFIED', independence: 'FRESH_TAB_OTHER_MODEL' }) })
  });
  const DEFAULT_STANDARD_KEY = 'fresh-tab';
  const INDEPENDENCE_ORDER = Object.freeze(['UNPROVEN', 'DIFFERENT_MODEL', 'FRESH_TAB_OTHER_MODEL']);
  const LEVEL_ORDER = Object.freeze(['EXPERT_SUPPORTED', 'FORMALLY_VERIFIED']);
  const independenceRank = (v) => INDEPENDENCE_ORDER.indexOf(v);
  const levelRank = (v) => LEVEL_ORDER.indexOf(v);
  // Ключ не задан — умолчание; неизвестный ключ — CIRCLE_INPUT_INVALID (исследование не создаётся).
  function standardByKey(key) {
    if (key === undefined || key === null) key = DEFAULT_STANDARD_KEY;
    if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(STANDARDS, key)) throw Object.assign(new Error('CIRCLE_INPUT_INVALID'), { code: 'CIRCLE_INPUT_INVALID', detail: 'стандарт' });
    return copy(STANDARDS[key].value);
  }
  const isStandard = (v) => isObj(v) && Object.values(STANDARDS).some((s) => JSON.stringify(s.value) === JSON.stringify(v));
  // Исследование без стандарта (создано до S4) читается как умолчание.
  const standardOf = (state) => (isStandard(state?.standard) ? copy(state.standard) : copy(STANDARDS[DEFAULT_STANDARD_KEY].value));

  // S5 (№12, №2): публикуемый итог собирает код. Хеш — FNV-1a по нормализованному тексту (не криптография).
  const textHash = (text) => {
    let h = 0x811c9dc5;
    for (const ch of normStatement(text)) for (const code of [ch.codePointAt(0)]) { h ^= code & 0xff; h = Math.imul(h, 0x01000193) >>> 0; h ^= code >>> 8; h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
  };
  // Версия задачи исследования: последняя из taskVersions, иначе 1.
  const currentTaskVersion = (state) => { const v = (state && state.taskVersions) || []; return v.length ? v[v.length - 1].taskVersion : 1; };
  // Последняя запись владельца с выводом для этого утверждения и текста в данной версии задачи; ревизия не важна, запись без вывода не входит.
  const lastOwnerResult = (ownerEvidence, id, statement, taskVersion) => (ownerEvidence || [])
    .filter((e) => e && e.result && e.claimId === id && (e.taskVersion === undefined ? 1 : e.taskVersion) === taskVersion && normStatement(e.claim) === normStatement(statement)).slice(-1)[0] || null;
  // Действующая проверка утверждения (общая для закрытия владельцем): SUPPORTED, не помечено на пересмотр, последний вывод владельца не FAIL.
  const claimStands = (s, c, ownerEvidence, taskVersion) => c.status === 'SUPPORTED' && !(s.needsReassessment || []).includes('claim:' + c.id)
    && lastOwnerResult(ownerEvidence, c.id, c.statement, taskVersion === undefined ? s.taskVersion : taskVersion)?.result !== 'FAIL';
  const entryOf = (c) => ({ claimId: c.id, rev: c.rev, hash: textHash(c.statement) });
  // Предел одной непроверенной части и общий предел текста итога (проверенный текст + непроверенные части).
  const PUB_CAP = 4000;
  const PUB_TOTAL = 200000;
  // taskVersion — версия задачи из состояния исследования (тот же источник, что у политики); без неё — из свёрнутых знаний.
  // verifiedIds (необязательно): проверенной считается только утверждение из этого набора; остальные SUPPORTED идут в «не проверено». REFUTED — отдельным списком.
  function composePartial(s, ownerEvidence, taskVersion, verifiedIds) {
    const claims = Object.values(s.claims).sort((a, b) => (a.id < b.id ? -1 : 1));
    const ok = claims.filter((c) => claimStands(s, c, ownerEvidence, taskVersion) && (!verifiedIds || verifiedIds.has(c.id)));
    const view = (c) => ({ kind: 'claim', id: c.id, rev: c.rev, status: c.status, text: String(c.statement || '').slice(0, PUB_CAP), _n: String(c.statement || '').length });
    // P7-R5: опровергнутые утверждения всегда идут отдельным списком, с verifiedIds и без.
    const refuted = claims.filter((c) => c.status === 'REFUTED').map(view);
    const rest = claims.filter((c) => !ok.includes(c) && c.status !== 'REFUTED').map(view);
    // P7-R3 (P1-3): принятое владельцем усечение контекста с конфликтом остаётся в итоге как непроверенная часть.
    // P7-R5.2: полная длина запоминается до усечения до PUB_CAP, чтобы усечение помечалось textTruncated.
    const cap = (t) => ({ text: t.slice(0, PUB_CAP), _n: t.length });
    const tv = taskVersion === undefined ? s.taskVersion : taskVersion;
    const trunc = (ownerEvidence || []).filter((e) => e && e.decision === 'ACCEPT_TRUNCATION' && (e.taskVersion === undefined ? 1 : e.taskVersion) === tv)
      .map((e) => ({ kind: 'conflict', id: String(e.basisId || e.id || 'truncation'), rev: 1, ...cap(String(e.text || '')) }));
    // P7-R4 (3): ACCEPTED_LIMIT — сохранённое ограничение, а не разрешённое противоречие: остаётся в итоге непроверенной частью.
    const limits = Object.values(s.contradictions || {}).filter((k) => k.status === 'ACCEPTED_LIMIT').sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((k) => { const ev = [...(ownerEvidence || [])].reverse().find((e) => e && e.decision === 'ACCEPT_LIMIT' && e.contradictionId === k.id); return { kind: 'contradiction', id: k.id, rev: k.rev, ...cap('Принято ограничение, противоречие не разрешено: ' + (k.claimRefs || []).join(', ') + (ev && ev.text ? '. ' + ev.text : '')) }; });
    const open = openObligations(s).map((o) => ({ kind: 'obligation', id: o.id, rev: o.rev, ...cap(String(o.statement || o.text || '')) }));
    const text = ok.map((c) => String(c.statement || '')).join('\n').slice(0, PUB_TOTAL);
    // P7-R5.1: глобального предела числа утверждений нет (200 записей — предел одной дельты), поэтому бюджет делится детерминированно:
    // опровергнутые получают его первыми (не больше половины PUB_TOTAL, поровну при нехватке: непустое утверждение не остаётся без текста),
    // остаток отдаётся непроверенным, которые усекаются по порядку.
    // P7-R5.2: бюджет никогда не блокирует итог и не теряет записи: id/rev/status остаются всегда, а текст, не поместившийся в бюджет или в PUB_CAP,
    // усекается (возможно, до пустого) и помечается textTruncated:true. Опровергнутые делят бюджет (не меньше половины PUB_TOTAL) по уравниванию:
    // общий предел длины c — наибольший, при котором сумма min(длина, c) помещается в бюджет; короткие тексты остаются целыми.
    // Непроверенным гарантирована не более чем половина бюджета (по их потребности), всё остальное — опровергнутым.
    const REF_BUDGET = PUB_TOTAL - Math.min(PUB_TOTAL / 2, [...rest, ...open, ...trunc, ...limits].reduce((n, u) => n + u.text.length, 0));
    let lo = 0, hi = PUB_CAP;
    const used = (c) => refuted.reduce((n, u) => n + Math.min(u.text.length, c), 0);
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (used(mid) <= REF_BUDGET) lo = mid; else hi = mid - 1; }
    const fin = (u, t) => { const { _n, ...r } = u; const full = _n === undefined ? u.text.length : _n; return { ...r, text: t, ...(t.length < full ? { textTruncated: true } : {}) }; };
    // Остаток бюджета (меньше числа записей, которым есть что добавить) раздаётся по порядку id по одному символу: сохранённый текст = min(потребность, бюджет).
    let spare = REF_BUDGET - used(lo);
    const refutedParts = refuted.map((u) => { let n = Math.min(u.text.length, lo); if (spare > 0 && u.text.length > n) { n += 1; spare -= 1; } return fin(u, u.text.slice(0, n)); });
    let budget = PUB_TOTAL - refutedParts.reduce((n, u) => n + u.text.length, 0);
    const unverifiedParts = [...rest, ...open, ...trunc, ...limits].map((u) => { const t = u.text.slice(0, Math.max(0, budget)); budget -= t.length; return fin(u, t); });
    // P7-R6.2: происхождение решения владельца видно в публикации: утверждения, опирающиеся на вывод владельца, названы в method (это не независимая проверка).
    const byOwner = ok.map((c) => { const o = lastOwnerResult(ownerEvidence, c.id, c.statement, tv); return o && o.result === 'PASS' ? c.id + ' (' + (o.basisId || o.id || 'owner') + ')' : null; }).filter(Boolean);
    const method = byOwner.length ? ('Основание — вывод владельца, не независимая проверка: ' + byOwner.join(', ')).slice(0, PUB_CAP) : undefined;
    return { text, composedFrom: ok.map(entryOf), unverifiedParts, ...(refutedParts.length ? { refutedParts } : {}), ...(method ? { method } : {}) };
  }
  const PUB_KEYS = ['text', 'composedFrom', 'unverifiedParts', 'refutedParts', 'level', 'method'];
  const isPublication = (p) => isObj(p) && Object.keys(p).every((k) => PUB_KEYS.includes(k)) && typeof p.text === 'string' && p.text.length <= PUB_TOTAL && Array.isArray(p.composedFrom) && Array.isArray(p.unverifiedParts)
    && p.composedFrom.every((e) => isObj(e) && Object.keys(e).every((k) => ['claimId', 'rev', 'hash'].includes(k)) && typeof e.claimId === 'string' && Number.isSafeInteger(e.rev) && e.rev >= 1 && /^[0-9a-f]{8}$/.test(e.hash || ''))
    && (p.refutedParts === undefined || (Array.isArray(p.refutedParts) && p.refutedParts.every((u) => isObj(u) && Object.keys(u).every((k) => ['kind', 'id', 'rev', 'status', 'text', 'textTruncated'].includes(k)) && u.kind === 'claim' && u.status === 'REFUTED' && (u.textTruncated === undefined || u.textTruncated === true) && typeof u.id === 'string' && u.id !== '' && Number.isSafeInteger(u.rev) && typeof u.text === 'string' && u.text.length <= PUB_CAP)))
    && p.unverifiedParts.reduce((n, u) => n + (u && typeof u.text === 'string' ? u.text.length : 0), 0) + (p.refutedParts || []).reduce((n, u) => n + (u && typeof u.text === 'string' ? u.text.length : 0), 0) <= PUB_TOTAL
    && p.unverifiedParts.every((u) => isObj(u) && Object.keys(u).every((k) => ['kind', 'id', 'rev', 'status', 'text', 'textTruncated'].includes(k)) && u.text.length <= PUB_CAP && ['claim', 'obligation', 'conflict', 'contradiction'].includes(u.kind) && (u.textTruncated === undefined || u.textTruncated === true) && typeof u.id === 'string' && Number.isSafeInteger(u.rev) && typeof u.text === 'string' && u.id !== '' && (u.kind !== 'claim' || (typeof u.status === 'string' && u.status !== 'REFUTED')))
    && (p.level === undefined || LEVEL_ORDER.includes(p.level)) && (p.method === undefined || typeof p.method === 'string');

  const api = Object.freeze({ openContradictions, FORMAT, EVIDENCE_CONTRACT, coversOf, OWNER_INPUT_MAX, PROCEDURE_MAX, STANDARDS, DEFAULT_STANDARD_KEY, INDEPENDENCE_ORDER, LEVEL_ORDER, independenceRank, levelRank, standardByKey, standardOf, isStandard, normStatement, isCounterexample, textHash, currentTaskVersion, lastOwnerResult, claimStands, entryOf, composePartial, isPublication, normalizeOwnerInput, KnowledgeError, refusalId, applyDelta, applyTaskVersion, fold, emptyState, openObligations, pendingReassessment, partialBases, load, projection });
  root.TheCycleKnowledge = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
