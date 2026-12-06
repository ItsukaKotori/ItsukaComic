#!/bin/bash
# 每秒采样一次指定进程的常驻内存。
#
#   tools/sample-memory.sh <pid> <seconds>
#
# 每次采样输出一行 `epoch,rss_kb`；结束时输出 `max_rss_kb=<n>`（固定是最后一行）。
# macOS 上若存在 footprint 工具，会同时跟踪物理占用，并在汇总前输出 `max_footprint_kb=<n>`。
# SIGINT / SIGTERM 会提前结束采样，但汇总照常输出，退出码为 130 / 143。
# 注意：从非交互 shell 启动的后台任务会忽略 SIGINT，这种情况请用 SIGTERM（kill <sampler pid>）。

set -u

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <pid> <seconds>" >&2
  exit 2
fi
pid=$1
seconds=$2
case "$pid" in
  '' | *[!0-9]*)
    echo "sample-memory: pid must be a positive integer: $pid" >&2
    exit 2
    ;;
esac
case "$seconds" in
  '' | *[!0-9]*)
    echo "sample-memory: seconds must be a non-negative integer: $seconds" >&2
    exit 2
    ;;
esac

footprint_bin=
if [ "$(uname -s)" = Darwin ]; then
  footprint_bin=$(command -v footprint 2>/dev/null || true)
fi

max_rss=0
max_footprint_kb=
samples=0
signal=

trap 'signal=${signal:-INT}' INT
trap 'signal=${signal:-TERM}' TERM

# footprint 的单位随大小变化（B/KB/MB/GB），统一换算成 KB
footprint_in_kb() {
  "$footprint_bin" "$pid" 2>/dev/null | awk '
    $1 == "phys_footprint:" {
      value = $2 + 0
      if ($3 == "B") printf "%d\n", value / 1024
      else if ($3 == "KB") printf "%d\n", value
      else if ($3 == "MB") printf "%d\n", value * 1024
      else if ($3 == "GB") printf "%d\n", value * 1024 * 1024
    }'
}

is_new_max() { [ -z "$max_footprint_kb" ] || [ "$footprint_kb" -gt "$max_footprint_kb" ]; }

while [ "$samples" -lt "$seconds" ] && [ -z "$signal" ]; do
  rss=$(ps -o rss= -p "$pid" 2>/dev/null | tr -d ' ')
  if [ -z "$rss" ]; then
    # 采样被信号打断，或者进程已经退出
    if [ -z "$signal" ] && [ "$samples" -eq 0 ]; then
      echo "sample-memory: no such process: $pid" >&2
      exit 1
    fi
    break
  fi
  echo "$(date +%s),$rss"
  samples=$((samples + 1))
  if [ "$rss" -gt "$max_rss" ]; then
    max_rss=$rss
  fi
  if [ -n "$footprint_bin" ]; then
    footprint_kb=$(footprint_in_kb)
    if [ -n "$footprint_kb" ] && is_new_max; then
      max_footprint_kb=$footprint_kb
    fi
  fi
  if [ "$samples" -lt "$seconds" ]; then
    sleep 1
  fi
done

if [ -n "$max_footprint_kb" ]; then
  echo "max_footprint_kb=$max_footprint_kb"
fi
echo "max_rss_kb=$max_rss"

case "$signal" in
  INT) exit 130 ;;
  TERM) exit 143 ;;
esac
