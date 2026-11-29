#!/bin/bash
# Сторож отдела TheCycle. Работает сам, без сессии Claude. Раз в 30 с читает: панель (идёт ли прогон, какое
# исследование), последнюю штатную копию, чат архитектора. Пишет ~/Documents/TheCycle-ops/{status.md,ALERT.md}
# и кладёт каждое новое событие в inbox/ — оттуда его забирает scripts/agent/ops-wait.sh и будит ведущего.
# Запуск: nohup bash scripts/agent/watchdog.sh >> ~/Documents/TheCycle-ops/watchdog.log 2>&1 &
R=/Users/restart/Documents/GitHub/AutoOrchestr; O=$HOME/Documents/TheCycle-ops; B=$HOME/Documents/TheCycle-backups
STALL_MIN=${STALL_MIN:-15}; mkdir -p "$O/inbox/done"; cd "$R" || exit 1
old=$(cat "$O/watchdog.pid" 2>/dev/null)
[[ -n "$old" ]] && ps -p "$old" -o command= 2>/dev/null | grep -q watchdog.sh && { echo "сторож уже работает: $old"; exit 0; }
echo $$ > "$O/watchdog.pid"
ARCH_NEEDLE=$(cat "$O/architect-needle" 2>/dev/null)   # подстрока адреса чата архитектора; файл вне репозитория
RUNJS="$O/run-state.js"; cat > "$RUNJS" <<'JS'
(()=>{const b=document.querySelector('#debate-run-toggle-btn');const s=(document.querySelector('#circle-status-output')||{}).textContent||'';return JSON.stringify({run:!!b&&/Остановить/.test(b.title||''),modal:[...document.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog],.modal,.modal-content,.choice-dialog,#confirm-modal')].filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden').filter((e,i,a)=>!a.some(o=>o!==e&&o.contains(e))).length,rid:(s.match(/circle-[0-9a-f-]{36}/)||[''])[0]})})()
JS
json(){ python3 -I -c 'import json,sys;d=json.loads(sys.argv[1]);print(d[sys.argv[2]])' "$1" "$2" 2>/dev/null; }
alert(){ # $1 вид, $2 ключ повтора, $3 текст, $4 файл с телом (необязательно). 0 — событие новое.
  [[ "$(cat "$O/last-alert.$1" 2>/dev/null)" == "$2" ]] && return 1
  echo "$2" > "$O/last-alert.$1"
  printf '## %s %s\n%s\n\n' "$(date '+%d.%m %H:%M')" "$1" "$3" >> "$O/ALERT.md"; cp "$O/ALERT.md" "$O/ALERT.current" 2>/dev/null
  local t="$O/inbox/$(date +%s)-$1"
  printf '%s %s\n%s\n' "$(date '+%d.%m %H:%M')" "$1" "$3" > "$t.tmp"; if [[ -n "$4" ]]; then cat "$4" >> "$t.tmp"; fi; mv "$t.tmp" "$t.md"
  osascript -e "display notification \"$3\" with title \"TheCycle: $1\"" >/dev/null 2>&1; return 0; }
clear_alert(){ [[ -s "$O/last-alert.$1" ]] && : > "$O/last-alert.$1"; }
last=""; since=$(date +%s); gptprev=""; cur=""
while true; do
  now=$(date +%s)
  ui=$(scripts/agent/tab-js.sh pipeline_panel "$RUNJS" 2>/dev/null)
  run=$(json "$ui" run || echo "?"); modal=$(json "$ui" modal || echo "?"); prid=$(json "$ui" rid)
  # Исследование: идущее — с панели; иначе то, чья копия записана последней (порядок событий в копии не хронологический).
  bf=$(ls -t "$B"/thecycle-circle-*.thecycle.json 2>/dev/null | head -1)
  rid=$(basename "${bf:-none}" | sed -nE 's/^thecycle-(circle-[0-9a-f-]{36})-.*/\1/p')
  [[ ( "$run" == "True" || -z "$rid" ) && -n "$prid" ]] && rid=$prid
  f=$(ls -t "$B"/thecycle-*.thecycle.json 2>/dev/null | head -1)
  if [[ -n "$f" && -n "$rid" ]]; then
    line=$(node scripts/agent/run-digest.js "$f" --research "$rid" 2>/dev/null | sed -n 3p)
    if [[ -n "$line" ]]; then cur="$rid $line"; elif [[ "$cur" != "$rid "* ]]; then cur="$rid (копии ещё нет)"; fi
  fi
  [[ "$cur|$run" != "$last" ]] && { last="$cur|$run"; since=$now; }
  idle=$(( (now-since)/60 ))
  g=""
  if [[ -n "$ARCH_NEEDLE" ]]; then
    s=$(scripts/agent/tab-js.sh "$ARCH_NEEDLE" scripts/agent/gpt-state.js 2>/dev/null)
    turn=$(json "$s" turn); gen=$(json "$s" generating); len=$(json "$s" lastLen)
    if [[ -n "$turn" ]]; then
      g="${turn:0:8} $gen"
      done_turn=no; [[ "$gen" == "False" && "$len" -gt 0 ]] && done_turn=yes
      # Доставленный ход хранится в файле: ответ, пришедший при выключенном стороже, не теряется.
      if [[ ! -f "$O/gpt-delivered-turn" ]]; then
        if [[ $done_turn == yes && ! -f "$O/gpt-pending" ]]; then echo "$turn" > "$O/gpt-delivered-turn"; else echo "-" > "$O/gpt-delivered-turn"; fi
      elif [[ $done_turn == yes && "$turn" != "$(cat "$O/gpt-delivered-turn")" && "$gptprev" == "$turn:$len" ]]; then
        reply="$O/gpt-reply-last.md"
        if scripts/agent/tab-js.sh "$ARCH_NEEDLE" scripts/agent/gpt-last.js > "$reply" 2>/dev/null && [[ "$(head -c 6 "$reply")" != "NO_TAB" && -s "$reply" ]]; then
          alert GPT_REPLY "$turn" "Архитектор ответил (ход ${turn:0:8}), полный текст ниже" "$reply"
          echo "$turn" > "$O/gpt-delivered-turn"
        fi
      fi
      gptprev="$turn:$len"
    fi
  fi
  if [[ -f "$O/gpt-pending" ]] && (( now - $(cat "$O/gpt-pending") > 900 )); then alert GPT_WAIT "$(cat "$O/gpt-pending")" "Сообщение архитектору отправлено больше 15 мин назад, ответ не забран: проверить фоновый gpt-ask.sh"; fi
  printf 'обновлено: %s\nпрогон Basic идёт: %s\nокон на панели: %s\nисследование: %s\nбез изменений: %s мин\nчат архитектора: %s\n' "$(date '+%d.%m %H:%M:%S')" "$run" "$modal" "$cur" "$idle" "$g" > "$O/status.md"
  if [[ "$run" != "True" ]]; then
    case "$cur" in
      *COMPLETED*) alert DONE "$cur" "Исследование завершено: $cur" && scripts/agent/ops-start.sh auto >> "$O/start.log" 2>&1 ;;
      *PAUSED*)    alert PAUSED "$cur" "Пауза: $cur. Диагноз: дежурный (docs/TheCycle/ops/roles/duty.md)";;
    esac
  fi
  if [[ "$modal" != "0" && "$modal" != "?" ]]; then alert MODAL "$modal" "На панели открыто окно ($modal). Прочитать и закрыть по docs/Agents/agent-live-test.md"; elif [[ "$modal" == "0" ]]; then clear_alert MODAL; fi
  [[ "$run" == "False" && "$cur" == *RUNNING* ]] && alert DEAD "$cur" "Фаза RUNNING, а прогон Basic не идёт: $cur"
  if [[ "$run" == "True" && $idle -ge $STALL_MIN ]]; then alert STALL "$cur" "Прогон идёт, но $idle мин без изменений: $cur"; else clear_alert STALL; fi
  sleep 30
done
