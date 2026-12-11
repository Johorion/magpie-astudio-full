// 用正确路径验证三合一登录页真的能打开
import { makeWebLoginMethod } from "./web-login.mjs"

const m = makeWebLoginMethod()
const r = await m.authorize({})
const base = String(r.url || "").replace(/\/+$/, "")
console.log("登录页:", base)

const probes = ["/astudio/login", "/astudio/api/gee-captcha", "/astudio/api/state"]
for (const p of probes) {
  try {
    const res = await fetch(base.replace("/astudio/login", "") + p, { signal: AbortSignal.timeout(5000) })
    const text = await res.text()
    console.log(`  ${p} → HTTP ${res.status}  len=${text.length}  ${text.slice(0, 70).replace(/\n/g, " ")}`)
  } catch (e) {
    console.log(`  ${p} → ERR ${String(e?.message ?? e).slice(0, 70)}`)
  }
}

console.log("")
console.log("保持 25 秒供外部访问…")
await new Promise((r) => setTimeout(r, 25000))
process.exit(0)
