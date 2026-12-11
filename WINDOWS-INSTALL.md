# dsh-ssh-tunnel-manager — Windows 安装说明

通用 SSH 隧道管理器：在 DSH 里定义 SSH 连接与转发规则（-L / -R / SOCKS5），
DSH 负责连接、断线自动重连（指数退避）、退出自动断开。

## 前提

- Windows 10/11，已安装 DSH（Web GUI 能用）
- DSH 版本需满足 `^0.2.3-alpha.4`（在 PowerShell 里运行 `dsh --version` 查看；
  若低于 0.2.3，安装会被 engines 检查拦截——先升级 DSH 或联系开发者调整版本范围）
- **无需**安装 Node 依赖或编译器：压缩包已附带 `node_modules`（全部为纯 JS）

## 安装步骤

1. 把 `dsh-ssh-tunnel-manager` 文件夹解压/复制到 Windows 上任意位置，
   例如 `C:\Users\<你的用户名>\dsh-ssh-tunnel-manager`
   （路径建议避免中文和空格）。

2. 打开 DSH Web GUI → **Plugins（插件）** 页 → **Add plugin（添加插件）**
   → 选择上面那个文件夹 → 确认安装。

3. 刷新浏览器页面（Ctrl+F5）。

4. 打开 **Settings（设置）→ SSH 隧道**，即可看到管理页面：
   新建连接、编辑转发规则、启停、查看实时状态、导入 `~/.ssh/config`。

## Windows 注意事项

- **密钥/配置文件位置**：Windows 上 OpenSSH 使用 `C:\Users\<用户名>\.ssh\`
  （即 `~/.ssh`）。「导入 ~/.ssh/config」读取的就是这个文件。
- **认证方式建议用密钥文件**（`IdentityFile` 或界面里直接填私钥路径）。
  Windows 自带的 OpenSSH Authentication Agent 与 ssh2 的 agent 通道兼容性有限，
  不推荐依赖它。
- 私钥带口令（passphrase）时，在连接编辑里填写口令即可，口令存入 DSH 凭据服务。
- **隧道只监听 127.0.0.1**：其他机器无法直接访问你映射的端口；如需局域网访问，
  请自行在隧道前端再加一层转发。
- 数据目录：`C:\Users\<用户名>\.dsh\data\tunnel-manager\`
  （config.json 配置、known-hosts.json 主机密钥指纹、secrets.json 口令回退存储）。
- `-R`（远程转发）能否成功取决于 SSH 服务器的 `GatewayPorts`/`AllowTcpForwarding`
  设置，与本机无关。

## 验证安装成功

- Plugins 页里 `dsh-ssh-tunnel-manager` 行显示为已启用；
- 设置导航里出现「SSH 隧道」条目；
- 想进一步验证：随便建一条指向你能连通的 SSH 服务器的 -L 规则，
  看状态点变绿、`curl http://127.0.0.1:<本地端口>` 有响应。

## 卸载

Plugins 页 → `dsh-ssh-tunnel-manager` → 移除/禁用；数据目录可手动删除。