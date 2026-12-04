# DSH 插件合集

一组可安装到 [DeepSeek Harness](https://www.deepseek.com/en/harness/)（DSH）Web 工作台的插件（bundle）。每个插件都把一套内部系统变成 DSH 的「工作台」面板，并给 agent 提供受登录态保护的 API 工具和对话窗口。

> 非官方项目。插件面向公司内部系统，**必须拥有相应系统的账号**才能使用其数据能力；仓库不包含任何账号、令牌或业务数据。

## 插件列表

| 插件 | 目标系统 | 说明 |
| --- | --- | --- |
| [fb-workbench](packages/fb-workbench) | FB Auto Analytics（广告发布与分析） | 工作台内嵌 + 钉钉登录 + token 工具 + 投放日报 |
| [ad-tools-workbench](packages/ad-tools-workbench) | 广告智投（Facebook 广告监控与自动化） | 工作台内嵌 + 内置 agent 对话窗口 + 全量 API 工具 |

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

## 安全与隐私

- 仓库不保存任何账号、令牌、Cookie 或业务数据；登录态由每位使用者本机生成，保存在 `~/.dsh/state/` 下。
- 插件的本地反向代理只监听 `127.0.0.1`，但会把对应系统的能力暴露给本机进程，请在可信机器上使用。
- 部分插件会在代码中引用内部系统域名；请确认该信息适合公开后再发布。
- 写操作类工具会真实修改线上数据，使用前请确认。

## License

[MIT](LICENSE)
