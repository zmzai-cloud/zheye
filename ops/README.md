# 折页官网

官网由自有服务器上的 Caddy 提供，GitHub Releases 保留备用下载。

首次部署时，将 ops/Caddyfile 的独立站点块加入服务器现有 Caddy 配置，先校验配置，再重载。域名 zheye.zmzai.cloud 的 A 记录应解析到该服务器，确保 HTTP 和 HTTPS 可用。

在仓库根目录运行 `ZHEYE_HOST=服务器SSH别名 bash ops/deploy.sh 安装包目录`。目录中需要有对应版本的 Windows 和 macOS 安装包与 SHA256SUMS.txt。脚本会校验本地安装包及远端全部文件，再原子切换 /var/www/zheye/current。可将此链接切回上一版进行回滚。发布新版本时同步修改脚本中的版本及文件名和 website/index.html 的下载链接。
