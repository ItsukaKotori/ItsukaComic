#!/bin/bash
# 性能基线启动器（Tauri 重构 Foundation 计划 Task 2；仅供测量，不参与打包）。
#
#   tools/measure-baseline.sh <app-binary> <data-dir> <fixture-root> [debug-port]
#
# 以 ITSUKA_DATA_DIR=<data-dir>、ITSUKA_FIXTURE_ROOT=<fixture-root> 启动 <app-binary>
# （例如 dist/mac-arm64/ItsukaComic.app/Contents/MacOS/ItsukaComic），等待 60 秒后用
# tools/sample-memory.sh 采样 10 秒空闲 RSS，再输出 .app 的 du -sh。
# 应用在脚本退出后继续运行，供峰值内存步骤使用；测完请自行 kill。
# 被 Ctrl-C / kill 打断时（INT / TERM）脚本会先结束自己启动的应用，再以 130 / 143 退出。
# 例外：作为非交互脚本的后台任务启动时，SIGINT 一进门就被忽略、shell 无法再设 trap，这种情况请用 TERM。
# 可选的 debug-port 会原样变成 --remote-debugging-port 参数（CDP 自动化用），不传则不加任何参数。
# 等待/采样时长可用环境变量 ITSUKA_BASELINE_WAIT_SECS / ITSUKA_BASELINE_SAMPLE_SECS 覆盖（默认 60 / 10）。
#
# 输出一行一个 key=value，固定包含：
#   app_pid=<pid>         主进程 pid
#   idle_rss_kb=<n>       空闲采样窗口内的最大 RSS（tools/sample-memory.sh 的 max_rss_kb）
#   app_size=<du -sh>     .app 包大小
# 另有 launched_at_ms（启动时刻，epoch 毫秒）、app_size_kb、app_bundle、data_dir，
# 以及 idle_footprint_kb（macOS 且存在 footprint 时）。

set -u

if [ "$#" -lt 3 ] || [ "$#" -gt 4 ]; then
  echo "usage: $0 <app-binary> <data-dir> <fixture-root> [debug-port]" >&2
  exit 2
fi
app_binary=$1
data_dir=$2
fixture_root=$3
debug_port=${4:-}

sampler="$(cd "$(dirname "$0")" && pwd)/sample-memory.sh"

if [ ! -x "$app_binary" ]; then
  echo "measure-baseline: app binary not found or not executable: $app_binary" >&2
  exit 1
fi
if [ ! -d "$fixture_root" ]; then
  echo "measure-baseline: fixture root is not a directory: $fixture_root" >&2
  exit 1
fi
if [ ! -x "$sampler" ]; then
  echo "measure-baseline: sampler not found or not executable: $sampler" >&2
  exit 1
fi
# debug-port 是可选的：没传就不加任何参数，传了则必须是纯数字
if [ -n "$debug_port" ]; then
  case "$debug_port" in
    *[!0-9]*)
      echo "measure-baseline: debug-port must be a positive integer: $debug_port" >&2
      exit 2
      ;;
  esac
fi

wait_secs=${ITSUKA_BASELINE_WAIT_SECS:-60}
sample_secs=${ITSUKA_BASELINE_SAMPLE_SECS:-10}
for name in wait_secs sample_secs; do
  case "${!name}" in
    '' | *[!0-9]*)
      echo "measure-baseline: ${name} must be a non-negative integer: ${!name}" >&2
      exit 2
      ;;
  esac
done

if ! mkdir -p "$data_dir"; then
  echo "measure-baseline: cannot create data dir: $data_dir" >&2
  exit 1
fi
data_dir=$(cd "$data_dir" && pwd)
fixture_root=$(cd "$fixture_root" && pwd)

# .app 包：二进制在 <bundle>/Contents/MacOS/<name>；不是这个布局就按二进制所在目录算
exe_dir=$(cd "$(dirname "$app_binary")" && pwd)
app_bundle=$exe_dir
if [ "$(basename "$exe_dir")" = MacOS ] && [ "$(basename "$(dirname "$exe_dir")")" = Contents ]; then
  app_bundle=$(dirname "$(dirname "$exe_dir")")
fi

log_file=$data_dir/measure-baseline-app.log
: > "$log_file"

app_pid=
wait_pid=
# Ctrl-C / kill 打断时不能把应用留在后台。bash 要等前台命令结束才处理信号，
# 所以这里的等待一律写成“后台运行 + wait”：wait 能被信号立刻打断。
quit_app() {
  # 收尾期间不再被信号打断
  trap '' INT TERM
  [ -z "$wait_pid" ] || kill "$wait_pid" 2>/dev/null
  if [ -n "$app_pid" ]; then
    kill "$app_pid" 2>/dev/null
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      kill -0 "$app_pid" 2>/dev/null || break
      sleep 0.2
    done
    kill -9 "$app_pid" 2>/dev/null
  fi
  # 主进程没了之后 helper 会被过继给 launchd：按包路径再扫一遍
  for pid in $(ps -axo pid=,command= | awk -v prefix="$app_bundle/Contents/" '
    { sub(/^ +/, ""); if (index($0, prefix) == length($1) + 2) print $1 }'); do
    kill -9 "$pid" 2>/dev/null
  done
}
trap 'quit_app; exit 130' INT
trap 'quit_app; exit 143' TERM

# 在后台运行一条命令并等它结束：wait 能被信号立刻打断，前台命令不能
run_and_wait() {
  "$@" &
  wait_pid=$!
  wait "$wait_pid"
}

ITSUKA_DATA_DIR=$data_dir
ITSUKA_FIXTURE_ROOT=$fixture_root
export ITSUKA_DATA_DIR ITSUKA_FIXTURE_ROOT

launched_at_ms=$(perl -MTime::HiRes=time -e 'printf("%d\n", time() * 1000)' 2>/dev/null)
# debug-port 已校验为纯数字，不加引号展开：为空时不产生任何参数
nohup "$app_binary" ${debug_port:+--remote-debugging-port=$debug_port} >>"$log_file" 2>&1 &
app_pid=$!

# 启动即崩溃时把应用日志带出来，而不是等到采样才发现进程没了
run_and_wait sleep 2
if ! kill -0 "$app_pid" 2>/dev/null; then
  echo "measure-baseline: app exited during startup (log: $log_file)" >&2
  tail -n 20 "$log_file" >&2
  exit 1
fi

run_and_wait sleep "$wait_secs"
sampler_output=$data_dir/measure-baseline-sampler.txt
run_and_wait "$sampler" "$app_pid" "$sample_secs" >"$sampler_output"
idle_output=$(cat "$sampler_output")
rm -f "$sampler_output"
idle_rss_kb=$(printf '%s\n' "$idle_output" | sed -n 's/^max_rss_kb=//p')
idle_footprint_kb=$(printf '%s\n' "$idle_output" | sed -n 's/^max_footprint_kb=//p')

app_size=$(du -sh "$app_bundle" | cut -f1)
app_size_kb=$(du -sk "$app_bundle" | cut -f1)

echo "app_pid=$app_pid"
if [ -n "$launched_at_ms" ]; then
  echo "launched_at_ms=$launched_at_ms"
fi
echo "idle_rss_kb=$idle_rss_kb"
if [ -n "$idle_footprint_kb" ]; then
  echo "idle_footprint_kb=$idle_footprint_kb"
fi
echo "app_size=$app_size"
echo "app_size_kb=$app_size_kb"
echo "app_bundle=$app_bundle"
echo "data_dir=$data_dir"
if [ -n "$debug_port" ]; then
  echo "debug_port=$debug_port"
fi
