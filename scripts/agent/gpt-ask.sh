#!/bin/zsh
# Единственный способ написать архитекту: отправляет сообщение и ждёт ответ в одном процессе.
# Запускать только в фоне (run_in_background): завершение процесса = пришёл ответ, ведущего разбудит сам процесс.
# usage: gpt-ask.sh <url-substring> <message-file> <out-file> [--append <файл отчёта>] [timeout-min=240]
# exit: как gpt-send.sh (1, 3, 5) до отправки; как gpt-watch.sh (0 ответ, 3, 4, 5) после.
# Пока ответ не получен, лежит ~/Documents/TheCycle-ops/gpt-pending — по нему сторож видит «ответ ждёт, а ведущий молчит».
set -u
[[ $# -ge 3 ]] || { echo "usage: gpt-ask.sh <url-substring> <message-file> <out-file> [--append <файл>] [timeout-min]" >&2; exit 2; }
D=${0:A:h}; O=$HOME/Documents/TheCycle-ops; mkdir -p "$O"
NEEDLE=$1; MSG=$2; OUT=$3; shift 3
APP=(); TMO=240
while (( $# )); do case $1 in --append) APP=(--append "$2"); shift 2;; *) TMO=$1; shift;; esac; done
GPT_ASK=1 "$D/gpt-send.sh" "$NEEDLE" "$MSG" || exit $?
date +%s > "$O/gpt-pending"
"$D/gpt-watch.sh" "$NEEDLE" "$OUT" 30 "$TMO" "${APP[@]}"; rc=$?
(( rc == 0 || rc == 5 )) && rm -f "$O/gpt-pending"
exit $rc
