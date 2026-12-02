# 编辑风 H5 演示站

- 入口：https://zf.myriadshe.com/
- 服务器代码目录：`/opt/zf.myriad-she`
- 当前站点源码：`/opt/zf.myriad-she/current/site/`（HTML、CSS、JS、字体、图片）
- 内容源：本仓库 `demos/editorial/`。本站为独立静态演示，收藏保存在本机；邮件订阅仅演示反馈。
- `/opt/zf.myriad-she/current` 指向 `releases/<发布编号>`，更换软链接即可原子切换内容版本。
- Nginx 配置：`/opt/zf.myriad-she/nginx/site.conf`，源文件见 `deploy/nginx/zf.myriadshe.conf`。
- 由现有 `myriad_she_prod_gateway` 网关直接提供静态文件，Compose 已持久化挂载站点、配置及证书目录。

## HTTPS

使用 `/data/zf.myriadshe.com_bundle.crt` 和 `/data/zf.myriadshe.com.key`。证书只包含 `zf.myriadshe.com`，已按用户确认使用此域名，未启用 `www.zf.myriadshe.com` 的 HTTPS。

公网 80 端口当前不可达，本站直接通过 HTTPS 443 提供服务。Nginx 中保留了 HTTP 跳转规则，若日后放通端口，HTTP 请求将跳至 `https://zf.myriadshe.com/`。

证书通过现有文件只读挂载到网关。续期由现有证书提供方办理，本站未配置 ACME 自动续期。若替换证书时保留文件 inode（直接写入原文件），可校验并平滑重载：

```sh
sudo docker exec myriad_she_prod_gateway nginx -t
sudo docker exec myriad_she_prod_gateway nginx -s reload
```

如果通过重命名替换证书文件导致 inode 改变，需要在 `/opt/myriad-she` 执行 `sudo docker compose --env-file .env.production -f docker-compose.production.yml up -d --no-deps gateway`，重新建立只读挂载。

## 发布和回退

仅将 `index.html`、`style.css`、`app.js` 和 `assets/` 作为公开静态内容；设计稿、登录页设计图及说明文件不进入公开目录。

发布前保存 `/data/backups/myriad-she/zf-editorial-<编号>/` 中的网关 Compose 配置和服务状态。Nginx 配置更改后必须运行 `docker exec myriad_she_prod_gateway nginx -t`，成功后才重载。站点后续内容发布可创建新 release，校验文件清单并原子更换 `current`；代码回退同理指向上一 release。改动网关挂载时才需要 `docker compose ... up -d --no-deps gateway`。
