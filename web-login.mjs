// AStudio 网页三合一登录：手机验证码 / 账号密码 / 微信扫码
// 协议与页面移植自 dsh-providers-hub/src/astudio-oauth.ts（MIT），
// 由 Magpie 插件宿主内的 Bun 直接提供 HTTP 服务，浏览器打开即可登录。

import { createServer } from "node:http"
import { randomBytes } from "node:crypto"
import { renderAstudioLoginPage } from "./login-page.mjs"

const AUTH_BASE = "https://agent.xfyun.cn/xingchen-studio"
const SSO_BASE = "https://sso.xfyun.cn"
const GEE_PATH = "/chat/gee-captcha"
const SEND_SMS_PATH = "/login/mobile/send-verify-code"
const PHONE_LOGIN_PATH = "/login/phone-quick-login"
const PASSWORD_LOGIN_PATH = "/login/check-account"
const INIT_APP_PATH = "/tenant-app/v2/init-app"
const USER_INFO_PATH = "/userInfo"
const BOT_CONFIGS_PATH = "/bot/models/configs"
const QR_PATH = "/SSOService/wx/scanlogin/qrcode"
const UIDS_PATH = "/SSOService/wx/scanlogin/uids"
const BIND_PATH = "/SSOService/wx/scanlogin/bind"

const FD_ALPHABET = "ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678"
const PORT = Number(process.env.ASTUDIO_LOGIN_PORT || 4392)
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000

const json = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
  res.end(JSON.stringify(body))
}

const html = (res, body) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
  res.end(body)
}

async function readJson(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > 64 * 1024) throw new Error("请求体过大")
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString("utf-8")
  if (!text) return {}
  return JSON.parse(text)
}

async function postForm(path, fields) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v ?? ""))
  const res = await fetch(AUTH_BASE + path, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(20000),
  })
  const text = await res.text()
  let body
  try { body = JSON.parse(text) } catch { throw new Error(`上游返回非 JSON（HTTP ${res.status}）`) }
  if (!res.ok) throw new Error(`上游 HTTP ${res.status}：${body?.message || body?.desc || text.slice(0, 120)}`)
  const code = body?.code
  if (code !== 0 && code !== "0" && code !== undefined) {
    throw new Error(String(body?.desc ?? body?.message ?? body?.msg ?? `错误码 ${code}`))
  }
  return body
}

export async function getGeeTestConfig() {
  const res = await fetch(`${AUTH_BASE}${GEE_PATH}?t=${Date.now()}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  })
  const body = await res.json()
  if (!res.ok || (body?.code !== 0 && body?.code !== undefined)) {
    throw new Error(String(body?.desc ?? body?.message ?? `获取验证码配置失败（HTTP ${res.status}）`))
  }
  const data = body?.data && typeof body.data === "object" ? body.data : body
  if (typeof data.gt !== "string" || typeof data.challenge !== "string") {
    throw new Error("验证码配置缺少 gt/challenge")
  }
  return { gt: data.gt, challenge: data.challenge, success: data.success ?? true, new_captcha: Boolean(data.new_captcha) }
}

export async function sendSmsCode(mobile, captcha, countryCode = "86") {
  return postForm(SEND_SMS_PATH, {
    mobile: mobile.trim(),
    countryCode,
    geetest_challenge: captcha.geetestChallenge,
    geetest_validate: captcha.geetestValidate,
    geetest_seccode: Buffer.from(captcha.geetestSeccode, "utf8").toString("base64"),
  })
}

export async function loginWithSms(mobile, verifyCode, countryCode = "86") {
  const body = await postForm(PHONE_LOGIN_PATH, { mobile: mobile.trim(), verifyCode: verifyCode.trim(), countryCode })
  const data = body?.data && typeof body.data === "object" ? body.data : body
  const uid = String(data?.uid ?? data?.account_id ?? "")
  const ssoSessionId = String(data?.ssoSessionId ?? data?.token ?? "")
  if (!uid && !ssoSessionId) throw new Error("登录响应缺少 uid/ssoSessionId")
  return {
    uid: uid || ssoSessionId,
    ssoSessionId: ssoSessionId || uid,
    token: String(data?.token ?? (ssoSessionId || uid)),
    accountId: String(data?.accountId ?? data?.account_id ?? (uid || ssoSessionId)),
    mobile: String(data?.mobile ?? mobile),
    loginMethod: "sms",
  }
}

export async function loginWithPassword(accountName, accountPwd, captcha) {
  const body = await postForm(PASSWORD_LOGIN_PATH, {
    accountName,
    accountPwd,
    geetest_challenge: captcha.geetestChallenge,
    geetest_validate: captcha.geetestValidate,
    geetest_seccode: Buffer.from(captcha.geetestSeccode, "utf8").toString("base64"),
  })
  const data = body?.data && typeof body.data === "object" ? body.data : body
  const uid = String(data?.uid ?? data?.account_id ?? "")
  const ssoSessionId = String(data?.ssoSessionId ?? data?.token ?? "")
  if (!uid && !ssoSessionId) throw new Error("登录响应缺少 uid/ssoSessionId")
  return {
    uid: uid || ssoSessionId,
    ssoSessionId: ssoSessionId || uid,
    token: String(data?.token ?? (ssoSessionId || uid)),
    accountId: String(data?.accountId ?? data?.account_id ?? (uid || ssoSessionId)),
    nickname: data?.nickname ? String(data.nickname) : undefined,
    mobile: data?.mobile ? String(data.mobile) : undefined,
    username: accountName,
    loginMethod: "password",
  }
}

function randomFd() {
  const bytes = randomBytes(8)
  return Array.from(bytes, (b) => FD_ALPHABET[b % FD_ALPHABET.length]).join("")
}

export async function createWechatQr() {
  const fd = randomFd()
  const res = await fetch(`${SSO_BASE}${QR_PATH}?fd=${encodeURIComponent(fd)}`, {
    headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
    signal: AbortSignal.timeout(15000),
  })
  const body = await res.json().catch(() => null)
  if (!res.ok || (body?.code !== 0 && body?.code !== "0")) {
    throw new Error(String(body?.desc ?? body?.message ?? `获取二维码失败（HTTP ${res.status}）`))
  }
  if (typeof body?.data !== "string" || !body.data) throw new Error("二维码响应缺少 data")
  return { fd, qrUrl: body.data }
}

export async function pollWechat(fd) {
  const res = await fetch(`${SSO_BASE}${UIDS_PATH}?fd=${encodeURIComponent(fd)}`, {
    headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
    signal: AbortSignal.timeout(15000),
  })
  const body = await res.json().catch(() => null)
  const code = body?.code
  if (code === -1 || code === "-1") return { status: "pending" }
  if (code !== 0 && code !== "0") return { status: "error", message: String(body?.desc ?? body?.message ?? `code=${code}`) }
  const raw = body?.data
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : []
  const pick = list.find((x) => x && (x.uid || x.ssoSessionId))
  if (!pick) return { status: "pending" }
  const uid = String(pick.uid ?? pick.accountId ?? "")
  const ssoSessionId = String(pick.ssoSessionId ?? pick.token ?? "")
  if (!uid || !ssoSessionId) return { status: "pending" }
  return { status: "scanned", account: { uid, ssoSessionId, username: pick.nickname ? String(pick.nickname) : undefined } }
}

export async function bindWechat(fd, account) {
  const params = new URLSearchParams({ fd, accountId: account.uid, isNew: "false" })
  if (account.ssoSessionId) params.set("ssoSessionId", account.ssoSessionId)
  const res = await fetch(`${SSO_BASE}${BIND_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
    body: params.toString(),
    signal: AbortSignal.timeout(15000),
  })
  return res.ok
}

export function extractApiKey(body) {
  const data = body?.data
  const rows = Array.isArray(data) ? data : Array.isArray(data?.models) ? data.models : []
  for (const row of rows) {
    if (row && typeof row.api_key === "string" && row.api_key.trim()) return row.api_key.trim()
  }
  if (data && typeof data === "object" && typeof data.api_key === "string" && data.api_key.trim()) return data.api_key.trim()
  return ""
}

export async function completeLogin(identity) {
  const uid = String(identity.uid ?? "").trim()
  const ssoSessionId = String(identity.ssoSessionId ?? "").trim()
  const token = String(identity.token ?? ssoSessionId).trim()
  const accountId = String(identity.accountId ?? uid).trim()
  const loginMethod = String(identity.loginMethod ?? "wechat")
  const cookie = `ssoSessionId=${ssoSessionId}; sso_sessionid=${ssoSessionId}; account_id=${accountId}; token=${token}`

  try {
    await fetch(AUTH_BASE + INIT_APP_PATH, {
      method: "POST",
      headers: { Accept: "application/json", Cookie: cookie },
      signal: AbortSignal.timeout(15000),
    })
  } catch {}

  let nickname = identity.nickname || identity.username
  if (loginMethod === "wechat") {
    try {
      const res = await fetch(AUTH_BASE + USER_INFO_PATH, {
        headers: { Accept: "application/json", Cookie: cookie },
        signal: AbortSignal.timeout(15000),
      })
      if (res.ok) {
        const body = await res.json()
        const data = body?.data && typeof body.data === "object" ? body.data : body
        nickname = String(data?.nickname ?? data?.mobile ?? data?.username ?? nickname ?? "")
      }
    } catch {}
  }

  const res = await fetch(AUTH_BASE + BOT_CONFIGS_PATH, {
    headers: { Accept: "application/json", Cookie: cookie },
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw new Error(`获取模型凭据失败（HTTP ${res.status}）`)
  const body = await res.json().catch(() => null)
  const apiKey = extractApiKey(body)
  if (!apiKey) throw new Error("账号后端没有返回可用的 api_key（可能未开通模型权限）")
  return {
    access_token: apiKey,
    account_id: accountId,
    uid,
    nickname: nickname || identity.mobile || accountId,
    sso_session_id: ssoSessionId,
    token,
    login_method: loginMethod,
    logged_in_at: new Date().toISOString(),
    source: "web-login",
  }
}

// ---- HTTP server -----------------------------------------------------------

let starting = null
let pending = null
let wechatFd = null

function publicBase() {
  const port = PORT
  try {
    const u = new URL(process.env.MAGPIE_PUBLIC_URL || "")
    if (u.hostname) return `http://${u.hostname}:${port}`
  } catch {}
  return `http://127.0.0.1:${port}`
}

function settle(cred) {
  if (!pending) return
  const p = pending
  pending = null
  clearTimeout(p.timer)
  p.resolve(cred)
}

function failPending(error) {
  if (!pending) return
  const p = pending
  pending = null
  clearTimeout(p.timer)
  p.reject(error)
}

async function handle(req, res) {
  const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`)
  const path = url.pathname
  try {
    if (path === "/astudio/login" || path === "/login") {
      return html(res, renderAstudioLoginPage({}))
    }
    if (path === "/astudio/gee-captcha") {
      try { return json(res, 200, { ok: true, data: await getGeeTestConfig() }) }
      catch (e) { return json(res, 500, { ok: false, message: e.message }) }
    }
    if (path === "/astudio/sms/send") {
      if (req.method !== "POST") return json(res, 405, { ok: false, message: "Method Not Allowed" })
      const body = await readJson(req)
      try {
        const out = await sendSmsCode(String(body.mobile || ""), {
          geetestChallenge: String(body.geetestChallenge || ""),
          geetestValidate: String(body.geetestValidate || ""),
          geetestSeccode: String(body.geetestSeccode || ""),
        }, body.countryCode ? String(body.countryCode) : "86")
        return json(res, 200, { ok: true, message: out?.desc || out?.message || "验证码已发送", data: out?.data })
      } catch (e) { return json(res, 400, { ok: false, message: e.message }) }
    }
    if (path === "/astudio/sms/login") {
      if (req.method !== "POST") return json(res, 405, { ok: false, message: "Method Not Allowed" })
      const body = await readJson(req)
      try {
        const identity = await loginWithSms(String(body.mobile || ""), String(body.verifyCode || ""), body.countryCode ? String(body.countryCode) : "86")
        const cred = await completeLogin(identity)
        settle(cred)
        return json(res, 200, { ok: true, message: "登录成功" })
      } catch (e) { return json(res, 400, { ok: false, message: e.message }) }
    }
    if (path === "/astudio/password/login") {
      if (req.method !== "POST") return json(res, 405, { ok: false, message: "Method Not Allowed" })
      const body = await readJson(req)
      try {
        const identity = await loginWithPassword(String(body.accountName || ""), String(body.accountPwd || ""), {
          geetestChallenge: String(body.geetestChallenge || ""),
          geetestValidate: String(body.geetestValidate || ""),
          geetestSeccode: String(body.geetestSeccode || ""),
        })
        const cred = await completeLogin(identity)
        settle(cred)
        return json(res, 200, { ok: true, message: "登录成功" })
      } catch (e) { return json(res, 400, { ok: false, message: e.message }) }
    }
    if (path === "/astudio/wechat/qrcode") {
      try {
        const qr = await createWechatQr()
        wechatFd = qr.fd
        return json(res, 200, { ok: true, qrUrl: qr.qrUrl, fd: qr.fd })
      } catch (e) { return json(res, 500, { ok: false, message: e.message }) }
    }
    if (path === "/astudio/poll") {
      if (!wechatFd) return json(res, 200, { status: "pending", message: "未获取二维码" })
      try {
        const out = await pollWechat(wechatFd)
        if (out.status === "scanned") {
          await bindWechat(wechatFd, out.account).catch(() => {})
          const cred = await completeLogin(out.account)
          settle(cred)
          return json(res, 200, { status: "success", message: "登录成功" })
        }
        return json(res, 200, out)
      } catch (e) { return json(res, 500, { status: "error", message: e.message }) }
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
    res.end("Not Found")
  } catch (e) {
    json(res, 500, { ok: false, message: e?.message || String(e) })
  }
}

async function startServer() {
  const server = createServer((req, res) => { void handle(req, res) })
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(PORT, "0.0.0.0", resolve)
  })
  console.log(`[astudio-web] login page on 0.0.0.0:${PORT}`)
  return { server, url: `${publicBase()}/astudio/login` }
}

export async function ensureLoginServer() {
  if (!starting) starting = startServer()
  return starting
}

export function makeWebLoginMethod() {
  return {
    type: "oauth",
    label: "网页三合一快捷登录",
    async authorize(_inputs, ctx = {}) {
      const { url } = await ensureLoginServer()
      if (pending) failPending(new Error("新的登录已开始，上一次登录已取消"))
      const promise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (pending) { pending = null; reject(new Error("登录超时（10 分钟无操作）")) }
        }, LOGIN_TIMEOUT_MS)
        pending = { resolve, reject, timer }
      })
      if (ctx.signal) {
        ctx.signal.addEventListener("abort", () => failPending(new Error("登录已取消")), { once: true })
      }
      return {
        url,
        instructions: "在浏览器中打开上方链接，用手机验证码、账号密码或微信扫码登录 AStudio。登录完成后本页会自动结束。",
        method: "auto",
        callback: async () => {
          const cred = await promise
          return {
            type: "success",
            key: cred.access_token,
            accountId: cred.account_id || cred.uid,
            metadata: {
              uid: cred.uid,
              source: "web-login",
              method: cred.login_method,
              session: {
                token: cred.token,
                ssoSessionId: cred.sso_session_id,
                accountId: cred.account_id,
              },
            },
          }
        },
      }
    },
  }
}
