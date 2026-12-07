# 远程前端（PoC）

这个目录是「远程 iframe + 桥」方案的页面部分：**每次打开都从远端加载**，改这里的代码不用重装插件，刷新即生效。

## 部署（GitHub Pages）

1. 仓库 `Settings → Pages`，Source 选 `Deploy from a branch`，分支 `main`，目录选 `/`（或把本目录单独放到一个仓库 / 分支）。
2. 如果 Pages 从仓库根目录发布，地址就是 `https://<user>.github.io/<repo>/webapp/`。
3. 也可以在 Pages 里把发布目录设成 `/webapp`（仓库根有 `index.html` 冲突时用这个）。

其它静态托管（OSS / COS / Nginx）同理，只要是一个 **https 静态站点**、允许被 iframe 嵌入即可（不要设置 `X-Frame-Options: DENY`）。

## 在插件里启用

1. 打开扩展页 `chrome-extension://<扩展ID>/remote.html`（可从「今日待办 / 看板」入口加链接）；
2. 在顶部填入托管地址（例如 `https://xxx.github.io/fengshen-ext/webapp/`），点「保存并打开」；
3. 第一次保存会弹确认：该页面将获得「代发 ele.me 请求」的能力，只填你自己的地址。

## 桥接协议

远端页面没有任何 `chrome.*` 权限，所有特权操作都通过 `postMessage`：

```js
// 请求
window.parent.postMessage({ __wb: true, id: 1, type: "api", url, method, headers, body }, "*");

// 响应
{ __wb: true, id: 1, ok: true, data: {...} }
{ __wb: true, id: 1, ok: false, error: "..." }
```

支持的能力（都在扩展外壳 `remote.js` 里白名单实现）：

| type | 参数 | 说明 |
|---|---|---|
| `hello` | — | 握手，返回插件版本 / 扩展 ID / 平台 |
| `api` | `url, method, headers, body` | 由扩展代发请求（自动带登录态），**只允许 `*.ele.me` 域名** |
| `get` / `set` | `key, value` | 读写扩展本机存储，**key 必须以 `wb_remote_` 开头** |
| `open` | `url` | 新标签打开 http(s) 链接 |
| `local` | `page` | 打开插件内置页面（兜底） |

## 安全边界

- 外壳只接受**配置地址的同源消息**（严格比对 `event.origin`）；
- 远端页拿不到 `chrome.*`，能做什么完全由桥的白名单决定；
- 代发请求限定 `*.ele.me`，存储限定 `wb_remote_` 前缀；
- 远程站挂掉时，外壳会提示并可一键打开「本地版」内置页面。

## 后续

PoC 验证了：远程加载、握手、代发取数、本机存储、改代码刷新即生效。
要铺到正式模块时，把现有页面的「渲染层」逐步搬到本目录，取数/下载/存储继续走桥即可。
