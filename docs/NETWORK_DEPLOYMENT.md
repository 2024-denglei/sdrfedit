# SDRF Editor 网络与部署

同一份前端可以服务不同站点。服务器决定外部请求走哪条线路，网页只需要知道自己的后端入口。

## 1. 本机开发

在仓库根目录运行以下命令。两个服务分别使用一个终端。

```bash
scripts/start-backend.sh --reload --host 127.0.0.1 --port 8000
```

```bash
npm start
```

Angular 开发服务器将本站的 `/api/` 转发到本机 8000 端口。局域网调试时可以用 `npm start -- --host "$LAN_IP"`，其中 `LAN_IP` 是当前机器的内网地址。

启动脚本默认使用 `backend/.venv/bin/python`。可通过 `SDRF_PYTHON` 指定其他解释器。设置 `SDRF_NETWORK_ENV` 时使用绝对路径。

## 2. 每台服务器单独管理出站网络

启动脚本默认读取当前用户的 `~/.config/sdrfedit/network.env`，设置了 `XDG_CONFIG_HOME` 时优先使用该目录。文件只在当前后端进程中生效。更改后重新启动后端。

- 海外服务器通常不需要该文件。启动脚本会继承进程已有环境。若主机本身设置了代理，先在服务环境中清除大小写两套代理变量。
- 需要代理的机器可以创建该文件，设置 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY`，再把本机地址、内网地址和适合直连的域名放到 `NO_PROXY`。小写变量请与大写变量保持一致。只给服务账号读取权限。
- `NO_PROXY` 按主机匹配。PRIDE、OLS 和 Europe PMC 共用 `www.ebi.ac.uk`，无法用它单独区分 URL 路径。浏览器直接发起的在线验证或术语查询仍使用浏览器所在电脑的网络。
- `SDRF_NETWORK_ENV=""` 会跳过本地配置文件，仍继承父进程环境。直接运行 Uvicorn 不会读取这个额外文件。
- systemd 可用 `EnvironmentFile=-/etc/sdrfedit/network.env` 注入相同变量。Docker Compose 可额外使用一份本地覆盖文件，为服务的 `env_file` 增加绝对路径。容器内的回环地址指向容器自身。Kubernetes 可使用各部署自己的 ConfigMap 和 Secret。

在当前终端中模拟未配置显式代理的机器，可执行以下只读检查。此操作不会修改当前终端以外的进程。

```bash
(
  unset HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY http_proxy https_proxy all_proxy no_proxy
  cd backend
  .venv/bin/python scripts/check_network.py
)
```

使用本机专用配置检查相同的公开接口。

```bash
cd backend
.venv/bin/python -m dotenv -f "${XDG_CONFIG_HOME:-$HOME/.config}/sdrfedit/network.env" run --override -- .venv/bin/python scripts/check_network.py
```

检查会读取公开数据集、术语、文献检索结果、模板和规范页面。结果为 `CHECK` 时查看 HTTP 状态或超时类型。不会发送模型请求或上传文件。

## 3. 海外部署推荐使用同一域名

运行 `npm run build`，把 `dist/sdrf-editor/browser/` 部署为静态网站。后端监听同机的回环地址。以下示例放入现有 HTTPS 站点的 Nginx server 块，适用于网站根路径部署。

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:8000;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_read_timeout 360s;
    client_max_body_size 32m;
}
location = /assets/sdrf-config.js {
    add_header Cache-Control "no-store";
}
location / {
    try_files $uri $uri/ /index.html;
}
```

访问本站的 `/api/health` 和 `/api/template-catalog/status` 确认两条路由都返回 JSON。前端默认使用当前站点。生产环境可在公开配置文件里明确指定 `window.__SDRF_ASSISTANT_URL__ = "/";`，避免浏览器旧设置覆盖本站后端。

## 4. 独立域名、子路径和嵌入式部署

部署后可以只替换网站目录里的 `assets/sdrf-config.js`。同域子路径示例如下。

```js
window.__SDRF_ASSISTANT_URL__ = "/services/assistant";
```

前端会请求 `/services/assistant/api/health`。反向代理需去掉外部前缀，并在后端将 `ROOT_PATH` 设置为该前缀。跨域部署可填写完整的 HTTPS 后端地址，同时将前端的准确来源配置在后端 `CORS_ORIGINS` 中。公开文件不能包含 API 密钥。使用 CDN 嵌入时，在加载编辑器脚本之前由宿主页设置相同的变量。

部署配置优先于浏览器保存的 `sdrf_assistant_url`。未指定部署配置且没有浏览器覆盖时才使用当前站点。仅当明确需要多个候选地址时设置 `window.__SDRF_ASSISTANT_URLS__` 数组。请只填写同一部署下可以互换的后端。地址不包含末尾的 `/api`。

- GitHub Pages 使用仓库变量 `ASSISTANT_BASE_URL` 指定公开 HTTPS 后端。未配置时只尝试本站，纯静态 Pages 无法自行提供 API。
- SSH 部署使用仓库变量 `SDRF_SITE_HOST` 指定站点域名。默认目录为 `/www/wwwroot/<站点域名>`，可用 `SDRF_WEB_ROOT` 覆盖。可选的 `SDRF_RUNTIME_CONFIG` 指向服务器上独立保存的公开 JS 文件，部署时将其复制到站点。上线前先设置站点域名。
- 当前 EBI Kubernetes 清单通过 ConfigMap 挂载同域子路径设置。更改后需滚动重启前端 Pod，使 subPath 挂载更新。
