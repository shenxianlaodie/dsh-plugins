# DeepSeek Harness（DSH）小白安装与使用教程

> 面向第一次接触 DSH 的同学。以 **Ubuntu 22.04 / 24.04 + Node.js 24** 为例；**Windows 用户请直接看第 8 章**（命令是 PowerShell 语法，不能照抄 Linux 章节）。两个公司插件已按 Windows 的 Chrome 路径、配置目录和系统代理做适配。
>
> DSH 是 DeepSeek 开源的「agent harness」（智能体运行框架，MIT 协议，目前是 developer preview）。它在本机跑一个 Web 界面，你可以像聊天一样让 agent 读文件、改代码、执行命令、调用工具。

---

## 0. 十分钟速查

| 想做什么 | 命令 / 操作 |
| --- | --- |
| 安装 Node | 用 nvm 安装 Node 24：`nvm install 24` |
| 安装 pnpm（装插件必需） | `npm install -g pnpm` |
| 启动 DSH（不装全局） | `npx @deepseek-ai/dsh@latest web` |
| 启动 DSH（已全局安装） | `dsh web` |
| 换端口 | `dsh web --port 8080` |
| 不自动开浏览器 | `dsh web --no-open` |
| 停止 DSH | 在终端按 `Ctrl + C` |
| 打开界面 | 终端打印的 `http://127.0.0.1:3080/?token=...` |
| 配置模型 | Web UI：设置 → 模型 → 填 DeepSeek API Key |
| 选择工作目录 | Web UI：选择工作区 → 添加项目目录 |
| 安装插件 | 让 agent 执行 `plugin_manager install_bundle`，或插件页安装 |
| DSH 数据目录 | `~/.dsh`（会话、profile、插件状态都在这里） |

---

## 1. DSH 是什么

一句话：**DSH 是一个跑在你本机的、能动手干活的 AI 工作台。**

和网页版 AI 对话最大的区别：

- 它可以读取/修改你指定目录里的文件；
- 它可以执行终端命令、运行测试；
- 它可以调用「工具」和「插件」完成专门任务（比如操作公司的广告系统）；
- 所有对话和操作都有记录，可以回看、继续、审计。

DSH 的界面是一个本地网页（默认 `http://127.0.0.1:3080`），只监听本机，别人访问不到。

---

## 2. 安装前的准备

### 2.1 你需要

- 一台能上网的电脑：Linux（推荐 Ubuntu 22.04+）或 Windows 10/11；
- 一个 DeepSeek 账号，并在 [platform.deepseek.com](https://platform.deepseek.com/) 创建一个 **API Key**（模型调用按量计费）；
- 如果要使用公司插件：公司的钉钉账号，以及能访问对应内部系统的网络；
- 本机安装了 Chrome / Chromium（公司插件的登录窗口需要）。

### 2.2 安装 Node.js（必须 ≥ 24.9）

推荐用 nvm 安装，干净、不污染系统：

```bash
# 安装 nvm（已安装可跳过）
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
source ~/.bashrc

# 安装并使用 Node 24
nvm install 24
nvm use 24

# 验证
node -v    # 应显示 v24.x
npm -v     # 应能显示版本号
```

> 如果 `npm -v` 报错，说明 Node 装得不完整；请用 nvm 或 Node 官网安装包重装。
>
> 网络慢可以使用国内镜像：`npm config set registry https://registry.npmmirror.com`

### 2.3 安装 pnpm（安装插件必需）

DSH 安装插件时会调用 pnpm：

```bash
npm install -g pnpm
pnpm -v        # 建议 ≥ 10，11 也可以
```

要求：**pnpm 必须在启动 DSH 的那个终端环境的 `PATH` 里**。如果以后从桌面图标启动 DSH，而 pnpm 是装在 nvm 里的，可能找不到 pnpm（表现为 `spawn pnpm ENOENT`）——最简单的办法是始终从终端启动 DSH。

### 2.4 其他

```bash
sudo apt update
sudo apt install -y git
```

Chrome 一般已安装；没有的话：

```bash
sudo apt install -y google-chrome-stable   # 或 chromium
```

---

## 3. 安装并启动 DSH

### 3.1 方式 A：npx 直接运行（推荐给新手）

不需要全局安装，npx 会临时下载并运行最新版：

```bash
npx @deepseek-ai/dsh@latest web
```

第一次会下载依赖，耐心等待。启动成功后终端会显示类似：

```
dsh web: http://127.0.0.1:3080/?token=xxxxxxxx
```

浏览器一般会自动打开；没打开就手动复制这个地址（**带 token 的那个**）到浏览器。

### 3.2 方式 B：全局安装（长期使用更方便）

```bash
npm install -g @deepseek-ai/dsh@latest
dsh web
```

之后升级也用同一条命令加 `@latest`。

### 3.3 常用启动参数

```bash
dsh web --port 8080     # 换端口（默认 3080 被占用时）
dsh web --no-open       # 只启动，不自动开浏览器
dsh web --host 192.168.1.10  # 绑定某个具体网卡 IP（不能写 0.0.0.0；默认只监听 127.0.0.1）
dsh --help              # 查看全部命令
dsh web --help          # 查看 Web 模式参数
```

> **远程服务器**：DSH 默认只监听 127.0.0.1。在 SSH 环境里，可以用 `ssh -L 3080:127.0.0.1:3080 用户名@服务器` 做端口转发，然后在本机浏览器打开。

### 3.4 启动目录就是默认工作目录

`dsh web` 是在哪个目录执行的，那个目录就是 DSH 的默认工作目录。建议先 `cd` 到你的项目目录再启动：

```bash
cd ~/my-project
npx @deepseek-ai/dsh@latest web
```

### 3.5 停止与数据

- 停止：终端里按 `Ctrl + C`；
- 数据：`~/.dsh`（会话记录、profile、插件状态、登录态）；
- 工作区文件不在 `~/.dsh` 里，仍在你自己的目录，DSH 只是读写它们。

---

## 4. 第一次使用 Web UI

### 4.1 打开界面

用启动时打印的带 token 链接打开，例如：

```
http://127.0.0.1:3080/?token=xxxxxxxx
```

> token 相当于本地登录凭证，不要发给别人；只监听本机时风险较低。

界面大致分为：

```
┌──────────────────────────────────────────────────────────┐
│ 左侧栏                         │ 主区域                    │
│  ＋ 新会话                     │  欢迎页 / 对话             │
│  插件                          │                          │
│  自动化任务                    │  ┌────────────────────┐   │
│  工作区                        │  │ 输入框              │   │
│   └ 默认工作区                 │  │ @文件  /命令  附件   │   │
│  历史会话列表                  │  └────────────────────┘   │
│  ...                           │  底部：模型 / 权限模式     │
└──────────────────────────────────────────────────────────┘
```

### 4.2 配置模型（必做）

1. 左下角进入 **设置**；
2. 打开 **模型**；
3. 填入在 DeepSeek 平台创建的 **API Key**，保存；
4. 回到对话页，在输入框下方选择模型（例如 DeepSeek-V4.1-Flash）。

> 没有 Key 或余额不足时，对话会提示模型不可用。

### 4.3 选择工作区（必做）

1. 点 **选择工作区** → **添加目录**；
2. 选择你启动 DSH 的项目目录并确认；
3. 选中它。选择工作区之前，输入框通常不可用。

工作区就是 agent 可以读写的范围。不同工作区互相隔离，避免误改别的项目。

### 4.4 开始第一个任务

新建会话，在输入框里发一句：

```
帮我看看这个目录是什么项目，列出主要文件和启动方式
```

agent 会读文件、给出总结；需要执行命令或写文件时，会按权限策略向你请求批准。

### 4.5 常用操作

| 操作 | 做法 |
| --- | --- |
| 引用文件 | 输入 `@` 选择文件 |
| 使用命令 | 输入 `/` 查看可用命令（压缩上下文、计划模式等） |
| 上传附件 | 输入框旁的附件按钮（图片、文档等） |
| 新会话 | 左上角「＋ 新会话」；不同任务尽量分会话 |
| 切换模型 | 输入框下方模型菜单 |
| 查看历史 | 左侧会话列表，点击即可继续 |
| 调整权限 | 底部权限模式（标准 / 自动等）；越自动越省事也越危险 |
| 查看插件 | 左侧「插件」页，可启用/禁用、安装 |

### 4.6 权限与审批（重点）

agent 默认不能为所欲为：

- 读文件一般可以直接进行；
- **写文件、执行命令、安装插件**等操作，会按权限模式请求你批准；
- 看到不认识的命令/路径，先点「拒绝」并问清楚；
- 不要长期使用「全部自动允许」，尤其是工作区包含生产配置或密钥时。

### 4.7 使用小技巧

- 一句话里把目标、范围、验收标准说清楚，比反复追问高效；
- 让它先「只读分析、给方案」，确认后再「动手改」；
- 大任务拆成多个会话/多个步骤；
- 重要改动前让它先说明将修改哪些文件；
- 会话和工具调用都有记录，出问题可以回看；
- 不要让它读取/上传包含密码、token 的文件；`~/.dsh` 和项目里的 `.env` 要特别注意。

---

## 5. 安装插件

### 5.1 插件是什么

DSH 里「一切皆插件」：模型、工具、界面、工作台都是插件。插件以 **bundle** 形式安装到某个 profile（默认 `web`），刷新页面后生效。

安装插件有两类来源：

1. **插件页 / 插件索引**：官方或社区发布、可从 npm 或 Git 安装的 bundle；
2. **本地目录**：从 GitHub 克隆下来的仓库，按路径安装（本文的公司插件就走这种方式）。

### 5.2 方式 A：从插件页安装

1. 左侧 **插件**；
2. 在列表中找到需要的插件，打开开关或点安装；
3. 刷新页面；
4. 需要「发现」页时：插件 → 实验性插件 → 打开 **自定义插件索引** → 发现 → 添加索引源 URL。

> 插件是第三方代码，安装后以你的用户权限运行；只安装可信来源。

### 5.3 方式 B：安装 GitHub 上的本地插件（公司插件）

以本文配套仓库 [dsh-plugins](https://github.com/shenxianlaodie/dsh-plugins) 为例。

**第 1 步：确认 pnpm 可用**

```bash
pnpm -v
```

如果报 `command not found`，回到 2.3 安装。

**第 2 步：克隆仓库**

```bash
git clone https://github.com/shenxianlaodie/dsh-plugins.git ~/dsh-plugins
```

**第 3 步：在 DSH 对话框里让 agent 安装**

新建会话，发送：

```
请用 plugin_manager 安装本地插件：
action=install_bundle
target=/home/你的用户名/dsh-plugins/packages/ad-tools-workbench
```

把路径换成你自己的实际路径（`echo $HOME` 可以查看用户名目录）。agent 会调用插件管理工具；如果当前权限模式要求审批，点允许。

也可以对 agent 说人话：

```
帮我安装 ~/dsh-plugins/packages/ad-tools-workbench 这个 DSH 插件
```

安装成功后会返回 `application: "applied"`。**刷新 DSH 页面**，左侧边栏就会出现对应入口（如「广告智投工作台」）。

**第 4 步：首次登录**

- 点侧边栏插件入口；
- 点「登录」，会弹出受控 Chrome 窗口，用公司钉钉扫码登录；
- 登录成功后插件自动保存登录态并内嵌系统；
- 登录过期时点「重新登录」或「同步 Chrome 登录态」。

### 5.4 两个公司插件

| 插件 | 路径 | 用途 |
| --- | --- | --- |
| 广告智投工作台 | `packages/ad-tools-workbench` | 内嵌广告智投 + agent 对话窗口 + API 工具 |
| FB 工作台 | `packages/fb-workbench` | 内嵌 FB Auto Analytics + 登录令牌 + 投放工具 |

安装命令（把路径替换成实际路径）：

```text
plugin_manager action=install_bundle target=/home/你的用户名/dsh-plugins/packages/ad-tools-workbench
plugin_manager action=install_bundle target=/home/你的用户名/dsh-plugins/packages/fb-workbench
```

安装后的常用玩法：在工作台顶部输入框或右侧「会话」窗口直接下指令，例如：

- 「汇总今天各账户花费，找出 ROAS 异常」
- 「列出今天失败的自动化执行日志」
- 「生成昨天的投放日报，并给出 3 条建议」

写操作（发布、改预算、改规则等）会真实修改线上数据，执行前确认。

### 5.5 更新、禁用、卸载

**更新**（仓库有新提交时）：

```bash
cd ~/dsh-plugins
git pull
```

然后在 DSH「插件」页对相应插件 **禁用 → 启用** 一次（或重启 DSH）。

**禁用 / 卸载**：

- 插件页里关闭开关即可禁用；
- 让 agent 执行 `plugin_manager action=remove_bundle target=包名` 可卸载；
- 插件目录在 `~/.dsh/profiles/web/node_modules`，不要手动改。

### 5.6 插件常见问题

| 现象 | 原因 / 解决 |
| --- | --- |
| 安装报 `spawn pnpm ENOENT` | DSH 进程的 PATH 没有 pnpm。装 pnpm 后**从同一个终端**重启 DSH |
| 安装报版本不兼容 | 插件要求的 DSH 版本与当前不符；升级 DSH 或使用兼容版本 |
| 安装成功但侧边栏没有 | 刷新 DSH 页面；或在插件页确认开关已启用 |
| 更新代码后没变化 | 插件页禁用→启用；仍无效则重启 DSH |
| 工作台白屏 | 检查插件状态、代理端口；点工作台「⟳」刷新 iframe；看 DSH 终端报错 |
| 登录窗口打不开 | 本机没有 Chrome/Chromium；先按第 5 章装好浏览器。仍失败时可用「同步 Chrome 登录态」或手动粘贴令牌（见第 8 章） |
| 工作台提示域名解析失败 | 公司网络/代理问题：让浏览器走公司代理，或按插件 README 配置 `AD_TOOLS_SITE_IP` / `site.json` |
| 插件里提示未登录 | 点「登录」重新走钉钉；或「同步 Chrome 登录态」；或手动粘贴令牌 |

---

## 6. 安全与好习惯

1. **token 链接不要转发**：带 token 的 DSH 地址等于本机登录凭证。
2. **默认只监听 127.0.0.1**：不要把 `--host` 改成对公网开放的地址；需要远程访问时用 SSH 隧道或 HTTPS 反向代理。
3. **插件是代码**：安装即意味着它在你的权限下运行；只安装可信来源。
4. **不要把密钥提交到 Git**：`~/.dsh`、`.env`、插件保存的登录态都在本机，不要打包上传。
5. **写操作先确认**：涉及线上系统（广告预算、发布、用户权限）的操作，先让 agent 说明影响范围。
6. **定期更新**：DSH 还是 preview，升级前看一眼版本说明；插件版本要与 DSH 匹配。

---

## 7. 速查表

| 项目 | 值 |
| --- | --- |
| DSH 仓库 | https://github.com/deepseek-ai/deepseek-harness |
| 官方文档 | https://deepseek-harness.github.io/deepseek-harness/ |
| 公司插件仓库 | https://github.com/shenxianlaodie/dsh-plugins |
| Web UI | `http://127.0.0.1:3080/?token=...`（启动时打印） |
| 数据目录 | `~/.dsh` |
| 插件 profile | `~/.dsh/profiles/web` |
| 启动 | `npx @deepseek-ai/dsh@latest web` |
| 查看帮助 | `dsh --help` / `dsh web --help` |
| 安装本地插件 | `plugin_manager action=install_bundle target=<插件目录>` |

---

---

## 8. Windows 安装与使用（补充）

> Windows 上 DSH 是**原生支持**的，但执行命令用的是 **PowerShell**（工具名 `pwsh`），不是 Linux 的 Bash。下面命令都在 **PowerShell** 里执行，不要照抄前面章节的 Linux 命令。
>
> 如果你用 WSL：DSH 可以装在 WSL 里按 Linux 章节用，但公司插件的登录助手需要调用 Windows 的 Chrome，WSL 里一般找不到；**要用两个公司插件，建议直接用原生 Windows 版 DSH**。

### 8.0 Linux 和 Windows 的差异

| 项目 | Linux | Windows |
| --- | --- | --- |
| 终端 | Bash | PowerShell（或 Windows Terminal 的 PowerShell） |
| 路径 | `/home/你/project` | `C:\Users\你\project` |
| 用户目录变量 | `$HOME` | `$env:USERPROFILE` |
| 环境变量 | `export NAME=value` | `$env:NAME = "value"` |
| 命令连接 | `cmd1 && cmd2` | `cmd1; cmd2` |
| SSH 端口转发 | `ssh -L ...` | 同样在 PowerShell 里执行 `ssh -L ...` |
| DSH 数据目录 | `~/.dsh` | `%USERPROFILE%\.dsh` |

### 8.1 安装 Node.js（≥ 24.9）

**方式 A：winget（Windows 10/11 自带）**

```powershell
winget install OpenJS.NodeJS.LTS --accept-source-agreements
```

**方式 B：官网安装包**：打开 <https://nodejs.org/>，下载 Windows Installer（.msi）安装，一路下一步。

安装完成后**新开一个 PowerShell 窗口**（让 PATH 生效），检查：

```powershell
node -v
npm -v
```

`node -v` 必须 ≥ v24.9（推荐 Node 24 LTS 或更新版本）。

> **常见坑：`npm` 报“无法加载文件 npm.ps1，因为在此系统上禁止运行脚本”**
> 这是 PowerShell 执行策略拦截，不是 Node 坏了。执行一次：
>
> ```powershell
> Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
> ```
>
> 然后重开终端。也可以临时用 `npm.cmd` / `npx.cmd` 代替 `npm` / `npx`。

### 8.2 安装 pnpm、Git、Chrome

```powershell
# pnpm（安装插件必需）
npm install -g pnpm
pnpm -v

# Git（克隆插件仓库）
winget install Git.Git

# Chrome（公司插件登录用）
winget install Google.Chrome
```

装完**重开一个 PowerShell 窗口**，确认：

```powershell
pnpm -v
git --version
```

### 8.3 启动 DSH

```powershell
# 建一个项目目录（也可以换成你已有的项目）
cd $env:USERPROFILE
mkdir my-project -Force
cd my-project

# 启动（首次会提示是否下载，输入 y 回车）
npx @deepseek-ai/dsh@latest web
```

- 浏览器会自动打开；没打开就复制终端里打印的 `http://127.0.0.1:3080/?token=...`；
- 第一次启动 Windows 防火墙可能弹窗，选择**允许专用网络**即可（DSH 只监听本机）；
- 端口冲突时：`npx @deepseek-ai/dsh@latest web --port 8081`；
- 停止：在 PowerShell 窗口按 `Ctrl + C`。

数据目录：`%USERPROFILE%\.dsh`（会话、profile、插件状态都在这里）。

### 8.4 第一次配置

1. 左下角 **设置 → 模型**，填入 DeepSeek API Key；
2. **选择工作区 → 添加目录**，选 `C:\Users\你\my-project`；
3. 新建会话，发一句：

```
用 PowerShell 看一下这个目录里有什么，列出主要文件
```

> Windows 上 agent 用的是 PowerShell。如果它给出 Bash 写法，提醒它「请用 PowerShell 语法」。

权限审批、会话、`@文件`、`/命令` 等用法与 Linux 相同（见第 4 章）。

### 8.5 安装 GitHub 上的插件（Windows）

```powershell
cd $env:USERPROFILE
git clone https://github.com/shenxianlaodie/dsh-plugins.git
```

然后回到 DSH 对话框，让 agent 安装（路径改成你自己的）：

```
请用 plugin_manager 安装本地插件：
action=install_bundle
target=C:\Users\你\dsh-plugins\packages\ad-tools-workbench
```

安装成功返回 `application: "applied"` 后，**刷新 DSH 页面**，左侧出现「广告智投工作台」。

> - 路径里有空格/中文一般没问题；如果安装报错，把完整报错发给 agent。
> - 报 `spawn pnpm ENOENT`：说明 DSH 进程找不到 pnpm。确认新开的 PowerShell 里 `pnpm -v` 正常，然后**用这个终端重新启动 DSH**。
> - 安装插件需要审批：点允许；或者当前权限模式是 `never` 时先切换权限模式。

### 8.6 Windows 上的网络与登录

**代理**

广告智投插件会依次尝试：环境变量 → Windows 系统代理（注册表 Internet Settings）→ 直连 / 站点 IP。大多数用 Hiddify/v2ray 开系统代理的情况可以自动识别。

如果自动识别失败（比如公司用的是 PAC 脚本），启动 DSH 前在 PowerShell 里显式指定：

```powershell
# 指定 HTTP 代理（按你的代理端口修改）
$env:HTTPS_PROXY = "http://127.0.0.1:12334"
# 或
$env:AD_TOOLS_UPSTREAM_PROXY = "http://127.0.0.1:12334"

# 指定站点 IP（DNS 解析不了时）
$env:AD_TOOLS_SITE_IP = "x.x.x.x"
```

想永久生效（新终端生效）：

```powershell
setx HTTPS_PROXY "http://127.0.0.1:12334"
setx AD_TOOLS_SITE_IP "x.x.x.x"
```

也可以把 IP 写进：`%USERPROFILE%\.dsh\state\ad-tools-workbench\site.json`

```json
{ "ip": "x.x.x.x" }
```

**登录**

- 点工作台 **登录**：插件会在 `Program Files`、`Program Files (x86)`、`%LOCALAPPDATA%` 下自动查找 Chrome/Edge，打开受控窗口，钉钉扫码后自动保存登录态；
- 登录过期：点 **重新登录**，或 **同步 Chrome 登录态**（从你日常 Chrome 的登录态导入）；
- 手动兜底：
  - FB 工作台：在已登录的 Chrome 里按 `F12` → Console，执行 `localStorage.getItem('fb_auth_token')`，把值粘贴到工作台「我已有令牌」；
  - 广告智投：优先用「登录」或「同步 Chrome 登录态」，因为钉钉登录主要依赖 Cookie；只有在控制台能拿到 `sessionStorage.getItem('token')` 时才手动粘贴。

### 8.7 Windows 常见问题

| 现象 | 解决 |
| --- | --- |
| `npm`/`pnpm` 提示“禁止运行脚本” | `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`，重开终端 |
| 安装完 `node`/`pnpm` 仍找不到 | 关闭并重新打开 PowerShell（PATH 需要新终端才生效） |
| `npx` 卡在下载 | 检查网络/代理；或先 `npm config set registry https://registry.npmmirror.com` |
| 防火墙弹窗 | 选择“允许专用网络”，DSH 仍只监听本机 |
| 中文路径/空格路径导致工具报错 | 尽量把项目和插件仓库放在纯英文路径，如 `C:\dev\...` |
| 登录窗口打不开 | 确认 `winget install Google.Chrome` 完成；或改用「同步 Chrome 登录态」/手动令牌 |
| agent 用了 Bash 语法 | 明确要求“用 PowerShell 语法”，或让它先 `$PSVersionTable` 确认环境 |
| 每条命令都不保留 `cd` | Windows 没有持久 PTY，每条命令都是新 shell；让 agent 用工具的 `workdir` 参数，不要依赖上一条 `cd` |
| 删除/写入越界 | Windows 沙箱是**部分限制**（主要限制写入，不限制读取和网络）；不要把 DSH 沙箱当作安全隔离 |
| WSL 里公司插件登录失败 | WSL 看不到 Windows Chrome；改用原生 Windows 版 DSH |

### 8.8 Windows 速查

```powershell
# 安装依赖
winget install OpenJS.NodeJS.LTS; npm install -g pnpm
winget install Git.Git; winget install Google.Chrome

# 启动
cd $env:USERPROFILE\my-project
npx @deepseek-ai/dsh@latest web

# 数据目录
$env:USERPROFILE\.dsh

# 克隆插件
git clone https://github.com/shenxianlaodie/dsh-plugins.git $env:USERPROFILE\dsh-plugins

# 安装插件（在 DSH 对话框里让 agent 执行）
# plugin_manager action=install_bundle target=C:\Users\你\dsh-plugins\packages\ad-tools-workbench
```

---

## 附：从零到用起来的完整命令（复制版）

```bash
# 1) Node 24
nvm install 24 && nvm use 24

# 2) pnpm
npm install -g pnpm

# 3) 启动 DSH（在项目目录里）
cd ~/my-project
npx @deepseek-ai/dsh@latest web

# 4) 浏览器打开终端里打印的带 token 地址
#    设置 → 模型 → 填 DeepSeek API Key
#    选择工作区 → 添加 ~/my-project 并选中

# 5) 另开一个终端，克隆公司插件仓库
git clone https://github.com/shenxianlaodie/dsh-plugins.git ~/dsh-plugins

# 6) 回到 DSH 对话框，对 agent 说：
#    请用 plugin_manager 安装 ~/dsh-plugins/packages/ad-tools-workbench
#    刷新页面，侧边栏出现「广告智投工作台」，点「登录」扫码
```
