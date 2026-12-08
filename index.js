/**
 * dsh-api-cost-viewer · Host 层（v6：四口径功耗 + LHM/HWiNFO 整机功耗接入）
 * 区间切片 + 双口径单价 + 实测功耗累计 + 价格设置
 * 只读账本/日志/profile；写入仅限插件自己的 config.json / power.json / prices.json。仅 127.0.0.1。
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, execFileSync } from 'node:child_process'

const PORTS = [18237, 18238, 18239]
const HOME = os.homedir()
const LEDGER = path.join(HOME, '.dsh', 'storages', 'cost-meter', 'ledger.json')
const CFG = path.join(HOME, '.dsh', 'dsh-api-cost-viewer-config.json')
const POW = path.join(HOME, '.dsh', 'dsh-api-cost-viewer-power.json')
const PRICES = path.join(HOME, '.dsh', 'dsh-api-cost-viewer-prices.json')
const DEFAULT_CFG = { pricePerKwh: 1.5, defaultPowerW: 215, defaultSpeed: 114, defaultPrefillSpeed: 2000, otherHardwareW: 0, powerSource: 'gpu', lhmPort: 8085 }
const SAMPLE_MS = 3000
const RANGES = ['session', 'today', '7d', '30d', 'all']
const SOURCES = ['gpu', 'gpuOther', 'lhm', 'hwinfo']
const LINKS = {
  lhm: 'https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases/tag/v0.9.6',
  hwinfo: 'https://dappcdn.com/download/utilities/hwinfo',
}

function patchPath() { return path.join(HOME, '.dsh', 'profiles', process.env.DSH_PROFILE || 'desktop', 'cordis.patch.yml') }
function log(ctx, msg) { try { ctx.logger?.info?.('[api-cost-viewer] ' + msg) } catch {} }
function num(v, d, lo, hi) { return typeof v === 'number' && isFinite(v) && v >= lo && v <= hi ? v : d }
function readJson(f, def) { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return def } }
function writeJson(f, obj) { try { fs.writeFileSync(f, JSON.stringify(obj, null, 2), 'utf8'); return true } catch { return false } }

function readCfg() {
  const c = readJson(CFG, {})
  return {
    pricePerKwh: num(c.pricePerKwh, DEFAULT_CFG.pricePerKwh, 0, 100),
    defaultPowerW: num(c.defaultPowerW, DEFAULT_CFG.defaultPowerW, 1, 2000),
    defaultSpeed: num(c.defaultSpeed, DEFAULT_CFG.defaultSpeed, 1, 100000),
    defaultPrefillSpeed: num(c.defaultPrefillSpeed, DEFAULT_CFG.defaultPrefillSpeed, 1, 100000),
    otherHardwareW: num(c.otherHardwareW, DEFAULT_CFG.otherHardwareW, 0, 2000),
    powerSource: SOURCES.includes(c.powerSource) ? c.powerSource : 'gpu',
    lhmPort: num(c.lhmPort, DEFAULT_CFG.lhmPort, 1, 65535),
  }
}
function saveCfg(obj) {
  const cur = readCfg()
  const next = {
    pricePerKwh: num(obj.pricePerKwh, cur.pricePerKwh, 0, 100),
    defaultPowerW: num(obj.defaultPowerW, cur.defaultPowerW, 1, 2000),
    defaultSpeed: num(obj.defaultSpeed, cur.defaultSpeed, 1, 100000),
    otherHardwareW: num(obj.otherHardwareW, cur.otherHardwareW, 0, 2000),
    powerSource: obj.powerSource != null && SOURCES.includes(obj.powerSource) ? obj.powerSource : cur.powerSource,
    lhmPort: num(obj.lhmPort, cur.lhmPort, 1, 65535),
  }
  writeJson(CFG, next); return next
}
function readPrices() { return readJson(PRICES, {}) }
function savePrices(obj) {
  const next = { ...readPrices() }
  for (const [k, v] of Object.entries(obj || {})) {
    if (!v || typeof v !== 'object') continue
    next[k] = {}
    if (v.rate != null) next[k].rate = num(v.rate, 0, 0, 100)
    for (const p of ['miss', 'hit', 'out']) if (v[p] != null) next[k][p] = num(v[p], 0, 0, 1e6)
  }
  writeJson(PRICES, next); return next
}

function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '') }
const ALIAS = {
  hy4flash: 'hy4-flash', hy4std: 'hy4', hy4: 'hy4',
  deepseekv41flash: 'deepseek-v4-flash', deepseekv4flash: 'deepseek-v4-flash',
  deepseekflash: 'deepseek-flash', deepseekv4pro: 'deepseek-v4-pro',
  minimaxm41flash: 'minimax-m3.1-flash', minimaxm31flash: 'minimax-m3.1-flash',
  glm54: 'glm-5.4', glm53: 'glm-5.3', glm53flash: 'glm-5.3-flash',
  kikik31pro: 'kimi-k3.1-pro', kimi: 'kimi-k2.8-preview',
  step5: 'step-3.7-flash', step5preview: 'step-3.7-flash',
}

function readTiers() {
  const tiers = []
  try {
    const lines = fs.readFileSync(patchPath(), 'utf8').split('\n')
    const start = lines.findIndex(l => /lastCatalog:\s*$/.test(l))
    if (start < 0) return tiers
    const baseIndent = (lines[start].match(/^(\s*)/) || [])[1].length
    let cur = null
    for (let i = start + 1; i < lines.length; i++) {
      const line = lines[i]
      const indent = (line.match(/^(\s*)/) || [])[1].length
      if (line.trim() && indent <= baseIndent && !/^\s*-\s/.test(line)) break
      const m = line.match(/^\s*-\s*creditMultiplier:\s*([0-9.]+)/)
      if (m) { if (cur && cur.id) tiers.push(cur); cur = { id: '', name: '', rate: parseFloat(m[1]) }; continue }
      if (cur) {
        const id = line.match(/^\s*id:\s*([A-Za-z0-9._\-/:]+)/); if (id) { cur.id = id[1]; continue }
        const nm = line.match(/^\s*name:\s*(.+)$/); if (nm && !cur.name) { cur.name = nm[1].trim().replace(/^["']|["']$/g, ''); continue }
      }
    }
    if (cur && cur.id) tiers.push(cur)
  } catch {}
  const seen = new Map(); for (const t of tiers) seen.set(t.id, t)
  return [...seen.values()].map(t => ({ ...t, free: t.rate === 0 }))
}

function normPrice(p, fx) {
  if (!p || typeof p !== 'object') return null
  const c = p.cny || p
  const g = (...keys) => {
    for (const k of keys) if (typeof c[k] === 'number') return c[k]
    for (const k of keys) if (typeof p[k] === 'number') return p[k] * (p.cny ? 1 : fx)
    return 0
  }
  const miss = g('cacheMiss', 'input'), hit = g('cacheHit', 'cachedInput'), out = g('output')
  if (!miss && !hit && !out) return null
  return { miss, hit, out }
}
function buildPrices(d) {
  const idx = new Map()
  const prices = (d.config && d.config.prices) || {}
  const fx = (d.config && d.config.exchangeRate) || 6.6706
  const put = (name, p) => { const pr = normPrice(p, fx); if (pr) { const k = norm(name); if (!idx.has(k)) idx.set(k, pr) } }
  for (const [n, p] of Object.entries(prices.models || {})) put(n, p)
  for (const [, o] of Object.entries(prices.providers || {})) for (const [m, p] of Object.entries((o && o.models) || {})) put(m, p)
  return idx
}
function tierPrice(tier, idx) {
  const id = norm(tier.id), alias = ALIAS[id]
  for (const t of [id, alias && norm(alias), norm(tier.name)]) { if (t && idx.has(t)) return idx.get(t) }
  for (const [k, v] of idx) if (k && (k.includes(id) || id.includes(k))) return v
  return null
}
function cost(input, output, cache, price) { return price ? (input * price.miss + cache * price.hit + output * price.out) / 1e6 : null }
function mulPrice(price, rate) { return price ? { miss: price.miss * rate, hit: price.hit * rate, out: price.out * rate } : null }

// ---- 四个功耗口径读数 ----
let power = { gpuW: null, gpuUtil: null, cpuUtil: null, sampleAt: 0, source: '默认', localRunning: false, machineW: null, sourceOk: false, sourceMsg: '' }
function localModelRunning() {
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      "(Get-NetTCPConnection -State Listen -EA SilentlyContinue | Where-Object {$_.LocalPort -in 8080,11434,9931}).Count"], { timeout: 2500, encoding: 'utf8' })
    if (parseInt(out.trim(), 10) > 0) return true
  } catch {}
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      "(Get-Process -EA SilentlyContinue | Where-Object {$_.ProcessName -match '^(ollama|llama-server|strata)$'}).Count"], { timeout: 2500, encoding: 'utf8' })
    if (parseInt(out.trim(), 10) > 0) return true
  } catch {}
  return false
}
function readGpuPower(cb) {
  execFile('nvidia-smi', ['--query-gpu=power.draw,utilization.gpu', '--format=csv,noheader'], { timeout: 2500 }, (err, out) => {
    if (!err && out) {
      const m = out.split('\n')[0].match(/([\d.]+)\s*W,\s*([\d.]+)\s*%/)
      if (m) { power.gpuW = parseFloat(m[1]); power.gpuUtil = parseFloat(m[2]); power.source = 'nvidia-smi'; return cb(power.gpuW, true, 'nvidia-smi') }
    }
    cb(null, false, 'nvidia-smi 不可用（无 N 卡或未装驱动）')
  })
}
// LibreHardwareMonitor：Remote Web Server 的 data.json，取 CPU Package + GPU 功耗
function readLhmPower(port, cb) {
  const req = http.get({ host: '127.0.0.1', port, path: '/data.json', timeout: 2500 }, res => {
    let body = ''
    res.on('data', c => { body += c; if (body.length > 2e6) req.destroy() })
    res.on('end', () => {
      try {
        const j = JSON.parse(body)
        let cpu = 0, gpu = 0, found = []
        const walk = n => {
          if (!n || typeof n !== 'object') return
          const t = (n.Text || '').toLowerCase()
          if (n.Value != null && typeof n.Value === 'string') {
            const m = n.Value.match(/([\d.]+)\s*W\b/)
            if (m) {
              const w = parseFloat(m[1])
              if (/cpu package|cpu total|package power/.test(t)) { cpu = Math.max(cpu, w); found.push(n.Text) }
              else if (/gpu core|gpu package|gpu power/.test(t)) { gpu = Math.max(gpu, w); found.push(n.Text) }
            }
          }
          for (const c of (n.Children || [])) walk(c)
        }
        walk(j)
        if (cpu + gpu > 0) cb(cpu + gpu, true, `LHM: CPU ${cpu}W + GPU ${gpu}W`)
        else cb(null, false, 'LHM 已连接但未读到功耗传感器（需在 Options 勾选 CPU/GPU Power 传感器）')
      } catch (e) { cb(null, false, 'LHM data.json 解析失败') }
    })
  })
  req.on('error', () => cb(null, false, `LHM Web 服务未开（端口 ${port}），需在 Options → Remote Web Server → Run`))
  req.on('timeout', () => { req.destroy(); cb(null, false, `LHM 端口 ${port} 超时`) })
}
// HWiNFO64：共享内存 Global\HWiNFO_SENS_SM2，PowerShell + .NET MemoryMappedFile 读 readings
function readHwinfoPower(cb) {
  // 规格：header 44B，signature@0='HWiS'(SiWH LE)，读区段偏移@0x20/0x24/0x28，
  // reading 元素：label@0x0C(128)，type@0(uint32,5=POWER)，unit@0x10C(16)，Value@0x11C(double)
  const ps = `
$ErrorActionPreference='Stop'
try {
  $proc = Get-Process -Name HWiNFO64,HWiNFO32,HWiNFO64A -EA SilentlyContinue
  $mmf = $null
  foreach($nm in @('Global\\HWiNFO_SENS_SM2','Global\\HWiNFO_SENS_SM1')){
    try { $mmf=[System.IO.MemoryMappedFiles.MemoryMappedFile]::OpenExisting($nm,[System.IO.MemoryMappedFiles.MemoryMappedFileRights]::Read); break } catch {}
  }
  if($null -eq $mmf){ if($proc){ Write-Output 'NOSHM' } else { Write-Output 'NA' }; exit }
  $acc=$mmf.CreateViewAccessor(0,44,[System.IO.MemoryMappedFiles.MemoryMappedFileAccess]::Read)
  $sigBytes=New-Object byte[] 4
  [void]$acc.ReadArray(0,$sigBytes,0,4)
  $sigStr=[Text.Encoding]::ASCII.GetString($sigBytes)
  $offRead=$acc.ReadUInt32(0x20); $sizeRead=$acc.ReadUInt32(0x24); $numRead=$acc.ReadUInt32(0x28)
  $acc.Dispose()
  if($sigStr -ne 'HWiS' -or $numRead -le 0 -or $sizeRead -le 0){ $mmf.Dispose(); Write-Output 'NOSHM'; exit }
  $buf=New-Object byte[] $sizeRead
  $stream=$mmf.CreateViewStream($offRead,($sizeRead*$numRead),[System.IO.MemoryMappedFiles.MemoryMappedFileAccess]::Read)
  $sum=0.0
  for($i=0;$i -lt $numRead;$i++){
    [void]$stream.Read($buf,0,$sizeRead)
    $label=[Text.Encoding]::ASCII.GetString($buf,0x0C,[Math]::Min(128,$sizeRead-0x0C)).Trim([char]0)
    $typ=[BitConverter]::ToUInt32($buf,0)
    $val=[BitConverter]::ToDouble($buf,0x11C)
    if($typ -eq 5 -and $val -gt 0 -and $label -match 'CPU Package Power|CPU PPT|System Power|Total System Power|GPU Power'){ $sum+=$val }
  }
  $stream.Dispose(); $mmf.Dispose()
  if($sum -gt 0){ Write-Output ('OK '+$sum.ToString('F1')) } else { Write-Output 'NO' }
} catch { Write-Output 'ERR' }
`
  execFile('powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 3500 }, (err, out) => {
    const s = (out || '').trim()
    if (!err && s.startsWith('OK ')) cb(parseFloat(s.slice(3)), true, 'HWiNFO 共享内存')
    else if (s === 'NO') cb(null, false, 'HWiNFO 已连但未找到功耗传感器（需在 Sensors 里勾选 CPU Package Power / GPU Power）')
    else if (s === 'NOSHM') cb(null, false, 'HWiNFO 已运行但共享内存未建立：请重启 HWiNFO（INI 改动需重启生效；免费版每 12 小时需重开）')
    else if (s === 'NA') cb(null, false, 'HWiNFO 未运行')
    else cb(null, false, 'HWiNFO 共享内存读取失败')
  })
}

function accumulatePower(w, deltaMs) {
  const st = readJson(POW, null) || { buckets: {}, since: Date.now() }
  const now = Date.now()
  const wh = w * deltaMs / 3600000
  for (const k of ['all', new Date(now).toISOString().slice(0, 10)]) st.buckets[k] = (st.buckets[k] || 0) + wh
  if (!st.lastSample || now - st.lastSample < SAMPLE_MS * 3) st.buckets.session = (st.buckets.session || 0) + wh
  else st.buckets.session = wh
  st.lastSample = now
  writeJson(POW, st)
}
function powerWh(range) {
  const st = readJson(POW, { buckets: {}, since: Date.now() })
  const d = new Date()
  if (range === 'all') return st.buckets.all || 0
  if (range === 'today') return st.buckets[d.toISOString().slice(0, 10)] || 0
  if (range === 'session') return st.buckets.session || 0
  if (range === '7d') { let s = 0; for (let i = 0; i < 7; i++) s += st.buckets[new Date(Date.now() - i * 86400000).toISOString().slice(0, 10)] || 0; return s }
  if (range === '30d') { let s = 0; for (let i = 0; i < 30; i++) s += st.buckets[new Date(Date.now() - i * 86400000).toISOString().slice(0, 10)] || 0; return s }
  return 0
}

// 按口径取整机功耗；cb(w, ok, msg)
function readMachineW(cfg, cb) {
  const src = cfg.powerSource
  if (src === 'lhm') return readLhmPower(cfg.lhmPort, cb)
  if (src === 'hwinfo') return readHwinfoPower(cb)
  // gpu / gpuOther 都先读 GPU；gpuOther 再加其他硬件
  return readGpuPower((gpuW, ok, msg) => {
    if (!ok) return cb(null, false, msg)
    const w = src === 'gpuOther' ? gpuW + cfg.otherHardwareW : gpuW
    cb(w, true, src === 'gpuOther' ? `GPU ${gpuW}W + 其他 ${cfg.otherHardwareW}W` : `仅 GPU ${gpuW}W`)
  })
}
function samplePower() {
  if (process.platform !== 'win32') return
  const now = Date.now()
  const delta = power.sampleAt ? now - power.sampleAt : SAMPLE_MS
  power.localRunning = localModelRunning()
  const cfg = readCfg()
  readMachineW(cfg, (w, ok, msg) => {
    power.machineW = w
    power.sourceOk = ok
    power.sourceMsg = msg
    power.otherHardwareW = cfg.otherHardwareW
    if (ok && power.localRunning) accumulatePower(w, delta)
    power.sampleAt = Date.now()
  })
  execFile('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average'], { timeout: 3000 }, (err, out) => {
    if (!err && out) { const n = parseFloat(out.trim()); if (!isNaN(n)) power.cpuUtil = n }
  })
}
// 探测四个口径当前是否可用（供 UI 显示）
function probeSources(cfg, cb) {
  const out = {}
  let pending = 4
  const done = (k, v) => { out[k] = v; if (--pending === 0) cb({ ok: true, sources: out, links: LINKS, current: cfg.powerSource }) }
  readGpuPower((w, ok, msg) => done('gpu', { ok, w, msg, label: '仅 GPU（nvidia-smi）' }))
  readGpuPower((w, ok, msg) => done('gpuOther', { ok, w: ok ? w + cfg.otherHardwareW : null, msg, label: 'GPU + 其他硬件' }))
  readLhmPower(cfg.lhmPort, (w, ok, msg) => done('lhm', { ok, w, msg, label: 'LibreHardwareMonitor', link: LINKS.lhm }))
  readHwinfoPower((w, ok, msg) => done('hwinfo', { ok, w, msg, label: 'HWiNFO64', link: LINKS.hwinfo }))
}

function strataLogLines(modelName) {
  try {
    const dir = path.join(HOME, 'AppData', 'Local', 'Strata', 'install')
    const files = fs.readdirSync(dir).filter(f => f.startsWith('strata-') && (f.endsWith('.log') || f.includes('log.txt')))
    let target = files.find(f => f.includes(modelName.replace(/^qwen4-35b-a3b-/, '')))
    if (!target) target = files.find(f => f.includes('iq4_xs')) || files[0]
    if (!target) return null
    return fs.readFileSync(path.join(dir, target), 'utf8').split('\n').slice(-500)
  } catch { return null }
}
function speedFromLog(modelName) {
  const lines = strataLogLines(modelName)
  if (!lines) return null
  const sp = []
  for (const l of lines) { const m = l.match(/generated in \d+ ms \(([\d.]+) tok\/s\)/); if (m) { const v = parseFloat(m[1]); if (v > 0) sp.push(v) } }
  return sp.length ? sp.reduce((a, b) => a + b, 0) / sp.length : null
}
// Prefill（读取输入 prompt）吞吐，日志形如：read in 6916 ms (2973.6 tok/s)
function prefillSpeedFromLog(modelName) {
  const lines = strataLogLines(modelName)
  if (!lines) return null
  const sp = []
  for (const l of lines) { const m = l.match(/read in \d+ ms \(([\d.]+) tok\/s\)/); if (m) { const v = parseFloat(m[1]); if (v > 0) sp.push(v) } }
  return sp.length ? sp.reduce((a, b) => a + b, 0) / sp.length : null
}
// KV streaming 命中率：日志形如 "KV streaming: 99.08% of 135660 block reads hit VRAM"
// 逐轮账本无本地模型记录时，用最近一次推理的 KV 命中率兜底（非本轮精确值）
function kvHitRateFromLog(modelName) {
  try {
    const dir = path.join(HOME, 'AppData', 'Local', 'Strata', 'install')
    const files = fs.readdirSync(dir).filter(f => f.startsWith('strata-') && (f.endsWith('.log') || f.includes('log.txt')))
    // 严格按模型名匹配，不回退到别的模型日志（ollama 等无对应日志返回 null）
    const target = files.find(f => f.includes(modelName.replace(/^qwen4-35b-a3b-/, '')))
    if (!target) return null
    const lines = fs.readFileSync(path.join(dir, target), 'utf8').split('\n').slice(-500)
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(/KV streaming:\s*([\d.]+)%\s*of\s*\d+\s*block reads hit VRAM/)
      if (m) { const v = parseFloat(m[1]); if (v >= 0 && v <= 100) return Math.round(v * 10) / 10 }
    }
  } catch {}
  return null
}
// 通用命中率：从账本 byProviderModel 汇总该模型的 cacheRead 占比（不依赖具体引擎日志）
function ledgerHitRate(model) {
  try {
    const d = JSON.parse(fs.readFileSync(LEDGER, 'utf8'))
    let input = 0, output = 0, cacheRead = 0, cacheWrite = 0
    for (const day of Object.values(d.days || {})) {
      for (const s of (day.sessions || [])) {
        for (const [full, v] of Object.entries(s.byProviderModel || {})) {
          if (!full.includes(model)) continue
          input += v.input || 0; output += v.output || 0
          cacheRead += v.cacheRead || 0; cacheWrite += v.cacheWrite || 0
        }
      }
    }
    const total = input + output + cacheRead + cacheWrite
    return total > 0 ? Math.round(cacheRead / total * 1000) / 10 : null
  } catch { return null }
}
// 两阶段电费：prefill 按 v_pre 读输入，decode 按 v_dec 生成输出，功率统一用整机 W
// inp/cache/cacheW 属于 prefill（读入），out 属于 decode（生成）
function localElecCost(a, cfg, usedW) {
  const vDec = speedFromLog(a.model) || cfg.defaultSpeed
  const vPre = prefillSpeedFromLog(a.model) || cfg.defaultPrefillSpeed
  const tPre = (a.in + a.cache + a.cacheW) / vPre
  const tDec = a.out / vDec
  return { cost: (usedW * (tPre + tDec) / 3600 / 1000) * cfg.pricePerKwh, vDec, vPre, tPre, tDec }
}

function sliceRange(d, range) {
  const days = d.days || {}
  const allDays = Object.keys(days).sort()
  const agg = {}
  const add = (full, v) => {
    const at = full.indexOf(':')
    const r = agg[full] || (agg[full] = { id: full, provider: full.slice(0, at), model: full.slice(at + 1), input: 0, output: 0, cache: 0, cost: 0 })
    r.input += v.input || 0; r.output += v.output || 0; r.cache += v.cacheRead || 0; r.cost += v.costCny || 0
  }
  if (range === 'all') {
    for (const day of allDays) for (const [full, v] of Object.entries(days[day].byProviderModel || {})) add(full, v)
    return { agg, meta: { label: '全部', sessions: 0 } }
  }
  const sessions = []
  for (const day of allDays) for (const s of (days[day].sessions || [])) sessions.push({ at: s.at, id: s.id, bpm: s.byProviderModel || {}, title: s.title })
  sessions.sort((a, b) => (a.at || 0) - (b.at || 0))
  let picked = []
  const now = Date.now()
  if (range === 'session') { const last = sessions[sessions.length - 1]; if (last) picked = [last] }
  else {
    let cutoff = 0
    if (range === 'today') cutoff = new Date().setHours(0, 0, 0, 0)
    if (range === '7d') cutoff = now - 7 * 86400000
    if (range === '30d') cutoff = now - 30 * 86400000
    picked = sessions.filter(s => (s.at || 0) >= cutoff)
  }
  for (const s of picked) for (const [full, v] of Object.entries(s.bpm)) add(full, v)
  return { agg, meta: { label: { session: '本次', today: '今日', '7d': '7天', '30d': '30天' }[range] || range, sessions: picked.length, sessionId: picked[picked.length - 1]?.id } }
}

function summarize(range) {
  range = RANGES.includes(range) ? range : 'all'
  const cfg = readCfg(), userPrices = readPrices()
  const tiers = readTiers()
  const base = { ok: false, error: '', range, sources: [], tiers: [], matrix: [], totalRow: {}, electricity: [], power: { ...power }, config: cfg, updated: Date.now(), meta: {} }
  if (!fs.existsSync(LEDGER)) return { ...base, error: '账本不存在：' + LEDGER }
  let d
  try { d = JSON.parse(fs.readFileSync(LEDGER, 'utf8')) } catch (e) { return { ...base, error: '账本解析失败：' + e.message } }

  const idx = buildPrices(d)
  const { agg, meta } = sliceRange(d, range)
  const hr = (cache, tok) => tok > 0 ? Math.round(cache / tok * 1000) / 10 : 0
  const sources = Object.values(agg).filter(r => r.cost === 0 && (r.input + r.output + r.cache) > 0)
    .map(r => ({ ...r, tokens: r.input + r.output + r.cache, hitRate: hr(r.cache, r.input + r.output + r.cache) })).sort((a, b) => b.tokens - a.tokens)

  const tierMeta = tiers.map(t => {
    const up = userPrices[t.id] || {}
    const abs = (up.miss != null || up.hit != null || up.out != null) ? { miss: up.miss || 0, hit: up.hit || 0, out: up.out || 0 } : tierPrice(t, idx)
    const rate = up.rate != null ? up.rate : t.rate
    return { ...t, rate, absPrice: abs, ratePrice: mulPrice(abs, rate), custom: !!(up.miss != null || up.rate != null) }
  })
  const matrix = sources.map(s => {
    const cells = {}
    for (const t of tierMeta) cells[t.id] = cost(s.input, s.output, s.cache, t.absPrice)
    return { sourceId: s.id, cells }
  })
  const tot = sources.reduce((a, s) => { a.input += s.input; a.output += s.output; a.cache += s.cache; return a }, { input: 0, output: 0, cache: 0 })
  const totalRow = {}
  for (const t of tierMeta) totalRow[t.id] = cost(tot.input, tot.output, tot.cache, t.absPrice)

  const localProviders = readLocalProviders()
  const gpuW = power.gpuW != null ? power.gpuW : cfg.defaultPowerW
  const usedW = power.machineW != null ? power.machineW : (cfg.powerSource === 'gpuOther' ? gpuW + cfg.otherHardwareW : gpuW)
  const realWh = powerWh(range)
  const realCost = Math.round(realWh / 1000 * cfg.pricePerKwh * 10000) / 10000
  const electricity = sources.filter(s => localProviders.has(s.provider)).map(s => {
    const e = localElecCost({ model: s.model, in: s.input, out: s.output, cache: s.cache, cacheW: 0 }, cfg, usedW)
    const seconds = e.tPre + e.tDec
    return { sourceId: s.id, model: s.model, tokens: s.tokens, speed: Math.round(e.vDec), seconds: Math.round(seconds), cost: Math.round(e.cost * 10000) / 10000, speedFromLog: e.vDec != cfg.defaultSpeed }
  })
  const estCost = Math.round(electricity.reduce((a, e) => a + e.cost, 0) * 10000) / 10000

  const savedReal = {}, savedEst = {}
  for (const t of tierMeta) {
    const api = totalRow[t.id]
    savedReal[t.id] = api == null ? null : Math.round(Math.max(0, api - realCost) * 100) / 100
    savedEst[t.id] = api == null ? null : Math.round(Math.max(0, api - estCost) * 100) / 100
  }

  const round = n => n == null ? null : Math.round(n * 100) / 100
  return {
    ...base, ok: true, meta, tiers: tierMeta,
    sources,
    matrix: matrix.map(m => ({ sourceId: m.sourceId, cells: Object.fromEntries(Object.entries(m.cells).map(([k, v]) => [k, round(v)])) })),
    totalRow: Object.fromEntries(Object.entries(totalRow).map(([k, v]) => [k, round(v)])),
    totalTokens: tot.input + tot.output + tot.cache,
    totalHitRate: hr(tot.cache, tot.input + tot.output + tot.cache),
    power: { ...power, gpuW, otherHardwareW: cfg.otherHardwareW, machineW: usedW, usedW, localRunning: power.localRunning, sourceName: cfg.powerSource, counting: '仅推理中累计' },
    electricity,
    powerReal: { wh: Math.round(realWh * 100) / 100, cost: realCost, savedByTier: savedReal },
    powerEst: { cost: estCost, savedByTier: savedEst },
    links: LINKS,
  }
}

// 从 cost-meter 的 usage-cache 按 turn 精确取本轮 token（与费用插件同源）
function readUsageRecords(sessionId) {
  const root = LEDGER + '.usage-cache'
  try {
    const files = fs.readdirSync(root).filter(x => x.endsWith('.json'))
    // 指定 sessionId 时只认 session 事件 id 精确匹配的那个文件；
    // 匹配不到返回 null（宁缺勿错），绝不退回"第一个文件"——那会用错会话的 seq 导致全变最新
    if (sessionId) {
      for (const f of files) {
        const j = JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'))
        if (!j || !Array.isArray(j.records)) continue
        const sid = (j.records.find(r => r.type === 'session') || {}).id
        if (sid === sessionId) return j.records
      }
      return null
    }
    // 未指定 sessionId（兼容其它调用）：第一个有 records 的文件
    for (const f of files) {
      const j = JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'))
      if (j && Array.isArray(j.records) && j.records.length) return j.records
    }
  } catch {}
  return null
}
function priceEntry(name, prices) {
  const key = norm(name)
  const sum = p => p ? ((p.input || 0) + (p.out || 0) + (p.cachedInput || 0) + (p.cacheMiss || 0)) : 0
  const wrap = p => p && sum(p) > 0 ? { price: p, cny: p.currency === 'CNY' } : null
  for (const [n, p] of Object.entries(prices.models || {})) { const r = wrap(p); if (norm(n) === key && r) return r }
  for (const o of Object.values(prices.providers || {})) for (const [n, p] of Object.entries((o && o.models) || {})) { const r = wrap(p); if (norm(n) === key && r) return r }
  return null
}
function paidPriceFor(model, prices) {
  const raw = priceEntry(model, prices)
  if (raw) return raw
  // free 模型：去 :free 后缀、去 provider 前缀，找对应付费价
  const base = String(model || '').replace(/[-: ]?free$/i, '')
  const cands = [base, base.split('/').pop(), ALIAS[norm(base)]].filter(Boolean)
  for (const c of cands) { const r = priceEntry(c, prices); if (r) return r }
  return null
}
function turnFromCache(startSeq, endSeq, sessionId) {
  if (startSeq == null || endSeq == null) return null
  const records = readUsageRecords(sessionId)
  if (!records) return null
  const start = records.find(r => r.seq === startSeq && r.type === 'turn/start')
  const end = records.find(r => r.seq === endSeq && r.type === 'turn/end')
  if (!start || !end || endSeq < startSeq || start.data?.turn !== end.data?.turn) return null
  let d
  try { d = JSON.parse(fs.readFileSync(LEDGER, 'utf8')) } catch { return null }
  const prices = d.config?.prices || {}
  const fx = d.config?.exchangeRate || 6.6706
  const cfg = readCfg()
  const localProviders = readLocalProviders()
  const rateMap = readModelRateMap()
  const byModel = {}
  for (const r of records) {
    if (r.seq < startSeq || r.seq > endSeq || r.type !== 'assistant/message') continue
    const u = r.data?.usage || {}, src = r.data?.message?.source || {}
    const key = (src.provider || '') + ':' + (src.model || '')
    const a = byModel[key] || (byModel[key] = { provider: src.provider || '', model: src.model || '', in: 0, out: 0, cache: 0, cacheW: 0 })
    a.in += u.inputTokens || 0; a.out += u.outputTokens || 0
    a.cache += u.cacheReadTokens || 0; a.cacheW += u.cacheWriteTokens || 0
  }
  const usedW = power.machineW != null ? power.machineW : ((power.gpuW != null ? power.gpuW : cfg.defaultPowerW) + (cfg.powerSource === 'gpuOther' ? cfg.otherHardwareW : 0))
  // 本轮真实时长：turn/start → turn/end（含注入上下文→思考→回复结束）
  const realSeconds = (end.time && start.time && end.time > start.time) ? (end.time - start.time) / 1000 : null
  // 一个 turn 一个模型；按 token 占比最大的类别确定单一 kind
  const groups = { local: 0, free: 0, paid: 0 }
  const bucket = { local: [], free: [], paid: [] }
  for (const a of Object.values(byModel)) {
    const tok = a.in + a.out + a.cache + a.cacheW
    if (!tok) continue
    const k = classifySource(a.provider, a.model, rateMap, localProviders)
    groups[k] += tok; bucket[k].push(a)
  }
  const kind = Object.keys(groups).reduce((best, k) => groups[k] > groups[best] ? k : best, 'local')
  const chosen = groups[kind] > 0 ? bucket[kind] : []
  let freeTokens = 0, localTokens = 0, paidTokens = 0, freeCost = 0, elecCost = 0, freeCache = 0, localCache = 0, freeTier = null
  for (const a of chosen) {
    const tok = a.in + a.out + a.cache + a.cacheW
    if (kind === 'local') {
      localTokens += tok; localCache += a.cache + a.cacheW
      // 优先用本轮真实时长；缺失退回两阶段估算（prefill 读输入 + decode 生成输出分开算）
      const e = localElecCost(a, cfg, usedW)
      elecCost += realSeconds != null ? (realSeconds / 3600) * usedW / 1000 * cfg.pricePerKwh : e.cost
      continue
    }
    if (kind === 'paid') { paidTokens += tok; continue }
    // free：用付费价换算白嫖金额
    const sum = p => p ? ((p.input || 0) + (p.out || 0) + (p.cachedInput || 0) + (p.cacheMiss || 0)) : 0
    freeTokens += tok; freeCache += a.cache + a.cacheW
    const found = paidPriceFor(a.model, prices)
    const pp = found && found.price
    if (pp && sum(pp) > 0) {
      const miss = pp.cacheMiss != null ? pp.cacheMiss : (pp.input || 0)
      const hit = pp.cacheHit != null ? pp.cacheHit : (pp.cachedInput || 0)
      const out = pp.output || 0
      const factor = found.cny ? 1 : fx
      freeCost += (a.in * miss + a.out * out + (a.cache + a.cacheW) * hit) * factor / 1e6
      freeTier = a.model
    }
  }
  const r4 = n => Math.round(n * 10000) / 10000
  const hr2 = (c, t) => t > 0 ? Math.round(c / t * 1000) / 10 : 0
  const turnModel = chosen[0] || Object.values(byModel)[0] || {}
  let localHitRate = hr2(localCache, localTokens), localHitFromLog = false
  if (kind === 'local' && localTokens === 0) { const kv = kvHitRateFromLog(turnModel.model) ?? ledgerHitRate(turnModel.model); if (kv != null) { localHitRate = kv; localHitFromLog = true } }
  return {
    ok: true, approx: false, source: 'cache', turn: start.data?.turn, kind,
    provider: turnModel.provider || '', model: turnModel.model || '',
    seconds: realSeconds != null ? Math.round(realSeconds) : null,
    freeTokens, localTokens, paidTokens, hasPaid: paidTokens > 0,
    freeCacheTokens: freeCache, localCacheTokens: localCache,
    freeHitRate: hr2(freeCache, freeTokens), localHitRate, localHitFromLog,
    freeCost: freeTokens ? r4(freeCost) : null,
    elecCost: localTokens ? r4(elecCost) : null,
    tier: freeTier, pricePerKwh: cfg.pricePerKwh, machineW: Math.round(usedW),
  }
}

// 用费用插件的权威 service 取单 turn 数据（从会话日志读，完整、固定、自带缓存）
// 软依赖：cm 为空或调用失败都返回 null，由调用方回退到 usage-cache
async function turnFromService(cm, sid, s, e) {
  try {
    if (!cm || typeof cm.getTurnCost !== 'function') return null
    const t = await cm.getTurnCost(sid, s, e)
    if (!t || t.found !== true) return null
    const calls = Array.isArray(t.calls) ? t.calls : []
    const rows = Array.isArray(t.rows) ? t.rows : []
    let d = {}
    try { d = JSON.parse(fs.readFileSync(LEDGER, 'utf8')) } catch {}
    const prices = d.config?.prices || {}
    const fx = d.config?.exchangeRate || 6.6706
    const cfg = readCfg()
    const rateMap = readModelRateMap()
    const localProviders = readLocalProviders()
    const usedW = power.machineW != null ? power.machineW : ((power.gpuW != null ? power.gpuW : cfg.defaultPowerW) + (cfg.powerSource === 'gpuOther' ? cfg.otherHardwareW : 0))
    const firstCall = calls.find(c => c.provider && c.model) || rows.find(r => r.provider && r.model) || {}
    const byModel = {}
    for (const r of rows) {
      const tok = Number(r.tokens) || 0
      if (!tok) continue
      const provider = r.provider || firstCall.provider || ''
      const model = r.model || firstCall.model || ''
      if (!provider || !model) continue
      const key = provider + ':' + model
      const a = byModel[key] || (byModel[key] = { provider, model, in: 0, out: 0, cache: 0, cacheW: 0 })
      const b = r.bucket || ''
      if (b === 'output' || b === 'reasoning') a.out += tok
      else if (b === 'cacheMiss' || b === 'input') a.in += tok
      else a.cache += tok // cacheHit / cacheWrite
    }
    if (!Object.keys(byModel).length) return null
    const groups = { local: 0, free: 0, paid: 0 }
    const bucket = { local: [], free: [], paid: [] }
    for (const a of Object.values(byModel)) {
      const tok = a.in + a.out + a.cache + a.cacheW
      if (!tok) continue
      const k = classifySource(a.provider, a.model, rateMap, localProviders)
      groups[k] += tok; bucket[k].push(a)
    }
    const kind = Object.keys(groups).reduce((best, k) => groups[k] > groups[best] ? k : best, 'local')
    const chosen = groups[kind] > 0 ? bucket[kind] : []
    let freeTokens = 0, localTokens = 0, paidTokens = 0, freeCost = 0, elecCost = 0, freeCache = 0, localCache = 0, freeTier = null
    for (const a of chosen) {
      const tok = a.in + a.out + a.cache + a.cacheW
      if (kind === 'local') {
        localTokens += tok; localCache += a.cache + a.cacheW
        elecCost += localElecCost(a, cfg, usedW).cost
        continue
      }
      if (kind === 'paid') { paidTokens += tok; continue }
      const sum = p => p ? ((p.input || 0) + (p.out || 0) + (p.cachedInput || 0) + (p.cacheMiss || 0)) : 0
      freeTokens += tok; freeCache += a.cache + a.cacheW
      const found = paidPriceFor(a.model, prices)
      const pp = found && found.price
      if (pp && sum(pp) > 0) {
        const miss = pp.cacheMiss != null ? pp.cacheMiss : (pp.input || 0)
        const hit = pp.cacheHit != null ? pp.cacheHit : (pp.cachedInput || 0)
        const out = pp.output || 0
        const factor = found.cny ? 1 : fx
        freeCost += (a.in * miss + a.out * out + (a.cache + a.cacheW) * hit) * factor / 1e6
        freeTier = a.model
      }
    }
    const r4 = n => Math.round(n * 10000) / 10000
    const hr2 = (c, t) => t > 0 ? Math.round(c / t * 1000) / 10 : 0
    let localHitRate = hr2(localCache, localTokens), localHitFromLog = false
    if (kind === 'local' && localTokens === 0) { const kv = kvHitRateFromLog(firstCall.model) ?? ledgerHitRate(firstCall.model); if (kv != null) { localHitRate = kv; localHitFromLog = true } }
    return {
      ok: true, approx: true, source: 'service', turn: null, kind,
      provider: firstCall.provider || '', model: firstCall.model || '', seconds: null,
      freeTokens, localTokens, paidTokens, hasPaid: paidTokens > 0,
      freeCacheTokens: freeCache, localCacheTokens: localCache,
      freeHitRate: hr2(freeCache, freeTokens), localHitRate, localHitFromLog,
      freeCost: freeTokens ? r4(freeCost) : null,
      elecCost: localTokens ? r4(elecCost) : null,
      tier: freeTier, pricePerKwh: cfg.pricePerKwh, machineW: Math.round(usedW),
    }
  } catch { return null }
}

// 读当前 agent 模型（cordis.patch.yml 的 agent-default-model）
function readCurrentModel() {
  try {
    const lines = fs.readFileSync(patchPath(), 'utf8').split('\n')
    const i = lines.findIndex(l => /id:\s*agent-default-model\s*$/.test(l))
    if (i < 0) return null
    const seg = lines.slice(i, i + 12).join('\n')
    const p = (seg.match(/provider:\s*(\S+)/) || [])[1]
    const m = (seg.match(/model:\s*(\S+)/) || [])[1]
    return p && m ? { provider: p, model: m } : null
  } catch { return null }
}

// ---- 通用分类：收费/免费/本地（不硬编码模型名，别人装插件用自己数据同样成立） ----
// 账本 byProviderModel 里 dsh-cost-meter 已算好 costCny，是收费/免费的权威依据
function readModelCostMap(d, sessionId) {
  const map = new Map()
  if (!d || !d.days) return map
  const sessions = []
  for (const day of Object.values(d.days)) for (const s of (day.sessions || [])) sessions.push(s)
  // 指定 session 时只用该 session 的账本（反映当时是否收费），否则退回全局累加
  const picked = sessionId ? sessions.filter(s => s.id === sessionId) : sessions
  for (const s of picked) {
    for (const [full, v] of Object.entries(s.byProviderModel || {})) {
      const e = map.get(full) || { cost: 0, tok: 0 }
      e.cost += v.costCny || 0
      e.tok += (v.input || 0) + (v.output || 0) + (v.cacheRead || 0) + (v.cacheWrite || 0)
      map.set(full, e)
    }
  }
  return map
}
// profile 里 baseURL 指向本机的 provider 视为本地，合并白名单兜底
function readLocalProviders() {
  const set = new Set(['strata', 'ollma', 'ollama', 'locmod', 'mnn', 'lmstudio'])
  try {
    const lines = fs.readFileSync(patchPath(), 'utf8').split('\n')
    for (let i = 0; i < lines.length; i++) {
      const pm = lines[i].match(/^\s{6}([A-Za-z][\w-]*):\s*$/)
      if (!pm) continue
      const seg = lines.slice(i, i + 12).join('\n')
      const bm = seg.match(/baseURL:\s*(\S+)/)
      if (bm && /127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]/.test(bm[1])) set.add(pm[1])
    }
  } catch {}
  return set
}
// profile lastCatalog 里所有模型的 creditMultiplier：model(norm) -> rate
function readModelRateMap() {
  const map = new Map()
  try {
    const lines = fs.readFileSync(patchPath(), 'utf8').split('\n')
    const si = lines.findIndex(l => /lastCatalog:\s*$/.test(l))
    if (si < 0) return map
    const base = (lines[si].match(/^(\s*)/) || [])[1].length
    let curRate = null
    for (let i = si + 1; i < lines.length; i++) {
      const line = lines[i], ind = (line.match(/^(\s*)/) || [])[1].length
      if (line.trim() && ind <= base && !/^\s*-\s/.test(line)) break
      const rm = line.match(/^\s*-\s*creditMultiplier:\s*([0-9.]+)/)
      if (rm) { curRate = parseFloat(rm[1]); continue }
      if (curRate != null) {
        const im = line.match(/^\s*id:\s*([A-Za-z0-9._\-/:]+)/)
        if (im) { map.set(norm(im[1]), curRate); curRate = null }
      }
    }
  } catch {}
  return map
}

// 分类规则：①名字带 free 或 倍率0 → 免费API；②本地 provider → 本地模型；③其余 → 收费API
function classifySource(provider, model, rateMap, localProviders) {
  // ① 免费：模型名含 free 或 creditMultiplier === 0
  if (/free/i.test(model)) return 'free'
  const rate = rateMap.get(norm(model))
  if (rate === 0) return 'free'
  // ② 本地：provider 的 baseURL 指向本机（ollma/strata/locmod/mnn/lmstudio 等）
  if (localProviders.has(provider)) return 'local'
  // ③ 其余（含倍率>0、倍率未知且非本地）→ 收费
  return 'paid'
}

// 从 usage-cache 取最近一个完整 turn 的 seq（用于无 seq 时的 per-turn 回退）
function latestTurnSeq() {
  const records = readUsageRecords()
  if (!records) return null
  const starts = new Map(), ends = []
  for (const r of records) {
    if (r.type === 'turn/start') starts.set(r.data?.turn, r.seq)
    else if (r.type === 'turn/end') ends.push({ turn: r.data?.turn, seq: r.seq, time: r.time || 0 })
  }
  if (!ends.length) return null
  ends.sort((a, b) => b.time - a.time || b.seq - a.seq)
  const last = ends[0]
  const s = starts.get(last.turn)
  if (s == null) return null
  return { start: s, end: last.seq, turn: last.turn }
}

// 本轮白嫖/电费：按 sessionId 近似取本轮 token（账本无 seq，按 session 近似）
function turnSummary(sessionId, start, end, curModel) {
  const cfg = readCfg(), userPrices = readPrices()
  if (!fs.existsSync(LEDGER)) return { ok: false, error: '账本不存在' }
  let d
  try { d = JSON.parse(fs.readFileSync(LEDGER, 'utf8')) } catch (e) { return { ok: false, error: e.message } }
  const all = []
  for (const day of Object.values(d.days || {})) for (const s of (day.sessions || [])) all.push(s)
  if (!all.length) return { ok: false, error: '无会话记录' }
  all.sort((a, b) => (a.at || 0) - (b.at || 0))
  let sess = sessionId ? all.find(s => s.id === sessionId) : null
  // 按当前模型优先选含该模型的最新 session
  if (!sess && curModel && curModel.model) {
    const key = norm(curModel.model)
    const hit = [...all].reverse().find(s => Object.keys(s.byProviderModel || {}).some(full => {
      const m = full.slice(full.indexOf(':') + 1)
      return norm(m) === key || (m || '').includes(curModel.model)
    }))
    if (hit) sess = hit
  }
  if (!sess) sess = all[all.length - 1]

  const idx = buildPrices(d), tiers = readTiers()
  const absOf = t => {
    const up = userPrices[t.id] || {}
    if (up.miss != null || up.hit != null || up.out != null) return { miss: up.miss || 0, hit: up.hit || 0, out: up.out || 0 }
    return tierPrice(t, idx)
  }
  // 最便宜档（按 输入+输出 单价近似排序）
  let cheapest = null, cheapestPrice = null, cheapestVal = Infinity
  for (const t of tiers) {
    const p = absOf(t); if (!p) continue
    const v = (p.miss || 0) + (p.out || 0)
    if (v > 0 && v < cheapestVal) { cheapestVal = v; cheapest = t; cheapestPrice = p }
  }
  const localProviders = readLocalProviders()
  const rateMap = readModelRateMap()
  const usedW = power.machineW != null ? power.machineW : ((power.gpuW != null ? power.gpuW : cfg.defaultPowerW) + (cfg.powerSource === 'gpuOther' ? cfg.otherHardwareW : 0))
  // 账本回退：直接用该 session 的 byProviderModel（反映当时收费状态），不按当前模型过滤
  let entries = Object.entries(sess.byProviderModel || {})
  if (curModel && curModel.model) {
    const key = norm(curModel.model)
    const matched = entries.filter(([full]) => {
      const at = full.indexOf(':'), p = full.slice(0, at), m = full.slice(at + 1)
      return (!curModel.provider || p === curModel.provider) && (norm(m) === key || m.includes(curModel.model))
    })
    if (matched.length) entries = matched
  }
  const parsed = entries.map(([full, v]) => {
    const at = full.indexOf(':'), provider = full.slice(0, at), model = full.slice(at + 1)
    const inp = v.input || 0, out = v.output || 0, cache = v.cacheRead || 0, tok = inp + out + cache
    return { provider, model, inp, out, cache, tok, kind: classifySource(provider, model, rateMap, localProviders) }
  }).filter(x => x.tok > 0)
  // 按 token 占比最大的类别确定单一 kind
  const groups = { local: 0, free: 0, paid: 0 }
  for (const x of parsed) groups[x.kind] += x.tok
  const kind = parsed.length ? Object.keys(groups).reduce((b, k) => groups[k] > groups[b] ? k : b, 'local') : null
  let freeTokens = 0, localTokens = 0, paidTokens = 0, freeCost = 0, elecCost = 0, freeCache = 0, localCache = 0, localModel = ''
  for (const x of parsed) {
    if (x.kind !== kind) continue
    const { inp, out, cache, tok, model } = x
    if (kind === 'local') {
      localTokens += tok; localCache += cache; localModel = model
      elecCost += localElecCost({ model, in: inp, out, cache, cacheW: 0 }, cfg, usedW).cost
    } else if (kind === 'paid') {
      paidTokens += tok
    } else {
      freeTokens += tok; freeCache += cache
      if (cheapestPrice) { const c = cost(inp, out, cache, cheapestPrice); if (c != null) freeCost += c }
    }
  }
  const r4 = n => Math.round(n * 10000) / 10000
  const hr2 = (c, t) => t > 0 ? Math.round(c / t * 1000) / 10 : 0
  let localHitRate = hr2(localCache, localTokens), localHitFromLog = false
  if (kind === 'local' && localTokens === 0) { const kv = kvHitRateFromLog(localModel) ?? ledgerHitRate(localModel); if (kv != null) { localHitRate = kv; localHitFromLog = true } }
  return {
    ok: true, approx: true, sessionId: sess.id, hasSeq: !!(start != null && end != null), kind,
    freeTokens, localTokens, paidTokens, hasPaid: paidTokens > 0,
    freeCacheTokens: freeCache, localCacheTokens: localCache,
    freeHitRate: hr2(freeCache, freeTokens), localHitRate, localHitFromLog,
    freeCost: freeTokens ? r4(freeCost) : null,
    elecCost: localTokens ? r4(elecCost) : null,
    tier: cheapest ? (cheapest.name || cheapest.id) : null,
    pricePerKwh: cfg.pricePerKwh, machineW: Math.round(usedW),
  }
}

function sendJson(res, obj, code) { res.setHeader('Content-Type', 'application/json; charset=utf-8'); if (code) res.statusCode = code; res.end(JSON.stringify(obj)) }
function readBody(req, cb) { let b = ''; req.on('data', c => { b += c; if (b.length > 8192) req.destroy() }); req.on('end', () => { try { cb(JSON.parse(b || '{}')) } catch (e) { cb(null, e) } }) }

export function apply(ctx) {
  let servers = []
  samplePower()
  const timer = setInterval(samplePower, SAMPLE_MS)
  try {
    for (const port of PORTS) {
      const server = http.createServer(async (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method === 'OPTIONS') {
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
          res.statusCode = 204
          res.end()
          return
        }
        const u = (req.url || '').split('?')[0]
        const q = (req.url || '').includes('?') ? new URLSearchParams(req.url.split('?')[1]) : new URLSearchParams()
        if (req.method === 'POST' && u === '/api/config') { readBody(req, o => { if (!o) return sendJson(res, { ok: false, error: 'bad json' }, 400); sendJson(res, { ok: true, config: saveCfg(o) }) }); return }
        if (req.method === 'POST' && u === '/api/prices') { readBody(req, o => { if (!o) return sendJson(res, { ok: false, error: 'bad json' }, 400); sendJson(res, { ok: true, prices: savePrices(o) }) }); return }
        if (u === '/api/cost' || u === '/') { try { sendJson(res, summarize(q.get('range') || 'all')) } catch (e) { sendJson(res, { ok: false, error: String(e), tiers: [], sources: [], matrix: [], totalRow: {}, electricity: [] }) } return }
        if (u === '/api/power') { return sendJson(res, { ok: true, power: { ...power }, wh: { all: powerWh('all'), today: powerWh('today'), session: powerWh('session') } }) }
        if (u === '/api/power/sources') { return probeSources(readCfg(), r => sendJson(res, r)) }
        // 诊断端点：确认 costMeter service 在运行态是否可用（重启后第一个要验证的）
        if (u === '/api/diag') {
          let cm = null, cmType = 'null'
          try { cm = ctx.get('costMeter'); cmType = cm ? typeof cm.getTurnCost : 'no-method' } catch (e) { cmType = 'err:' + String(e).slice(0, 60) }
          return sendJson(res, { ok: true, ver: 'v16', costMeter: cmType, ports: PORTS, defaultPrefillSpeed: readCfg().defaultPrefillSpeed })
        }
        if (u === '/api/turn') {
          try {
            const sid = q.get('sessionId')
            const s = q.get('start') != null ? Number(q.get('start')) : null
            const e = q.get('end') != null ? Number(q.get('end')) : null
            if (!sid || s == null || e == null) { sendJson(res, { ok: false, error: 'need sessionId/start/end' }); return }
            // 优先用费用插件的权威 service（从会话日志读，完整固定）；失败回退 usage-cache
            let cm = null
            try { cm = ctx.get('costMeter') } catch {}
            let result = await turnFromService(cm, sid, s, e)
            if (result) result.scope = 'service'
            else {
              result = turnFromCache(s, e, sid)
              if (result) result.scope = 'cache'
            }
            if (result) {
              result.ver = 'v16'
              sendJson(res, result)
            } else sendJson(res, { ok: false, error: 'turn not found' })
          } catch (err) { sendJson(res, { ok: false, error: String(err) }) }
          return
        }
        res.statusCode = 404; res.end('not found')
      })
      server.on('error', () => {})
      server.listen(port, '127.0.0.1', () => log(ctx, '白嫖/电费换算服务已启动: http://127.0.0.1:' + port))
      servers.push(server)
    }
    log(ctx, '已加载 v6（四口径功耗），账本=' + LEDGER)
  } catch (e) { log(ctx, '初始化失败: ' + e.message) }
  ctx.effect(() => () => { clearInterval(timer); for (const s of servers) { try { s.close() } catch {} } }, 'api-cost-viewer: cleanup')
}
