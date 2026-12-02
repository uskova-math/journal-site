#!/usr/bin/env bash
# Проверяем версию на учебной базе до переключения службы.
set -euo pipefail
cd /opt/journal
exec 9>/run/journal-update.lock
flock -n 9 || exit 0
git fetch -q origin main
previous=$(git rev-parse HEAD)
candidate=$(git rev-parse origin/main)
[[ "$previous" != "$candidate" ]] || exit 0
failed=$(git rev-parse --git-path journal-failed-release)
if [[ -f "$failed" && "$(cat "$failed")" == "$candidate" ]]; then exit 0; fi
git -c core.fileMode=false diff --quiet
git diff --cached --quiet
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
chmod 0755 "$stage"
git archive "$candidate" | tar -x -C "$stage"
if ! (cd "$stage" && runuser -u journal -- /usr/local/bin/node --no-warnings --test test/release.test.js); then
  echo "Проверка обновления не прошла. Текущая версия продолжает работать." >&2
  exit 1
fi
units=(journal.service journal-update.service journal-update.timer journal-backup.service journal-backup.timer)
activate() {
  local unit
  chmod +x deploy/*.sh || return 1
  for unit in "${units[@]}"; do
    install -m 644 "deploy/$unit" "/etc/systemd/system/$unit" || return 1
  done
  systemctl daemon-reload && systemctl restart journal.service || return 1
  for attempt in {1..15}; do
    if [[ "$(curl -fsS --max-time 2 http://127.0.0.1:3000/healthz 2>/dev/null)" == ok ]]; then return 0; fi
    sleep 1
  done
  return 1
}
# Preserve local edits and avoid retrying a broken release every five minutes.
git -c core.fileMode=false reset --keep "$candidate"
if activate; then
  rm -f -- "$failed"
  echo "Обновление проверено: $candidate"
else
  git -c core.fileMode=false reset --keep "$previous"
  activate || { echo "Требуется проверка службы после отката." >&2; exit 1; }
  printf '%s\n' "$candidate" > "$failed"
  echo "Возвращена предыдущая рабочая версия: $previous" >&2
  exit 1
fi
