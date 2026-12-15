#!/usr/bin/env bash
# 以 myde 单 session personal AI 模式启动 pi。
# 所有桌面输入/事件都进入同一个固定 session，重启后继续上一次会话。
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
session_dir="${MYDE_PI_SESSION_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/myde/agent/pi-session}"
mkdir -p "$session_dir"

exec pi --session-dir "$session_dir" --continue --extension "$script_dir/index.ts" "$@"
