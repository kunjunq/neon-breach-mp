#!/bin/sh
set -e
# 抖音云固定探测 8000 端口；这里强制设置，避免平台注入空的 PORT 导致回落到默认值
if [ -z "$PORT" ]; then
  PORT=8000
fi
export PORT
exec node /opt/application/mp-server.js
