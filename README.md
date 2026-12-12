# dsh-ssh-tunnel-manager

[English](README.en.md) | 简体中文

通用 SSH 隧道管理器，适用于 [DeepSeek Harness](https://github.com/deepseek-ai/dsh)。
DSH 自身充当隧道守护进程：定义 SSH 连接与转发规则，DSH 启动时自动连接、
保持会话、断线后指数退避重连、退出时自动断开。

所有操作都在 **设置 → SSH 隧道** 页面完成。完整使用指南见
[docs/DETAIL.md](docs/DETAIL.md)。

## 功能特性

- **连接管理**：主机/端口/用户，支持密钥文件（含口令）、密码、SSH agent
  三种认证；支持多级跳板链（ProxyJump 语义）。
- **转发规则**，每条连接任意数量：
  - `-L` 本地端口转发（`127.0.0.1:本地端口 → 远程`）
  - `-R` 远程端口转发（目标主机默认 `127.0.0.1`，可配置；受服务器 `GatewayPorts` 约束）
  - SOCKS5 代理（`-D` 语义，仅支持 TCP CONNECT）
- **生命周期**：DSH 启动即连接；断线后指数退避重连（1 秒 → 30 秒，可配置）；
  退出时优雅断开；设置页有实时状态与最近事件日志（3 秒轮询）。
- **安全默认值**：监听只绑定 `127.0.0.1`；服务器主机密钥首次使用时固定
  （accept-new），密钥变更会拒绝连接（防中间人）；密码与密钥口令走 DSH
  凭据服务（回退到 0600 权限的本地文件）；宿主 API 仅限回环地址，且叠加
  Web 认证 + 自定义请求头双重校验。
- **密钥易用性**：密钥路径留空时自动回退到默认密钥
  （`~/.ssh/id_ed25519` → `id_ecdsa` → `id_rsa`）；「选择密钥」下拉列出
  `~/.ssh` 下的 `id_*` 私钥（只读文件名和路径，绝不读内容）。
- **导入**：从 `~/.ssh/config` 读取主机（支持 HostName/User/Port/IdentityFile/
  ProxyJump；不支持 `Include`/`Match`，`ProxyCommand` 会在界面里提示警告）。

## 安装

发布到 npm 后，在 Web GUI：**Plugins（插件）→ Add plugin（添加插件）** →
输入 `dsh-ssh-tunnel-manager`（npm 包名），或输入
`github:Renzishi/dsh-ssh-tunnel-manager`（GitHub 源），DSH 会自动安装并启用。

从本地目录安装（开发用）：同一对话框里选择目录即可；如果目录里没有
`node_modules`，先在其中运行 `npm install`（依赖全部是纯 JS，无需编译器）。

要求 DSH 版本 **0.2.3-alpha.4 及以上**，无上限（见 `package.json` 的
`engines.dsh`；PowerShell 里 `dsh --version` 查看，低于该版本会被 engines
检查拦截）。

> **安装报错排查**：若安装器报 `ERR_PNPM_IGNORED_BUILDS`（提到 `ssh2` /
> `cpu-features`），那是 pnpm 的构建脚本策略拦截了 ssh2 的**可选**原生加速
> 脚本。插件不依赖它们（纯 JS 回退，无需编译器即可完整运行）。想消除报错：
> 在 DSH profile 目录执行 `pnpm approve-builds`，或在 profile 的
> `pnpm-workspace.yaml` 的 `allowBuilds:` 下添加 `ssh2: true` 与
> `'cpu-features': true`。

### Windows 注意事项

安装方式与上面相同（**Plugins → Add plugin** 里输入包名或 `github:` 源即可）；
依赖由 pnpm 自动安装，全部是纯 JS，**无需安装 Node 依赖或编译器**。
以下是 Windows 特有的注意事项：

- **密钥位置**：Windows 上 OpenSSH 使用 `C:\Users\<用户名>\.ssh\`（即 `~/.ssh`），
  「导入 ~/.ssh/config」读取的就是这个文件。
- **认证建议用密钥文件**（填私钥路径或留空用默认密钥）。Windows 自带的
  OpenSSH Authentication Agent 与 ssh2 的 agent 通道兼容性有限，不推荐依赖。
- 私钥带口令时，在连接编辑里填写即可，口令存入 DSH 凭据服务。
- **隧道只监听 127.0.0.1**：其他机器无法直接访问映射的端口；如需局域网访问，
  请自行在隧道前端再加一层转发。
- 数据目录：`C:\Users\<用户名>\.dsh\data\tunnel-manager\`
  （config.json 配置、known-hosts.json 主机密钥指纹、secrets.json 口令回退存储）。
- `-R`（远程转发）能否成功取决于 SSH 服务器的 `GatewayPorts`/`AllowTcpForwarding`
  设置，与本机无关。

### 验证安装成功

- Plugins 页里 `dsh-ssh-tunnel-manager` 行显示为已启用；
- 设置导航里出现「SSH 隧道」条目；
- 进一步验证：建一条指向你能连通的 SSH 服务器的 `-L` 规则，看状态点变绿、
  `curl http://127.0.0.1:<本地端口>` 有响应。

### 卸载

Plugins 页 → `dsh-ssh-tunnel-manager` → 移除/禁用；数据目录可手动删除。

## 开发 / 测试

```sh
npm test               # 全内联测试：进程内 ssh2 服务器，无需联网
```

测试覆盖：配置校验、SOCKS5 状态机、端到端隧道（-L、SOCKS、跳板链、重连、
主机密钥固定），以及客户端渲染冒烟测试。

## 项目结构

```
index.js            宿主侧：配置 schema、API 路由、引擎生命周期
client.js           客户端侧：设置 → SSH 隧道 页面
lib/engine.js       连接运行器、跳板链、-L/-R/SOCKS、重连
lib/store.js        配置持久化、校验、known-hosts 固定、凭据存储
lib/socks5.js       极简 SOCKS5 服务器（CONNECT）
lib/ssh-config.js   ~/.ssh/config 解析器（导入对话框用）
lib/util.js         流/错误小工具
locale/             中英文字典（宿主侧元数据）
docs/DETAIL.md      完整中文使用指南
test/               node:test 测试套件（npm test 运行）
```

## 已知限制（v1）

- 不支持 `.ppk`（PuTTY）密钥、`ProxyCommand`、2FA/keyboard-interactive 认证。
- SOCKS5 仅支持 TCP CONNECT（无 UDP ASSOCIATE）。
- `-R` 依赖 SSH 服务器的 `GatewayPorts`/`AllowTcpForwarding` 设置。
- 导入不展开 `Include`、不评估 `Match` 块。
- Windows 自带 OpenSSH agent 与 ssh2 兼容性有限，建议用密钥文件认证。
- v1 有意不注册任何 agent 工具。

## 许可

GPL-2.0-only —— 见 [LICENSE](LICENSE)。

Copyright (c) 2026 renzishi
