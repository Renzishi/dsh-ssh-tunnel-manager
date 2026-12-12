# SSH 隧道管理（dsh-ssh-tunnel-manager）

由 DeepSeek Harness 托管的通用 SSH 隧道管理器。你在设置页里定义 SSH 连接和转发规则，DSH 负责全部生命周期：启动时自动连接、断线自动重连、退出时自动断开——不需要任何手动终端命令。

## 功能

- **三种转发**，挂在任意 SSH 连接下，同一条连接的多个规则复用同一条 SSH 连接（多通道）：
  - **本地转发（-L）**：`127.0.0.1:本地端口 → 目标主机:目标端口`（目标以 SSH 服务器视角解析）
  - **远程转发（-R）**：`服务器绑定地址:远端监听端口 → 目标主机:目标端口`（目标主机默认 `127.0.0.1` 即 DSH 本机服务，可改为 DSH 机器可达的任意地址；等价于 `ssh -R 远端监听端口:目标主机:目标端口`）
  - **SOCKS5 代理（-D）**：本地起 SOCKS5 监听，CONNECT 方式经隧道转发
- **跳板链（ProxyJump 语义）**：每条连接可挂多级跳板，按顺序逐跳建立，最终到达目标服务器。
- **自动重连**：断线后指数退避（1s 起，封顶 30s，可在插件配置里调整）无限重试；keepalive 30s×3 探测死链。
- **主机密钥固定（pin）**：首次连接接受并记录 SHA256 指纹到 `$DSH_HOME/data/tunnel-manager/known-hosts.json`；指纹变化一律拒绝连接（防中间人）。
- **认证方式**：密钥文件（OpenSSH 格式 PEM/OPENSSH，可带口令凭据引用）、密码（经 DSH 凭据服务存储，绝不写入配置/日志/模型上下文）、SSH agent（Linux `SSH_AUTH_SOCK`；Windows 支持有限，建议用密钥文件）。
- **~/.ssh/config 导入**：设置页一键解析本机的 `~/.ssh/config`，把 HostName/Port/User/IdentityFile/ProxyJump 填进表单（只是复制字段，不是运行时依赖）。
- **实时状态**：设置页显示每条连接的状态（未运行/连接中/已连接/重连中/出错 + 最近错误）与每条规则的监听状态，可手动启停、测试连接、查看最近事件。

## 使用方法

1. 安装本插件后打开 **设置 → SSH 隧道**。
2. 点 **新建连接**（或 **从 ~/.ssh/config 导入**），填写主机/用户/认证方式；需要跳板就添加跳板行。
3. 在 **转发规则** 里添加规则：选类型（本地 -L / 远程 -R / SOCKS5 -D），填端口。
4. **测试连接** 验证认证与主机密钥，然后 **保存**。勾选"DSH 启动时自动连接"的连接会在 DSH 启动时自动拉起。
5. 之后无需任何手动操作：DSH 在跑隧道就在，断线自动重连，DSH 退出隧道全部关闭。

## 数据与配置

- 隧道定义：`$DSH_HOME/data/tunnel-manager/config.json`（0600）
- 主机密钥指纹：`$DSH_HOME/data/tunnel-manager/known-hosts.json`
- 密码：DSH 凭据服务（记录名形如 `DSH_TUNNEL_PW_<连接ID>`）；凭据服务缺席时退回 0600 的 `secrets.json`
- 调参（keepalive、重连退避、超时、数据目录）：插件行配置（`cordis.patch.yml` 里 `tunnel-manager` 条目的 `config`）

## 安全约定

- 所有本地监听只绑定 `127.0.0.1`。
- 管理 API 仅接受回环请求，写操作要求自定义头（跨站页面无法伪造）。
- 密码只进凭据服务，界面与日志永远只显示"已设置/未设置"。

## 已知限制（v1）

- 不支持 `.ppk`（PuTTY）密钥、`ProxyCommand`、keyboard-interactive/2FA。
- SOCKS 仅支持 TCP CONNECT，不支持 UDP ASSOCIATE。
- `~/.ssh/config` 导入不处理 `Include` 与 `Match` 块。
- Windows 上 SSH agent 支持有限（Pageant 未适配），密钥文件最可靠。
- 远程转发（-R）的绑定在 SSH 服务器侧，受服务器 `GatewayPorts` 等配置约束。