/**
 * 广告智投工作台 —— Host 端。
 *
 * 1. 在本机起一个反向代理（默认 127.0.0.1:3098），把 https://ad-tools.thinkpro.top
 *    整站透传到本地同一 origin；返回 HTML 时注入已保存的登录令牌 / 转发登录 Cookie，
 *    这样 DSH 面板里的 iframe 打开就是已登录的完整系统。
 * 2. 提供 /ad-tools-workbench/api/* 控制接口（状态 / 保存令牌 / 清除 / 打开登录窗口）。
 *    登录窗口用受控 Chrome + CDP 自动抓取登录后的 sessionStorage token 或 Cookie。
 * 3. 注册 agent 工具：ad_workbench_status / ad_login / ad_api / ad_me / ad_accounts /
 *    ad_insights / ad_ads / ad_rules / ad_rule_groups / ad_automation_logs /
 *    ad_scheduled_tasks / ad_system_status / ad_overview。
 */
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import dns from 'node:dns/promises'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'

export const name = 'ad-tools-workbench'
export const inject = ['tools', 'webServer']

const SITE_ORIGIN = 'https://ad-tools.thinkpro.top'
const SITE_HOST = new URL(SITE_ORIGIN).host
const CTL_PREFIX = '/ad-tools-workbench/api'
const DEFAULT_PORT = 3098
const PORT_ATTEMPTS = 6
const STATE_DIR = path.join(os.homedir(), '.dsh', 'state', 'ad-tools-workbench')
const AUTH_FILE = path.join(STATE_DIR, 'auth.json')
const SITE_CONFIG_FILE = path.join(STATE_DIR, 'site.json')
const CHROME_PROFILE = path.join(STATE_DIR, 'chrome-profile')
const ASSET_CACHE_DIR = path.join(STATE_DIR, 'proxy-cache')
const FETCH_TIMEOUT_MS = 30_000
const LOGIN_TIMEOUT_MS = 8 * 60_000
const API_BODY_LIMIT = 120_000
const HOST_CACHE_MS = 5 * 60_000

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length',
  'accept-encoding',
])

const ASSET_EXT = /\.(?:js|mjs|css|woff2?|ttf|otf|png|jpe?g|gif|svg|webp|ico|map)$/i
const ASSET_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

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

/* ------------------------------------------------------------------ */
/* 站点寻址：系统 DNS 解析失败时回退到已知 IP（该域名当前在部分网络下 NXDOMAIN） */
/* ------------------------------------------------------------------ */

const hostCache = new Map()

/** 站点 IP 兜底只从环境变量或本机状态文件读取，仓库内不写死任何地址。 */
function readLocalSiteIp() {
  try {
    const data = JSON.parse(fs.readFileSync(SITE_CONFIG_FILE, 'utf8'))
    return typeof data.ip === 'string' ? data.ip.trim() : ''
  } catch {
    return ''
  }
}

/** 读取本机系统代理（GNOME manual 代理），供同事在必须走公司代理时直接使用。 */
let proxyCache = { at: 0, value: '' }

function readWindowsProxy() {
  try {
    const reg = (key) => execFileSync('reg', [
      'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '/v', key,
    ], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (!/ProxyEnable\s+REG_DWORD\s+0x1/i.test(reg('ProxyEnable'))) return ''
    const raw = reg('ProxyServer')
    const matched = raw.match(/REG_SZ\s+(.+)/)
    if (!matched) return ''
    let value = matched[1].trim()
    if (value.includes('=')) {
      const map = {}
      for (const part of value.split(';')) {
        const [key, target] = part.split('=')
        if (key && target) map[key.trim()] = target.trim()
      }
      value = map.https || map.http || ''
    }
    if (!value) return ''
    return /^https?:\/\//i.test(value) ? value : `http://${value}`
  } catch {
    return ''
  }
}

function readMacProxy() {
  try {
    const output = execFileSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] })
    const enabled = /(HTTPSEnable|HTTPEnable)\s*:\s*1/.test(output)
    if (!enabled) return ''
    const host = (output.match(/HTTPSProxy\s*:\s*(\S+)/) || output.match(/HTTPProxy\s*:\s*(\S+)/) || [])[1]
    const port = (output.match(/HTTPSPort\s*:\s*(\d+)/) || output.match(/HTTPPort\s*:\s*(\d+)/) || [])[1]
    return host && port ? `http://${host}:${port}` : ''
  } catch {
    return ''
  }
}

function detectUpstreamProxy() {
  const envProxy = process.env.AD_TOOLS_UPSTREAM_PROXY ||
    process.env.HTTPS_PROXY || process.env.https_proxy ||
    process.env.HTTP_PROXY || process.env.http_proxy ||
    process.env.ALL_PROXY || process.env.all_proxy || ''
  if (envProxy && /^https?:\/\//i.test(envProxy)) return envProxy
  const now = Date.now()
  if (now - proxyCache.at < 60_000) return proxyCache.value
  let value = ''
  try {
    if (process.platform === 'win32') {
      value = readWindowsProxy()
    } else if (process.platform === 'darwin') {
      value = readMacProxy()
    } else {
      const read = (schema, key) => execFileSync('gsettings', ['get', schema, key], {
        encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
      }).trim().replace(/^'|'$/g, '')
      if (read('org.gnome.system.proxy', 'mode') === 'manual') {
        for (const schema of ['org.gnome.system.proxy.https', 'org.gnome.system.proxy.http']) {
          const host = read(schema, 'host')
          const port = read(schema, 'port')
          if (host && port) { value = `http://${host}:${port}`; break }
        }
      }
    }
  } catch {
    value = ''
  }
  proxyCache = { at: now, value }
  return value
}

/** 通过 HTTP CONNECT 代理建立 TLS 连接的 agent（不依赖本地 DNS）。 */
let tunnelAgentCache = { proxy: '', agent: null }

class TunnelHttpsAgent extends https.Agent {
  constructor(proxyUrl) {
    super({ keepAlive: true, maxSockets: 12 })
    this.proxy = new URL(proxyUrl)
  }

  createConnection(options, callback) {
    const targetHost = options.host
    const targetPort = options.port || 443
    const proxy = this.proxy
    const socket = net.connect(Number(proxy.port) || 80, proxy.hostname, () => {
      socket.write(`CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n\r\n`)
    })
    let buffer = ''
    const onData = (chunk) => {
      buffer += chunk.toString('latin1')
      const end = buffer.indexOf('\r\n\r\n')
      if (end < 0) return
      socket.removeListener('data', onData)
      const statusLine = buffer.slice(0, buffer.indexOf('\r\n'))
      if (!/ 200 /.test(statusLine)) {
        socket.destroy()
        callback(new Error(`代理 CONNECT 失败：${statusLine}`))
        return
      }
      const secure = tls.connect({ socket, servername: options.servername || targetHost }, () => callback(null, secure))
      secure.on('error', (error) => callback(error))
    }
    socket.on('data', onData)
    socket.on('error', (error) => callback(error))
  }
}

function tunnelAgent(proxyUrl) {
  if (tunnelAgentCache.proxy === proxyUrl && tunnelAgentCache.agent) return tunnelAgentCache.agent
  const agent = new TunnelHttpsAgent(proxyUrl)
  tunnelAgentCache = { proxy: proxyUrl, agent }
  return agent
}

async function resolveSiteIp() {
  const cached = hostCache.get(SITE_HOST)
  if (cached && Date.now() - cached.at < HOST_CACHE_MS) return cached.ip
  try {
    const result = await Promise.race([
      dns.lookup(SITE_HOST, { family: 4 }),
      sleep(2500).then(() => { throw new Error('dns timeout') }),
    ])
    if (result && result.address) {
      hostCache.set(SITE_HOST, { ip: result.address, at: Date.now() })
      return result.address
    }
  } catch {
    /* 尝试本机配置的兜底 IP */
  }
  const fallback = (process.env.AD_TOOLS_SITE_IP || readLocalSiteIp()).trim()
  if (!fallback) {
    throw new Error(
      `无法解析 ${SITE_HOST}：请设置环境变量 AD_TOOLS_SITE_IP，` +
      `或在 ${SITE_CONFIG_FILE} 写入 {"ip":"<站点 IP>"}`,
    )
  }
  hostCache.set(SITE_HOST, { ip: fallback, at: Date.now() })
  return fallback
}

function authHeaders(record) {
  const headers = {}
  if (!record) return headers
  if (typeof record.token === 'string' && record.token) {
    headers.authorization = `Bearer ${record.token}`
  }
  if (Array.isArray(record.cookies) && record.cookies.length > 0) {
    headers.cookie = record.cookies
      .filter((cookie) => cookie && typeof cookie.name === 'string' && typeof cookie.value === 'string')
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join('; ')
  }
  return headers
}

/** 直接请求站点（自动处理 DNS 回退与 SNI），返回 IncomingMessage。 */
function makeSiteRequest({ pathname, headers, method, body, isStream, payload, timeoutMs, host, agent }) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host,
      port: 443,
      servername: SITE_HOST,
      agent,
      path: pathname,
      method,
      headers,
      timeout: timeoutMs,
    }, resolve)
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('上游请求超时')))
    if (isStream) {
      body.on('error', (error) => req.destroy(error))
      body.pipe(req)
    } else {
      req.end(payload)
    }
  })
}

/** 直接请求站点：优先走系统代理（若存在），否则用 DNS / 本机配置 IP 直连。 */
async function siteRequest(pathname, options = {}) {
  const headers = {
    host: SITE_HOST,
    accept: 'application/json, text/plain, */*',
    'user-agent': 'ad-tools-workbench/1.0',
    ...(options.headers || {}),
    host: SITE_HOST,
  }
  const body = options.body
  const isStream = body && typeof body.pipe === 'function'
  const payload = isStream ? null : (body === undefined ? undefined : (typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body)))
  if (!isStream && payload !== undefined) {
    if (!headers['content-type']) headers['content-type'] = 'application/json'
    headers['content-length'] = Buffer.byteLength(payload)
  }
  const common = {
    pathname,
    headers,
    method: options.method || 'GET',
    body,
    isStream,
    payload,
    timeoutMs: options.timeoutMs ?? FETCH_TIMEOUT_MS,
  }
  const proxy = detectUpstreamProxy()
  if (proxy) {
    try {
      return await makeSiteRequest({ ...common, host: SITE_HOST, agent: tunnelAgent(proxy) })
    } catch (error) {
      // 代理失败且本机配置了兜底 IP 时，改直连重试（仅对无请求体的请求安全）
      if (!readLocalSiteIp() || isStream) throw error
      const ip = await resolveSiteIp()
      return makeSiteRequest({ ...common, host: ip, agent: undefined })
    }
  }
  const ip = await resolveSiteIp()
  return makeSiteRequest({ ...common, host: ip, agent: undefined })
}

async function readAll(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

/** 站点 JSON 请求（带认证），返回 { status, headers, body }。 */
async function siteFetch(pathname, options = {}) {
  const response = await siteRequest(pathname, {
    ...options,
    headers: { ...authHeaders(options.auth), ...(options.headers || {}) },
  })
  const buffer = await readAll(response)
  return {
    status: response.statusCode || 0,
    headers: response.headers,
    body: buffer.toString('utf8'),
  }
}

/* ------------------------------------------------------------------ */
/* 登录态持久化（token 或 Cookie）                                      */
/* ------------------------------------------------------------------ */

function createAuthStore() {
  let cache
  let validity = null
  const read = () => {
    if (cache !== undefined) return cache
    try {
      cache = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'))
    } catch {
      cache = null
    }
    return cache
  }
  const normalizeUser = (data) => {
    const user = data && (data.user || data)
    if (!user || typeof user !== 'object') return null
    return {
      id: user.id ?? '',
      name: user.name || user.nickname || user.username || '',
      username: user.username || '',
      role: user.role || '',
      status: user.status || '',
      department: user.department || user.department_name || '',
    }
  }
  return {
    record() {
      return read()
    },
    token() {
      const record = read()
      return record && typeof record.token === 'string' ? record.token : ''
    },
    cookies() {
      const record = read()
      return record && Array.isArray(record.cookies) ? record.cookies : []
    },
    hasAuth() {
      return Boolean(this.token() || this.cookies().length)
    },
    auth() {
      const record = read()
      if (!record) return null
      return { token: record.token || '', cookies: record.cookies || [] }
    },
    async verify(record) {
      if (!record || (!record.token && !(Array.isArray(record.cookies) && record.cookies.length))) {
        return { ok: false, error: '未配置登录态' }
      }
      let response
      try {
        response = await siteFetch('/api/me', { auth: record, timeoutMs: 10_000 })
      } catch (error) {
        return { ok: false, error: `网络错误：${error && error.message ? error.message : String(error)}` }
      }
      if (response.status !== 200) {
        return { ok: false, error: `登录态校验失败（HTTP ${response.status}）：${truncate(response.body, 200)}` }
      }
      let data
      try {
        data = JSON.parse(response.body)
      } catch {
        return { ok: false, error: '登录态校验返回的不是 JSON' }
      }
      const user = normalizeUser(data)
      if (!user) return { ok: false, error: '登录态校验失败：响应中没有用户信息' }
      return { ok: true, user }
    },
    save(record, user) {
      const normalized = {
        mode: record.token ? 'token' : 'cookie',
        token: record.token || '',
        cookies: Array.isArray(record.cookies) ? record.cookies : [],
        user: user || null,
        updatedAt: new Date().toISOString(),
      }
      writeJsonFile(AUTH_FILE, normalized)
      cache = normalized
      validity = null
      return normalized
    },
    clear() {
      try {
        fs.unlinkSync(AUTH_FILE)
      } catch {
        /* 文件本来就不存在 */
      }
      cache = null
      validity = null
    },
    async checkValidity(force = false) {
      const auth = this.auth()
      if (!auth) return false
      const now = Date.now()
      const fingerprint = `${auth.token}|${(auth.cookies || []).map((cookie) => `${cookie.name}=${cookie.value}`).join(';')}`
      if (!force && validity && validity.fingerprint === fingerprint && now - validity.at < 30_000) return validity.ok
      const verified = await this.verify(auth).catch(() => ({ ok: false }))
      validity = { fingerprint, ok: verified.ok, at: now }
      return verified.ok
    },
    /** 服务器可能滑动续期登录 Cookie：把 Set-Cookie 里同名 Cookie 的新值合并回本地。 */
    mergeCookies(setCookieValues) {
      const record = read()
      if (!record || !Array.isArray(record.cookies) || record.cookies.length === 0) return
      const lines = Array.isArray(setCookieValues) ? setCookieValues : [setCookieValues].filter(Boolean)
      if (lines.length === 0) return
      let changed = false
      for (const line of lines) {
        if (typeof line !== 'string' || !line) continue
        const first = line.split(';')[0]
        const eq = first.indexOf('=')
        if (eq <= 0) continue
        const name = first.slice(0, eq).trim()
        const value = first.slice(eq + 1).trim()
        const index = record.cookies.findIndex((cookie) => cookie && cookie.name === name)
        if (index < 0) continue
        if (record.cookies[index].value === value) continue
        record.cookies[index] = { ...record.cookies[index], value }
        changed = true
      }
      if (!changed) return
      record.updatedAt = new Date().toISOString()
      cache = record
      validity = null
      try { writeJsonFile(AUTH_FILE, record) } catch { /* 写失败不影响请求 */ }
    },
    markInvalid() {
      validity = { fingerprint: '', ok: false, at: Date.now() }
    },
    status() {
      const record = read()
      if (!record || (!record.token && !(Array.isArray(record.cookies) && record.cookies.length))) {
        return { hasAuth: false, mode: '', user: null, updatedAt: null }
      }
      return {
        hasAuth: true,
        mode: record.token ? 'token' : 'cookie',
        user: record.user || null,
        updatedAt: record.updatedAt || null,
        cookieCount: Array.isArray(record.cookies) ? record.cookies.length : 0,
      }
    },
  }
}

/* ------------------------------------------------------------------ */
/* 静态资源缓存                                                         */
/* ------------------------------------------------------------------ */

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

/* ------------------------------------------------------------------ */
/* 本地反向代理                                                         */
/* ------------------------------------------------------------------ */

function rewriteSelfOrigin(text, port) {
  if (!port || !text.includes(SITE_ORIGIN)) return text
  return text.split(SITE_ORIGIN).join(`http://127.0.0.1:${port}`)
}

function injectBootScript(html, auth) {
  const token = auth && typeof auth.token === 'string' ? auth.token : ''
  const script = token
    ? `<script id="ad-tools-workbench-boot">(function(){try{window.sessionStorage.setItem('token',${JSON.stringify(token)});}catch(e){}})()</script>`
    : `<script id="ad-tools-workbench-boot">(function(){try{window.sessionStorage.removeItem('token');}catch(e){}})()</script>`
  const target = /<head[^>]*>/i
  if (target.test(html)) return html.replace(target, (match) => match + script)
  return script + html
}

/** GET 失败重试（站点偶发 reset / 超时）。 */
async function fetchWithRetry(pathname, init, attempts) {
  let lastError
  for (let i = 0; i <= attempts; i += 1) {
    try {
      const response = await siteRequest(pathname, init)
      if (response.statusCode >= 500 && i < attempts) {
        try { await readAll(response) } catch { /* 丢弃 */ }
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

function createProxy({ getAuth, onUnauthorized, onListen, onSetCookie }) {
  const state = { port: 0, server: null, error: '', startedAt: 0 }

  async function handle(req, res) {
    let target
    try {
      target = new URL(req.url || '/', SITE_ORIGIN)
    } catch {
      res.writeHead(400).end('bad request')
      return
    }
    if (!target.pathname.startsWith('/')) {
      res.writeHead(400).end('bad path')
      return
    }
    const pathname = `${target.pathname}${target.search}`
    const isApi = target.pathname === '/api' || target.pathname.startsWith('/api/')
    const isGet = req.method === 'GET' || req.method === 'HEAD'
    const auth = await getAuth()

    const headers = {}
    for (const [key, value] of Object.entries(req.headers)) {
      const lower = key.toLowerCase()
      if (HOP_BY_HOP.has(lower) || value === undefined) continue
      if (lower === 'cookie' || lower === 'host') continue
      headers[lower] = Array.isArray(value) ? value.join(', ') : value
    }
    headers.host = SITE_HOST
    headers['accept-encoding'] = 'identity'
    if (req.headers.origin) headers.origin = SITE_ORIGIN
    if (req.headers.referer) headers.referer = SITE_ORIGIN
    Object.assign(headers, authHeaders(auth))

    const assetKey = pathname
    const cacheable = isGet && !isApi && ASSET_EXT.test(target.pathname) && !req.headers.range
    if (cacheable) {
      const cached = readAssetCache(assetKey)
      if (cached) {
        res.writeHead(cached.status, {
          'content-type': cached.contentType,
          'cache-control': 'public, max-age=31536000, immutable',
          'x-ad-tools-cache': 'hit',
        })
        res.end(cached.body)
        return
      }
    }

    let upstream
    try {
      const init = { method: req.method, headers }
      if (!isGet && req.method !== 'HEAD') {
        init.body = req
      }
      upstream = await fetchWithRetry(pathname, init, isGet ? 2 : 0)
    } catch (error) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(`工作台上游请求失败：${error && error.message ? error.message : String(error)}`)
      return
    }

    const responseHeaders = {}
    const setCookieValues = upstream.headers && upstream.headers['set-cookie']
    if (setCookieValues && typeof onSetCookie === 'function') {
      try { onSetCookie(setCookieValues) } catch { /* 忽略 */ }
    }
    upstream.headers && Object.entries(upstream.headers).forEach(([key, value]) => {
      const lower = key.toLowerCase()
      if (HOP_BY_HOP.has(lower)) return
      if (lower === 'content-security-policy' || lower === 'x-frame-options' || lower === 'set-cookie') return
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

    if (isApi && upstream.statusCode === 401 && typeof onUnauthorized === 'function') onUnauthorized()
    const contentType = String(upstream.headers['content-type'] || '')
    if (contentType.includes('text/html')) {
      const raw = await readAll(upstream)
      const encoding = String(upstream.headers['content-encoding'] || '')
      let html
      try {
        const zlib = await import('node:zlib')
        if (encoding.includes('gzip')) html = zlib.gunzipSync(raw).toString('utf8')
        else if (encoding.includes('br')) html = zlib.brotliDecompressSync(raw).toString('utf8')
        else if (encoding.includes('deflate')) html = zlib.inflateSync(raw).toString('utf8')
        else html = raw.toString('utf8')
      } catch {
        html = raw.toString('utf8')
      }
      delete responseHeaders['content-length']
      delete responseHeaders['content-encoding']
      responseHeaders['content-type'] = 'text/html; charset=utf-8'
      responseHeaders['cache-control'] = 'no-store'
      res.writeHead(upstream.statusCode || 200, responseHeaders)
      res.end(injectBootScript(rewriteSelfOrigin(html, state.port), auth))
      return
    }
    if (cacheable && upstream.statusCode === 200 && upstream.headers) {
      const buffer = await readAll(upstream)
      const type = String(upstream.headers['content-type'] || 'application/octet-stream')
      writeAssetCache(assetKey, buffer, type, upstream.statusCode)
      delete responseHeaders['content-length']
      responseHeaders['cache-control'] = 'public, max-age=31536000, immutable'
      res.writeHead(upstream.statusCode, responseHeaders)
      res.end(buffer)
      return
    }
    delete responseHeaders['content-length']
    res.writeHead(upstream.statusCode || 200, responseHeaders)
    if (upstream.statusCode === 204 || upstream.statusCode === 304) {
      res.end()
      return
    }
    upstream.pipe(res)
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

/* ------------------------------------------------------------------ */
/* 受控 Chrome 登录                                                     */
/* ------------------------------------------------------------------ */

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

function pickChrome() {
  return chromeCandidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile()
    } catch {
      return false
    }
  })
}

function cdpCall(wsUrl, method, params = {}, timeoutMs = 8000) {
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
      reject(new Error('CDP 超时'))
    }, timeoutMs)
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }))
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
      resolve(message.result)
    }
    socket.onerror = () => {
      clearTimeout(timer)
      reject(new Error('CDP 连接失败'))
    }
  })
}

async function chromePageAuth(wsUrl) {
  const tokenResult = await cdpCall(wsUrl, 'Runtime.evaluate', {
    expression: 'window.sessionStorage.getItem("token") || ""',
    returnByValue: true,
  }).catch(() => null)
  const token = tokenResult && tokenResult.result ? String(tokenResult.result.value || '') : ''
  const cookiesResult = await cdpCall(wsUrl, 'Network.getCookies', { urls: [SITE_ORIGIN, `${SITE_ORIGIN}/`] }).catch(() => null)
  const cookies = cookiesResult && Array.isArray(cookiesResult.cookies)
    ? cookiesResult.cookies
      .filter((cookie) => cookie && cookie.domain && String(cookie.domain).includes('thinkpro.top'))
      .map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path || '/',
        expires: cookie.expires ?? null,
        httpOnly: cookie.httpOnly === true,
        secure: cookie.secure === true,
      }))
    : []
  return { token, cookies }
}

/** 扫描本机 Chrome/Chromium 的 LevelDB，找该系统 token（日常浏览器里已登录时可直接同步）。 */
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
      for (const kind of [['Session Storage', 'leveldb'], ['Local Storage', 'leveldb']]) {
        const local = path.join(root, profile, kind[0], kind[1])
        try {
          if (fs.statSync(local).isDirectory()) dirs.push(local)
        } catch { /* 跳过 */ }
      }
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
        .slice(0, 8)
    } catch { continue }
    for (const file of files) {
      try {
        const buffer = fs.readFileSync(path.join(dir, file.name))
        const text = buffer.toString('latin1')
        for (const match of text.matchAll(jwtRe)) candidates.add(match[0])
      } catch { /* 文件被占用则跳过 */ }
    }
  }
  for (const token of [...candidates].slice(0, 8)) {
    const verified = await verify({ token }).catch(() => ({ ok: false }))
    if (verified.ok) return { token, user: verified.user }
  }
  return null
}


/* ------------------------------------------------------------------ */
/* 从本机 Chrome 导入登录 Cookie                                       */
/* ------------------------------------------------------------------ */

function chromeProfileRoots() {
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
  const profiles = []
  for (const root of roots) {
    let entries = []
    try { entries = fs.readdirSync(root) } catch { continue }
    for (const entry of entries) {
      const dir = path.join(root, entry)
      try {
        if (!fs.statSync(dir).isDirectory()) continue
      } catch { continue }
      if (!['Default', 'Profile 1', 'Profile 2', 'Profile 3', 'Profile 4', 'Profile 5'].includes(entry) &&
        !/^Profile \d+$/.test(entry) && entry !== 'Default') continue
      try {
        if (fs.statSync(path.join(dir, 'Cookies')).isFile()) profiles.push(path.join(root, entry))
      } catch { /* 没有 Cookies */ }
    }
  }
  return profiles
}

/** 用临时 Chrome profile 解密并读取本机 Chrome 里当前站点的登录 Cookie。 */
async function readCookiesFromChromeProfiles(verify) {
  const chrome = pickChrome()
  if (!chrome) return null
  const profiles = chromeProfileRoots()
  for (const profile of profiles) {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-tools-sync-'))
    const profileDir = path.join(tempRoot, 'Default')
    try {
      fs.mkdirSync(profileDir, { recursive: true })
      fs.copyFileSync(path.join(profile, 'Cookies'), path.join(profileDir, 'Cookies'))
      try {
        fs.copyFileSync(path.join(profile, 'Preferences'), path.join(profileDir, 'Preferences'))
      } catch { /* 可选 */ }
      const localState = path.join(path.dirname(profile), 'Local State')
      try { fs.copyFileSync(localState, path.join(tempRoot, 'Local State')) } catch { /* 可选 */ }
      const proxy = detectUpstreamProxy()
      let ip = ''
      if (!proxy) {
        try {
          ip = await resolveSiteIp()
        } catch {
          if (process.platform === 'linux') continue
        }
      }
      const child = spawn(chrome, [
        '--headless=new',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-breakpad',
        '--no-crashpad',
        '--remote-debugging-port=0',
        '--remote-allow-origins=*',
        `--user-data-dir=${tempRoot}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-features=Translate,MediaRouter',
        ...(proxy ? [`--proxy-server=${proxy}`] : (ip ? [`--host-resolver-rules=MAP ${SITE_HOST} ${ip}`] : [])),
        `${SITE_ORIGIN}/`,
      ], { stdio: ['ignore', 'ignore', 'ignore'], detached: false })
      try {
        const port = await (async () => {
          const file = path.join(tempRoot, 'DevToolsActivePort')
          const deadline = Date.now() + 20_000
          while (Date.now() < deadline) {
            try {
              const raw = fs.readFileSync(file, 'utf8')
              const value = Number.parseInt(raw.split('\n')[0], 10)
              if (Number.isInteger(value) && value > 0) return value
            } catch { /* 还没出现 */ }
            await sleep(200)
          }
          return 0
        })()
        if (!port) continue
        let target = null
        for (let i = 0; i < 20 && !target; i += 1) {
          const list = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(4000) }).then((r) => r.json()).catch(() => [])
          target = (Array.isArray(list) ? list : []).find((item) => item && item.type === 'page' && typeof item.webSocketDebuggerUrl === 'string')
          if (!target) await sleep(300)
        }
        if (!target) continue
        const result = await cdpCall(target.webSocketDebuggerUrl, 'Network.getCookies', { urls: [SITE_ORIGIN, `${SITE_ORIGIN}/`] }).catch(() => null)
        const cookies = result && Array.isArray(result.cookies)
          ? result.cookies
            .filter((cookie) => cookie && cookie.domain && String(cookie.domain).includes('thinkpro.top'))
            .map((cookie) => ({
              name: cookie.name,
              value: cookie.value,
              domain: cookie.domain,
              path: cookie.path || '/',
              expires: cookie.expires ?? null,
              httpOnly: cookie.httpOnly === true,
              secure: cookie.secure === true,
            }))
          : []
        if (cookies.length > 0) {
          const verified = await verify({ cookies }).catch(() => ({ ok: false }))
          if (verified.ok) return { cookies, user: verified.user }
        }
      } finally {
        try { child.kill('SIGTERM') } catch { /* ignore */ }
        await sleep(200)
        try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch { /* ignore */ }
      }
    } catch {
      try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
  return null
}

function createLoginHelper(store) {
  const state = { active: false, error: '', startedAt: 0, doneAt: 0, chrome: null, profile: CHROME_PROFILE, step: '' }
  let epoch = 0

  async function waitDevToolsPort(profileDir, currentEpoch, launchedAt) {
    const file = path.join(profileDir, 'DevToolsActivePort')
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline && state.active && epoch === currentEpoch) {
      try {
        const stat = fs.statSync(file)
        if (stat.mtimeMs >= launchedAt - 2000) {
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
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })
    if (!response.ok) return []
    const list = await response.json()
    if (!Array.isArray(list)) return []
    return list.filter((target) => target && target.type === 'page' && typeof target.webSocketDebuggerUrl === 'string')
  }

  function killChrome() {
    const child = state.chrome
    state.chrome = null
    if (!child) return
    try { child.kill('SIGTERM') } catch { /* ignore */ }
  }

  async function start() {
    if (state.active) return { started: false, active: true }
    const chrome = pickChrome()
    if (!chrome) {
      state.error = '没有找到 Chrome/Chromium，无法打开登录窗口'
      return { started: false, active: false, error: state.error }
    }
    const proxy = detectUpstreamProxy()
    let ip = ''
    if (!proxy) {
      try {
        ip = await resolveSiteIp()
      } catch (error) {
        // Windows/macOS 的 Chrome 可以自行使用系统 DNS / 系统代理；找不到 IP 时不阻止打开登录窗口
        if (process.platform === 'linux') {
          state.error = error && error.message ? error.message : String(error)
          return { started: false, active: false, error: state.error }
        }
      }
    }
    epoch += 1
    const currentEpoch = epoch
    state.active = true
    state.error = ''
    state.startedAt = Date.now()
    state.doneAt = 0
    state.step = '正在打开登录窗口…'
    try {
      fs.mkdirSync(CHROME_PROFILE, { recursive: true })
    } catch {
      /* ignore */
    }
    try { fs.unlinkSync(path.join(CHROME_PROFILE, 'DevToolsActivePort')) } catch { /* 不存在 */ }
    const args = [
      '--remote-debugging-port=0',
      '--remote-allow-origins=*',
      `--user-data-dir=${CHROME_PROFILE}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-features=Translate,MediaRouter',
      '--window-size=620,880',
      ...(proxy ? [`--proxy-server=${proxy}`] : (ip ? [`--host-resolver-rules=MAP ${SITE_HOST} ${ip}`] : [])),
      `${SITE_ORIGIN}/`,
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
        const targets = await listPageTargets(port).catch(() => [])
        const pages = targets
          .filter((target) => typeof target.url === 'string')
          .sort((left, right) => {
            const score = (value) => (value.includes(SITE_HOST) ? 0 : value.includes('dingtalk') ? 1 : 2)
            return score(left.url) - score(right.url)
          })
        for (const page of pages) {
          const captured = await chromePageAuth(page.webSocketDebuggerUrl).catch(() => null)
          if (!captured) continue
          if (captured.token) {
            state.step = '已捕获令牌，正在校验…'
            const verified = await store.verify({ token: captured.token }).catch((error) => ({ ok: false, error: String(error) }))
            if (verified.ok) {
              store.save({ token: captured.token, cookies: captured.cookies }, verified.user)
              state.active = false
              state.doneAt = Date.now()
              state.error = ''
              state.step = '登录成功'
              killChrome()
              return
            }
          }
          if (captured.cookies.length > 0) {
            state.step = '已捕获登录 Cookie，正在校验…'
            const verified = await store.verify({ cookies: captured.cookies }).catch((error) => ({ ok: false, error: String(error) }))
            if (verified.ok) {
              store.save({ token: '', cookies: captured.cookies }, verified.user)
              state.active = false
              state.doneAt = Date.now()
              state.error = ''
              state.step = '登录成功'
              killChrome()
              return
            }
          }
          state.step = page.url.includes('dingtalk')
            ? '等待钉钉登录（请在窗口里扫码/确认）…'
            : '等待登录完成…'
        }
        // 兜底：每 6 轮扫一次本机日常浏览器的登录态（token 或 Cookie）
        if (attempts % 6 === 0) {
          const found = await readTokenFromChromeProfiles((token) => store.verify({ token })).catch(() => null)
          if (found) {
            store.save({ token: found.token, cookies: [] }, found.user)
            state.active = false
            state.doneAt = Date.now()
            state.error = ''
            state.step = '登录成功（来自本机 Chrome）'
            killChrome()
            return
          }
          const imported = await readCookiesFromChromeProfiles((record) => store.verify(record)).catch(() => null)
          if (imported) {
            store.save({ token: '', cookies: imported.cookies }, imported.user)
            state.active = false
            state.doneAt = Date.now()
            state.error = ''
            state.step = '登录成功（使用本机 Chrome 登录态）'
            killChrome()
            return
          }
        }
        await sleep(1500)
      }
      if (state.active && epoch === currentEpoch) {
        state.active = false
        state.error = stderrTail ? `登录窗口已退出：${stderrTail.slice(-300)}` : '登录超时（8 分钟），请重试'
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

/* ------------------------------------------------------------------ */
/* Agent 工具                                                          */
/* ------------------------------------------------------------------ */

const contentBlock = (text) => [{ type: 'text', text }]

const sharedOutput = (label) => ({
  schema: {
    type: 'object',
    properties: { status: { type: 'integer' }, body: { type: 'string' } },
    required: ['status', 'body'],
    additionalProperties: true,
  },
  render: (_args, value) => contentBlock(`广告智投 ${label} → HTTP ${value.status}\n${value.body}`),
})

function assertAuth(store) {
  const auth = store.auth()
  if (!auth) {
    throw new Error('尚未配置登录态：请在工作台面板点击「登录」完成钉钉登录，或粘贴会话令牌，或调用 ad_login。')
  }
  return auth
}

async function authedFetch(store, pathname, options = {}) {
  const auth = assertAuth(store)
  const response = await siteFetch(pathname, { ...options, auth, timeoutMs: options.timeoutMs ?? 45_000 })
  try {
    const setCookie = response.headers && response.headers['set-cookie']
    if (setCookie && typeof store.mergeCookies === 'function') store.mergeCookies(setCookie)
  } catch { /* 忽略 */ }
  return response
}

const statusTool = (store, proxyState, login) => ({
  name: 'ad_workbench_status',
  description:
    '查看广告智投工作台状态：是否已保存登录态（令牌或 Cookie）、当前登录用户、工作台 iframe 地址、代理端口、登录窗口状态。任何广告智投操作前可先调用。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: {
    schema: { type: 'object' },
    render: (_args, value) => contentBlock(truncate(value, 4000)),
  },
  async execute() {
    const status = store.status()
    return {
      hasAuth: status.hasAuth,
      mode: status.mode,
      user: status.user,
      updatedAt: status.updatedAt,
      appUrl: proxyState.port ? `http://127.0.0.1:${proxyState.port}/` : '',
      proxyError: proxyState.error || '',
      siteUrl: SITE_ORIGIN,
      network: { upstreamProxy: detectUpstreamProxy() || null, siteIp: readLocalSiteIp() || null },
      login: { active: login.state.active, step: login.state.step, error: login.state.error, startedAt: login.state.startedAt },
    }
  },
})

const loginTool = (login) => ({
  name: 'ad_login',
  description:
    '打开受控 Chrome 登录窗口，在真实的广告智投站点完成钉钉登录后自动抓取并保存登录态。返回后可用 ad_workbench_status 查看结果。仅在未登录或登录过期时使用。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: {
    schema: { type: 'object' },
    render: (_args, value) => contentBlock(truncate(value, 2000)),
  },
  async execute() {
    const result = await login.start()
    if (result.error) throw new Error(result.error)
    return {
      started: result.started,
      message: result.started
        ? '登录窗口已打开，请在 Chrome 窗口里完成钉钉登录；完成后登录态会自动保存。'
        : '登录窗口已经在打开或进行中。',
    }
  },
})

const apiTool = (store) => ({
  name: 'ad_api',
  description:
    '以已保存的登录态调用「广告智投」后端 API（https://ad-tools.thinkpro.top）。path 是站点根路径，必须以 / 开头且带 /api 前缀，例如 /api/accounts、/api/rules、/api/rule-groups、/api/automation-logs、/api/system/health、/api/admin/users。GET 用 query 传参，写操作用 body 传 JSON。写操作会真实修改系统数据，请先向用户确认。这是驱动该网页全部功能的总入口。',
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
        description: '站点根路径，必须以 / 开头并带 /api 前缀，例如 /api/accounts、/api/rules、/api/automation-logs?limit=20。',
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
      properties: { status: { type: 'integer' }, body: { type: 'string' } },
      required: ['status', 'body'],
      additionalProperties: true,
    },
    render: (args, value) => {
      const method = args && args.method ? String(args.method).toUpperCase() : 'GET'
      const target = args && args.path ? String(args.path) : '?'
      return contentBlock(`广告智投 ${method} ${target} → HTTP ${value.status}\n${value.body}`)
    },
  },
  async execute(args) {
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
    const response = await authedFetch(store, pathname, {
      method,
      body: method === 'GET' || method === 'HEAD' ? undefined : args.body,
    })
    return { status: response.status, body: truncate(response.body, API_BODY_LIMIT) }
  },
})

const syncChromeTool = (store) => ({
  name: 'ad_sync_chrome',
  description:
    '从本机 Chrome 同步广告智投登录态（先找令牌，再导入登录 Cookie）。用于登录过期、或用户已在本机 Chrome 登录但工作台未登录时，免钉钉扫码恢复。只读本机浏览器数据。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: {
    schema: { type: 'object' },
    render: (_args, value) => contentBlock(truncate(value, 2000)),
  },
  async execute() {
    const foundToken = await readTokenFromChromeProfiles((token) => store.verify({ token }))
    if (foundToken) {
      store.save({ token: foundToken.token, cookies: [] }, foundToken.user)
      return { ok: true, mode: 'token', user: foundToken.user }
    }
    const foundCookies = await readCookiesFromChromeProfiles((record) => store.verify(record))
    if (foundCookies) {
      store.save({ token: '', cookies: foundCookies.cookies }, foundCookies.user)
      return { ok: true, mode: 'cookie', user: foundCookies.user }
    }
    throw new Error('未在本机 Chrome 中找到有效登录态：请点工作台「登录」完成钉钉授权')
  },
})

const meTool = (store) => ({
  name: 'ad_me',
  description: '返回当前登录的广告智投用户档案（id/name/username/role/status/department）。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: sharedOutput('ad_me'),
  async execute() {
    const response = await authedFetch(store, '/api/me')
    return { status: response.status, body: truncate(response.body, 8000) }
  },
})

const numberOrNull = (value) => {
  if (value === undefined || value === null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : value
}

const accountsTool = (store) => ({
  name: 'ad_accounts',
  description:
    '广告账户列表（GET /api/accounts）。默认返回汇总 + 前 40 个账户（id、name、platform、状态、今日花费等）；需要完整列表时提高 limit 或用 ad_api。',
  parameters: {
    type: 'object',
    properties: {
      limit: { type: 'integer', description: '返回账户条数上限，默认 40，最大 500。' },
    },
    additionalProperties: false,
  },
  output: sharedOutput('ad_accounts'),
  async execute(args) {
    const response = await authedFetch(store, '/api/accounts')
    let data
    try { data = JSON.parse(response.body) } catch { data = null }
    if (data === null) return { status: response.status, body: truncate(response.body, 8000) }
    const list = Array.isArray(data) ? data : Array.isArray(data.accounts) ? data.accounts : Array.isArray(data.data) ? data.data : []
    const limit = Number.isInteger(args.limit) ? Math.max(1, Math.min(500, args.limit)) : 40
    const byPlatform = {}
    const byStatus = {}
    let spend = 0
    for (const item of list) {
      const platform = item.platform || 'facebook'
      byPlatform[platform] = (byPlatform[platform] || 0) + 1
      const status = String(item.account_status || item.status || 'unknown')
      byStatus[status] = (byStatus[status] || 0) + 1
      const value = Number(item.today_spend ?? item.spend ?? item.todaySpend)
      if (Number.isFinite(value)) spend += value
    }
    return {
      status: response.status,
      body: truncate(JSON.stringify({
        total: list.length,
        byPlatform,
        byStatus,
        todaySpendSum: Math.round(spend * 100) / 100,
        returned: Math.min(limit, list.length),
        accounts: list.slice(0, limit).map((item) => ({
          id: item.id ?? item.account_id,
          name: item.name ?? item.account_name,
          platform: item.platform || 'facebook',
          status: item.account_status ?? item.status ?? null,
          today_spend: numberOrNull(item.today_spend ?? item.spend),
          balance: numberOrNull(item.balance),
          currency: item.currency || null,
        })),
      }), API_BODY_LIMIT),
    }
  },
})

const insightsTool = (store) => ({
  name: 'ad_insights',
  description:
    '查询某个广告账户的投放数据（GET /api/insights）。account_id 必填；preset 常用 today / yesterday / last_7_days / last_30_days；level 决定汇总层级（account / campaign / adset / ad）。也支持 since/until（YYYY-MM-DD）。',
  parameters: {
    type: 'object',
    properties: {
      account_id: { type: 'string', description: '广告账户 ID（必填）。' },
      preset: { type: 'string', description: '时间预设，如 today / yesterday / last_7_days / last_30_days。' },
      since: { type: 'string', description: '开始日期 YYYY-MM-DD（与 until 同时提供时生效）。' },
      until: { type: 'string', description: '结束日期 YYYY-MM-DD。' },
      level: { type: 'string', enum: ['account', 'campaign', 'adset', 'ad'], description: '汇总层级，默认 account。' },
    },
    required: ['account_id'],
    additionalProperties: false,
  },
  output: sharedOutput('ad_insights'),
  async execute(args) {
    const params = new URLSearchParams({ account_id: String(args.account_id) })
    if (args.preset) params.set('preset', String(args.preset))
    if (args.since && args.until) {
      params.set('since', String(args.since))
      params.set('until', String(args.until))
    }
    if (args.level) params.set('level', String(args.level))
    const response = await authedFetch(store, `/api/insights?${params.toString()}`)
    return { status: response.status, body: truncate(response.body, API_BODY_LIMIT) }
  },
})

const adsTool = (store) => ({
  name: 'ad_ads',
  description: '查询某个广告账户下的广告列表及状态（GET /api/ads?account_id=...）。account_id 必填。',
  parameters: {
    type: 'object',
    properties: { account_id: { type: 'string', description: '广告账户 ID（必填）。' } },
    required: ['account_id'],
    additionalProperties: false,
  },
  output: sharedOutput('ad_ads'),
  async execute(args) {
    const params = new URLSearchParams({ account_id: String(args.account_id) })
    const response = await authedFetch(store, `/api/ads?${params.toString()}`)
    return { status: response.status, body: truncate(response.body, API_BODY_LIMIT) }
  },
})

const rulesTool = (store) => ({
  name: 'ad_rules',
  description:
    '自动化规则列表（GET /api/rules）。可选按 ownerIds / creatorIds 过滤，includeNoOwner=1 包含无归属规则。返回规则、触发条件、动作与启用状态；管理员还会返回 isAdmin。',
  parameters: {
    type: 'object',
    properties: {
      ownerIds: { type: 'string', description: '归属人 ID，多个用逗号分隔（可选）。' },
      creatorIds: { type: 'string', description: '创建人 ID，多个用逗号分隔（可选）。' },
      includeNoOwner: { type: 'boolean', description: '是否包含未分配归属人的规则。' },
    },
    additionalProperties: false,
  },
  output: sharedOutput('ad_rules'),
  async execute(args) {
    const params = new URLSearchParams()
    if (args.ownerIds) params.set('ownerIds', String(args.ownerIds))
    if (args.creatorIds) params.set('creatorIds', String(args.creatorIds))
    if (args.includeNoOwner) params.set('includeNoOwner', '1')
    const suffix = params.toString()
    const response = await authedFetch(store, `/api/rules${suffix ? `?${suffix}` : ''}`)
    return { status: response.status, body: truncate(response.body, API_BODY_LIMIT) }
  },
})

const ruleGroupsTool = (store) => ({
  name: 'ad_rule_groups',
  description: '规则分组列表（GET /api/rule-groups），返回分组及每组包含的规则 ID。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: sharedOutput('ad_rule_groups'),
  async execute() {
    const response = await authedFetch(store, '/api/rule-groups')
    return { status: response.status, body: truncate(response.body, API_BODY_LIMIT) }
  },
})

const automationLogsTool = (store) => ({
  name: 'ad_automation_logs',
  description:
    '自动化执行日志（GET /api/automation-logs）。支持按 account_id、rule_id、status、trigger_type、object_id、start_date/end_date 过滤与分页（page/limit）。compact=1 精简；默认返回 30 条。',
  parameters: {
    type: 'object',
    properties: {
      account_id: { type: 'string', description: '广告账户 ID（可选）。' },
      rule_id: { type: 'string', description: '规则 ID（可选）。' },
      status: { type: 'string', description: '执行状态，如 success / fail / skipped（可选）。' },
      trigger_type: { type: 'string', description: '触发类型（可选）。' },
      start_date: { type: 'string', description: '开始日期 YYYY-MM-DD（可选）。' },
      end_date: { type: 'string', description: '结束日期 YYYY-MM-DD（可选）。' },
      page: { type: 'integer', description: '页码，默认 1。' },
      limit: { type: 'integer', description: '每页条数，默认 30，最大 200。' },
    },
    additionalProperties: false,
  },
  output: sharedOutput('ad_automation_logs'),
  async execute(args) {
    const params = new URLSearchParams()
    for (const key of ['account_id', 'rule_id', 'status', 'trigger_type', 'start_date', 'end_date']) {
      if (args[key] !== undefined && args[key] !== '') params.set(key, String(args[key]))
    }
    params.set('page', String(Number.isInteger(args.page) ? Math.max(1, args.page) : 1))
    params.set('limit', String(Number.isInteger(args.limit) ? Math.max(1, Math.min(200, args.limit)) : 30))
    params.set('compact', '1')
    const response = await authedFetch(store, `/api/automation-logs?${params.toString()}`)
    return { status: response.status, body: truncate(response.body, API_BODY_LIMIT) }
  },
})

const scheduledTasksTool = (store) => ({
  name: 'ad_scheduled_tasks',
  description: '定时任务列表（GET /api/scheduled-tasks），返回任务、执行计划与最近执行状态。',
  parameters: {
    type: 'object',
    properties: {
      page: { type: 'integer', description: '页码（可选）。' },
      limit: { type: 'integer', description: '每页条数（可选）。' },
    },
    additionalProperties: false,
  },
  output: sharedOutput('ad_scheduled_tasks'),
  async execute(args) {
    const params = new URLSearchParams()
    if (Number.isInteger(args.page)) params.set('page', String(args.page))
    if (Number.isInteger(args.limit)) params.set('limit', String(args.limit))
    const suffix = params.toString()
    const response = await authedFetch(store, `/api/scheduled-tasks${suffix ? `?${suffix}` : ''}`)
    return { status: response.status, body: truncate(response.body, API_BODY_LIMIT) }
  },
})

const systemStatusTool = (store) => ({
  name: 'ad_system_status',
  description: '系统健康与数据同步状态：GET /api/system/health 与 GET /api/system/status-summary 合并返回。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: sharedOutput('ad_system_status'),
  async execute() {
    const health = await authedFetch(store, '/api/system/health').catch((error) => ({ status: 0, body: String(error) }))
    const summary = await authedFetch(store, '/api/system/status-summary').catch((error) => ({ status: 0, body: String(error) }))
    return {
      status: health.status,
      body: truncate(JSON.stringify({
        health: (() => { try { return JSON.parse(health.body) } catch { return health.body } })(),
        statusSummary: (() => { try { return JSON.parse(summary.body) } catch { return summary.body } })(),
      }), API_BODY_LIMIT),
    }
  },
})

const overviewTool = (store) => ({
  name: 'ad_overview',
  description:
    '广告智投总览（只读，约 5–20 秒）：当前用户、账户数量与平台分布、规则数量与启用数、今日自动化执行统计、系统健康。适合快速了解系统现状。',
  parameters: {
    type: 'object',
    properties: {
      limit: { type: 'integer', description: '返回的账户明细条数上限，默认 15。' },
    },
    additionalProperties: false,
  },
  output: sharedOutput('ad_overview'),
  async execute(args) {
    const limit = Number.isInteger(args.limit) ? Math.max(1, Math.min(100, args.limit)) : 15
    const [me, accounts, rules, logs, health] = await Promise.all([
      authedFetch(store, '/api/me').catch((error) => ({ status: 0, body: String(error) })),
      authedFetch(store, '/api/accounts').catch((error) => ({ status: 0, body: String(error) })),
      authedFetch(store, '/api/rules').catch((error) => ({ status: 0, body: String(error) })),
      authedFetch(store, '/api/automation-logs/stats/summary?include_week=0').catch((error) => ({ status: 0, body: String(error) })),
      authedFetch(store, '/api/system/health').catch((error) => ({ status: 0, body: String(error) })),
    ])
    const parse = (response) => { try { return JSON.parse(response.body) } catch { return response.body } }
    const accountsData = parse(accounts)
    const accountList = Array.isArray(accountsData) ? accountsData : accountsData && Array.isArray(accountsData.accounts) ? accountsData.accounts : []
    const rulesData = parse(rules)
    const ruleList = rulesData && Array.isArray(rulesData.rules) ? rulesData.rules : Array.isArray(rulesData) ? rulesData : []
    const enabledRules = ruleList.filter((rule) => rule && (rule.enabled === true || rule.is_enabled === true || rule.enabled === 1)).length
    const platformCounts = {}
    for (const account of accountList) {
      const platform = account.platform || 'facebook'
      platformCounts[platform] = (platformCounts[platform] || 0) + 1
    }
    return {
      status: me.status,
      body: truncate(JSON.stringify({
        user: parse(me),
        accounts: {
          total: accountList.length,
          byPlatform: platformCounts,
          sample: accountList.slice(0, limit).map((account) => ({
            id: account.id ?? account.account_id,
            name: account.name ?? account.account_name,
            platform: account.platform || 'facebook',
            status: account.account_status ?? account.status ?? null,
          })),
        },
        rules: { total: ruleList.length, enabled: enabledRules },
        automationLogs: parse(logs),
        systemHealth: parse(health),
      }), API_BODY_LIMIT),
    }
  },
})

/* ------------------------------------------------------------------ */
/* 插件主体                                                            */
/* ------------------------------------------------------------------ */

export function apply(ctx) {
  const store = createAuthStore()
  const login = createLoginHelper(store)
  const proxyState = { port: 0, error: '', startedAt: 0 }

  ctx.effect(() => {
    const proxy = createProxy({
      getAuth: () => {
        // 本地 HTTP 请求无浏览器 Cookie，这里始终注入已保存的登录态
        return store.auth()
      },
      onUnauthorized: () => store.markInvalid(),
      onSetCookie: (values) => store.mergeCookies(values),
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
  }, 'ad-tools-workbench: local proxy')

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
          const valid = status.hasAuth ? await store.checkValidity() : false
          return send(200, {
            ok: true,
            ...status,
            tokenValid: valid,
            port: proxyState.port || null,
            appUrl: proxyState.port ? `http://127.0.0.1:${proxyState.port}/` : null,
            proxyStartedAt: proxyState.startedAt || 0,
            proxyError: proxyState.error || null,
            siteUrl: SITE_ORIGIN,
            network: {
              upstreamProxy: detectUpstreamProxy() || null,
              siteIp: readLocalSiteIp() || null,
            },
            login: {
              active: login.state.active,
              step: login.state.step || '',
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
          const verified = await store.verify({ token })
          if (!verified.ok) return send(400, { ok: false, error: verified.error })
          store.save({ token, cookies: [] }, verified.user)
          return send(200, { ok: true, user: verified.user })
        }
        if (route === '/cookies' && method === 'POST') {
          const body = await readJsonBody(req)
          const cookies = Array.isArray(body.cookies) ? body.cookies : []
          if (cookies.length === 0) return send(400, { ok: false, error: '缺少 cookies' })
          const verified = await store.verify({ cookies })
          if (!verified.ok) return send(400, { ok: false, error: verified.error })
          store.save({ token: '', cookies }, verified.user)
          return send(200, { ok: true, user: verified.user })
        }
        if (route === '/sync-chrome' && method === 'POST') {
          const foundToken = await readTokenFromChromeProfiles((token) => store.verify({ token }))
          if (foundToken) {
            store.save({ token: foundToken.token, cookies: [] }, foundToken.user)
            return send(200, { ok: true, mode: 'token', user: foundToken.user })
          }
          const foundCookies = await readCookiesFromChromeProfiles((record) => store.verify(record))
          if (foundCookies) {
            store.save({ token: '', cookies: foundCookies.cookies }, foundCookies.user)
            return send(200, { ok: true, mode: 'cookie', user: foundCookies.user })
          }
          return send(404, { ok: false, error: '未在 Chrome 中找到有效登录态，请先在 Chrome 里登录该站点' })
        }
        if (route === '/clear' && method === 'POST') {
          store.clear()
          return send(200, { ok: true })
        }
        if (route === '/login' && method === 'POST') {
          const result = await login.start()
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
  }), 'ad-tools-workbench: control api')

  const tools = [
    statusTool(store, proxyState, login),
    loginTool(login),
    syncChromeTool(store),
    apiTool(store),
    meTool(store),
    accountsTool(store),
    insightsTool(store),
    adsTool(store),
    rulesTool(store),
    ruleGroupsTool(store),
    automationLogsTool(store),
    scheduledTasksTool(store),
    systemStatusTool(store),
    overviewTool(store),
  ]
  for (const tool of tools) {
    ctx.effect(() => ctx.tools.register(tool), `ad-tools-workbench: ${tool.name}`)
  }
}
