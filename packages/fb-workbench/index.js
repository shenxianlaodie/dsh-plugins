/**
 * FB 工作台 —— Host 端。
 *
 * 三件事：
 * 1. 在本机 127.0.0.1:3097 起一个反向代理，把 https://fb-auto-analytics.thinkpro.top
 *    整站透传到本地同一 origin，并在返回的 HTML 里注入已保存的登录令牌，
 *    这样 DSH 面板里的 iframe 打开就是已登录的完整系统。
 * 2. 提供 /fb-workbench/api/* 控制接口（状态 / 保存令牌 / 清除令牌 / 打开登录窗口），
 *    供工作台面板调用；登录窗口用受控 Chrome + CDP 自动抓取登录后的 token。
 * 3. 注册 agent 工具：fb_workbench_status / fb_login / fb_api。
 */
import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { Readable } from 'node:stream'

export const name = 'fb-workbench'
export const inject = ['tools', 'webServer']

const SITE_ORIGIN = 'https://fb-auto-analytics.thinkpro.top'
const SITE_HOST = new URL(SITE_ORIGIN).host
const CTL_PREFIX = '/fb-workbench/api'
const DEFAULT_PORT = 3097
const PORT_ATTEMPTS = 6
const STATE_DIR = path.join(os.homedir(), '.dsh', 'state', 'fb-workbench')
const TOKEN_FILE = path.join(STATE_DIR, 'token.json')
const CHROME_PROFILE = path.join(STATE_DIR, 'chrome-profile')
const FETCH_TIMEOUT_MS = 30_000
const LOGIN_TIMEOUT_MS = 5 * 60_000
const API_BODY_LIMIT = 120_000

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length',
  'accept-encoding',
])

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function truncate(value, limit) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n…（已截断，共 ${text.length} 字符）`
}

function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

async function readJsonBody(req, limit = 200_000) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  const raw = Buffer.concat(chunks).toString('utf8')
  try {
    return JSON.parse(raw)
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
}

/** 直连 FB 后端（不带代理），用于令牌校验与 agent 工具。 */
async function fbFetch(pathname, options = {}) {
  const url = /^https?:\/\//i.test(pathname) ? pathname : `${SITE_ORIGIN}${pathname}`
  const headers = { accept: 'application/json, text/plain, */*', ...(options.headers || {}) }
  if (options.token) headers.authorization = `Bearer ${options.token}`
  let body
  if (options.body !== undefined) {
    if (typeof options.body === 'string' || options.body instanceof Uint8Array) body = options.body
    else body = JSON.stringify(options.body)
    if (!headers['content-type']) headers['content-type'] = 'application/json'
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? FETCH_TIMEOUT_MS)
  const onAbort = () => controller.abort()
  if (options.signal) options.signal.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body,
      redirect: 'manual',
      signal: controller.signal,
    })
    const text = await response.text()
    return { status: response.status, headers: Object.fromEntries(response.headers), body: text }
  } finally {
    clearTimeout(timer)
    if (options.signal) options.signal.removeEventListener('abort', onAbort)
  }
}


/** 从本机 Chrome/Chromium 系浏览器的 Local Storage 里找该系统 token（localStorage 明文存 JWT）。 */
function chromeStorageDirs() {
  const home = os.homedir()
  const localAppData = process.env.LOCALAPPDATA || ''
  const roots = [
    path.join(home, '.config', 'google-chrome'),
    path.join(home, '.config', 'chromium'),
    path.join(home, '.config', 'microsoft-edge'),
    path.join(home, '.config', 'BraveSoftware', 'Brave-Browser'),
    path.join(home, 'Library', 'Application Support', 'Google', 'Chrome'),
    path.join(home, 'Library', 'Application Support', 'Microsoft Edge'),
    ...(localAppData ? [
      path.join(localAppData, 'Google', 'Chrome', 'User Data'),
      path.join(localAppData, 'Microsoft', 'Edge', 'User Data'),
    ] : []),
  ]
  const dirs = []
  for (const root of roots) {
    let profiles = []
    try { profiles = fs.readdirSync(root) } catch { continue }
    for (const profile of profiles) {
      const local = path.join(root, profile, 'Local Storage', 'leveldb')
      try {
        if (fs.statSync(local).isDirectory()) dirs.push(local)
      } catch { /* 跳过 */ }
    }
  }
  return dirs
}

async function readTokenFromChromeProfiles(verify) {
  const jwtRe = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g
  const candidates = new Set()
  for (const dir of chromeStorageDirs()) {
    let files = []
    try {
      files = fs.readdirSync(dir)
        .filter((name) => /\.(ldb|log)$/.test(name))
        .map((name) => ({ name, mtime: fs.statSync(path.join(dir, name)).mtimeMs }))
        .sort((left, right) => right.mtime - left.mtime)
        .slice(0, 6)
    } catch { continue }
    for (const file of files) {
      try {
        const buffer = fs.readFileSync(path.join(dir, file.name))
        const text = buffer.toString('latin1')
        for (const match of text.matchAll(jwtRe)) candidates.add(match[0])
      } catch { /* 文件被占用则跳过 */ }
    }
  }
  for (const token of [...candidates].slice(0, 6)) {
    const verified = await verify(token)
    if (verified.ok) return { token, user: verified.user }
  }
  return null
}

/** 令牌与登录用户持久化。 */
function createTokenStore() {
  let cache
  let validity = null
  const read = () => {
    if (cache !== undefined) return cache
    try {
      cache = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'))
    } catch {
      cache = null
    }
    return cache
  }
  return {
    token() {
      const record = read()
      return record && typeof record.token === 'string' ? record.token : ''
    },
    record() {
      return read()
    },
    async verify(token) {
      if (!token) return { ok: false, error: '未配置登录令牌' }
      const response = await fbFetch('/api/auth/me', { token, timeoutMs: 8000 })
      if (response.status !== 200) {
        return { ok: false, error: `令牌校验失败（HTTP ${response.status}）：${truncate(response.body, 200)}` }
      }
      let data
      try {
        data = JSON.parse(response.body)
      } catch {
        return { ok: false, error: '令牌校验返回的不是 JSON' }
      }
      return {
        ok: true,
        user: {
          id: data.id || '',
          name: data.name || data.displayName || '',
          role: data.role || '',
          allowedAccounts: Array.isArray(data.allowedAccounts) ? data.allowedAccounts : [],
        },
      }
    },
    save(token, user) {
      const record = { token, user: user || null, updatedAt: new Date().toISOString() }
      writeJsonFile(TOKEN_FILE, record)
      cache = record
      validity = null
      return record
    },
    clear() {
      try {
        fs.unlinkSync(TOKEN_FILE)
      } catch {
        /* 文件本来就不存在 */
      }
      cache = null
      validity = null
    },
    /** 令牌是否仍有效（30 秒缓存，避免每个请求都调 /auth/me）。 */
    async checkValidity(force = false) {
      const token = this.token()
      if (!token) return false
      const now = Date.now()
      if (!force && validity && validity.token === token && now - validity.at < 30000) return validity.ok
      const verified = await this.verify(token).catch(() => ({ ok: false }))
      validity = { token, ok: verified.ok, at: now }
      return verified.ok
    },
    markInvalid() {
      const token = this.token()
      validity = { token, ok: false, at: Date.now() }
    },
    async validToken() {
      return (await this.checkValidity()) ? this.token() : ''
    },
    status() {
      const record = read()
      if (!record || typeof record.token !== 'string' || record.token.length === 0) {
        return { hasToken: false, user: null, updatedAt: null }
      }
      return { hasToken: true, user: record.user || null, updatedAt: record.updatedAt || null }
    },
  }
}

/** 把 bundle 里写死的站点 origin 改写为本地代理 origin。 */
function rewriteSelfOrigin(text, port) {
  if (!port || !text.includes(SITE_ORIGIN)) return text
  return text.split(SITE_ORIGIN).join(`http://127.0.0.1:${port}`)
}

/** 在返回给浏览器的 HTML 中注入令牌。 */
/** 改写 JS 里的站点 origin，并放宽其 https 校验（本地代理是 http）。 */
function rewriteBundleScript(code, port) {
  const rewritten = rewriteSelfOrigin(code, port)
  return rewritten.replace(/([\w$]+)\.protocol==="https:"/g, '($1.protocol==="https:"||$1.protocol==="http:")')
}

function injectBootScript(html, token, user) {
  const payload = JSON.stringify({
    token: token || '',
    id: (user && user.id) || '',
    role: (user && user.role) || '',
    allowed: Array.isArray(user && user.allowedAccounts) ? user.allowedAccounts : [],
  })
  const script = !token
    ? `<script id="fb-workbench-boot">(function(){try{var s=window.localStorage;s.removeItem('fb_auth_token');s.removeItem('fb_user_id');s.removeItem('fb_user_role');}catch(e){}})()</script>`
    : `<script id="fb-workbench-boot">(function(){try{var d=${payload};var s=window.localStorage;` +
      `if(d.token)s.setItem('fb_auth_token',d.token);if(d.id)s.setItem('fb_user_id',d.id);` +
      `if(d.role)s.setItem('fb_user_role',d.role);s.setItem('fb_allowed_accounts',JSON.stringify(d.allowed));}catch(e){}})()</script>`
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (match) => match + script)
  return script + html
}

/** 静态资源磁盘缓存：站点带宽很慢，缓存后二次加载和页面切换接近本地速度。 */
const ASSET_CACHE_DIR = path.join(STATE_DIR, 'proxy-cache')
const ASSET_EXT = /\.(?:js|mjs|css|woff2?|ttf|otf|png|jpe?g|gif|svg|webp|ico|map)$/i
const ASSET_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

function assetCachePaths(key) {
  const hash = crypto.createHash('sha1').update(key).digest('hex')
  const dir = path.join(ASSET_CACHE_DIR, hash.slice(0, 2))
  return { body: path.join(dir, `${hash}.bin`), meta: path.join(dir, `${hash}.json`) }
}

function readAssetCache(key) {
  try {
    const paths = assetCachePaths(key)
    const meta = JSON.parse(fs.readFileSync(paths.meta, 'utf8'))
    if (!meta || typeof meta.at !== 'number' || Date.now() - meta.at > ASSET_CACHE_MAX_AGE_MS) return null
    return {
      body: fs.readFileSync(paths.body),
      contentType: meta.contentType || 'application/octet-stream',
      status: meta.status || 200,
    }
  } catch {
    return null
  }
}

function writeAssetCache(key, body, contentType, status) {
  try {
    const paths = assetCachePaths(key)
    fs.mkdirSync(path.dirname(paths.body), { recursive: true })
    fs.writeFileSync(paths.body, body)
    fs.writeFileSync(paths.meta, JSON.stringify({ contentType, status, at: Date.now() }))
  } catch {
    /* 缓存失败不影响请求本身 */
  }
}

/** 上游 GET 失败重试（站点偶发 reset / 超时，重启页面时整包失败很影响体验）。 */
async function fetchWithRetry(target, init, attempts, timeoutMs) {
  let lastError
  for (let i = 0; i <= attempts; i += 1) {
    const options = { ...init }
    if (timeoutMs > 0) options.signal = AbortSignal.timeout(timeoutMs)
    try {
      const response = await fetch(target, options)
      if (response.status >= 500 && i < attempts) {
        try { await response.arrayBuffer() } catch { /* 丢弃 */ }
        await sleep(150 * (i + 1))
        continue
      }
      return response
    } catch (error) {
      lastError = error
      if (i < attempts) await sleep(150 * (i + 1))
    }
  }
  throw lastError
}

/** 本机反向代理：整站透传 + HTML 注入 + 同站重定向改写。 */
function createProxy({ getToken, getUser, onUnauthorized, onListen }) {
  const state = { port: 0, server: null, error: '', startedAt: 0 }

  async function handle(req, res) {
    const rawPath = req.url || '/'
    let target
    try {
      target = new URL(rawPath, SITE_ORIGIN)
    } catch {
      res.writeHead(400).end('bad request')
      return
    }
    // 只允许代理本机用户访问，避免变成开放代理
    if (!target.pathname.startsWith('/')) {
      res.writeHead(400).end('bad path')
      return
    }
    const token = await getToken()
    const user = typeof getUser === 'function' ? getUser() : null
    const isApi = target.pathname === '/api' || target.pathname.startsWith('/api/') ||
      target.pathname.startsWith('/_workbench/') || target.pathname.startsWith('/ronghe/')

    const headers = {}
    for (const [key, value] of Object.entries(req.headers)) {
      const lower = key.toLowerCase()
      if (HOP_BY_HOP.has(lower) || value === undefined) continue
      if (lower === 'cookie' || lower === 'origin' || lower === 'referer') continue
      headers[lower] = Array.isArray(value) ? value.join(', ') : value
    }
    headers.host = SITE_HOST
    if (token && isApi) headers.authorization = `Bearer ${token}`

    const init = { method: req.method, headers, redirect: 'manual' }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      init.body = req
      init.duplex = 'half'
    }
    const isGet = req.method === 'GET'
    const assetKey = `${target.pathname}${target.search}`
    const cacheable = isGet && !isApi && ASSET_EXT.test(target.pathname)
    if (cacheable) {
      const cached = readAssetCache(assetKey)
      if (cached) {
        const isScript = /javascript|ecmascript/i.test(cached.contentType)
        const payload = isScript ? rewriteBundleScript(cached.body.toString('utf8'), state.port) : cached.body
        res.writeHead(cached.status, {
          'content-type': cached.contentType,
          'cache-control': 'public, max-age=31536000, immutable',
          'x-fb-workbench-cache': 'hit',
        })
        res.end(payload)
        return
      }
    }
    let upstream
    try {
      upstream = await fetchWithRetry(target, init, isGet ? 2 : 0, isGet ? 45000 : 0)
    } catch (error) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(`工作台上游请求失败：${error && error.message ? error.message : String(error)}`)
      return
    }

    const responseHeaders = {}
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase()
      if (HOP_BY_HOP.has(lower)) return
      if (lower === 'content-security-policy' || lower === 'x-frame-options' || lower === 'set-cookie') return
      // fetch 已自动解压响应体，转发 content-encoding 会让浏览器再次解压而失败
      if (lower === 'content-encoding') return
      responseHeaders[key] = value
    })
    const location = responseHeaders.location
    if (location && /^https?:\/\//i.test(location)) {
      try {
        const loc = new URL(location)
        if (loc.origin === SITE_ORIGIN) {
          responseHeaders.location = `${loc.pathname}${loc.search}${loc.hash}`
        }
      } catch {
        /* 保留原 Location */
      }
    }

    if (isApi && upstream.status === 401 && typeof onUnauthorized === 'function') onUnauthorized()
    const contentType = upstream.headers.get('content-type') || ''
    if (contentType.includes('text/html')) {
      const html = await upstream.text()
      delete responseHeaders['content-length']
      delete responseHeaders['content-encoding']
      responseHeaders['content-type'] = 'text/html; charset=utf-8'
      responseHeaders['cache-control'] = 'no-store'
      res.writeHead(upstream.status, responseHeaders)
      res.end(injectBootScript(rewriteSelfOrigin(html, state.port), token, user))
      return
    }
    // 前端 bundle 里把自身 origin 写死（_workbench/api、嵌入页地址），
    // 改写成本地代理 origin，避免 iframe 里出现跨域请求。
    if (/javascript|ecmascript/i.test(contentType)) {
      let code
      if (cacheable && upstream.status === 200 && upstream.body) {
        const buffer = Buffer.from(await upstream.arrayBuffer())
        writeAssetCache(assetKey, buffer, contentType, upstream.status)
        code = buffer.toString('utf8')
      } else {
        code = await upstream.text()
      }
      delete responseHeaders['content-length']
      delete responseHeaders['content-encoding']
      res.writeHead(upstream.status, responseHeaders)
      res.end(rewriteBundleScript(code, state.port))
      return
    }
    if (cacheable && upstream.status === 200 && upstream.body) {
      // 缓冲整包后写缓存：既能重试失败，也能避免半截响应导致模块加载失败
      const buffer = Buffer.from(await upstream.arrayBuffer())
      const type = upstream.headers.get('content-type') || 'application/octet-stream'
      writeAssetCache(assetKey, buffer, type, upstream.status)
      delete responseHeaders['content-length']
      responseHeaders['cache-control'] = 'public, max-age=31536000, immutable'
      res.writeHead(upstream.status, responseHeaders)
      res.end(buffer)
      return
    }
    delete responseHeaders['content-length']
    res.writeHead(upstream.status, responseHeaders)
    if (upstream.body) Readable.fromWeb(upstream.body).pipe(res)
    else res.end()
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent) {
        res.destroy()
        return
      }
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(`工作台代理错误：${error && error.message ? error.message : String(error)}`)
    })
  })

  let attempt = 0
  const listen = () => {
    const port = DEFAULT_PORT + attempt
    server.listen(port, '127.0.0.1', () => {
      state.port = port
      state.startedAt = Date.now()
      onListen?.(port)
    })
    server.once('error', (error) => {
      if (error && error.code === 'EADDRINUSE' && attempt + 1 < PORT_ATTEMPTS) {
        attempt += 1
        setTimeout(listen, 30)
      } else {
        state.error = error && error.message ? error.message : String(error)
      }
    })
  }
  listen()

  return {
    state,
    close() {
      return new Promise((resolve) => {
        if (!server.listening) return resolve()
        server.close(() => resolve())
        setTimeout(resolve, 1000).unref?.()
      })
    },
  }
}

/** 受控 Chrome 登录：打开真实登录页，用户完成钉钉登录后自动抓取 token。 */
function createLoginHelper(store) {
  const state = { active: false, error: '', startedAt: 0, doneAt: 0, chrome: null, profile: CHROME_PROFILE }
  let epoch = 0

  const chromeCandidates = [
    '/opt/google/chrome/chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    process.env.PROGRAMFILES ? path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    process.env['PROGRAMFILES(X86)'] ? path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ].filter(Boolean)
  const pickChrome = () => chromeCandidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile()
    } catch {
      return false
    }
  })

  async function waitDevToolsPort(profileDir, currentEpoch, launchedAt) {
    const file = path.join(profileDir, 'DevToolsActivePort')
    const deadline = Date.now() + 25_000
    while (Date.now() < deadline && state.active && epoch === currentEpoch) {
      try {
        const stat = fs.statSync(file)
        if (stat.mtimeMs >= launchedAt - 1000) {
          const raw = fs.readFileSync(file, 'utf8')
          const port = Number.parseInt(raw.split('\n')[0], 10)
          if (Number.isInteger(port) && port > 0) return port
        }
      } catch {
        /* 文件还没出现 */
      }
      await sleep(250)
    }
    return 0
  }

  async function listPageTargets(port) {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(4000) })
    if (!response.ok) return []
    const list = await response.json()
    if (!Array.isArray(list)) return []
    return list.filter((target) => target && target.type === 'page' && typeof target.webSocketDebuggerUrl === 'string')
  }

  function evaluateOnTarget(wsUrl, expression, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      let socket
      try {
        socket = new WebSocket(wsUrl)
      } catch (error) {
        reject(error)
        return
      }
      const timer = setTimeout(() => {
        try { socket.close() } catch { /* ignore */ }
        reject(new Error('CDP 评估超时'))
      }, timeoutMs)
      socket.onopen = () => {
        socket.send(JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, returnByValue: true, awaitPromise: false },
        }))
      }
      socket.onmessage = (event) => {
        let message
        try {
          message = JSON.parse(event.data)
        } catch {
          return
        }
        if (!message || message.id !== 1) return
        clearTimeout(timer)
        try { socket.close() } catch { /* ignore */ }
        if (message.error) {
          reject(new Error(message.error.message || 'CDP 错误'))
          return
        }
        resolve(message.result && message.result.result ? message.result.result.value : undefined)
      }
      socket.onerror = () => {
        clearTimeout(timer)
        reject(new Error('CDP 连接失败'))
      }
    })
  }

  async function readTokenFromChrome(port) {
    const targets = await listPageTargets(port)
    const pages = targets.filter((target) => typeof target.url === 'string')
    const ordered = [
      ...pages.filter((target) => target.url.includes(SITE_HOST)),
      ...pages.filter((target) => !target.url.includes(SITE_HOST)),
    ]
    for (const page of ordered) {
      try {
        const value = await evaluateOnTarget(
          page.webSocketDebuggerUrl,
          'localStorage.getItem("fb_auth_token") || ""',
        )
        if (typeof value === 'string' && value.trim().length > 0) return value.trim()
      } catch {
        /* 该页面可能已关闭或不可评估 */
      }
    }
    return ''
  }

  function killChrome() {
    const child = state.chrome
    state.chrome = null
    if (!child) return
    try { child.kill('SIGTERM') } catch { /* ignore */ }
  }

  function start() {
    if (state.active) return { started: false, active: true }
    const chrome = pickChrome()
    if (!chrome) {
      state.error = '没有找到 Chrome/Chromium，无法打开登录窗口'
      return { started: false, active: false, error: state.error }
    }
    epoch += 1
    const currentEpoch = epoch
    state.active = true
    state.error = ''
    state.startedAt = Date.now()
    state.doneAt = 0
    try {
      fs.mkdirSync(CHROME_PROFILE, { recursive: true })
    } catch {
      /* ignore */
    }
    // 清掉上一次遗留的端口文件，避免连到已退出的实例
    try { fs.unlinkSync(path.join(CHROME_PROFILE, 'DevToolsActivePort')) } catch { /* 不存在 */ }
    const args = [
      '--remote-debugging-port=0',
      '--remote-allow-origins=*',
      `--user-data-dir=${CHROME_PROFILE}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-features=Translate,MediaRouter',
      '--window-size=560,840',
      `${SITE_ORIGIN}/login`,
    ]
    let stderrTail = ''
    const child = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'], detached: false })
    try {
      child.stderr.on('data', (chunk) => {
        stderrTail = `${stderrTail}${chunk.toString()}`.slice(-1200)
      })
    } catch { /* 忽略 */ }
    state.chrome = child
    child.once('exit', () => {
      if (state.chrome === child) state.chrome = null
      if (state.active && epoch === currentEpoch) {
        state.active = false
        if (!state.error) state.error = '登录窗口已关闭'
      }
    })

    const launchedAt = Date.now()
    const run = async () => {
      const port = await waitDevToolsPort(CHROME_PROFILE, currentEpoch, launchedAt)
      if (!port) {
        if (state.active && epoch === currentEpoch) {
          state.active = false
          state.error = '无法连接登录窗口的调试端口'
        }
        return
      }
      const deadline = Date.now() + LOGIN_TIMEOUT_MS
      let attempts = 0
      while (state.active && epoch === currentEpoch && Date.now() < deadline) {
        attempts += 1
        let token = await readTokenFromChrome(port).catch(() => '')
        // 兜底：直接扫本机 Chrome 的 localStorage（用户可能在日常浏览器里登录）
        if (!token && attempts % 4 === 0) {
          const found = await readTokenFromChromeProfiles((candidate) => store.verify(candidate)).catch(() => null)
          if (found) token = found.token
        }
        if (token) {
          const verified = await store.verify(token).catch((error) => ({ ok: false, error: String(error) }))
          if (verified.ok) {
            store.save(token, verified.user)
            state.active = false
            state.doneAt = Date.now()
            state.error = ''
            killChrome()
            return
          }
        }
        await sleep(1500)
      }
      if (state.active && epoch === currentEpoch) {
        state.active = false
        state.error = stderrTail ? `登录窗口已退出：${stderrTail.slice(-300)}` : '登录超时（5 分钟），请重试'
      }
    }
    run().catch((error) => {
      state.active = false
      state.error = error && error.message ? error.message : String(error)
    })
    return { started: true, active: true }
  }

  function cancel() {
    epoch += 1
    state.active = false
    if (!state.error) state.error = ''
    killChrome()
    return { active: false }
  }

  return {
    state,
    start,
    cancel,
    dispose() {
      epoch += 1
      state.active = false
      killChrome()
    },
  }
}

const contentBlock = (text) => [{ type: 'text', text }]

const statusTool = (store, proxyState, login) => ({
  name: 'fb_workbench_status',
  description:
    '查看 FB 工作台状态：是否已保存登录令牌、当前登录用户、工作台 iframe 地址、代理端口、登录窗口状态。任何 FB 操作前可先调用。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: {
    schema: { type: 'object' },
    render: (_args, value) => contentBlock(truncate(value, 4000)),
  },
  async execute() {
    const status = store.status()
    return {
      hasToken: status.hasToken,
      user: status.user,
      updatedAt: status.updatedAt,
      appUrl: proxyState.port ? `http://127.0.0.1:${proxyState.port}/` : '',
      proxyError: proxyState.error || '',
      login: { active: login.state.active, error: login.state.error, startedAt: login.state.startedAt },
    }
  },
})

const loginTool = (login) => ({
  name: 'fb_login',
  description:
    '打开受控 Chrome 登录窗口，在真实站点完成钉钉登录后自动抓取并保存 token。返回后可用 fb_workbench_status 查看结果。仅在未登录或令牌过期时使用。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: {
    schema: { type: 'object' },
    render: (_args, value) => contentBlock(truncate(value, 2000)),
    },
  async execute() {
    const result = login.start()
    if (result.error) throw new Error(result.error)
    return {
      started: result.started,
      message: result.started
        ? '登录窗口已打开，请在 Chrome 窗口里完成钉钉登录；完成后 token 会自动保存。'
        : '登录窗口已经在打开或进行中。',
    }
  },
})

/** 常用只读工具。数据量大的接口默认返回摘要，完整原始数据用 detail=full 或 fb_api。 */
const sharedOutput = (label) => ({
  schema: {
    type: 'object',
    properties: { status: { type: 'integer' }, body: { type: 'string' } },
    required: ['status', 'body'],
    additionalProperties: true,
  },
  render: (_args, value) => contentBlock(`FB ${label} → HTTP ${value.status}\n${value.body}`),
})

function parseJsonBody(body) {
  try {
    return JSON.parse(body)
  } catch {
    return null
  }
}

const numberOrNull = (value) => {
  if (value === undefined || value === null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : value
}

const curatedTools = (store) => {
  const authenticatedGet = async (pathname, exec) => {
    const token = store.token()
    if (!token) throw new Error('尚未配置登录令牌：请在工作台面板点击「登录」或粘贴 token，或调用 fb_login。')
    return fbFetch(pathname, { token, signal: exec && exec.signal })
  }

  return [
    {
      name: 'fb_me',
      description: '返回当前登录的 FB 系统用户档案（id/role/allowedAccounts/name/email）。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: sharedOutput('fb_me'),
      async execute(args, exec) {
        const response = await authenticatedGet('/api/auth/me', exec)
        return { status: response.status, body: truncate(response.body, 8000) }
      },
    },
    {
      name: 'fb_accounts',
      description:
        '广告账户列表（FB / TikTok / Google）。默认返回汇总 + 前 30 个账户（id、name、platform、account_status、today_spend、balance、currency）；需要完整列表时提高 limit 或用 fb_api 请求 /api/accounts。',
      parameters: {
        type: 'object',
        properties: {
          refresh: { type: 'string', enum: ['true'], description: '传 true 强制后端回源同步（较慢）。' },
          limit: { type: 'integer', description: '返回账户条数上限，默认 30，最大 200。' },
        },
        additionalProperties: false,
      },
      output: sharedOutput('fb_accounts'),
      async execute(args, exec) {
        const response = await authenticatedGet(args.refresh === 'true' ? '/api/accounts?refresh=true' : '/api/accounts', exec)
        const data = parseJsonBody(response.body)
        if (data === null) return { status: response.status, body: truncate(response.body, 4000) }
        const list = Array.isArray(data.data) ? data.data : Array.isArray(data) ? data : []
        const limit = Number.isInteger(args.limit) ? Math.max(1, Math.min(200, args.limit)) : 30
        const platformCounts = { facebook: 0, tiktok: 0, google: 0, other: 0 }
        let activeSpend = 0
        for (const item of list) {
          const platform = item.platform === 'tiktok' ? 'tiktok' : item.platform === 'google' ? 'google' : 'facebook'
          platformCounts[platform] += 1
          const spend = Number(item.today_spend)
          if (Number.isFinite(spend)) activeSpend += spend
        }
        return {
          status: response.status,
          body: truncate(JSON.stringify({
            total: typeof data.total === 'number' ? data.total : list.length,
            source: data.source ?? null,
            stale: data.stale ?? null,
            platformCounts,
            todaySpendSum: Math.round(activeSpend * 100) / 100,
            returned: Math.min(limit, list.length),
            accounts: list.slice(0, limit).map((item) => ({
              id: item.id,
              name: item.name,
              platform: item.platform || 'facebook',
              account_status: item.account_status,
              today_spend: numberOrNull(item.today_spend),
              balance: numberOrNull(item.balance),
              currency: item.currency || null,
            })),
          }), API_BODY_LIMIT),
        }
      },
    },
    {
      name: 'fb_roi_report',
      description:
        '综合 ROI 报表（核心投放数据，可能耗时数十秒）。必填 dateStart/dateEnd（YYYY-MM-DD，北京时间）。默认返回摘要：各平台汇总、店铺级当前指标、数据同步时间；detail=full 返回原始完整报表。',
      parameters: {
        type: 'object',
        properties: {
          dateStart: { type: 'string', description: '开始日期 YYYY-MM-DD' },
          dateEnd: { type: 'string', description: '结束日期 YYYY-MM-DD' },
          granularity: { type: 'string', enum: ['day', 'hour'], description: '粒度，默认 day' },
          hourStart: { type: 'string', description: 'granularity=hour 时的开始小时' },
          hourEnd: { type: 'string', description: 'granularity=hour 时的结束小时' },
          compareDateStart: { type: 'string', description: '环比开始日期（可选）' },
          compareDateEnd: { type: 'string', description: '环比结束日期（可选）' },
          teamIds: { type: 'string', description: '投手/团队筛选（可选）' },
          refresh: { type: 'string', enum: ['1'], description: '传 1 强制刷新' },
          detail: { type: 'string', enum: ['summary', 'full'], description: 'summary（默认）或 full' },
          limit: { type: 'integer', description: '摘要中店铺条数上限，默认 40，最大 200。' },
        },
        required: ['dateStart', 'dateEnd'],
        additionalProperties: false,
      },
      output: sharedOutput('fb_roi_report'),
      async execute(args, exec) {
        const params = new URLSearchParams()
        for (const key of ['dateStart', 'dateEnd', 'granularity', 'hourStart', 'hourEnd', 'compareDateStart', 'compareDateEnd', 'teamIds', 'refresh']) {
          const value = args[key]
          if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
        }
        const response = await authenticatedGet(`/api/analytics/roi-report?${params.toString()}`, exec)
        const data = parseJsonBody(response.body)
        if (data === null) return { status: response.status, body: truncate(response.body, 8000) }
        if (args.detail === 'full') return { status: response.status, body: truncate(response.body, API_BODY_LIMIT) }
        const limit = Number.isInteger(args.limit) ? Math.max(1, Math.min(200, args.limit)) : 40
        const markets = data.platformBreakdown || {}
        const platformSummary = {}
        for (const platform of ['combined', 'facebook', 'tiktok', 'google']) {
          if (markets[platform] && markets[platform].current) platformSummary[platform] = markets[platform].current
        }
        const shops = Array.isArray(data.shops) ? data.shops : []
        return {
          status: response.status,
          body: truncate(JSON.stringify({
            range: {
              dateStart: data.dateStart ?? args.dateStart,
              dateEnd: data.dateEnd ?? args.dateEnd,
              granularity: data.granularity ?? args.granularity ?? 'day',
            },
            platformSummary,
            performance: data.combinedPerformance && data.combinedPerformance.current ? data.combinedPerformance.current : null,
            shopCount: shops.length,
            returned: Math.min(limit, shops.length),
            shops: shops.slice(0, limit).map((shop) => ({
              shopId: shop.shopId,
              shopName: shop.shopName,
              current: shop.metrics && shop.metrics.current ? shop.metrics.current : null,
              operatorCount: Array.isArray(shop.operators) ? shop.operators.length : 0,
            })),
            dataFreshness: data.dataFreshness || (shops[0] && shops[0].dataFreshness) || data.reportSnapshot || null,
            platformContext: data.platformContext || null,
          }), API_BODY_LIMIT),
        }
      },
    },
    {
      name: 'fb_orders',
      description:
        '订单归因明细分页查询（弹窗表格数据）。字段含 orderNumber、shopName、paidAt、sales、campaignName、adId 等；默认最多返回 50 条。',
      parameters: {
        type: 'object',
        properties: {
          dateStart: { type: 'string', description: '开始日期 YYYY-MM-DD' },
          dateEnd: { type: 'string', description: '结束日期 YYYY-MM-DD' },
          page: { type: 'integer', description: '页码，从 1 开始' },
          granularity: { type: 'string', enum: ['hour'], description: '可选粒度' },
          hourStart: { type: 'string', description: 'granularity=hour 时的开始小时' },
          hourEnd: { type: 'string', description: 'granularity=hour 时的结束小时' },
          teamIds: { type: 'string', description: '投手/团队筛选（可选）' },
        },
        required: ['dateStart', 'dateEnd'],
        additionalProperties: false,
      },
      output: sharedOutput('fb_orders'),
      async execute(args, exec) {
        const params = new URLSearchParams()
        for (const key of ['dateStart', 'dateEnd', 'page', 'granularity', 'hourStart', 'hourEnd', 'teamIds']) {
          const value = args[key]
          if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
        }
        const response = await authenticatedGet(`/api/analytics/roi-orders?${params.toString()}`, exec)
        const data = parseJsonBody(response.body)
        if (data === null) return { status: response.status, body: truncate(response.body, 8000) }
        const rows = Array.isArray(data.data) ? data.data : Array.isArray(data) ? data : []
        return {
          status: response.status,
          body: truncate(JSON.stringify({
            total: typeof data.total === 'number' ? data.total : rows.length,
            returned: Math.min(rows.length, 50),
            orders: rows.slice(0, 50),
          }), API_BODY_LIMIT),
        }
      },
    },
    {
      name: 'fb_task_groups',
      description:
        '素材任务组列表（融合体系，走 /_workbench/api）。默认 summary=1 精简列表；deleted=1 查看回收站。默认最多返回 40 个任务组。',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', enum: ['1'], description: '传 1 返回精简列表' },
          deleted: { type: 'string', enum: ['1'], description: '传 1 查看回收站' },
          limit: { type: 'integer', description: '返回条数上限，默认 40，最大 200。' },
        },
        additionalProperties: false,
      },
      output: sharedOutput('fb_task_groups'),
      async execute(args, exec) {
        const params = new URLSearchParams({ summary: '1' })
        if (args.deleted === '1') params.set('deleted', '1')
        const response = await authenticatedGet(`/_workbench/api/ronghe/task-groups?${params.toString()}`, exec)
        const data = parseJsonBody(response.body)
        if (data === null) return { status: response.status, body: truncate(response.body, 8000) }
        const items = Array.isArray(data.items) ? data.items : Array.isArray(data) ? data : []
        const limit = Number.isInteger(args.limit) ? Math.max(1, Math.min(200, args.limit)) : 40
        return {
          status: response.status,
          body: truncate(JSON.stringify({
            total: items.length,
            returned: Math.min(limit, items.length),
            taskGroups: items.slice(0, limit),
          }), API_BODY_LIMIT),
        }
      },
    },
  ]
}


/** 每日投放日报 v2（只读）：结论先行 + 全站/平台/投手/店铺 + 异常预警 + 建议，纯文本便于阅读。 */
const dailyReportTool = (store) => ({
  name: 'fb_daily_report',
  description:
    '生成 FB 投放日报（默认昨天，北京时间）：结论先行，包含核心指标、平台拆分、投手排行、店铺排行、异常预警（ROAS 低/下滑、CPC 高、花费骤降、0 单高花费、余额不足）与建议。只读。',
  parameters: {
    type: 'object',
    properties: {
      date: { type: 'string', description: '统计日期 YYYY-MM-DD，默认昨天（北京时间）。' },
      compare: { type: 'boolean', description: '是否对比前一天，默认 true。' },
      minSpend: { type: 'number', description: '店铺/投手排行最小花费（USD），默认 100。' },
      topN: { type: 'integer', description: '每个维度最多显示条数，默认 5。' },
    },
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: { status: { type: 'integer' }, report: { type: 'string' }, file: { type: 'string' } },
      required: ['status', 'report'],
      additionalProperties: true,
    },
    render: (_args, value) => contentBlock(value.report),
  },
  async execute(args, exec) {
    const token = store.token()
    if (!token) throw new Error('尚未配置登录令牌：请在工作台面板点击「登录」或「同步 Chrome 令牌」。')
    const tz = 'Asia/Shanghai'
    const fmtDate = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
    const shift = (dateStr, days) => fmtDate(new Date(new Date(`${dateStr}T12:00:00+08:00`).getTime() + days * 86400000))
    const today = fmtDate(new Date())
    const date = args.date && /^\d{4}-\d{2}-\d{2}$/.test(args.date) ? args.date : shift(today, -1)
    const compare = args.compare !== false
    const prev = shift(date, -1)
    const minSpend = Number.isFinite(Number(args.minSpend)) ? Number(args.minSpend) : 100
    const topN = Number.isInteger(args.topN) ? Math.max(1, Math.min(20, args.topN)) : 5

    const num = (value) => { const n = Number(value); return Number.isFinite(n) ? n : 0 }
    const usd = (value) => `$${num(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    const pct = (value) => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)}%`
    const delta = (current, before) => (num(before) > 0 ? num(current) / num(before) - 1 : null)
    const deltaText = (value) => (value === null || value === undefined ? '—' : pct(value))
    const bjTime = (iso) => {
      if (!iso) return '未知'
      const d = new Date(iso)
      return Number.isNaN(d.getTime()) ? String(iso) : new Intl.DateTimeFormat('zh-CN', { timeZone: tz, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(d)
    }

    const params = new URLSearchParams({ dateStart: date, dateEnd: date })
    if (compare) { params.set('compareDateStart', prev); params.set('compareDateEnd', prev) }
    const [reportRes, accountsRes] = await Promise.all([
      fbFetch(`/api/analytics/roi-report?${params.toString()}`, { token, signal: exec && exec.signal, timeoutMs: 120000 }),
      fbFetch('/api/accounts', { token, signal: exec && exec.signal }),
    ])
    let roi = null
    try { roi = JSON.parse(reportRes.body) } catch { /* null */ }
    if (!roi) return { status: reportRes.status, report: `日报生成失败：报表接口返回非 JSON（HTTP ${reportRes.status}）。` }
    let accounts = []
    try { const parsed = JSON.parse(accountsRes.body); accounts = Array.isArray(parsed.data) ? parsed.data : Array.isArray(parsed) ? parsed : [] } catch { /* ignore */ }

    const markets = roi.platformBreakdown || {}
    const combined = (markets.combined && markets.combined.current) || roi.totals || {}
    const combinedBefore = (markets.combined && markets.combined.compare) || {}
    const platformRows = ['facebook', 'tiktok', 'google'].map((name) => {
      const current = markets[name] && markets[name].current
      if (!current || num(current.spend) <= 0) return null
      return {
        name: name === 'tiktok' ? 'TikTok' : name === 'google' ? 'Google' : 'Facebook',
        spend: num(current.spend), roas: num(current.roas), orders: num(current.utmOrders),
        spendDelta: delta(current.spend, markets[name].compare && markets[name].compare.spend),
      }
    }).filter(Boolean)

    const shops = (Array.isArray(roi.shops) ? roi.shops : []).map((shop) => {
      const metrics = (shop.metrics && shop.metrics.current) || {}
      const beforeMetrics = (shop.metrics && shop.metrics.compare) || {}
      return {
        name: shop.shopName || shop.shopId,
        spend: num(metrics.spend), roas: num(metrics.roas), orders: num(metrics.utmOrders), sales: num(metrics.utmSales),
        spendBefore: num(beforeMetrics.spend), roasBefore: num(beforeMetrics.roas),
        accounts: [...new Set([
          ...(Array.isArray(shop.accountIds) ? shop.accountIds : []),
          ...Object.values(shop.platformAccountIds || {}).flat(),
        ].map(String))],
      }
    }).filter((shop) => shop.spend > 0)

    // 投手维度：operatorSummary 按平台分组
    const operatorMap = new Map()
    for (const [platform, list] of Object.entries(roi.operatorSummary || {})) {
      for (const operator of Array.isArray(list) ? list : []) {
        const current = operator.current || {}
        const entry = operatorMap.get(operator.username) || { username: operator.username, spend: 0, sales: 0, orders: 0, platforms: new Set() }
        entry.spend += num(current.spend)
        entry.sales += num(current.sales)
        entry.orders += num(current.orders)
        if (num(current.spend) > 0) entry.platforms.add(platform)
        operatorMap.set(operator.username, entry)
      }
    }
    const operators = [...operatorMap.values()]
      .map((entry) => ({ ...entry, roas: entry.spend > 0 ? entry.sales / entry.spend : 0 }))
      .filter((entry) => entry.spend >= Math.min(minSpend, 50))
      .sort((left, right) => right.spend - left.spend)

    // 对账检查
    const platformSpendSum = platformRows.reduce((sum, row) => sum + row.spend, 0)
    const shopSpendSum = shops.reduce((sum, shop) => sum + shop.spend, 0)
    const combinedSpend = num(combined.spend)
    const checks = []
    if (combinedSpend > 0 && platformSpendSum > 0) {
      const gap = platformSpendSum / combinedSpend - 1
      if (Math.abs(gap) > 0.01) checks.push(`平台花费合计 ${usd(platformSpendSum)} 与全站 ${usd(combinedSpend)} 相差 ${pct(gap)}，可能有多币种或未归因花费`)
    }
    if (combinedSpend > 0 && shopSpendSum > 0) {
      const gap = shopSpendSum / combinedSpend - 1
      const fbSpend = platformRows.filter((row) => row.name === 'Facebook').reduce((sum, row) => sum + row.spend, 0)
      const fbAligned = fbSpend > 0 && Math.abs(shopSpendSum / fbSpend - 1) < 0.05
      if (Math.abs(gap) > 0.01) checks.push(`店铺花费合计 ${usd(shopSpendSum)} 与全站 ${usd(combinedSpend)} 相差 ${pct(gap)}${fbAligned ? '：店铺口径只覆盖 Facebook，TikTok/Google 花费在公共池' : '，可能有公共池/未映射花费'}`)
    }

    const spendDelta = delta(combined.spend, combinedBefore.spend)
    const gmvDelta = delta(combined.utmSales, combinedBefore.utmSales)
    const roasNow = num(combined.roas)
    const roasDelta = delta(roasNow, combinedBefore.roas)
    const anomalies = []
    for (const shop of shops) {
      if (shop.roas < 0.8 && shop.spend >= minSpend) anomalies.push({ level: '🔴', text: `${shop.name}：ROAS ${shop.roas.toFixed(2)}（花费 ${usd(shop.spend)}，${Math.round(shop.orders)} 单）→ 建议降预算/暂停低效系列，复盘素材与落地页` })
      else if (shop.roasBefore > 0 && shop.roas / shop.roasBefore - 1 < -0.3 && shop.spend >= minSpend) anomalies.push({ level: '🟠', text: `${shop.name}：ROAS 环比 ${pct(shop.roas / shop.roasBefore - 1)}（${shop.roasBefore.toFixed(2)} → ${shop.roas.toFixed(2)}）` })
      if (shop.spendBefore > 0 && shop.spend / shop.spendBefore - 1 < -0.4 && shop.spend >= minSpend) anomalies.push({ level: '🟠', text: `${shop.name}：花费环比 ${pct(shop.spend / shop.spendBefore - 1)}（${usd(shop.spendBefore)} → ${usd(shop.spend)}）` })
      if (shop.orders === 0 && shop.spend >= Math.max(100, minSpend)) anomalies.push({ level: '🟠', text: `${shop.name}：花费 ${usd(shop.spend)} 但 0 订单，检查落地页/素材/归因` })
    }
    for (const operator of operators) {
      if (operator.spend >= 300 && operator.roas < 0.7) anomalies.push({ level: '🟠', text: `投手 ${operator.username}：花费 ${usd(operator.spend)}，ROAS ${operator.roas.toFixed(2)}，需检查投放结构` })
    }
    const lowBalance = accounts
      .filter((account) => num(account.balance) > 0 && num(account.balance) < 500 && num(account.today_spend) > 0)
      .sort((left, right) => num(left.balance) - num(right.balance))
      .slice(0, 5)
    for (const account of lowBalance) anomalies.push({ level: '🟡', text: `${account.name || account.id}：余额 ${usd(account.balance)}（今日花费 ${usd(account.today_spend)}，注意这是今天的快照）` })

    const rankShops = shops.filter((shop) => shop.spend >= minSpend).sort((left, right) => right.roas - left.roas)
    const topShops = rankShops.slice(0, topN)
    const bottomShops = [...rankShops].reverse().slice(0, topN)
    const topOperators = operators.slice(0, topN)

    const lines = []
    lines.push(`# FB 投放日报 · ${date}（北京时间）`)
    lines.push('')
    lines.push(`**一句话结论**：花费 ${usd(combinedSpend)}（${deltaText(spendDelta)}），销售额 ${usd(combined.utmSales)}（${deltaText(gmvDelta)}），ROAS ${roasNow.toFixed(2)}（${deltaText(roasDelta)}）；${anomalies.length ? `有 ${anomalies.length} 条异常需要处理` : '未发现异常'}。`)
    lines.push('')
    lines.push('## 一、核心指标')
    lines.push(`• 花费：${usd(combined.spend)}（${deltaText(spendDelta)}）`)
    lines.push(`• 销售额(UTM)：${usd(combined.utmSales)}（${deltaText(gmvDelta)}）`)
    lines.push(`• ROAS：${roasNow.toFixed(2)}（${deltaText(roasDelta)}）`)
    lines.push(`• 订单：${Math.round(num(combined.utmOrders))}（${deltaText(delta(combined.utmOrders, combinedBefore.utmOrders))}）`)
    lines.push(`• CPC：$${num(combined.cpc).toFixed(2)}（${deltaText(delta(combined.cpc, combinedBefore.cpc))}）`)
    lines.push(`• 客单价：${usd(combined.aov)}（${deltaText(delta(combined.aov, combinedBefore.aov))}）`)
    lines.push('')
    lines.push('## 二、平台拆分')
    for (const row of platformRows) lines.push(`• ${row.name}：花费 ${usd(row.spend)}（${deltaText(row.spendDelta)}），ROAS ${row.roas.toFixed(2)}，${Math.round(row.orders)} 单`)
    lines.push('')
    lines.push('## 三、投手排行（按花费）')
    if (topOperators.length === 0) lines.push('• 无符合条件的投手数据')
    for (const operator of topOperators) {
      const flag = operator.roas < 0.7 ? ' ⚠️' : operator.roas >= 1.2 ? ' ✅' : ''
      lines.push(`• ${operator.username}：花费 ${usd(operator.spend)}，ROAS ${operator.roas.toFixed(2)}，${Math.round(operator.orders)} 单${flag}`)
    }
    lines.push('')
    lines.push('## 四、店铺排行')
    lines.push(`### ROAS Top ${topShops.length}`)
    for (const shop of topShops) lines.push(`• ${shop.name}：花费 ${usd(shop.spend)}，ROAS ${shop.roas.toFixed(2)}，${Math.round(shop.orders)} 单，销售额 ${usd(shop.sales)}`)
    if (bottomShops.length > 1) {
      lines.push(`### ROAS Bottom ${bottomShops.length}`)
      for (const shop of bottomShops) lines.push(`• ${shop.name}：花费 ${usd(shop.spend)}，ROAS ${shop.roas.toFixed(2)}，${Math.round(shop.orders)} 单`)
    }
    lines.push('')
    lines.push('## 五、异常预警（按严重度）')
    if (anomalies.length === 0) lines.push('• 未触发阈值')
    for (const anomaly of anomalies) lines.push(`• ${anomaly.level} ${anomaly.text}`)
    lines.push('')
    lines.push('## 六、数据完整性')
    lines.push(`• 数据截止：指标 ${bjTime(roi.metricsSyncedAt)}｜订单 ${bjTime(roi.ordersSyncedAt)}｜UTM ${bjTime(roi.utmSyncedAt)}（北京时间）`)
    if (checks.length === 0) lines.push('• 平台/店铺花费与全站合计一致（差异 ≤1%）')
    for (const check of checks) lines.push(`• ⚠️ ${check}`)
    lines.push('')
    lines.push('## 七、建议（规则生成，需人工判断）')
    if (roasNow < 0.9) lines.push('• 全站 ROAS 低于 0.9：优先收紧 Bottom 店铺预算，核对归因与数据完整性。')
    if (gmvDelta !== null && gmvDelta < -0.2) lines.push('• 销售额环比下滑超过 20%：排查流量、库存、落地页与 UTM 归因。')
    if (lowBalance.length) lines.push(`• ${lowBalance.length} 个账户余额低于 $500：及时充值避免断投。`)
    if (roasNow >= 0.9) lines.push('• 全站 ROAS 正常：可对 ROAS ≥1.5 的店铺小幅放量，观察 2–3 天再调整。')
    lines.push('• 本报告只读；任何预算/暂停/启用操作都需审批后执行。')
    lines.push('')
    lines.push('> 需要下钻广告系列/广告级（CPC<1、0 单高花费），可让我「拆解某个店铺」。')

    const report = lines.join('\n')

    // 同时落盘一份 markdown，便于存档/转发
    let file = ''
    try {
      const dir = path.join(STATE_DIR, 'reports')
      fs.mkdirSync(dir, { recursive: true })
      file = path.join(dir, `daily-${date}.md`)
      fs.writeFileSync(file, `${report}\n`)
    } catch { /* 落盘失败不影响输出 */ }

    return { status: 200, report, ...(file ? { file } : {}) }
  },
})

/** 店铺拆解（只读）：对指定店铺拉广告系列/广告级数据，给出 Top/Bottom、CPC<1、0 单高花费。 */
const shopBreakdownTool = (store) => ({
  name: 'fb_shop_breakdown',
  description:
    '拆解指定店铺某天的广告系列/广告级表现：系列花费与 ROAS、CPC<1 的广告、0 单高花费广告。只读；需要逐账户拉广告级数据，约 30–120 秒。',
  parameters: {
    type: 'object',
    properties: {
      shop: { type: 'string', description: '店铺名或店铺 ID（支持包含匹配）。' },
      date: { type: 'string', description: '日期 YYYY-MM-DD，默认昨天（北京时间）。' },
      topN: { type: 'integer', description: '每个榜单条数，默认 10。' },
    },
    required: ['shop'],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: { status: { type: 'integer' }, report: { type: 'string' } },
      required: ['status', 'report'],
      additionalProperties: true,
    },
    render: (_args, value) => contentBlock(value.report),
  },
  async execute(args, exec) {
    const token = store.token()
    if (!token) throw new Error('尚未配置登录令牌。')
    const tz = 'Asia/Shanghai'
    const fmtDate = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
    const shift = (dateStr, days) => fmtDate(new Date(new Date(`${dateStr}T12:00:00+08:00`).getTime() + days * 86400000))
    const date = args.date && /^\d{4}-\d{2}-\d{2}$/.test(args.date) ? args.date : shift(fmtDate(new Date()), -1)
    const topN = Number.isInteger(args.topN) ? Math.max(1, Math.min(30, args.topN)) : 10
    const num = (value) => { const n = Number(value); return Number.isFinite(n) ? n : 0 }
    const usd = (value) => `$${num(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

    const reportRes = await fbFetch(`/api/analytics/roi-report?dateStart=${date}&dateEnd=${date}`, { token, signal: exec && exec.signal, timeoutMs: 120000 })
    let roi = null
    try { roi = JSON.parse(reportRes.body) } catch { /* ignore */ }
    if (!roi) return { status: reportRes.status, report: '店铺拆解失败：ROI 报表返回非 JSON。' }
    const shops = Array.isArray(roi.shops) ? roi.shops : []
    const needle = String(args.shop || '').trim().toLowerCase()
    const shop = shops.find((item) => String(item.shopName || '').toLowerCase().includes(needle) || String(item.shopId) === String(args.shop))
    if (!shop) return { status: 404, report: `未找到店铺「${args.shop}」。当日有花费的店铺：${shops.filter((item) => num((item.metrics && item.metrics.current || {}).spend) > 0).map((item) => item.shopName).join('、') || '无'}` }

    // 账户清单：按平台规范化（TikTok 需要 tiktok: 前缀；Google 广告级接口无数据，跳过）
    const accountList = []
    const seen = new Set()
    for (const [platform, ids] of Object.entries(shop.platformAccountIds || {})) {
      for (const raw of ids || []) {
        const id = String(raw)
        const normalized = platform === 'tiktok' && !id.startsWith('tiktok:') ? `tiktok:${id}` : platform === 'google' ? '' : id
        if (!normalized || seen.has(normalized)) continue
        seen.add(normalized)
        accountList.push({ id: normalized, platform })
      }
    }
    for (const raw of shop.accountIds || []) {
      const id = String(raw)
      if (seen.has(id)) continue
      seen.add(id)
      accountList.push({ id, platform: 'facebook' })
    }
    const limited = accountList.slice(0, 12)

    const campaignMap = new Map()
    const ads = []
    const accountStats = []
    const failures = []
    for (const account of limited) {
      let data = null
      for (let attempt = 0; attempt < 2 && !data; attempt += 1) {
        try {
          const response = await fbFetch(
            `/api/analytics/hierarchy?accountId=${encodeURIComponent(account.id)}&dateStart=${date}&dateEnd=${date}&view=manager`,
            { token, timeoutMs: 90000, signal: exec && exec.signal },
          )
          data = JSON.parse(response.body)
        } catch (error) {
          if (attempt === 1) failures.push(`${account.platform}:${account.id}（${error && error.message ? error.message : '失败'}）`)
        }
      }
      if (!data) continue
      try {
        const names = new Map((data.campaigns || []).map((campaign) => [campaign.id, campaign.name]))
        let accountSpend = 0
        for (const ad of data.ads || []) {
          const spend = num(ad.spend)
          if (spend <= 0) continue
          const clicks = num(ad.clicks)
          const row = {
            name: ad.name, campaignId: ad.campaignId, platform: account.platform,
            campaign: names.get(ad.campaignId) || ad.campaignId,
            spend, clicks, orders: num(ad.utmOrders), sales: num(ad.utmSales),
            cpc: clicks > 0 ? spend / clicks : null, status: ad.status,
          }
          ads.push(row)
          accountSpend += row.spend
          const entry = campaignMap.get(row.campaignId) || { name: row.campaign, spend: 0, clicks: 0, sales: 0, orders: 0 }
          entry.spend += row.spend; entry.clicks += row.clicks; entry.sales += row.sales; entry.orders += row.orders
          campaignMap.set(row.campaignId, entry)
        }
        accountStats.push({ id: account.id, platform: account.platform, spend: accountSpend, ads: (data.ads || []).length })
      } catch (error) {
        failures.push(`${account.platform}:${account.id}（解析失败：${error && error.message ? error.message : 'unknown'}）`)
      }
    }
    const fetched = accountStats.length

    const shopsSpend = num((shop.metrics && shop.metrics.current || {}).spend)
    const adsSpend = ads.reduce((sum, ad) => sum + ad.spend, 0)
    const platformSpend = {}
    for (const ad of ads) platformSpend[ad.platform] = (platformSpend[ad.platform] || 0) + ad.spend
    const campaignRows = [...campaignMap.values()].filter((row) => row.spend > 0).sort((left, right) => right.spend - left.spend)
    const lines = []
    lines.push(`# 店铺拆解 · ${shop.shopName || shop.shopId} · ${date}`)
    lines.push('')
    const fbSpend = platformSpend.facebook || 0
    const ttSpend = platformSpend.tiktok || 0
    const fbGap = shopsSpend > 0 ? fbSpend / shopsSpend - 1 : 0
    lines.push(`覆盖账户 ${fetched}/${accountList.length}（Google 广告级接口无数据，已跳过）`)
    if (failures.length) lines.push(`拉取失败：${failures.join('；')}`)
    const fbAccounts = accountStats.filter((item) => item.platform === 'facebook').sort((left, right) => right.spend - left.spend)
    if (fbAccounts.length) lines.push(`各 Facebook 账户广告级花费：${fbAccounts.map((item) => `${item.id} ${usd(item.spend)}`).join('｜')}`)
    lines.push(`广告级花费：Facebook ${usd(fbSpend)}｜TikTok ${usd(ttSpend)}`)
    lines.push(`店铺报表花费 ${usd(shopsSpend)}（FB 口径；TikTok/Google 在公共池）。广告级为 manager 视图，通常小于店铺报表（含已归档/未映射广告），系列与广告榜单以广告级口径互比${shopsSpend > 0 && Math.abs(fbGap) > 0.05 ? `（FB 差额 ${(fbGap * 100).toFixed(1)}%）` : ''}`)
    lines.push('')
    lines.push(`## 一、广告系列（按花费 Top ${Math.min(topN, campaignRows.length)}）`)
    if (campaignRows.length === 0) lines.push('• 未取到有花费的系列数据')
    for (const row of campaignRows.slice(0, topN)) {
      const roas = row.spend > 0 ? row.sales / row.spend : 0
      lines.push(`• ${row.name}：花费 ${usd(row.spend)}，ROAS ${roas.toFixed(2)}，${Math.round(row.orders)} 单`)
    }
    const worst = [...campaignRows].filter((row) => row.spend >= 100).sort((left, right) => (left.sales / left.spend) - (right.sales / right.spend)).slice(0, topN)
    lines.push('')
    lines.push('## 二、ROAS 最差系列（花费 ≥$100）')
    if (worst.length === 0) lines.push('• 无')
    for (const row of worst) {
      const roas = row.spend > 0 ? row.sales / row.spend : 0
      lines.push(`• ${row.name}：花费 ${usd(row.spend)}，ROAS ${roas.toFixed(2)}，${Math.round(row.orders)} 单`)
    }
    const cpcLow = ads.filter((ad) => ad.cpc !== null && ad.cpc < 1).sort((left, right) => right.spend - left.spend).slice(0, topN)
    lines.push('')
    lines.push(`## 三、CPC < 1 的广告（共 ${ads.filter((ad) => ad.cpc !== null && ad.cpc < 1).length} 条，按花费 Top ${cpcLow.length}）`)
    if (cpcLow.length === 0) lines.push('• 无')
    for (const ad of cpcLow) lines.push(`• CPC $${ad.cpc.toFixed(3)}｜花费 ${usd(ad.spend)}，${Math.round(ad.clicks)} 点击，${Math.round(ad.orders)} 单｜${ad.name}`)
    const zeroOrder = ads.filter((ad) => ad.orders === 0 && ad.spend >= 50).sort((left, right) => right.spend - left.spend).slice(0, topN)
    lines.push('')
    lines.push(`## 四、0 单高花费广告（共 ${ads.filter((ad) => ad.orders === 0 && ad.spend >= 50).length} 条，Top ${zeroOrder.length}）`)
    if (zeroOrder.length === 0) lines.push('• 无')
    for (const ad of zeroOrder) lines.push(`• 花费 ${usd(ad.spend)}，${Math.round(ad.clicks)} 点击，CPC ${ad.cpc === null ? '—' : `$${ad.cpc.toFixed(3)}`}｜${ad.name}`)
    return { status: 200, report: lines.join('\n') }
  },
})

const apiTool = (store) => ({
  name: 'fb_api',
  description:
    '以已保存的登录令牌调用 FB Auto Analytics 后端 API。path 是站点根路径，必须带 /api 前缀（如 /api/accounts、/api/auth/me、/api/analytics/roi-report）；融合任务组接口在 /_workbench/api/ronghe/... 。GET 用 query 传参，写操作用 body 传 JSON。写操作会在界面触发审批。',
  parameters: {
    type: 'object',
    properties: {
      method: {
        type: 'string',
        enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
        description: 'HTTP 方法，默认 GET。',
      },
      path: {
        type: 'string',
        description: '站点根路径，必须以 / 开头并带 /api 前缀，例如 /api/accounts、/api/auth/me；融合任务组用 /_workbench/api/ronghe/task-groups。',
      },
      query: {
        type: 'object',
        description: '查询参数键值对（可选）。',
      },
      body: {
        type: 'object',
        description: '请求体 JSON（POST/PUT/PATCH 时使用，可选）。',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        status: { type: 'integer' },
        body: { type: 'string' },
      },
      required: ['status', 'body'],
      additionalProperties: true,
    },
    render: (args, value) => {
      const method = args && args.method ? String(args.method).toUpperCase() : 'GET'
      const target = args && args.path ? String(args.path) : '?'
      return contentBlock(`FB ${method} ${target} → HTTP ${value.status}\n${value.body}`)
    },
  },
  async execute(args, exec) {
    const token = store.token()
    if (!token) throw new Error('尚未配置登录令牌：请在工作台面板点击「登录」或粘贴 token，或调用 fb_login。')
    const method = String(args.method || 'GET').toUpperCase()
    let pathname = String(args.path || '')
    if (!pathname.startsWith('/') || pathname.startsWith('//')) throw new Error('path 必须以单个 / 开头')
    const query = args.query && typeof args.query === 'object' ? args.query : null
    if (query) {
      const params = new URLSearchParams()
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue
        params.set(key, String(value))
      }
      const text = params.toString()
      if (text) pathname += `${pathname.includes('?') ? '&' : '?'}${text}`
    }
    const response = await fbFetch(pathname, {
      method,
      token,
      body: method === 'GET' || method === 'HEAD' ? undefined : args.body,
      signal: exec && exec.signal,
    })
    const body = truncate(response.body, API_BODY_LIMIT)
    return { status: response.status, body }
  },
})

export function apply(ctx) {
  const store = createTokenStore()
  const login = createLoginHelper(store)
  const proxyState = { port: 0, error: '', startedAt: 0 }

  ctx.effect(() => {
    const proxy = createProxy({
      getToken: () => store.validToken(),
      getUser: () => store.record()?.user || null,
      onUnauthorized: () => store.markInvalid(),
      onListen: (port) => {
        proxyState.port = port
        proxyState.startedAt = Date.now()
      },
    })
    proxyState.error = ''
    return () => {
      login.dispose()
      proxy.close()
    }
  }, 'fb-workbench: local proxy')

  // 控制接口：工作台面板使用（同源，无需 CORS）
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: CTL_PREFIX,
    handler: async (req, res) => {
      const send = (code, value) => {
        if (res.headersSent) return
        res.writeHead(code, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(value))
      }
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const route = url.pathname.slice(CTL_PREFIX.length) || '/'
        const method = (req.method || 'GET').toUpperCase()
        if (method === 'OPTIONS') return send(204, {})
        if (route === '/status' && method === 'GET') {
          const status = store.status()
          const tokenValid = status.hasToken ? await store.checkValidity() : false
          return send(200, {
            ok: true,
            ...status,
            tokenValid,
            port: proxyState.port || null,
            appUrl: proxyState.port ? `http://127.0.0.1:${proxyState.port}/` : null,
            proxyStartedAt: proxyState.startedAt || 0,
            proxyError: proxyState.error || null,
            siteUrl: SITE_ORIGIN,
            login: {
              active: login.state.active,
              error: login.state.error || null,
              startedAt: login.state.startedAt || null,
              doneAt: login.state.doneAt || null,
            },
          })
        }
        if (route === '/token' && method === 'POST') {
          const body = await readJsonBody(req)
          const token = typeof body.token === 'string' ? body.token.trim() : ''
          if (!token) return send(400, { ok: false, error: '缺少 token' })
          const verified = await store.verify(token)
          if (!verified.ok) return send(400, { ok: false, error: verified.error })
          store.save(token, verified.user)
          return send(200, { ok: true, user: verified.user })
        }
        if (route === '/sync-chrome' && method === 'POST') {
          const found = await readTokenFromChromeProfiles((token) => store.verify(token))
          if (!found) return send(404, { ok: false, error: '未在 Chrome 中找到有效令牌，请先在 Chrome 里完成登录' })
          store.save(found.token, found.user)
          return send(200, { ok: true, user: found.user })
        }
        if (route === '/clear' && method === 'POST') {
          store.clear()
          return send(200, { ok: true })
        }
        if (route === '/login' && method === 'POST') {
          const result = login.start()
          if (!result.started && result.error) return send(500, { ok: false, error: result.error })
          return send(202, { ok: true, active: result.active })
        }
        if (route === '/login' && method === 'DELETE') {
          login.cancel()
          return send(200, { ok: true, active: false })
        }
        return send(404, { ok: false, error: `unknown control route ${route}` })
      } catch (error) {
        return send(500, { ok: false, error: error && error.message ? error.message : String(error) })
      }
    },
  }), 'fb-workbench: control api')

  ctx.effect(() => ctx.tools.register(statusTool(store, proxyState, login)), 'fb-workbench: status tool')
  ctx.effect(() => ctx.tools.register(loginTool(login)), 'fb-workbench: login tool')
  ctx.effect(() => ctx.tools.register(apiTool(store)), 'fb-workbench: api tool')
  ctx.effect(() => ctx.tools.register(dailyReportTool(store)), 'fb-workbench: daily report tool')
  ctx.effect(() => ctx.tools.register(shopBreakdownTool(store)), 'fb-workbench: shop breakdown tool')
  for (const tool of curatedTools(store)) {
    ctx.effect(() => ctx.tools.register(tool), `fb-workbench: ${tool.name}`)
  }
}
