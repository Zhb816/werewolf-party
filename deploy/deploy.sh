#!/usr/bin/env bash
# 应用部署脚本：bash deploy.sh
# 前提：已运行 setup-server.sh，且域名已解析到本机
set -euo pipefail

DOMAIN="${1:-}"
REPO="https://github.com/Zhb816/werewolf-party.git"

if [ -z "$DOMAIN" ]; then
  echo "用法: bash deploy.sh 你的域名.com"
  exit 1
fi

echo "==> 拉取/更新代码到 /opt/werewolf"
if [ -d /opt/werewolf/.git ]; then
  cd /opt/werewolf && git pull
else
  rm -rf /opt/werewolf
  git clone "$REPO" /opt/werewolf
  cd /opt/werewolf
fi

echo "==> 安装依赖（本项目零运行时依赖）"
cd /opt/werewolf && npm install --omit=dev

echo "==> 注册 systemd 服务"
cp /opt/werewolf/deploy/werewolf.service /etc/systemd/system/werewolf.service
systemctl daemon-reload
systemctl enable werewolf
systemctl restart werewolf

echo "==> 配置 Nginx 反代"
sed "s/YOUR_DOMAIN/$DOMAIN/g" /opt/werewolf/deploy/nginx.conf > /etc/nginx/sites-available/werewolf
ln -sf /etc/nginx/sites-available/werewolf /etc/nginx/sites-enabled/werewolf
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

echo "==> 申请 HTTPS 证书"
certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --email "admin@$DOMAIN" --redirect || true

echo "==> 验证"
curl -s http://127.0.0.1:3000/health
echo ""
echo "完成！访问 https://$DOMAIN"
