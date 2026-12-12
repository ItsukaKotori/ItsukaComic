#!/usr/bin/env bash
set -euo pipefail
# 只接受真正的 40 位 SHA-1 身份行；`0 valid identities found` 不能变成 "valid"。
awk '/^[[:space:]]*[0-9]+\) [0-9A-Fa-f]{40} "Developer ID Application:/ { print $2; exit }'
