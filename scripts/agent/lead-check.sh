#!/bin/bash
# Контролёр ведущего: сводка, по которой ведущий продолжает работу. Расписание сессии Claude присылает
# ведущему сообщение раз в 10 минут с требованием выполнить этот скрипт. Поднимает упавшего сторожа,
# отдаёт новые события и печатает план ведущего (~/Documents/TheCycle-ops/lead-state.md).
R=/Users/restart/Documents/GitHub/AutoOrchestr; O=$HOME/Documents/TheCycle-ops; I=$O/inbox
mkdir -p "$I/done"; shopt -s nullglob; cd "$R" || exit 1
echo "КОНТРОЛЁР $(date '+%d.%m %H:%M')"
p=$(cat "$O/watchdog.pid" 2>/dev/null)
if [[ -z "$p" ]] || ! ps -p "$p" -o command= 2>/dev/null | grep -q watchdog.sh; then
  nohup bash scripts/agent/watchdog.sh >> "$O/watchdog.log" 2>&1 &
  echo "сторож не работал — запущен заново"; sleep 5
fi
echo "--- сторож"; cat "$O/status.md" 2>/dev/null
[[ -f "$O/gpt-pending" ]] && echo "ответ архитектора ждём $(( ($(date +%s) - $(cat "$O/gpt-pending")) / 60 )) мин"
echo "--- новые события"
files=("$I"/*.md); (( ${#files[@]} )) || echo "нет"
for f in "${files[@]}"; do cat "$f"; echo; mv "$f" "$I/done/"; done
echo "--- версия $(grep '"version"' manifest.json | sed -E 's/.*: *"([^"]+)".*/\1/'), $(git log --oneline -1)"
echo "--- план ведущего"
if [[ -f "$O/lead-state.md" ]]; then
  echo "обновлён $(( ($(date +%s) - $(stat -f %m "$O/lead-state.md")) / 60 )) мин назад"; cat "$O/lead-state.md"
else echo "нет файла $O/lead-state.md — записать текущий шаг"; fi
