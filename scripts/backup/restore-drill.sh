#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=common.sh
source "$SCRIPT_DIR/common.sh"
# The unit runs this after every drill, also after one that was killed. Use it by
# hand after a power loss during a drill.
if [[ "$#" -eq 1 && "$1" == --clean-leftovers ]]; then
  load_backup_config
  ((EUID == 0)) || die "restore-drill leftovers must be removed as root"
  [[ -d "$RESTORE_DRILL_WORK_ROOT" ]] || exit 0
  prepare_restore_drill_work_root "$RESTORE_DRILL_WORK_ROOT"
  acquire_backup_lock
  clear_restore_drill_leftovers "$RESTORE_DRILL_WORK_ROOT"
  exit 0
fi
exec /usr/bin/bash "$SCRIPT_DIR/restore-drill-isolated.sh" "$@"
