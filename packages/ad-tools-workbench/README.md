# 广告智投工作台（DSH 插件）

把公司内部系统 **广告智投**（Facebook 广告监控 / 自动化规则平台）内嵌为 DSH Web UI 的一个「工作台」面板，同时：

- **内置对话窗口**：工作台右侧/浮动显示 agent 会话记录，可直接在面板里下指令、看回复，agent 通过本插件工具驱动该系统。
- **登录态复用**：登录一次（受控 Chrome + 钉钉）后，工作台 iframe 打开即是已登录的完整系统；agent 工具用同一登录态直接调 API。
- **全量 API 通道**：`ad_api` 可调用站点任意 `/api/*` 接口；另有账户、投放数据、规则、自动化日志、定时任务、系统健康等常用工具。

> 这是一个 **内部系统集成插件**：只有能访问广告智投并有该系统的钉钉账号时才能真正使用其数据能力。仓库本身不包含任何账号、令牌或业务数据。

## 架构

```
DSH Web UI (127.0.0.1:3080)
├─ 侧边栏「广告智投工作台」──► main 面板（client.js）
│   ├─ 顶部状态栏：登录用户 / 登录态 / 登录按钮
│   ├─ 指令输入框：把指令发到最近会话，agent 在后台执行
│   ├─ iframe ──► http://127.0.0.1:3098/（本地反向代理）
│   └─ agent 会话窗口（停靠 / 浮动）：会话记录 + 输入框 + 新建会话
└─ Host 插件（index.js）
    ├─ 本地反向代理 :3098 → 广告智投
    │    · 整站透传（HTML/JS/CSS/API）
    │    · HTML 注入 sessionStorage.token（内嵌即已登录）
    │    · Cookie 登录态转发与滑动续期
    │    · 系统 DNS 解析失败时回退到本机配置的站点 IP
    ├─ /ad-tools-workbench/api/* 控制接口（状态 / 保存令牌 / 登录 / 清除）
    ├─ 受控 Chrome 登录助手（钉钉登录 → CDP 抓 token 或 Cookie）
    └─ agent 工具：ad_workbench_status / ad_login / ad_sync_chrome / ad_api / ...
```

## 安装

前置条件：

1. DSH Web（`dsh web`），profile 中启用了插件管理（默认 `web` profile 自带）。
2. Node 22+/24，`pnpm` 在 DSH 进程 PATH 中（`install_bundle` 会调用它）。
3. 本机安装 Chrome / Chromium（登录助手使用；Windows 下会自动在 `Program Files` / `%LOCALAPPDATA%` 查找）。

安装：

```bash
# 在 DSH 会话中执行（路径替换为本仓库的 packages/ad-tools-workbench）
plugin_manager action=install_bundle target=/path/to/dsh-plugins/packages/ad-tools-workbench
```

安装成功后刷新 DSH 页面，左侧边栏出现「广告智投工作台」。

更新：`git pull` 后在插件管理里对 `include:ad-tools-workbench` 禁用再启用，或重新 `install_bundle`。

## 使用

1. 点侧边栏「广告智投工作台」。
2. 首次使用点 **登录**：插件打开受控 Chrome 窗口，用钉钉完成登录；插件通过 CDP 抓取 `sessionStorage.token` 或登录 Cookie 并保存，面板切换为已登录并内嵌系统。
3. 也可以点 **我已有令牌，手动粘贴**：在已登录广告智投的浏览器控制台执行 `sessionStorage.getItem('token')` 并粘贴。
4. 已在本机 Chrome 登录过时，点 **同步 Chrome 登录态**（或让 agent 调 `ad_sync_chrome`）可免扫码恢复。
5. 顶部指令框或右侧会话窗口可直接给 agent 下指令；agent 用本插件工具执行并回复。

### 网络：系统代理与站点 IP

插件会自动按以下顺序找网络出口：

1. 环境变量 `AD_TOOLS_UPSTREAM_PROXY` / `HTTPS_PROXY` / `HTTP_PROXY`（HTTP 代理）；
2. 系统代理设置：Linux GNOME「手动代理」、Windows Internet Settings、macOS `scutil --proxy`（如果浏览器就是通过本地代理访问系统，这里会自动复用同一代理，不需要额外配置）；
3. 直连：先做系统 DNS 解析；如果域名解析失败，再用本机配置的站点 IP 兜底。

如果运行插件的机器无法解析站点域名，可任选一种方式提供站点 IP：

- 设置环境变量 `AD_TOOLS_SITE_IP`；
- 或写入 `~/.dsh/state/ad-tools-workbench/site.json`：`{"ip": "x.x.x.x"}`。

仓库代码中不写死任何站点地址；具体 IP 向系统管理员获取。

## Agent 工具

| 工具 | 说明 |
| --- | --- |
| `ad_workbench_status` | 登录态、用户、iframe 地址、代理端口、登录窗口状态 |
| `ad_login` | 打开受控 Chrome 登录窗口并自动抓取登录态 |
| `ad_sync_chrome` | 从本机 Chrome 的登录态（令牌 / Cookie）免登录恢复 |
| `ad_api` | 通用 REST：`{method, path, query?, body?}`，path 带 `/api` 前缀；驱动全部网页功能 |
| `ad_me` | 当前用户 `GET /api/me` |
| `ad_accounts` | 广告账户列表与平台/状态汇总 `GET /api/accounts` |
| `ad_insights` | 账户投放数据 `GET /api/insights`（preset / since-until / level） |
| `ad_ads` | 账户下广告列表 `GET /api/ads` |
| `ad_rules` | 自动化规则列表（ownerIds / creatorIds / includeNoOwner） |
| `ad_rule_groups` | 规则分组 `GET /api/rule-groups` |
| `ad_automation_logs` | 执行日志（账户/规则/状态/日期/分页） |
| `ad_scheduled_tasks` | 定时任务 `GET /api/scheduled-tasks` |
| `ad_system_status` | 系统健康 + 数据同步摘要 |
| `ad_overview` | 总览：用户、账户、规则、今日执行、系统健康 |

## 状态与安全

- 登录态：`~/.dsh/state/ad-tools-workbench/auth.json`（token / cookies，仅本机可读）。
- 登录用 Chrome profile：`~/.dsh/state/ad-tools-workbench/chrome-profile/`。
- 静态缓存：`~/.dsh/state/ad-tools-workbench/proxy-cache/`。
- 代理只监听 `127.0.0.1`，不对外网开放；但会把站点内容与登录能力暴露给本机进程，请在可信机器上使用。
- 仓库不包含账号、令牌或业务数据。

## 已知限制

- 需要能访问广告智投并有可用钉钉账号。
- 登录态沿用站点 Cookie / token 的有效期；过期后点 **登录** 或 **同步 Chrome 登录态** 重新授权。
- 写操作（`ad_api` 的 POST/PUT/PATCH/DELETE）会真实修改线上系统数据，执行前请确认。
