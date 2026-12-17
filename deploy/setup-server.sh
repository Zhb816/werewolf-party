#!/usr/bin/env bash
# 新服务器初始化脚本（Ubuntu 22.04 / Debian 12）
# 用法：bash setup-server.sh
set -euo pipefail

echo "==> 更新系统"
apt-get update -y && apt-get upgrade -y

echo "==> 安装 Node.js 20 LTS"
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt-get install -y nodejs

echo "==> 安装 Nginx 与 Certbot"
apt-get install -y nginx certbot python3-certbot-nginx git ufw

echo "==> 配置防火墙（放行 SSH / HTTP / HTTPS）"
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

echo "==> 创建应用目录"
mkdir -p /opt/werewolf
chown -R "$USER:$USER" /opt/werewolf

echo "==> 完成。接下来运行 deploy.sh 部署应用。"
node --version
npm --version
