#!/bin/bash
# Доставка событий сторожа ведущему. Запускать только в фоне (run_in_background): процесс завершается, когда
# в inbox есть событие, и тем будит ведущего. События, пришедшие без ожидающего, лежат и отдаются при следующем
# запуске. После чтения события переносятся в inbox/done.
# usage: ops-wait.sh [timeout-min=240]    exit: 0 события напечатаны; 3 сторож не работает; 4 тайм-аут
O=$HOME/Documents/TheCycle-ops; I=$O/inbox; mkdir -p "$I/done"; shopt -s nullglob
end=$(( $(date +%s) + ${1:-240} * 60 ))
while true; do
  files=("$I"/*.md)
  if (( ${#files[@]} )); then
    for f in "${files[@]}"; do printf '=== %s\n' "$(basename "$f")"; cat "$f"; echo; mv "$f" "$I/done/"; done
    exit 0
  fi
  p=$(cat "$O/watchdog.pid" 2>/dev/null)
  { [[ -n "$p" ]] && ps -p "$p" -o command= 2>/dev/null | grep -q watchdog.sh; } || { echo "СТОРОЖ НЕ РАБОТАЕТ: запустить scripts/agent/watchdog.sh (команда в его заголовке)"; exit 3; }
  (( $(date +%s) >= end )) && { echo "ТАЙМ-АУТ"; exit 4; }
  sleep 15
done
