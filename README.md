# DSH 插件合集

一组可安装到 [DeepSeek Harness](https://www.deepseek.com/en/harness/)（DSH）Web 工作台的插件（bundle）。每个插件都把一套内部系统变成 DSH 的「工作台」面板，并给 agent 提供受登录态保护的 API 工具和对话窗口。

> 非官方项目。插件面向公司内部系统，**必须拥有相应系统的账号**才能使用其数据能力；仓库不包含任何账号、令牌或业务数据。

## 插件列表

| 插件 | 目标系统 | 说明 |
| --- | --- | --- |
| [fb-workbench](packages/fb-workbench) | FB Auto Analytics（广告发布与分析） | 工作台内嵌 + 钉钉登录 + token 工具 + 投放日报 |
| [ad-tools-workbench](packages/ad-tools-workbench) | 广告智投（Facebook 广告监控与自动化） | 工作台内嵌 + 内置 agent 对话窗口 + 全量 API 工具 |

## 新手教程

第一次使用 DSH、不知道从哪里开始？看这里：

- **[DSH 小白安装与使用教程](docs/dsh-getting-started.zh.md)**：从安装 Node、pnpm、启动 DSH，到配置模型、选择工作区、安装插件和两个公司插件的使用；**含 Linux 与 Windows（PowerShell）两套安装方式**。

## 快速开始

前置条件：

1. 已安装 DSH 并能启动 Web 模式（`dsh web`）；
2. Node 22+/24，且 `pnpm` 在 DSH 进程的 `PATH` 中；
3. 本机有 Chrome / Chromium（登录助手需要）；
4. 能访问目标内部系统，并有可用账号。

安装某个插件（在 DSH 会话里执行）：

```bash
plugin_manager action=install_bundle target=/path/to/dsh-plugins/packages/ad-tools-workbench
```

安装成功后刷新 DSH 页面，左侧边栏会出现对应的工作台入口。更新代码后在插件管理里对相应插件「禁用 → 启用」一次即可重新加载 Host 模块。

> 这些包是 **DSH 本地 bundle**（`dsh.bundle.patch` + 可选 Web Client），不是 npm 发布包；`install_bundle` 会以 link 方式安装到 profile。

## 仓库结构

```
dsh-plugins/
├─ packages/
│  ├─ ad-tools-workbench/     # 广告智投工作台
│  └─ fb-workbench/           # FB 工作台
├─ LICENSE                    # MIT
├─ pnpm-workspace.yaml
└─ package.json
```

每个插件包通常包含：

- `index.js`：Host 插件（本地反向代理、登录态、agent 工具）；
- `client.js`：Web Client（侧边栏入口 + 工作台面板 + 对话窗口）；
- `package.json`：声明 `dsh.bundle.patch`、`dsh.client`、`exports`、`files`；
- `cordis.patch.yml`：向 profile 插入插件行；
- `locale/*.json`：插件标题/描述（中英）；
- `icon.svg`：侧边栏图标。

## 新增插件

1. 在 `packages/` 下新建目录，按上面的结构提供 `package.json`（含 `dsh.bundle.patch`）和 `cordis.patch.yml`；
2. Host 入口导出 `apply(ctx)`（可选 `inject = ['tools', 'webServer']`），Client 入口注册 `main` 与 `sidebar.panellist` 槽位；
3. 登录态只写到 `~/.dsh/state/<插件名>/`，不要写入仓库；
4. 在根 README 的插件列表里补一行；
5. 提交并推送。

## 常见问题（同事拉取后）

- **安装报 `spawn pnpm ENOENT`**：DSH 进程的 `PATH` 里没有 pnpm。安装 pnpm（或在 DSH 启动环境里加上 pnpm 的 bin 目录）后重启 DSH，再执行 `install_bundle`。
- **工作台白屏 / 提示无法解析域名**：插件代码中不写死站点 IP。
  - 正常情况下，公司网络能解析对应系统域名即可，无需额外配置；
  - 如果浏览器是通过本机代理（如 Hiddify）打开系统的，插件会自动复用系统代理（或环境变量 `HTTPS_PROXY` / `AD_TOOLS_UPSTREAM_PROXY`），通常不需要额外配置；
  - 广告智投如果仍然解析失败（NXDOMAIN），设置环境变量 `AD_TOOLS_SITE_IP=<站点 IP>`，或写入 `~/.dsh/state/ad-tools-workbench/site.json`：`{"ip":"<站点 IP>"}`（IP 向系统管理员获取）；
  - FB 工作台直接使用系统域名，不需要 IP 配置。
- **登录窗口一直等待**：登录需要公司钉钉账号 + 本机 Chrome；账号没有对应系统权限时，登录后会被系统拒绝。登录态过期后在工作台点「重新登录 / 同步 Chrome 登录态」。
- **更新代码后页面没变化**：在插件管理里对相应插件「禁用 → 启用」一次，必要时刷新 DSH 页面。
- **仓库里为什么没有业务数据 / 报表？** 仓库只包含插件代码。所有账户、报表、日志都由使用者自己的账号权限实时从目标系统读取，仓库不保存任何数据，这不会影响插件运行。
- **包名为什么是 `@shenxianlaodie/*`？** 这些是 DSH 本地 bundle（不是 npm 发布包），包名仅用于 profile 内识别；安装方式见上面的 `install_bundle`。

## 安全与隐私

- 仓库不保存任何账号、令牌、Cookie 或业务数据；登录态由每位使用者本机生成，保存在 `~/.dsh/state/` 下。
- 插件的本地反向代理只监听 `127.0.0.1`，但会把对应系统的能力暴露给本机进程，请在可信机器上使用。
- 部分插件会在代码中引用内部系统域名；请确认该信息适合公开后再发布。
- 写操作类工具会真实修改线上数据，使用前请确认。

## License

[MIT](LICENSE)
