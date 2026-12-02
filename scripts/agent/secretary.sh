#!/bin/zsh
# Секретарь ведущего: раз в N минут (по умолчанию 10) печатает напоминание «работай» с текущей задачей.
# Запуск: Monitor (persistent) с командой scripts/agent/secretary.sh. Текст задачи — ~/Documents/TheCycle-ops/secretary-task.md.
# Каждая строка вывода будит ведущего. Секретарь сам ничего не делает и не меняет.
O=$HOME/Documents/TheCycle-ops; T=$O/secretary-task.md; N=${SECRETARY_MIN:-10}
while true; do
  sleep $((N*60))
  task=$(head -c 600 "$T" 2>/dev/null | tr '\n' ' ')
  echo "СЕКРЕТАРЬ $(date +%H:%M): работа не закончена — проверь агентов и очередь, продолжай по плану. Задача: ${task:-не задана}"
done
