# FB 工作台（DSH 插件）

把公司内部系统 **FB Auto Analytics**（广告发布与分析平台）内嵌为 DSH Web UI 的一个「工作台」面板，同时让 agent 通过同一登录令牌直接调用它的后端 API。

> 这是一个 **内部系统集成插件**：只有能访问 FB Auto Analytics、并有该系统的钉钉账号时才能真正使用其数据能力。仓库本身不包含任何账号、令牌或业务数据。

## 功能

- 侧边栏「FB 工作台」面板，主区域 iframe 内嵌已登录的完整系统。
- 本地反向代理整站透传（HTML/JS/CSS/API/上传下载），HTML 自动注入登录令牌，iframe 内即已登录。
- 受控 Chrome 完成钉钉登录，自动抓取并保存 token；也可手动粘贴令牌。
- 内置 agent 会话窗口（停靠 / 浮动）：查看会话记录、切换最近会话、新建会话、直接下指令。
- 一组受令牌保护的 agent 工具：`fb_workbench_status`、`fb_login`、`fb_api`、`fb_me`、`fb_accounts`、`fb_roi_report`、`fb_orders`、`fb_task_groups`、`fb_daily_report`、`fb_shop_breakdown`。

## 架构

```
DSH Web UI (127.0.0.1:3080)
├─ 侧边栏「FB 工作台」──► main 面板（client.js）
│   ├─ 顶部状态栏：登录用户 / 令牌状态 / 登录按钮
│   ├─ iframe ──► http://127.0.0.1:3097/（本地反向代理）
│   └─ agent 会话窗口（停靠 / 浮动）
└─ Host 插件（index.js）
    ├─ 本地反向代理 :3097 → FB Auto Analytics
    │    · 整站透传 + HTML 注入登录令牌 + 站点 origin 改写
    ├─ /fb-workbench/api/* 控制接口（状态 / 保存令牌 / 登录 / 清除）
    ├─ 受控 Chrome 登录助手（CDP 自动抓取 token）
    └─ agent 工具（见上）
```

**为什么需要本地代理**：该系统用钉钉 OAuth 登录，登录后把 token 存在自身 origin 的 localStorage，且登录页带 `frame-ancestors 'none'`。直接在 DSH 里 iframe 真实站点会因第三方存储分区 / 登录态不共享而显示未登录。本地代理把整站搬到同一 origin，每次返回 HTML 时注入已保存的令牌，所以面板里打开就是已登录的完整系统。

## 安装

前置条件：

1. DSH Web（`dsh web`），profile 中启用了插件管理（默认 `web` profile 自带）。
2. Node 22+/24，`pnpm` 在 DSH 进程 PATH 中（`install_bundle` 会调用它）。
3. 本机安装 Chrome / Chromium（登录助手使用；Windows 下会自动在 `Program Files` / `%LOCALAPPDATA%` 查找；macOS 查找 `/Applications`）。

安装：

```bash
# 在 DSH 会话中执行（路径替换为本仓库的 packages/fb-workbench）
plugin_manager action=install_bundle target=/path/to/dsh-plugins/packages/fb-workbench
```

安装成功后刷新 DSH 页面，左侧边栏出现「FB 工作台」。

更新：`git pull` 后在插件管理里对 `include:fb-workbench` 禁用再启用，或重新 `install_bundle`。

## 使用

1. 点侧边栏「FB 工作台」。
2. 首次使用点 **登录**：插件打开受控 Chrome 窗口，用钉钉账号完成登录；插件自动抓取 token 并保存，面板切换为已登录并内嵌系统。
3. 也可以点 **我已有令牌，手动粘贴**：在已登录系统的浏览器控制台执行 `localStorage.getItem('fb_auth_token')` 并粘贴。
4. 登录过期时点 **重新登录** 重走一次。
5. 顶部指令框或底部 **会话** 窗口可直接给 agent 下指令（如「生成昨天的投放日报」），agent 用上面的工具执行。

## 状态与安全

- 令牌：`~/.dsh/state/fb-workbench/token.json`（仅本机可读）。
- 登录用 Chrome profile：`~/.dsh/state/fb-workbench/chrome-profile/`。
- 代理只监听 `127.0.0.1`，不对外网开放；但会把站点内容与令牌能力暴露给本机进程，请在可信机器上使用。
- 令牌等同登录凭据；清除令牌用面板 **清除令牌** 或删除 `token.json`。
- 仓库不包含账号、令牌或业务数据。

## 已知限制

- 需要能访问内部 FB Auto Analytics 系统并有可用钉钉账号。
- 写操作（创建草稿、发布、修改归属等）统一走 `fb_api`，会真实修改线上数据。
- 令牌过期后需要重新走钉钉授权（或手动粘贴新 token）。
