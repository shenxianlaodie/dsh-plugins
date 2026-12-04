/**
 * 广告智投工作台 —— Client 端（DSH Web UI）。
 *
 * 在左侧边栏注册一个「广告智投工作台」面板入口，主区域渲染工作台：
 * 顶部状态栏（登录用户 / 登录态 / 操作按钮）+ 内嵌已登录「广告智投」系统的 iframe，并内置 agent 会话窗口。
 * 所有数据都来自 Host 端 /ad-tools-workbench/api/* 控制接口。
 */
window.__ModuleLoader__.load({
  id: '@shenxianlaodie/ad-tools-workbench',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'ad-tools-workbench'
    const zh = {
      'panel.label': '广告智投工作台',
      'title': '广告智投工作台',
      'subtitle': '广告智投 · Facebook 广告监控与自动化',
      'status.loggedIn': '已登录',
      'status.loggedOut': '未登录',
      'status.loginActive': '等待登录…',
      'status.proxyError': '代理异常',
      'action.login': '登录',
      'action.relogin': '重新登录',
      'action.syncChrome': '同步 Chrome 登录态',
      'sync.failed': '未在 Chrome 中找到有效登录态',
      'sync.ok': '已同步 Chrome 登录态',
      'status.expired': '登录已过期，请重新登录',
      'status.checking': '正在校验登录状态…',
      'action.logout': '清除登录态',
      'action.refresh': '刷新',
      'action.openSite': '打开原站',
      'action.pasteToken': '粘贴令牌',
      'command.placeholder': '给 agent 下指令，例如：汇总当前账户投放情况并找出异常',
      'command.send': '发送',
      'command.sent': '已发送，agent 开始执行；右侧会话窗口可看回复',
      'command.failed': '发送失败',
      'overview.label': '概览',
      'overview.prompt': '用 ad_overview 汇总广告智投当前状态（用户、账户、规则、今日自动化执行、系统健康），并指出异常',
      'chat.open': '会话',
      'chat.title': 'agent 会话',
      'chat.empty': '还没有消息。输入指令后 agent 的回复会出现在这里。',
      'chat.running': 'agent 执行中…',
      'chat.send': '发送',
      'chat.openFull': '在对话中打开',
      'chat.close': '收起',
      'chat.noSession': '暂无会话，发送指令会自动新建一个',
      'chat.placeholder': '继续对话，例如：列出今天失败的自动化日志',
      'chat.failed': '操作失败',
      'chat.sessions': '最近会话',
      'chat.new': '新建会话',
      'chat.dock': '停靠',
      'chat.float': '浮动',
      'action.save': '保存',
      'action.cancel': '取消',
      'action.retry': '重试',
      'empty.title': '把「广告智投」装进 DSH 工作台',
      'empty.desc': '点击「登录」会打开一个受控 Chrome 窗口，请用钉钉完成登录；工作台会自动保存登录态并内嵌完整系统。也可以手动粘贴令牌。',
      'empty.login': '打开登录窗口',
      'empty.paste': '我已有令牌，手动粘贴',
      'token.title': '粘贴登录令牌',
      'token.desc': '在已登录「广告智投」的浏览器里打开控制台，执行 sessionStorage.getItem(\'token\') 并粘贴结果。',
      'token.placeholder': '粘贴登录令牌',
      'token.invalid': '令牌无效或已过期',
      'login.hint': '登录窗口已打开，请在 Chrome 里完成钉钉登录…',
      'login.cancel': '取消登录',
      'error.proxy': '本地代理未启动，请检查 Host 日志。',
      'user.unknown': '未知用户',
    }

    const en = {
      'panel.label': 'Ad Tools Workbench',
      'title': 'Ad Tools Workbench',
      'subtitle': 'Ad Tools · Facebook ad monitoring & automation',
      'status.loggedIn': 'Signed in',
      'status.loggedOut': 'Signed out',
      'status.loginActive': 'Waiting for sign-in…',
      'status.proxyError': 'Proxy error',
      'action.login': 'Sign in',
      'action.relogin': 'Sign in again',
      'action.syncChrome': 'Sync Chrome session',
      'sync.failed': 'No valid session found in Chrome',
      'sync.ok': 'Synced Chrome session',
      'status.expired': 'Session expired. Sign in again.',
      'status.checking': 'Checking session…',
      'action.logout': 'Clear session',
      'action.refresh': 'Refresh',
      'action.openSite': 'Open site',
      'action.pasteToken': 'Paste token',
      'command.placeholder': 'Tell the agent what to do, e.g. summarize today\'s accounts and find anomalies',
      'command.send': 'Send',
      'command.sent': 'Sent; watch the reply in the session window',
      'command.failed': 'Failed to send',
      'overview.label': 'Overview',
      'overview.prompt': 'Summarize current Ad Tools state (user, accounts, rules, today\'s automation runs, system health) and point out anomalies',
      'chat.open': 'Sessions',
      'chat.title': 'Agent session',
      'chat.empty': 'No messages yet. Send an instruction and the agent reply appears here.',
      'chat.running': 'Agent is working…',
      'chat.send': 'Send',
      'chat.openFull': 'Open in conversation',
      'chat.close': 'Collapse',
      'chat.noSession': 'No session yet; sending creates one',
      'chat.placeholder': 'Continue the conversation, e.g. list failed automation logs today',
      'chat.failed': 'Action failed',
      'chat.sessions': 'Recent sessions',
      'chat.new': 'New session',
      'chat.dock': 'Dock',
      'chat.float': 'Float',
      'action.save': 'Save',
      'action.cancel': 'Cancel',
      'action.retry': 'Retry',
      'empty.title': 'Bring Ad Tools into DSH',
      'empty.desc': 'Click "Sign in" to open a controlled Chrome window and finish DingTalk sign-in; the workbench stores the session and embeds the full site. You can also paste a token.',
      'empty.login': 'Open sign-in window',
      'empty.paste': 'I have a token',
      'token.title': 'Paste login token',
      'token.desc': 'In a signed-in Ad Tools tab open DevTools, run sessionStorage.getItem(\'token\'), and paste the value.',
      'token.placeholder': 'Paste login token',
      'token.invalid': 'Invalid or expired token',
      'login.hint': 'Sign-in window is open. Complete DingTalk sign-in in Chrome…',
      'login.cancel': 'Cancel sign-in',
      'error.proxy': 'Local proxy is not running; check Host logs.',
      'user.unknown': 'Unknown user',
    }

    const color = {
      text: 'var(--dsw-alias-label-primary)',
      muted: 'var(--dsw-alias-label-secondary)',
      bg: 'var(--dsw-alias-bg-base)',
      layer: 'var(--dsw-alias-bg-layer-1)',
      layer2: 'var(--dsw-alias-bg-layer-2)',
      border: 'var(--dsw-alias-border-l1)',
      brand: 'var(--dsw-alias-brand-primary)',
      success: 'var(--dsw-alias-state-success-primary)',
      idle: 'var(--dsw-alias-state-idle-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
    }

    const buttonStyle = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
      padding: '5px 12px',
      fontSize: 12,
      lineHeight: 1.5,
      color: color.text,
      background: color.layer2,
      border: `1px solid ${color.border}`,
      borderRadius: 8,
      cursor: 'pointer',
      whiteSpace: 'nowrap',
    }
    const primaryButtonStyle = {
      ...buttonStyle,
      color: '#fff',
      background: color.brand,
      border: `1px solid ${color.brand}`,
    }

    function AdIcon({ size = 18, active }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        style: { display: 'block', opacity: active ? 1 : 0.85 },
      },
        h('rect', { x: 2.5, y: 3.5, width: 19, height: 17, rx: 2.5 }),
        h('path', { d: 'M6 16.5v-4' }),
        h('path', { d: 'M10 16.5v-7' }),
        h('path', { d: 'M14 16.5v-2.5' }),
        h('path', { d: 'M18 16.5v-6' }),
      )
    }

    function StatusDot({ tone }) {
      return h('span', {
        style: {
          width: 8,
          height: 8,
          borderRadius: '50%',
          background: tone === 'ok' ? color.success : tone === 'warn' ? color.warn : color.idle,
          flexShrink: 0,
        },
      })
    }

    const textOfContent = (content) => (Array.isArray(content)
      ? content.filter((block) => block && block.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n').trim()
      : '')

    function messageOfEvent(event) {
      if (!event || typeof event !== 'object') return null
      if (event.type === 'user/message') {
        const data = event.data || {}
        const text = textOfContent(data.content)
        if (!text) return null
        const source = data.source
        if (source && typeof source === 'object' && source.type && source.type !== 'human') return null
        if (typeof source === 'string' && source !== 'human') return null
        return { key: `u-${event.seq}`, role: 'user', text }
      }
      if (event.type === 'assistant/message') {
        const data = event.data || {}
        const text = textOfContent((data.message && data.message.content) || data.content)
        if (!text) return null
        return { key: `a-${event.seq}`, role: 'assistant', text }
      }
      return null
    }

    function FloatingChat({ t, api, mode, onToggleMode, onClose }) {
      const [sessions, setSessions] = React.useState([])
      const [titles, setTitles] = React.useState({})
      const [sessionId, setSessionId] = React.useState('')
      const [messages, setMessages] = React.useState([])
      const [running, setRunning] = React.useState(false)
      const [draft, setDraft] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [offset, setOffset] = React.useState({ x: 0, y: 0 })
      const listRef = React.useRef(null)
      const dragRef = React.useRef(null)

      const loadSessions = React.useCallback(async () => {
        try {
          const items = await api.list()
          const usable = items
            .filter((item) => item && item.sessionId && !item.blank && !item.parentSessionId && item.origin !== 'subagent')
            .sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))
            .slice(0, 10)
          setSessions(usable)
          api.titles(usable.map((item) => item.sessionId)).then((map) => setTitles((previous) => ({ ...previous, ...map }))).catch(() => {})
          setSessionId((current) => (current && usable.some((item) => item.sessionId === current) ? current : (usable[0] ? usable[0].sessionId : '')))
        } catch (err) {
          setError(`${t('chat.failed')}: ${err && err.message ? err.message : String(err)}`)
        }
      }, [api, t])

      React.useEffect(() => { loadSessions() }, [loadSessions])

      React.useEffect(() => {
        setMessages([])
        if (!sessionId) return undefined
        const controller = new AbortController()
        const run = async () => {
          try {
            const stream = api.follow(sessionId, controller.signal)
            for await (const frame of stream) {
              if (controller.signal.aborted) return
              if (frame && frame.type === 'snapshot') {
                const records = Array.isArray(frame.records) ? frame.records : []
                const next = records.map((record) => messageOfEvent(record && record.event ? record.event : record)).filter(Boolean)
                setMessages(next.slice(-80))
              } else if (frame && frame.type === 'event') {
                const message = messageOfEvent(frame.event)
                if (message) {
                  setMessages((previous) => [...previous.filter((item) => item.key !== message.key), message].slice(-80))
                }
              }
            }
          } catch (err) {
            if (!controller.signal.aborted) setError(`${t('chat.failed')}: ${err && err.message ? err.message : String(err)}`)
          }
        }
        run()
        return () => controller.abort()
      }, [api, sessionId, t])

      React.useEffect(() => {
        if (!sessionId) return undefined
        let cancelled = false
        const tick = async () => {
          try {
            const items = await api.list()
            const found = items.find((item) => item.sessionId === sessionId)
            if (!cancelled) setRunning(!!(found && found.running))
          } catch { /* 状态轮询失败不打扰 */ }
        }
        tick()
        const timer = window.setInterval(tick, 4000)
        return () => { cancelled = true; window.clearInterval(timer) }
      }, [api, sessionId])

      React.useEffect(() => {
        const element = listRef.current
        if (element) element.scrollTop = element.scrollHeight
      }, [messages, running])

      const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
      const onHeaderPointerDown = (event) => {
        if (event.button !== 0) return
        // 点在按钮/下拉/输入框上时不要启动拖拽，否则 click 会被吞掉
        const target = event.target
        if (target && target.closest && target.closest('button, select, input, textarea, a, option')) return
        dragRef.current = { startX: event.clientX, startY: event.clientY, baseX: offset.x, baseY: offset.y }
        try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* 忽略 */ }
      }
      const onHeaderPointerMove = (event) => {
        if (!dragRef.current) return
        const maxLeft = -1 * Math.max(120, window.innerWidth - 520)
        const maxUp = -1 * Math.max(120, window.innerHeight - 220)
        setOffset({
          x: clamp(dragRef.current.baseX + (event.clientX - dragRef.current.startX), maxLeft, 0),
          y: clamp(dragRef.current.baseY + (event.clientY - dragRef.current.startY), maxUp, 0),
        })
      }
      const onHeaderPointerUp = () => { dragRef.current = null }

      const newSession = async () => {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          const createdId = await api.createSession()
          if (!createdId) throw new Error('create session failed')
          await loadSessions()
          setSessionId(createdId)
          setMessages([])
        } catch (err) {
          setError(`${t('chat.failed')}: ${err && err.message ? err.message : String(err)}`)
        } finally {
          setBusy(false)
        }
      }

      const send = async () => {
        const text = draft.trim()
        if (!text || busy) return
        setBusy(true)
        setError('')
        try {
          const requestId = (() => { try { return crypto.randomUUID() } catch { return `fbw-${Date.now()}-${Math.random().toString(16).slice(2)}` } })()
          let targetId = sessionId
          if (!targetId) {
            targetId = await api.createSession()
            if (!targetId) throw new Error('create session failed')
            await loadSessions()
            setSessionId(targetId)
            setMessages([])
          }
          await api.prompt(targetId, text, requestId)
          setMessages((previous) => [...previous, { key: `local-${requestId}`, role: 'user', text }].slice(-80))
          setDraft('')
        } catch (err) {
          setError(`${t('chat.failed')}: ${err && err.message ? err.message : String(err)}`)
        } finally {
          setBusy(false)
        }
      }

      const rowStyle = { display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'flex-start' }
      const bubbleStyle = (role) => ({
        maxWidth: '92%',
        alignSelf: role === 'user' ? 'flex-end' : 'flex-start',
        padding: '6px 9px',
        borderRadius: 8,
        fontSize: 12,
        lineHeight: 1.6,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        background: role === 'user' ? color.brand : color.layer2,
        color: role === 'user' ? '#fff' : color.text,
        border: role === 'user' ? '1px solid transparent' : `1px solid ${color.border}`,
      })

      const containerStyle = mode === 'docked'
        ? {
          width: 380,
          flexShrink: 0,
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          background: color.layer,
          borderLeft: `1px solid ${color.border}`,
          overflow: 'hidden',
        }
        : {
          position: 'absolute',
          right: 12,
          bottom: 44,
          transform: `translate(${offset.x}px, ${offset.y}px)`,
          width: 'min(420px, 92%)',
          height: 'min(560px, 82%)',
          display: 'flex',
          flexDirection: 'column',
          background: color.layer,
          border: `1px solid ${color.border}`,
          borderRadius: 12,
          boxShadow: '0 16px 48px rgba(0,0,0,0.28)',
          overflow: 'hidden',
          zIndex: 20,
        }

      return h('div', { style: containerStyle },
        h('div', {
          onPointerDown: onHeaderPointerDown,
          onPointerMove: onHeaderPointerMove,
          onPointerUp: onHeaderPointerUp,
          onPointerCancel: onHeaderPointerUp,
          style: {
            display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px',
            borderBottom: `1px solid ${color.border}`, background: color.layer, flexShrink: 0,
            cursor: 'grab', touchAction: 'none',
          },
        },
          h(StatusDot, { tone: running ? 'warn' : 'ok' }),
          h('span', { style: { fontSize: 13, fontWeight: 600, color: color.text } },
            sessionId && titles[sessionId] ? `${t('chat.title')} · ${titles[sessionId]}` : t('chat.title')),
          h('span', { style: { flex: 1 } }),
          h('button', {
            type: 'button',
            onClick: newSession,
            disabled: busy,
            style: { ...buttonStyle, padding: '2px 8px', fontSize: 11 },
          }, t('chat.new')),
          sessionId ? h('button', {
            type: 'button',
            onClick: () => api.openSession(sessionId),
            style: { ...buttonStyle, padding: '2px 8px', fontSize: 11 },
          }, t('chat.openFull')) : null,
          onToggleMode ? h('button', {
            type: 'button',
            onClick: onToggleMode,
            style: { ...buttonStyle, padding: '2px 8px', fontSize: 11 },
          }, mode === 'docked' ? t('chat.float') : t('chat.dock')) : null,
          h('button', {
            type: 'button',
            onClick: onClose,
            style: { ...buttonStyle, padding: '2px 8px', fontSize: 11 },
          }, t('chat.close')),
        ),
        sessions.length > 0
          ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderBottom: `1px solid ${color.border}`, flexShrink: 0 } },
            h('span', { style: { fontSize: 11, color: color.muted } }, t('chat.sessions')),
            h('select', {
              value: sessionId,
              onChange: (event) => { setSessionId(event.target.value); setError('') },
              style: { flex: 1, fontSize: 11, padding: '2px 4px', color: color.text, background: color.bg, border: `1px solid ${color.border}`, borderRadius: 6 },
            }, sessions.map((item) => h('option', { key: item.sessionId, value: item.sessionId },
              `${titles[item.sessionId] || String(item.sessionId).replace(/^session-/, '').slice(-8)}${item.running ? ' · 运行中' : ''}`))),
          )
          : null,
        h('div', { ref: listRef, style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 8 } },
          messages.length === 0
            ? h('div', { style: { fontSize: 12, color: color.muted, lineHeight: 1.7 } }, sessionId ? t('chat.empty') : t('chat.noSession'))
            : messages.map((item) => h('div', { key: item.key, style: bubbleStyle(item.role) }, item.text)),
          running ? h('div', { style: { fontSize: 11, color: color.muted } }, t('chat.running')) : null,
        ),
        error ? h('div', { style: { padding: '4px 10px', fontSize: 11, color: color.error, borderTop: `1px solid ${color.border}` } }, error) : null,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, padding: 8, borderTop: `1px solid ${color.border}`, flexShrink: 0 } },
          h('input', {
            type: 'text',
            value: draft,
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send() } },
            placeholder: t('chat.placeholder'),
            style: { flex: 1, minWidth: 100, padding: '6px 8px', fontSize: 12, color: color.text, background: color.bg, border: `1px solid ${color.border}`, borderRadius: 8, outline: 'none' },
          }),
          h('button', { type: 'button', onClick: send, disabled: busy || !draft.trim(), style: { ...primaryButtonStyle, opacity: draft.trim() ? 1 : 0.5 } }, t('chat.send')),
        ),
      )
    }

    function Workbench({ t, onCommand, api }) {
      const [status, setStatus] = React.useState(null)
      const [error, setError] = React.useState('')
      const [reloadKey, setReloadKey] = React.useState(0)
      const [showTokenForm, setShowTokenForm] = React.useState(false)
      const [draft, setDraft] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [tick, setTick] = React.useState(0)
      const [command, setCommand] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [chatOpen, setChatOpen] = React.useState(false)
      const [chatMode, setChatMode] = React.useState('docked')
      const autoOpenedChat = React.useRef(false)

      const loginActive = !!(status && status.login && status.login.active)

      const loadStatus = React.useCallback(async () => {
        try {
          const response = await fetch('/ad-tools-workbench/api/status', { headers: { accept: 'application/json' } })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const value = await response.json()
          setStatus(value)
          setError('')
        } catch (err) {
          setError(err && err.message ? err.message : String(err))
        }
      }, [])

      React.useEffect(() => {
        loadStatus()
      }, [loadStatus, tick])

      React.useEffect(() => {
        const delay = loginActive ? 1500 : 8000
        const timer = setInterval(() => setTick((n) => n + 1), delay)
        return () => clearInterval(timer)
      }, [loginActive])

      const post = async (route, body) => {
        const response = await fetch(`/ad-tools-workbench/api${route}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body || {}),
        })
        const value = await response.json().catch(() => ({}))
        if (!response.ok || value.ok === false) {
          throw new Error(value.error || `HTTP ${response.status}`)
        }
        return value
      }

      const startLogin = async () => {
        setBusy(true)
        setError('')
        try {
          await post('/login')
          setTick((n) => n + 1)
        } catch (err) {
          setError(err && err.message ? err.message : String(err))
        } finally {
          setBusy(false)
        }
      }

      const cancelLogin = async () => {
        try {
          await fetch('/ad-tools-workbench/api/login', { method: 'DELETE' })
          setTick((n) => n + 1)
        } catch {
          /* ignore */
        }
      }

      const saveToken = async () => {
        const token = draft.trim()
        if (!token) return
        setBusy(true)
        setError('')
        try {
          await post('/token', { token })
          setDraft('')
          setShowTokenForm(false)
          setReloadKey((n) => n + 1)
          setTick((n) => n + 1)
        } catch (err) {
          setError(err && err.message ? err.message : String(err))
        } finally {
          setBusy(false)
        }
      }

      const clearToken = async () => {
        setBusy(true)
        try {
          await post('/clear')
          setReloadKey((n) => n + 1)
          setTick((n) => n + 1)
        } catch (err) {
          setError(err && err.message ? err.message : String(err))
        } finally {
          setBusy(false)
        }
      }

      const submitCommand = () => {
        const text = command.trim()
        if (!text) return
        try {
          Promise.resolve(onCommand(text)).catch((err) => setError(`${t('command.failed')}: ${err && err.message ? err.message : String(err)}`))
          setCommand('')
          setNotice(t('command.sent'))
          window.setTimeout(() => setNotice(''), 4000)
        } catch (err) {
          setError(`${t('command.failed')}: ${err && err.message ? err.message : String(err)}`)
        }
      }

      const syncChrome = async () => {
        setBusy(true)
        setError('')
        try {
          const response = await fetch('/ad-tools-workbench/api/sync-chrome', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          const value = await response.json().catch(() => ({}))
          if (!response.ok || value.ok === false) throw new Error(value.error || t('sync.failed'))
          setNotice(t('sync.ok'))
          setTick((n) => n + 1)
          setReloadKey((n) => n + 1)
        } catch (err) {
          setError(err && err.message ? err.message : String(err))
        } finally {
          setBusy(false)
        }
      }

      const hasAuth = !!(status && status.hasAuth)
      const tokenOk = !!(status && status.hasAuth && status.tokenValid === true)
      const tokenExpired = !!(status && status.hasAuth && status.tokenValid === false)
      React.useEffect(() => {
        // 首次进入已登录工作台时自动并排打开会话栏：数据 + 对话同时可见
        if (hasAuth && !autoOpenedChat.current) {
          autoOpenedChat.current = true
          setChatOpen(true)
        }
      }, [hasAuth])
      const user = status && status.user
      const userName = user && (user.name || user.id) ? (user.name || user.id) : t('user.unknown')
      const proxyReady = !!(status && status.appUrl)

      const header = h('div', {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '8px 12px',
          borderBottom: `1px solid ${color.border}`,
          background: color.layer,
          flexShrink: 0,
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
          h(StatusDot, { tone: tokenOk ? 'ok' : tokenExpired ? 'warn' : loginActive ? 'warn' : 'idle' }),
          h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
            h('span', { style: { fontSize: 13, fontWeight: 600, color: color.text } }, t('title')),
            h('span', {
              style: { fontSize: 11, color: color.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            }, tokenOk ? `${userName}${user && user.role ? ` · ${user.role}` : ''}` : tokenExpired ? t('status.expired') : loginActive ? t('status.loginActive') : status ? t('status.checking') : t('status.loggedOut')),
          ),
        ),
        h('span', { style: { flex: 1 } }),
        loginActive
          ? h('button', { type: 'button', onClick: cancelLogin, style: buttonStyle }, t('login.cancel'))
          : null,
        h('button', {
          type: 'button',
          onClick: () => onCommand(t('overview.prompt')),
          style: buttonStyle,
          title: t('overview.prompt'),
        }, t('overview.label')),
        h('button', {
          type: 'button',
          onClick: () => setReloadKey((n) => n + 1),
          style: buttonStyle,
          title: t('action.refresh'),
        }, '⟳'),
        h('button', {
          type: 'button',
          onClick: () => { window.open(status && status.siteUrl ? status.siteUrl : 'https://ad-tools.thinkpro.top', '_blank', 'noopener') },
          style: buttonStyle,
        }, t('action.openSite')),
        h('button', {
          type: 'button',
          onClick: startLogin,
          style: hasAuth ? buttonStyle : primaryButtonStyle,
          disabled: busy || loginActive,
        }, hasAuth ? t('action.relogin') : t('action.login')),
        hasAuth
          ? h('button', { type: 'button', onClick: clearToken, style: buttonStyle, disabled: busy }, t('action.logout'))
          : null,
      )

      const commandBar = tokenOk
        ? h('div', {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 12px',
            borderBottom: `1px solid ${color.border}`,
            background: color.layer,
            flexShrink: 0,
          },
        },
          h('input', {
            type: 'text',
            value: command,
            onChange: (event) => setCommand(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                submitCommand()
              }
            },
            placeholder: t('command.placeholder'),
            style: {
              flex: 1,
              minWidth: 160,
              padding: '6px 10px',
              fontSize: 12,
              color: color.text,
              background: color.bg,
              border: `1px solid ${color.border}`,
              borderRadius: 8,
              outline: 'none',
            },
          }),
          h('button', {
            type: 'button',
            onClick: submitCommand,
            disabled: !command.trim(),
            style: { ...primaryButtonStyle, opacity: command.trim() ? 1 : 0.5 },
          }, t('command.send')),
          notice ? h('span', { style: { fontSize: 11, color: color.muted } }, notice) : null,
        )
        : null

      const banner = error
        ? h('div', {
          style: {
            padding: '6px 12px',
            fontSize: 12,
            color: color.error,
            background: color.layer2,
            borderBottom: `1px solid ${color.border}`,
            flexShrink: 0,
          },
        }, error)
        : null

      const loginBanner = loginActive
        ? h('div', {
          style: {
            padding: '6px 12px',
            fontSize: 12,
            color: color.text,
            background: color.layer2,
            borderBottom: `1px solid ${color.border}`,
            flexShrink: 0,
          },
        }, t('login.hint'))
        : null

      let body
      if (!status) {
        body = h('div', { style: { flex: 1, display: 'grid', placeItems: 'center', color: color.muted, fontSize: 13 } }, '…')
      } else if (!hasAuth || tokenExpired) {
        body = h('div', {
          style: {
            flex: 1,
            minHeight: 0,
            display: 'grid',
            placeItems: 'center',
            padding: 24,
            background: color.bg,
          },
        }, h('div', {
          style: {
            width: '100%',
            maxWidth: 560,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            textAlign: 'left',
          },
        },
          h('div', { style: { fontSize: 20, fontWeight: 650, color: color.text } }, tokenExpired ? t('status.expired') : t('empty.title')),
          h('div', { style: { fontSize: 13, lineHeight: 1.7, color: color.muted } }, tokenExpired ? t('empty.desc') : t('empty.desc')),
          proxyReady ? null : h('div', { style: { fontSize: 12, color: color.error } }, t('error.proxy')),
          h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } },
            h('button', { type: 'button', onClick: startLogin, style: primaryButtonStyle, disabled: busy || loginActive }, t('empty.login')),
            h('button', {
              type: 'button',
              onClick: syncChrome,
              disabled: busy,
              style: primaryButtonStyle,
            }, t('action.syncChrome')),
            h('button', {
              type: 'button',
              onClick: () => setShowTokenForm((value) => !value),
              style: buttonStyle,
            }, t('empty.paste')),
          ),
          showTokenForm
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 } },
              h('div', { style: { fontSize: 12, color: color.muted } }, t('token.desc')),
              h('textarea', {
                value: draft,
                onChange: (event) => setDraft(event.target.value),
                placeholder: t('token.placeholder'),
                rows: 3,
                style: {
                  width: '100%',
                  boxSizing: 'border-box',
                  fontFamily: 'monospace',
                  fontSize: 12,
                  color: color.text,
                  background: color.layer,
                  border: `1px solid ${color.border}`,
                  borderRadius: 8,
                  padding: 8,
                  resize: 'vertical',
                },
              }),
              h('div', { style: { display: 'flex', gap: 8 } },
                h('button', { type: 'button', onClick: saveToken, style: primaryButtonStyle, disabled: busy }, t('action.save')),
                h('button', { type: 'button', onClick: () => { setShowTokenForm(false); setDraft('') }, style: buttonStyle }, t('action.cancel')),
              ),
            )
            : null,
        ))
      } else {
        body = h('div', { style: { flex: 1, minWidth: 0, minHeight: 0, position: 'relative', background: color.bg } },
          h('iframe', {
            key: `${reloadKey}-${status.updatedAt || ''}-${status.proxyStartedAt || ''}`,
            src: status.appUrl,
            title: '广告智投',
            style: { display: 'block', width: '100%', height: '100%', border: 0, background: '#fff' },
            allow: 'clipboard-read; clipboard-write; fullscreen',
          }),
          showTokenForm
            ? h('div', {
              style: {
                position: 'absolute',
                inset: 0,
                display: 'grid',
                placeItems: 'center',
                background: 'rgba(0,0,0,0.35)',
              },
            }, h('div', {
              style: {
                width: 'min(520px, 90%)',
                background: color.layer,
                border: `1px solid ${color.border}`,
                borderRadius: 12,
                padding: 16,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                boxShadow: '0 12px 40px rgba(0,0,0,0.25)',
              },
            },
              h('div', { style: { fontSize: 14, fontWeight: 600, color: color.text } }, t('token.title')),
              h('div', { style: { fontSize: 12, color: color.muted } }, t('token.desc')),
              h('textarea', {
                value: draft,
                onChange: (event) => setDraft(event.target.value),
                placeholder: t('token.placeholder'),
                rows: 3,
                style: {
                  width: '100%',
                  boxSizing: 'border-box',
                  fontFamily: 'monospace',
                  fontSize: 12,
                  color: color.text,
                  background: color.bg,
                  border: `1px solid ${color.border}`,
                  borderRadius: 8,
                  padding: 8,
                },
              }),
              h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
                h('button', { type: 'button', onClick: () => { setShowTokenForm(false); setDraft('') }, style: buttonStyle }, t('action.cancel')),
                h('button', { type: 'button', onClick: saveToken, style: primaryButtonStyle, disabled: busy }, t('action.save')),
              ),
            ))
            : null,
        )
      }

      const footer = hasAuth
        ? h('div', {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '4px 12px',
            fontSize: 11,
            color: color.muted,
            borderTop: `1px solid ${color.border}`,
            background: color.layer,
            flexShrink: 0,
          },
        },
          h('span', null, status.appUrl || ''),
          h('span', { style: { flex: 1 } }),
          h('button', {
            type: 'button',
            onClick: () => setChatOpen((value) => !value),
            style: { ...buttonStyle, padding: '2px 8px', fontSize: 11 },
          }, t('chat.open')),
          h('button', {
            type: 'button',
            onClick: () => setShowTokenForm(true),
            style: { ...buttonStyle, padding: '2px 8px', fontSize: 11 },
          }, t('action.pasteToken')),
        )
        : null

      return h('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          height: '100%',
          minHeight: 0,
          position: 'relative',
          background: color.bg,
          color: color.text,
        },
      }, header, commandBar, banner, loginBanner,
        chatOpen && chatMode === 'docked'
          ? h('div', { style: { flex: 1, minHeight: 0, display: 'flex' } },
            h('div', { style: { flex: 1, minWidth: 0, minHeight: 0, display: 'flex' } }, body),
            h(FloatingChat, { t, api, mode: 'docked', onToggleMode: () => setChatMode('floating'), onClose: () => setChatOpen(false) }))
          : body,
        footer,
        chatOpen && chatMode === 'floating'
          ? h(FloatingChat, { t, api, mode: 'floating', onToggleMode: () => setChatMode('docked'), onClose: () => setChatOpen(false) })
          : null)
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.session', 'uiWorkspace'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ad-tools-workbench: dictionaries')
        const t = ctx.locale.bind(NS)
        // Remote 调用返回 { ok, value } 包装而不是抛错，统一解包
        const unwrap = (result) => {
          if (result && result.ok === true) return result.value
          const error = result && result.error
          const message = error && (error.message || error.code) ? (error.message || error.code) : 'Remote 调用失败'
          throw new Error(String(message))
        }
        const api = {
          list: async () => {
            const value = unwrap(await ctx.remote.session.list({}))
            return Array.isArray(value && value.items) ? value.items : []
          },
          follow: (sessionId, signal) => ctx.remote.session.follow({ address: { kind: 'session', sessionId } }, signal),
          prompt: async (sessionId, text, requestId) => unwrap(await ctx.remote.session.prompt({
            requestId,
            sessionId,
            mode: 'queue',
            content: [{ type: 'text', text }],
            clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          })),
          startSession: (text) => ctx.uiWorkspace.startSession(undefined, { prompt: text }),
          titles: async (sessionIds) => {
            const map = {}
            await Promise.all((sessionIds || []).map(async (id) => {
              try {
                const value = unwrap(await ctx.remote.session.projections({ sessionId: id }))
                const title = value && value.values ? value.values.title : null
                if (typeof title === 'string' && title.trim()) map[id] = title.trim()
              } catch { /* 标题拿不到就用短 ID */ }
            }))
            return map
          },
          createSession: async () => {
            const value = unwrap(await ctx.remote.session.create({}))
            return value && value.sessionId ? value.sessionId : ''
          },
          openSession: (sessionId) => ctx.uiWorkspace.openSession(sessionId),
        }
        const runCommand = async (text) => {
          const requestId = (() => {
            try { return crypto.randomUUID() } catch { return `fbw-${Date.now()}-${Math.random().toString(16).slice(2)}` }
          })()
          // 优先把指令发到最近活跃的普通会话，保持上下文连续
          const items = await api.list()
          const target = items
            .filter((item) => item && item.sessionId && !item.blank && !item.parentSessionId && item.origin !== 'subagent')
            .sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))[0]
          if (target) {
            await api.prompt(target.sessionId, text, requestId)
            return
          }
          // 没有可用会话：后台创建并投递，不跳转，保持工作台可见
          const createdId = await api.createSession()
          if (!createdId) throw new Error('创建会话失败')
          await api.prompt(createdId, text, requestId)
        }
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: NS,
          locale: NS,
          inject: () => ({ t, onCommand: runCommand, api }),
        }, Workbench))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: NS,
          order: 25,
          locale: NS,
          label: () => t('panel.label'),
        }, AdIcon))
      },
    }
  },
})
