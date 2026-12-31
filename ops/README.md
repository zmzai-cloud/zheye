# 折页官网

官网由自有服务器上的 Caddy 提供，GitHub Releases 保留备用下载。

首次部署时，将 ops/Caddyfile 的独立站点块加入服务器现有 Caddy 配置，先校验配置，再重载。域名 zheye.zmzai.cloud 的 A 记录应解析到该服务器，确保 HTTP 和 HTTPS 可用。

在仓库根目录运行 `ZHEYE_HOST=服务器SSH别名 bash ops/deploy.sh 安装包目录`。目录中需要有对应版本的 Windows、macOS 和 Linux 三端安装包、Linux 的 .sha256 与 .zsync 文件以及 SHA256SUMS.txt。脚本会校验本地安装包及远端全部文件，再原子切换 /var/www/zheye/current。可将此链接切回上一版进行回滚。部署脚本从 `package.json` 读取版本。发布时同步更新中英文首页和 README 下载链接。Windows 安装包直接使用已验证的 `Setup.exe`，无需再压缩。

## 文档分享

`/s/` 独立于官网静态目录。将 `ops/share/server.py`、`ops/share/reader.html` 和 `website/zheye.svg` 放在服务器 `/opt/zheye-share/`，安装同目录的 systemd 单元到 `/etc/systemd/system/`。使用 Python 3.11 标准库。执行 `systemctl daemon-reload` 和 `systemctl enable --now zheye-share`。合并本站点的 Caddy 配置并校验后重载。仅向外提供 HTTPS，应用监听回环地址 17847。升级服务后重启该单元。官网的静态部署不会覆盖它。

服务器在 `/var/lib/zheye-share/shares.db` 保存只读 HTML 快照和管理凭证摘要，文档未做端到端加密。读取无需登录，完整网址是访问凭证，不要记录或公开。管理凭证仅在创建端的应用本地存储中，清理应用数据前先撤销。停止分享和到期均立即阻止后续读取，过期记录每五分钟清理。已下载或缓存的副本无法收回。备份、还原数据库时注意不要恢复已撤销的分享。

当前允许匿名创建，每个来源 IP 每小时最多 60 次成功写入，单篇上限 8 MiB，全站快照上限 512 MiB 或 10000 篇。容量不足时先排查滥用，按需接入账户配额。仅允许静态标签、页内目录、用户点击的 http(s) 外链及嵌入的 PNG/JPEG，禁用脚本、表单、自动第三方请求及框架嵌入。外链只在用户点击时导航，阅读页的 CSP 仍保持 sandbox。

本地验证用 `python3 -B -m unittest discover -s ops/share`。设置 `STATE_DIRECTORY` 为单独的临时目录后运行 `python3 -B ops/share/server.py`，另启 `pnpm dev`，执行 `node scripts/smoke-share.mjs`。仅在需要线上复核时显式加 `ZHEYE_SHARE_LIVE=1`，测试会上传合成示例再撤销。
