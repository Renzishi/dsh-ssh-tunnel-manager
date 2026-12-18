/**
 * dsh-ssh-tunnel-manager — client half.
 *
 * Registers a Settings section ("SSH tunnels") that lists connections and
 * their live tunnel status, edits connection + forward-rule definitions,
 * stores passwords through the host, and imports hosts from ~/.ssh/config.
 *
 * Plain React (createElement) with host theme tokens; no Harness client
 * packages are imported, per plugin UI practices.
 */
window.__ModuleLoader__.load({
  id: 'dsh-ssh-tunnel-manager',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useSyncExternalStore } = React;

    const NS = 'dsh-ssh-tunnel-manager';
    const API = '/api/ssh-tunnel-manager';

    const dictionaries = {
      zh: {
        sectionLabel: 'SSH 隧道',
        intro: '由 DSH 托管的 SSH 隧道：启动自动连接，断线自动重连，退出自动断开。监听仅绑定 127.0.0.1。',
        newConnection: '新建连接',
        importSshConfig: '从 ~/.ssh/config 导入',
        phaseStopped: '未运行',
        phaseConnecting: '连接中…',
        phaseConnected: '已连接',
        phaseReconnecting: '重连中…',
        phaseError: '出错',
        start: '启动',
        stop: '停止',
        edit: '编辑',
        delete: '删除',
        confirmDelete: '确认删除？',
        save: '保存',
        cancel: '取消',
        testConnection: '测试连接',
        testing: '测试中…',
        via: '经由',
        jumpsCount: '{n} 级跳板',
        // form
        formTitleNew: '新建连接',
        formTitleEdit: '编辑连接',
        fName: '名称',
        fEnabled: 'DSH 启动时自动连接',
        fHost: '主机',
        fPort: '端口',
        fUser: '用户',
        fAuthType: '认证方式',
        authKey: '密钥文件',
        authPassword: '密码',
        authAgent: 'SSH agent',
        fKeyPath: '密钥路径',
        keyPathPlaceholder: '留空 = 使用默认密钥',
        keyPathHint: '留空时依次尝试 ~/.ssh/id_ed25519、~/.ssh/id_ecdsa、~/.ssh/id_rsa，使用第一个存在的；也可点「选择密钥」从列表挑。',
        pickKey: '选择密钥',
        pickKeyPlaceholder: '从 ~/.ssh 选择…',
        fPassphraseRef: '口令凭据引用（可选）',
        fAgentPath: 'agent 路径（可选，默认 SSH_AUTH_SOCK）',
        passwordStored: '已保存',
        passwordNotSet: '未设置',
        passwordPlaceholder: '输入新密码（留空则不修改）',
        clearPassword: '清除已存密码',
        jumpHosts: '跳板机（可选，按跳转顺序）',
        addJump: '添加跳板',
        jumpN: '跳板 {n}',
        // forwards
        forwards: '转发规则',
        addForward: '添加规则',
        noForwardsHint: '没有启用的转发规则：保存后该连接只会维持 SSH 会话（状态监控、自动重连、固定主机密钥），不会转发任何数据。如需转发，请点「添加规则」。',
        noForwardsNote: '无转发规则（仅维持会话）',
        ruleLocal: '本地 -L',
        ruleRemote: '远程 -R',
        ruleSocks: 'SOCKS5 -D',
        fLocalPort: '本地端口',
        fRemoteHost: '目标主机',
        fRemoteHostDefault: '留空 = 127.0.0.1',
        fRemotePort: '目标端口',
        fRemoteListenPort: '远端监听端口',
        fRemoteBindAddr: '服务器绑定地址',
        fEnabledRule: '启用',
        forwardActive: '监听中',
        forwardInactive: '未监听',
        forwardDisabled: '已停用',
        // import
        importTitle: '选择要导入的主机（来自 ~/.ssh/config）',
        importNone: '没有可导入的主机（文件缺失或只有通配条目）',
        importProxyCommand: '含 ProxyCommand，导入后需手动处理',
        importJumps: '跳板',
        // misc
        recentEvents: '最近事件',
        configDir: '配置目录',
        loadError: '配置加载异常',
        dismissNotice: '关闭通知',
        noConnections: '还没有连接。点击“新建连接”添加，或从 ~/.ssh/config 导入。',
        actionFailed: '操作失败',
        testOk: '连接成功',
        deleteConnectionTitle: '删除连接及其全部转发规则',
      },
      en: {
        sectionLabel: 'SSH tunnels',
        intro: 'SSH tunnels owned by DSH: connect at startup, reconnect automatically, close on exit. Listeners bind 127.0.0.1 only.',
        newConnection: 'New connection',
        importSshConfig: 'Import from ~/.ssh/config',
        phaseStopped: 'Stopped',
        phaseConnecting: 'Connecting…',
        phaseConnected: 'Connected',
        phaseReconnecting: 'Reconnecting…',
        phaseError: 'Error',
        start: 'Start',
        stop: 'Stop',
        edit: 'Edit',
        delete: 'Delete',
        confirmDelete: 'Delete?',
        save: 'Save',
        cancel: 'Cancel',
        testConnection: 'Test connection',
        testing: 'Testing…',
        via: 'via',
        jumpsCount: '{n} jump(s)',
        formTitleNew: 'New connection',
        formTitleEdit: 'Edit connection',
        fName: 'Name',
        fEnabled: 'Auto-connect when DSH starts',
        fHost: 'Host',
        fPort: 'Port',
        fUser: 'User',
        fAuthType: 'Auth method',
        authKey: 'Key file',
        authPassword: 'Password',
        authAgent: 'SSH agent',
        fKeyPath: 'Key path',
        keyPathPlaceholder: 'empty = use a default key',
        keyPathHint: 'When empty, tries ~/.ssh/id_ed25519, then id_ecdsa, then id_rsa — the first one that exists. Or pick one from the list.',
        pickKey: 'Pick key',
        pickKeyPlaceholder: 'Pick from ~/.ssh…',
        fPassphraseRef: 'Passphrase credential ref (optional)',
        fAgentPath: 'Agent path (optional, defaults to SSH_AUTH_SOCK)',
        passwordStored: 'Stored',
        passwordNotSet: 'Not set',
        passwordPlaceholder: 'Enter a new password (leave blank to keep)',
        clearPassword: 'Clear stored password',
        jumpHosts: 'Jump hosts (optional, in hop order)',
        addJump: 'Add jump host',
        jumpN: 'Jump {n}',
        forwards: 'Forward rules',
        addForward: 'Add rule',
        noForwardsHint: 'No enabled forward rules: after saving, this connection only maintains the SSH session (status monitoring, auto-reconnect, host-key pinning) and forwards no data. Add a rule if you need forwarding.',
        noForwardsNote: 'No forward rules (session only)',
        ruleLocal: 'Local -L',
        ruleRemote: 'Remote -R',
        ruleSocks: 'SOCKS5 -D',
        fLocalPort: 'Local port',
        fRemoteHost: 'Target host',
        fRemoteHostDefault: 'empty = 127.0.0.1',
        fRemotePort: 'Target port',
        fRemoteListenPort: 'Remote listen port',
        fRemoteBindAddr: 'Server bind address',
        fEnabledRule: 'Enabled',
        forwardActive: 'Listening',
        forwardInactive: 'Not listening',
        forwardDisabled: 'Disabled',
        importTitle: 'Pick hosts to import (from ~/.ssh/config)',
        importNone: 'No importable hosts (file missing or wildcard-only)',
        importProxyCommand: 'Has ProxyCommand; handle it manually after import',
        importJumps: 'jumps',
        recentEvents: 'Recent events',
        configDir: 'Config directory',
        loadError: 'Config load problem',
        dismissNotice: 'Dismiss notification',
        noConnections: 'No connections yet. Create one, or import from ~/.ssh/config.',
        actionFailed: 'Action failed',
        testOk: 'Connection OK',
        deleteConnectionTitle: 'Delete the connection and all its forward rules',
      },
    };

    const CSS = `
.tm-root{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,#ddd);display:flex;flex-direction:column;gap:12px;max-width:860px}
.tm-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.tm-head h2{font-size:16px;margin:0;font-weight:600}
.tm-intro{color:var(--dsw-alias-label-secondary,#999);margin:0}
.tm-btn{appearance:none;border:1px solid var(--dsw-alias-border-primary,#444);background:transparent;color:inherit;border-radius:6px;padding:3px 10px;font-size:13px;cursor:pointer;font-family:inherit}
.tm-btn:hover{background:var(--dsw-alias-fill-secondary,rgba(255,255,255,.06))}
.tm-btn:disabled{opacity:.5;cursor:default}
.tm-btn-primary{border-color:var(--dsw-alias-accent-primary,#247bbf);color:var(--dsw-alias-accent-primary,#247bbf)}
.tm-btn-danger{border-color:var(--dsw-alias-state-danger-primary,#d64545);color:var(--dsw-alias-state-danger-primary,#d64545)}
.tm-card{border:1px solid var(--dsw-alias-border-primary,#3a3a3a);border-radius:8px;padding:10px 12px;display:flex;flex-direction:column;gap:8px}
.tm-card-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.tm-card-title{font-weight:600}
.tm-card-target{color:var(--dsw-alias-label-secondary,#999);font-family:var(--ds-font-family-code,monospace);font-size:12px;overflow-wrap:anywhere}
.tm-card-actions{margin-left:auto;display:flex;gap:6px}
.tm-badge{display:inline-flex;align-items:center;gap:5px;border-radius:999px;padding:1px 8px;font-size:12px;border:1px solid var(--dsw-alias-border-primary,#444)}
.tm-dot{width:7px;height:7px;border-radius:50%;display:inline-block}
.tm-dot-connected{background:var(--dsw-alias-state-success-primary,#2e9e5b)}
.tm-dot-connecting{background:var(--dsw-alias-state-warning-primary,#d9930d)}
.tm-dot-error{background:var(--dsw-alias-state-danger-primary,#d64545)}
.tm-dot-stopped{background:var(--dsw-alias-label-tertiary,#777)}
.tm-error{color:var(--dsw-alias-state-danger-primary,#d64545);overflow-wrap:anywhere}
.tm-warn{color:var(--dsw-alias-state-warning-primary,#d9930d)}
.tm-muted{color:var(--dsw-alias-label-secondary,#999)}
.tm-forward-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-family:var(--ds-font-family-code,monospace);font-size:12px}
.tm-type-tag{border:1px solid var(--dsw-alias-border-primary,#444);border-radius:4px;padding:0 5px;font-size:11px}
.tm-form{border:1px solid var(--dsw-alias-accent-primary,#247bbf);border-radius:8px;padding:12px;display:flex;flex-direction:column;gap:10px}
.tm-form section{display:flex;flex-direction:column;gap:8px}
.tm-form h3{margin:0;font-size:13px;font-weight:600}
.tm-field{display:flex;flex-direction:column;gap:3px}
.tm-field>span{color:var(--dsw-alias-label-secondary,#999);font-size:12px}
.tm-input,.tm-select{appearance:none;border:1px solid var(--dsw-alias-border-primary,#444);background:var(--dsw-alias-fill-primary,rgba(0,0,0,.15));color:inherit;border-radius:6px;padding:4px 8px;font-size:13px;font-family:inherit;min-width:0}
.tm-input:focus,.tm-select:focus{outline:1px solid var(--dsw-alias-accent-primary,#247bbf)}
.tm-row{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end}
.tm-row .tm-field{flex:1;min-width:120px}
.tm-row .tm-field-narrow{flex:0 0 90px;min-width:70px}
.tm-key-hint{flex-basis:100%;font-size:12px;color:var(--dsw-alias-label-secondary,#999);margin-top:-2px}
.tm-checkbox{display:flex;align-items:center;gap:6px;padding-bottom:5px}
.tm-form-actions{display:flex;gap:8px;flex-wrap:wrap}
.tm-list-row{display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;border-top:1px dashed var(--dsw-alias-border-primary,#3a3a3a);padding-top:8px}
.tm-import-row{display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--dsw-alias-border-primary,#3a3a3a);border-radius:6px;cursor:pointer}
.tm-import-row:hover{background:var(--dsw-alias-fill-secondary,rgba(255,255,255,.06))}
.tm-events{border-top:1px solid var(--dsw-alias-border-primary,#3a3a3a);padding-top:6px}
.tm-events summary{cursor:pointer;color:var(--dsw-alias-label-secondary,#999)}
.tm-events ul{margin:6px 0 0;padding-left:18px;color:var(--dsw-alias-label-secondary,#999);font-size:12px}
.tm-foot{color:var(--dsw-alias-label-tertiary,#777);font-size:12px;overflow-wrap:anywhere}
`;

    function randomId(prefix) {
      const bytes = new Uint8Array(4);
      crypto.getRandomValues(bytes);
      return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    }

    async function api(path, body) {
      const headers = { 'x-dsh-ssh-tunnel-manager': '1' };
      const init = { method: body ? 'POST' : 'GET', headers };
      if (body) {
        headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const response = await fetch(API + path, init);
      let json = {};
      try {
        json = await response.json();
      } catch {
        /* non-JSON error page */
      }
      if (!response.ok || json.ok === false) {
        throw new Error(json.error || `HTTP ${response.status}`);
      }
      return json;
    }

    /**
     * Read the host's SSE notification stream. Uses fetch (not EventSource)
     * so we can attach the trusted header the /events route requires; the
     * response body is consumed as a stream and SSE frames are parsed here.
     * Resolves only when the stream ends or the signal aborts.
     */
    async function connectEventStream(onEvent, signal) {
      const response = await fetch(API + '/events', {
        headers: { 'x-dsh-ssh-tunnel-manager': '1' },
        signal,
      });
      if (!response.ok || !response.body) {
        throw new Error(`event stream failed: HTTP ${response.status}`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let separator;
        while ((separator = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, separator);
          buffer = buffer.slice(separator + 2);
          const payload = frame
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trim())
            .join('\n');
          if (payload) {
            try {
              onEvent(JSON.parse(payload));
            } catch {
              /* ignore malformed frame */
            }
          }
        }
      }
    }

    function emptyJump() {
      return { host: '', port: 22, user: '', auth: { type: 'key', keyPath: '' } };
    }

    function emptyForward() {
      return {
        id: randomId('fwd'),
        type: 'local',
        localPort: '',
        remoteHost: '127.0.0.1',
        remotePort: '',
        remoteBindAddr: '127.0.0.1',
        enabled: true,
      };
    }

    function draftFromConnection(conn, passwordsEntry) {
      const ssh = conn.ssh || {};
      const auth = ssh.auth || {};
      return {
        id: conn.id,
        name: conn.name || '',
        enabled: conn.enabled !== false,
        ssh: {
          host: ssh.host || '',
          port: ssh.port || 22,
          user: ssh.user || '',
          auth: {
            type: auth.type || 'key',
            keyPath: auth.keyPath || '',
            passphraseRef: auth.passphraseRef || '',
            passwordRef: auth.passwordRef || '',
            agentPath: auth.agentPath || '',
          },
          jumps: (Array.isArray(ssh.jumps) ? ssh.jumps : []).map((jump) => ({
            host: jump.host || '',
            port: jump.port || 22,
            user: jump.user || '',
            auth: {
              type: (jump.auth && jump.auth.type) || 'key',
              keyPath: (jump.auth && jump.auth.keyPath) || '',
              passphraseRef: (jump.auth && jump.auth.passphraseRef) || '',
              passwordRef: (jump.auth && jump.auth.passwordRef) || '',
              agentPath: (jump.auth && jump.auth.agentPath) || '',
            },
          })),
        },
        passwordText: '',
        clearPasswords: new Set(),
        jumpPasswordText: {},
        jumpClearPasswords: new Set(),
        passwordsEntry: passwordsEntry || { main: false, jumps: [] },
        forwards: [],
      };
    }

    function statusFor(snapshot, connectionId) {
      const found = (snapshot?.status?.connections || []).find((item) => item.id === connectionId);
      return found || null;
    }

    function forwardStatusFor(status, forwardId) {
      return (status?.forwards || []).find((item) => item.id === forwardId) || null;
    }

    function PhaseBadge({ phase, t }) {
      const dotClass =
        phase === 'connected'
          ? 'tm-dot tm-dot-connected'
          : phase === 'error'
            ? 'tm-dot tm-dot-error'
            : phase === 'stopped'
              ? 'tm-dot tm-dot-stopped'
              : 'tm-dot tm-dot-connecting';
      const key = `phase${phase.charAt(0).toUpperCase()}${phase.slice(1)}`;
      const label = t(key) || phase;
      return h('span', { className: 'tm-badge' }, h('span', { className: dotClass }), label);
    }

    function Field({ label, children, narrow }) {
      return h(
        'label',
        { className: narrow ? 'tm-field tm-field-narrow' : 'tm-field' },
        h('span', null, label),
        children,
      );
    }

    function AuthFields({ auth, onChange, t, passwordState, onPasswordText, onClearPassword, jumpIndex, keyOptions }) {
      const type = auth.type || 'key';
      const set = (patch) => onChange({ ...auth, ...patch });
      const nodes = [
        h(
          'select',
          {
            className: 'tm-select',
            value: type,
            onChange: (event) => set({ type: event.target.value }),
          },
          h('option', { value: 'key' }, t('authKey')),
          h('option', { value: 'password' }, t('authPassword')),
          h('option', { value: 'agent' }, t('authAgent')),
        ),
      ];
      if (type === 'key') {
        nodes.push(
          h(
            'div',
            { className: 'tm-row', style: { flexBasis: '100%' } },
            h(Field, { label: t('fKeyPath') },
              h('input', {
                className: 'tm-input',
                value: auth.keyPath || '',
                placeholder: t('keyPathPlaceholder'),
                onChange: (event) => set({ keyPath: event.target.value }),
              })),
            keyOptions && keyOptions.length
              ? h(Field, { label: t('pickKey'), narrow: true },
                  h('select', {
                    className: 'tm-select',
                    value: '',
                    onChange: (event) => {
                      if (event.target.value) set({ keyPath: event.target.value });
                    },
                  },
                    h('option', { value: '' }, t('pickKeyPlaceholder')),
                    keyOptions.map((keyEntry) =>
                      h('option', { key: keyEntry.path, value: keyEntry.path }, keyEntry.name)),
                  ))
              : null,
          ),
          h('span', { className: 'tm-key-hint' }, t('keyPathHint')),
          h(Field, { label: t('fPassphraseRef') },
            h('input', {
              className: 'tm-input',
              value: auth.passphraseRef || '',
              onChange: (event) => set({ passphraseRef: event.target.value }),
            })),
        );
      } else if (type === 'password') {
        const stored = passwordState ? passwordState.main : false;
        nodes.push(
          h('div', { className: 'tm-row' },
            h(Field, { label: t('authPassword') },
              h('input', {
                className: 'tm-input',
                type: 'password',
                value: onPasswordText.value,
                placeholder: stored ? t('passwordStored') : t('passwordPlaceholder'),
                onChange: (event) => onPasswordText.set(event.target.value),
              })),
            stored
              ? h('button', {
                  className: 'tm-btn',
                  type: 'button',
                  onClick: () => onClearPassword.set(!jumpIndex ? true : jumpIndex),
                }, t('clearPassword'))
              : h('span', { className: 'tm-muted' }, t('passwordNotSet')),
          ),
        );
      } else if (type === 'agent') {
        nodes.push(
          h(Field, { label: t('fAgentPath') },
            h('input', {
              className: 'tm-input',
              value: auth.agentPath || '',
              onChange: (event) => set({ agentPath: event.target.value }),
            })),
        );
      }
      return h('div', { className: 'tm-row' }, nodes);
    }

    function TunnelSection(props) {
      const { t } = props;
      // The settings shell passes ownerProps ({ close }) plus whatever the
      // registration injects; the host ctx is NOT part of props, so apply()
      // injects a small locale API for language-change re-renders.
      const locale = props.locale || null;
      useSyncExternalStore(
        useCallback((callback) => (locale ? locale.subscribe(callback) : () => {}), [locale]),
        useCallback(() => (locale ? locale.getSnapshot() : 0), [locale]),
      );
      const [snapshot, setSnapshot] = useState(null);
      const [loadError, setLoadError] = useState('');
      const [draft, setDraft] = useState(null);
      const [importOpen, setImportOpen] = useState(false);
      const [importHosts, setImportHosts] = useState(null);
      const [importError, setImportError] = useState('');
      const [busy, setBusy] = useState('');
      const [actionError, setActionError] = useState('');
      const [testResult, setTestResult] = useState(null);
      const [confirmDeleteId, setConfirmDeleteId] = useState('');
      const [keyOptions, setKeyOptions] = useState([]);

      const refresh = useCallback(async () => {
        try {
          const json = await api('/state');
          setSnapshot(json);
          setLoadError('');
        } catch (err) {
          setLoadError(err.message);
        }
      }, []);

      useEffect(() => {
        let alive = true;
        (async () => {
          try {
            const json = await api('/state');
            if (alive) setSnapshot(json);
          } catch (err) {
            if (alive) setLoadError(err.message);
          }
        })();
        api('/list-ssh-keys')
          .then((json) => {
            if (alive) setKeyOptions(json.keys || []);
          })
          .catch(() => {
            /* picker unavailable — manual path input still works */
          });
        const timer = setInterval(() => {
          api('/state')
            .then((json) => {
              if (alive) {
                setSnapshot(json);
                setLoadError('');
              }
            })
            .catch((err) => {
              if (alive) setLoadError(err.message);
            });
        }, 3000);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, []);

      const runAction = useCallback(async (label, fn) => {
        setBusy(label);
        setActionError('');
        try {
          await fn();
          await refresh();
        } catch (err) {
          setActionError(`${t('actionFailed')}: ${err.message}`);
        } finally {
          setBusy('');
        }
      }, [refresh, t]);

      const openNewDraft = useCallback(() => {
        setDraft({
          id: randomId('conn'),
          name: '',
          enabled: true,
          ssh: {
            host: '',
            port: 22,
            user: '',
            auth: { type: 'key', keyPath: '', passphraseRef: '', passwordRef: '', agentPath: '' },
            jumps: [],
          },
          passwordText: '',
          clearPasswords: new Set(),
          jumpPasswordText: {},
          jumpClearPasswords: new Set(),
          passwordsEntry: { main: false, jumps: [] },
          forwards: [],
        });
        setTestResult(null);
        setImportOpen(false);
      }, []);

      const openEditDraft = useCallback((conn) => {
        const entry = snapshot?.passwords?.[conn.id] || { main: false, jumps: [] };
        const next = draftFromConnection(conn, entry);
        next.forwards = (snapshot?.config?.forwards || [])
          .filter((fwd) => fwd.connectionId === conn.id)
          .map((fwd) => ({
            id: fwd.id,
            type: fwd.type,
            localPort: fwd.localPort === undefined ? '' : String(fwd.localPort),
            remoteHost: fwd.remoteHost || '127.0.0.1',
            remotePort: fwd.remotePort === undefined ? '' : String(fwd.remotePort),
            remoteBindAddr: fwd.remoteBindAddr || '127.0.0.1',
            enabled: fwd.enabled !== false,
          }));
        setDraft(next);
        setTestResult(null);
        setImportOpen(false);
      }, [snapshot]);

      const openImport = useCallback(async () => {
        setImportOpen(true);
        setImportError('');
        setImportHosts(null);
        try {
          const json = await api('/import-ssh-config', {});
          setImportHosts(json.hosts || []);
        } catch (err) {
          setImportError(err.message);
        }
      }, []);

      const importHost = useCallback((hostEntry) => {
        const draftNext = {
          id: randomId('conn'),
          name: hostEntry.name,
          enabled: true,
          ssh: {
            host: hostEntry.hostName,
            port: hostEntry.port,
            user: hostEntry.user || '',
            auth: { type: 'key', keyPath: hostEntry.identityFile || '', passphraseRef: '', passwordRef: '', agentPath: '' },
            jumps: (hostEntry.proxyJump || []).map((jump) => ({
              host: jump.host,
              port: jump.port,
              user: jump.user || '',
              auth: { type: 'key', keyPath: '', passphraseRef: '', passwordRef: '', agentPath: '' },
            })),
          },
          passwordText: '',
          clearPasswords: new Set(),
          jumpPasswordText: {},
          jumpClearPasswords: new Set(),
          passwordsEntry: { main: false, jumps: [] },
          forwards: [],
          importProxyCommand: hostEntry.proxyCommand || '',
        };
        setDraft(draftNext);
        setTestResult(null);
        setImportOpen(false);
      }, []);

      const saveDraft = useCallback(() => {
        if (!draft || !snapshot) return;
        const ssh = draft.ssh;
        const cleanAuth = (auth, keepRef) => {
          const type = auth.type || 'key';
          if (type === 'key') {
            const out = { type, keyPath: (auth.keyPath || '').trim() };
            if ((auth.passphraseRef || '').trim()) out.passphraseRef = auth.passphraseRef.trim();
            return out;
          }
          if (type === 'password') {
            const out = { type };
            if (keepRef) out.passwordRef = keepRef;
            return out;
          }
          const out = { type };
          if ((auth.agentPath || '').trim()) out.agentPath = auth.agentPath.trim();
          return out;
        };
        const connOut = {
          id: draft.id,
          name: (draft.name || '').trim() || `${ssh.user}@${ssh.host}`,
          enabled: draft.enabled !== false,
          ssh: {
            host: (ssh.host || '').trim(),
            port: Number(ssh.port) || 22,
            user: (ssh.user || '').trim(),
            auth: cleanAuth(ssh.auth, ssh.auth.passwordRef),
            jumps: (ssh.jumps || []).map((jump) => ({
              host: (jump.host || '').trim(),
              port: Number(jump.port) || 22,
              user: (jump.user || '').trim(),
              auth: cleanAuth(jump.auth, jump.auth.passwordRef),
            })),
          },
        };
        if (!connOut.ssh.jumps.length) delete connOut.ssh.jumps;
        const forwardsOut = (draft.forwards || []).map((fwd) => {
          const out = { id: fwd.id, connectionId: draft.id, type: fwd.type, enabled: fwd.enabled !== false };
          out.localPort = Number(fwd.localPort) || 0;
          if (fwd.type === 'local') {
            out.remoteHost = (fwd.remoteHost || '127.0.0.1').trim();
            out.remotePort = Number(fwd.remotePort) || 0;
          } else if (fwd.type === 'remote') {
            out.remotePort = Number(fwd.remotePort) || 0;
            out.remoteBindAddr = (fwd.remoteBindAddr || '127.0.0.1').trim();
            out.remoteHost = (fwd.remoteHost || '127.0.0.1').trim();
          }
          return out;
        });
        const config = {
          version: 1,
          connections: [
            ...(snapshot.config.connections || []).filter((conn) => conn.id !== draft.id),
            connOut,
          ],
          forwards: [
            ...(snapshot.config.forwards || []).filter((fwd) => fwd.connectionId !== draft.id),
            ...forwardsOut,
          ],
        };
        return runAction('save', async () => {
          const saved = await api('/save', { config });
          const savedConn = (saved.config.connections || []).find((conn) => conn.id === draft.id);
          const savedId = savedConn ? savedConn.id : draft.id;
          // Passwords (main + jumps) after the connection exists.
          if (draft.passwordText) {
            await api('/password', { connectionId: savedId, password: draft.passwordText });
          } else if (draft.clearPasswords.has('main')) {
            await api('/password', { connectionId: savedId, password: '' });
          }
          for (const [indexText, value] of Object.entries(draft.jumpPasswordText || {})) {
            if (value) await api('/password', { connectionId: savedId, jumpIndex: Number(indexText), password: value });
          }
          for (const index of draft.jumpClearPasswords || []) {
            await api('/password', { connectionId: savedId, jumpIndex: Number(index), password: '' });
          }
          setDraft(null);
        });
      }, [draft, snapshot, runAction]);

      const deleteConnection = useCallback((conn) => {
        if (!snapshot) return;
        const config = {
          version: 1,
          connections: (snapshot.config.connections || []).filter((item) => item.id !== conn.id),
          forwards: (snapshot.config.forwards || []).filter((fwd) => fwd.connectionId !== conn.id),
        };
        return runAction('delete', async () => {
          await api('/save', { config });
          setConfirmDeleteId('');
          if (draft && draft.id === conn.id) setDraft(null);
        });
      }, [snapshot, draft, runAction]);

      const testDraft = useCallback(() => {
        if (!draft) return;
        setTestResult(null);
        return runAction('test', async () => {
          const ssh = draft.ssh;
          const connection = {
            id: draft.id,
            name: draft.name,
            ssh: {
              host: (ssh.host || '').trim(),
              port: Number(ssh.port) || 22,
              user: (ssh.user || '').trim(),
              auth: { ...ssh.auth },
              jumps: (ssh.jumps || []).map((jump) => ({ ...jump })),
            },
          };
          const json = await api('/test', {
            connection,
            password: draft.passwordText || undefined,
          });
          setTestResult(json.result);
          if (!json.result.ok) throw new Error(json.result.error || 'test failed');
        });
      }, [draft, runAction]);

      const connections = snapshot?.config?.connections || [];
      const events = snapshot?.status?.events || [];

      const renderForwardRow = (fwd, status, editable) => {
        const typeLabel =
          fwd.type === 'local' ? t('ruleLocal') : fwd.type === 'remote' ? t('ruleRemote') : t('ruleSocks');
        const mapping =
          fwd.type === 'local'
            ? `127.0.0.1:${fwd.localPort} → ${fwd.remoteHost}:${fwd.remotePort}`
            : fwd.type === 'remote'
              ? `${fwd.remoteBindAddr}:${fwd.remotePort} (server) → ${fwd.remoteHost || '127.0.0.1'}:${fwd.localPort}`
              : `socks5://127.0.0.1:${fwd.localPort}`;
        const fwdStatus = status ? forwardStatusFor(status, fwd.id) : null;
        const stateLabel = !editable
          ? fwdStatus
            ? fwdStatus.active
              ? t('forwardActive')
              : fwdStatus.error === 'disabled'
                ? t('forwardDisabled')
                : t('forwardInactive')
            : ''
          : '';
        return h(
          'div',
          { className: 'tm-forward-row', key: fwd.id },
          h('span', { className: 'tm-type-tag' }, typeLabel),
          h('span', null, mapping),
          stateLabel
            ? h(
                'span',
                { className: fwdStatus && fwdStatus.active ? 'tm-muted' : 'tm-muted' },
                h('span', {
                  className:
                    fwdStatus && fwdStatus.active
                      ? 'tm-dot tm-dot-connected'
                      : 'tm-dot tm-dot-stopped',
                  style: { marginRight: 4 },
                }),
                stateLabel,
              )
            : null,
          fwdStatus && fwdStatus.error && !fwdStatus.active
            ? h('span', { className: 'tm-error' }, fwdStatus.error)
            : null,
        );
      };

      const renderConnectionCard = (conn) => {
        const status = statusFor(snapshot, conn.id);
        const phase = status ? status.phase : 'stopped';
        const forwards = (snapshot?.config?.forwards || []).filter((fwd) => fwd.connectionId === conn.id);
        const isConfirming = confirmDeleteId === conn.id;
        return h(
          'div',
          { className: 'tm-card', key: conn.id },
          h(
            'div',
            { className: 'tm-card-head' },
            h('span', { className: 'tm-card-title' }, conn.name || conn.id),
            h(PhaseBadge, { phase, t }),
            h('span', { className: 'tm-card-target' }, status?.target || ''),
            status && status.jumpCount ? h('span', { className: 'tm-muted' }, t('jumpsCount', { n: status.jumpCount })) : null,
            h(
              'div',
              { className: 'tm-card-actions' },
              status && status.desired
                ? h('button', {
                    className: 'tm-btn',
                    disabled: busy !== '',
                    onClick: () => runAction('stop', () => api('/control', { connectionId: conn.id, action: 'stop' })),
                  }, t('stop'))
                : h('button', {
                    className: 'tm-btn',
                    disabled: busy !== '',
                    onClick: () => runAction('start', () => api('/control', { connectionId: conn.id, action: 'start' })),
                  }, t('start')),
              h('button', { className: 'tm-btn', onClick: () => openEditDraft(conn) }, t('edit')),
              h('button', {
                className: 'tm-btn tm-btn-danger',
                disabled: busy !== '',
                onClick: () => {
                  if (isConfirming) deleteConnection(conn);
                  else {
                    setConfirmDeleteId(conn.id);
                    setTimeout(() => setConfirmDeleteId((current) => (current === conn.id ? '' : current)), 3000);
                  }
                },
              }, isConfirming ? t('confirmDelete') : t('delete')),
            ),
          ),
          status && status.lastError && phase !== 'connected'
            ? h('div', { className: 'tm-error' }, status.lastError)
            : null,
          forwards.length
            ? h('div', null, forwards.map((fwd) => renderForwardRow(fwd, status, false)))
            : h('div', { className: 'tm-muted' }, t('noForwardsNote')),
        );
      };

      const renderDraftForm = () => {
        if (!draft) return null;
        const ssh = draft.ssh;
        const setSsh = (patch) => setDraft({ ...draft, ssh: { ...ssh, ...patch } });
        const setAuth = (patch) => setSsh({ auth: { ...ssh.auth, ...patch } });
        const setJump = (index, patch) => {
          const jumps = ssh.jumps.map((jump, i) => (i === index ? { ...jump, ...patch } : jump));
          setSsh({ jumps });
        };
        const setForward = (index, patch) => {
          const forwards = draft.forwards.map((fwd, i) => (i === index ? { ...fwd, ...patch } : fwd));
          setDraft({ ...draft, forwards });
        };
        const passwordsEntry = draft.passwordsEntry || { main: false, jumps: [] };
        return h(
          'div',
          { className: 'tm-form' },
          h('h3', null, draft.id && (snapshot?.config?.connections || []).some((c) => c.id === draft.id)
            ? t('formTitleEdit')
            : t('formTitleNew')),
          draft.importProxyCommand
            ? h('div', { className: 'tm-warn' }, t('importProxyCommand'))
            : null,
          h('section', null,
            h('div', { className: 'tm-row' },
              h(Field, { label: t('fName') },
                h('input', {
                  className: 'tm-input',
                  value: draft.name,
                  onChange: (event) => setDraft({ ...draft, name: event.target.value }),
                })),
              h('label', { className: 'tm-checkbox' },
                h('input', {
                  type: 'checkbox',
                  checked: draft.enabled !== false,
                  onChange: (event) => setDraft({ ...draft, enabled: event.target.checked }),
                }),
                h('span', null, t('fEnabled'))),
            ),
          ),
          h('section', null,
            h('h3', null, 'SSH'),
            h('div', { className: 'tm-row' },
              h(Field, { label: t('fHost') },
                h('input', {
                  className: 'tm-input',
                  value: ssh.host,
                  onChange: (event) => setSsh({ host: event.target.value }),
                })),
              h(Field, { label: t('fPort'), narrow: true },
                h('input', {
                  className: 'tm-input',
                  type: 'number',
                  value: ssh.port,
                  onChange: (event) => setSsh({ port: event.target.value }),
                })),
              h(Field, { label: t('fUser') },
                h('input', {
                  className: 'tm-input',
                  value: ssh.user,
                  onChange: (event) => setSsh({ user: event.target.value }),
                })),
            ),
            h(AuthFields, {
              auth: ssh.auth,
              onChange: setAuth,
              t,
              keyOptions,
              passwordState: passwordsEntry,
              onPasswordText: {
                value: draft.passwordText,
                set: (value) => setDraft({ ...draft, passwordText: value }),
              },
              onClearPassword: { set: () => setDraft({ ...draft, clearPasswords: new Set(['main']) }) },
            }),
          ),
          h('section', null,
            h('h3', null, t('jumpHosts')),
            ...(ssh.jumps || []).map((jump, index) => {
              const jumpPasswordState = { main: Boolean((passwordsEntry.jumps || [])[index]) };
              return h(
                'div',
                { className: 'tm-list-row', key: index },
                h('span', { className: 'tm-muted' }, t('jumpN', { n: index + 1 })),
                h(Field, { label: t('fHost') },
                  h('input', {
                    className: 'tm-input',
                    value: jump.host,
                    onChange: (event) => setJump(index, { host: event.target.value }),
                  })),
                h(Field, { label: t('fPort'), narrow: true },
                  h('input', {
                    className: 'tm-input',
                    type: 'number',
                    value: jump.port,
                    onChange: (event) => setJump(index, { port: event.target.value }),
                  })),
                h(Field, { label: t('fUser') },
                  h('input', {
                    className: 'tm-input',
                    value: jump.user,
                    onChange: (event) => setJump(index, { user: event.target.value }),
                  })),
                h(AuthFields, {
                  auth: jump.auth,
                  onChange: (patch) => setJump(index, { auth: { ...jump.auth, ...patch } }),
                  t,
                  keyOptions,
                  passwordState: jumpPasswordState,
                  onPasswordText: {
                    value: (draft.jumpPasswordText || {})[index] || '',
                    set: (value) =>
                      setDraft({ ...draft, jumpPasswordText: { ...(draft.jumpPasswordText || {}), [index]: value } }),
                  },
                  onClearPassword: {
                    set: () =>
                      setDraft({
                        ...draft,
                        jumpClearPasswords: new Set([...(draft.jumpClearPasswords || []), index]),
                      }),
                  },
                  jumpIndex: index,
                }),
                h('button', {
                  className: 'tm-btn tm-btn-danger',
                  onClick: () => setSsh({ jumps: ssh.jumps.filter((_, i) => i !== index) }),
                }, t('delete')),
              );
            }),
            h('button', {
              className: 'tm-btn',
              onClick: () => setSsh({ jumps: [...(ssh.jumps || []), emptyJump()] }),
            }, t('addJump')),
          ),
          h('section', null,
            h('h3', null, t('forwards')),
            ...(draft.forwards || []).map((fwd, index) => {
              const typeSelect = h(
                'select',
                {
                  className: 'tm-select',
                  value: fwd.type,
                  onChange: (event) => setForward(index, { type: event.target.value }),
                },
                h('option', { value: 'local' }, t('ruleLocal')),
                h('option', { value: 'remote' }, t('ruleRemote')),
                h('option', { value: 'socks' }, t('ruleSocks')),
              );
              const localPortField = h(Field, { label: fwd.type === 'remote' ? t('fRemotePort') : t('fLocalPort'), narrow: true },
                h('input', {
                  className: 'tm-input',
                  type: 'number',
                  value: fwd.localPort,
                  onChange: (event) => setForward(index, { localPort: event.target.value }),
                }));
              const extraFields = [];
              if (fwd.type === 'local') {
                extraFields.push(
                  h(Field, { label: t('fRemoteHost') },
                    h('input', {
                      className: 'tm-input',
                      value: fwd.remoteHost,
                      onChange: (event) => setForward(index, { remoteHost: event.target.value }),
                    })),
                  h(Field, { label: t('fRemotePort'), narrow: true },
                    h('input', {
                      className: 'tm-input',
                      type: 'number',
                      value: fwd.remotePort,
                      onChange: (event) => setForward(index, { remotePort: event.target.value }),
                    })),
                );
              } else if (fwd.type === 'remote') {
                extraFields.push(
                  h(Field, { label: t('fRemoteHost') },
                    h('input', {
                      className: 'tm-input',
                      value: fwd.remoteHost || '',
                      placeholder: t('fRemoteHostDefault'),
                      onChange: (event) => setForward(index, { remoteHost: event.target.value }),
                    })),
                  h(Field, { label: t('fRemoteBindAddr') },
                    h('input', {
                      className: 'tm-input',
                      value: fwd.remoteBindAddr,
                      onChange: (event) => setForward(index, { remoteBindAddr: event.target.value }),
                    })),
                  h(Field, { label: t('fRemoteListenPort'), narrow: true },
                    h('input', {
                      className: 'tm-input',
                      type: 'number',
                      value: fwd.remotePort,
                      onChange: (event) => setForward(index, { remotePort: event.target.value }),
                    })),
                );
              }
              return h(
                'div',
                { className: 'tm-list-row', key: fwd.id },
                typeSelect,
                localPortField,
                ...extraFields,
                h('label', { className: 'tm-checkbox' },
                  h('input', {
                    type: 'checkbox',
                    checked: fwd.enabled !== false,
                    onChange: (event) => setForward(index, { enabled: event.target.checked }),
                  }),
                  h('span', null, t('fEnabledRule'))),
                h('button', {
                  className: 'tm-btn tm-btn-danger',
                  onClick: () => setDraft({ ...draft, forwards: draft.forwards.filter((_, i) => i !== index) }),
                }, t('delete')),
              );
            }),
            h('button', {
              className: 'tm-btn',
              onClick: () => setDraft({ ...draft, forwards: [...(draft.forwards || []), emptyForward()] }),
            }, t('addForward')),
          ),
          !(draft.forwards || []).some((fwd) => fwd.enabled !== false)
            ? h('div', { className: 'tm-warn' }, t('noForwardsHint'))
            : null,
          testResult
            ? h('div', { className: testResult.ok ? 'tm-muted' : 'tm-error' },
                testResult.ok ? `${t('testOk')}${testResult.fingerprint ? ` (SHA256:${testResult.fingerprint.slice(0, 32)}…)` : ''}` : testResult.error)
            : null,
          actionError ? h('div', { className: 'tm-error' }, actionError) : null,
          h(
            'div',
            { className: 'tm-form-actions' },
            h('button', {
              className: 'tm-btn tm-btn-primary',
              disabled: busy !== '' || !ssh.host.trim() || !ssh.user.trim(),
              onClick: saveDraft,
            }, busy === 'save' ? '…' : t('save')),
            h('button', {
              className: 'tm-btn',
              disabled: busy !== '',
              onClick: testDraft,
            }, busy === 'test' ? t('testing') : t('testConnection')),
            h('button', { className: 'tm-btn', onClick: () => setDraft(null) }, t('cancel')),
          ),
        );
      };

      const renderImportDialog = () => {
        if (!importOpen) return null;
        return h(
          'div',
          { className: 'tm-form' },
          h('h3', null, t('importTitle')),
          importError ? h('div', { className: 'tm-error' }, importError) : null,
          importHosts === null
            ? h('div', { className: 'tm-muted' }, '…')
            : importHosts.length === 0
              ? h('div', { className: 'tm-muted' }, t('importNone'))
              : importHosts.map((hostEntry) =>
                  h(
                    'div',
                    { className: 'tm-import-row', key: hostEntry.name, onClick: () => importHost(hostEntry) },
                    h('span', { className: 'tm-card-title' }, hostEntry.name),
                    h('span', { className: 'tm-card-target' }, `${hostEntry.user || '?'}@${hostEntry.hostName}:${hostEntry.port}`),
                    hostEntry.proxyJump && hostEntry.proxyJump.length
                      ? h('span', { className: 'tm-muted' }, `${t('importJumps')}: ${hostEntry.proxyJump.map((j) => j.host).join(' → ')}`)
                      : null,
                    hostEntry.proxyCommand ? h('span', { className: 'tm-warn' }, t('importProxyCommand')) : null,
                  ),
                ),
          h('button', { className: 'tm-btn', onClick: () => setImportOpen(false) }, t('cancel')),
        );
      };

      return h(
        'div',
        { className: 'tm-root' },
        h('style', null, CSS),
        h(
          'div',
          { className: 'tm-head' },
          h('h2', null, t('sectionLabel')),
          h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 8 } },
            h('button', { className: 'tm-btn', disabled: busy !== '', onClick: openImport }, t('importSshConfig')),
            h('button', { className: 'tm-btn tm-btn-primary', disabled: busy !== '', onClick: openNewDraft }, t('newConnection')),
          ),
        ),
        h('p', { className: 'tm-intro' }, t('intro')),
        snapshot && snapshot.loadError ? h('div', { className: 'tm-warn' }, `${t('loadError')}: ${snapshot.loadError}`) : null,
        loadError ? h('div', { className: 'tm-error' }, loadError) : null,
        actionError && !draft ? h('div', { className: 'tm-error' }, actionError) : null,
        renderImportDialog(),
        renderDraftForm(),
        connections.length === 0 && !draft
          ? h('div', { className: 'tm-muted' }, t('noConnections'))
          : connections.map(renderConnectionCard),
        events.length
          ? h(
              'details',
              { className: 'tm-events' },
              h('summary', null, t('recentEvents')),
              h('ul', null, events.slice(0, 10).map((event, index) =>
                h('li', { key: index },
                  h('span', { className: event.level === 'error' ? 'tm-error' : 'tm-muted' },
                    `${new Date(event.t).toLocaleTimeString()} ${event.message}`))),
              ),
            )
          : null,
        snapshot && snapshot.dataDir
          ? h('div', { className: 'tm-foot' }, `${t('configDir')}: ${snapshot.dataDir}`)
          : null,
      );
    }

    const TOAST_CSS = `
.tm-toast-layer{position:fixed;right:16px;bottom:16px;z-index:10000;display:flex;flex-direction:column;gap:8px;pointer-events:none}
.tm-toast{pointer-events:auto;display:flex;align-items:flex-start;gap:8px;max-width:380px;padding:10px 12px;border:1px solid var(--dsw-elevation-stroke-color,rgba(255,255,255,.14));border-left:3px solid var(--dsw-alias-state-danger-primary,#d64545);border-radius:8px;background:var(--dsw-alias-bg-overlay,#2a2a2a);color:var(--dsw-alias-label-primary,#eee);box-shadow:var(--dsw-elevation-prominent,0 6px 20px rgba(0,0,0,.35));font-size:13px;line-height:1.45;animation:tm-toast-in .18s ease-out}
.tm-toast-message{flex:1;overflow-wrap:anywhere}
.tm-toast-close{flex:none;appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#999);cursor:pointer;font-size:16px;line-height:1;padding:0 2px;font-family:inherit}
.tm-toast-close:hover{color:var(--dsw-alias-label-primary,#eee)}
@keyframes tm-toast-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
`;

    /**
     * Always-mounted shell.overlay entry: subscribes to the notice store fed
     * by the SSE stream and renders a self-contained toast (own <style>, theme
     * tokens, plugin-prefixed classes) when a connection error/disconnect is
     * pushed. Auto-dismisses after 8s; the close button dismisses immediately.
     */
    function TunnelNoticeOverlay({ t, noticeStore }) {
      const notice = useSyncExternalStore(noticeStore.subscribe, noticeStore.getSnapshot);
      const [dismissedId, setDismissedId] = useState(null);

      useEffect(() => {
        if (!notice) return undefined;
        const timer = setTimeout(() => setDismissedId(notice.id), 8000);
        return () => clearTimeout(timer);
      }, [notice]);

      if (!notice || dismissedId === notice.id) return null;

      return h(
        'div',
        { className: 'tm-toast-layer' },
        h('style', null, TOAST_CSS),
        h(
          'div',
          { className: 'tm-toast', role: 'alert' },
          h('span', { className: 'tm-toast-message' }, notice.message),
          h(
            'button',
            {
              type: 'button',
              className: 'tm-toast-close',
              'aria-label': t('dismissNotice'),
              onClick: () => noticeStore.dismiss(),
            },
            '×',
          ),
        ),
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dictionaries), 'dsh-ssh-tunnel-manager:dictionaries');
        const t = ctx.locale.bind(NS);
        const localeApi = {
          subscribe: (callback) => ctx.locale.subscribe(callback),
          getSnapshot: () => ctx.locale.getSnapshot(),
        };
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'ssh-tunnel-manager',
              order: 60,
              label: () => t('sectionLabel'),
              locale: NS,
              inject: () => ({ t, locale: localeApi }),
            },
            TunnelSection,
          ),
        );

        // --- Live error notifications: SSE push -> global toast ---
        const noticeListeners = new Set();
        let currentNotice = null;
        let noticeSeq = 0;
        const publishNotice = () => {
          for (const listener of noticeListeners) {
            try {
              listener();
            } catch {
              /* ignore */
            }
          }
        };
        const noticeStore = {
          subscribe(listener) {
            noticeListeners.add(listener);
            return () => noticeListeners.delete(listener);
          },
          getSnapshot() {
            return currentNotice;
          },
          publish(event) {
            currentNotice = {
              id: ++noticeSeq,
              message: (event && event.message) || '',
              level: (event && event.level) || 'error',
            };
            publishNotice();
          },
          dismiss() {
            if (currentNotice === null) return;
            currentNotice = null;
            publishNotice();
          },
        };

        // Keep the SSE stream alive for the lifetime of the plugin; reconnect
        // after a drop (host restart, transient network) with a short delay.
        ctx.effect(() => {
          const controller = new AbortController();
          let stopped = false;
          // Sleep that resolves early when the effect is disposed, so the
          // reconnect loop unwinds immediately instead of waiting out the timer.
          const sleep = (ms) =>
            new Promise((resolve) => {
              const timer = setTimeout(resolve, ms);
              controller.signal.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer);
                  resolve();
                },
                { once: true },
              );
            });
          const run = async () => {
            while (!stopped && !controller.signal.aborted) {
              try {
                await connectEventStream((event) => noticeStore.publish(event), controller.signal);
              } catch {
                /* stream dropped; retry below */
              }
              if (stopped || controller.signal.aborted) break;
              await sleep(3000);
            }
          };
          run();
          return () => {
            stopped = true;
            controller.abort();
          };
        }, 'dsh-ssh-tunnel-manager:notice-stream');

        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: 'ssh-tunnel-manager.notice',
              locale: NS,
              inject: () => ({ t, noticeStore }),
            },
            TunnelNoticeOverlay,
          ),
        );
      },
    };
  },
});
