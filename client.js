window.__ModuleLoader__.load({
  id: '@local/dsh-api-cost-viewer',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect } = React

    const NS = 'api-cost'
    const PORTS = [18237, 18238, 18239]
    let hitPort = null  // 记住命中的端口，避免每条徽标都试3个端口导致切窗口卡顿
    const RANGES = [
      { id: 'session', label: '本次' }, { id: 'today', label: '今日' },
      { id: '7d', label: '7天' }, { id: '30d', label: '30天' }, { id: 'all', label: '全部' },
    ]
    const TABS = [
      { id: 'overview', label: '概览' }, { id: 'matrix', label: '白嫖/电费换算' },
      { id: 'power', label: '电费对比' }, { id: 'prices', label: '价格设置' },
      { id: 'badge', label: '徽标说明' },
    ]
    const POWER_SOURCES = [
      { id: 'gpu', label: '仅 GPU' }, { id: 'gpuOther', label: 'GPU+其他硬件' },
      { id: 'lhm', label: 'LibreHardwareMonitor' }, { id: 'hwinfo', label: 'HWiNFO64' },
    ]
    const LINKS = {
      lhm: 'https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases/tag/v0.9.6',
      hwinfo: 'https://dappcdn.com/download/utilities/hwinfo',
    }
    const CHANGELOG = [
      'v1 · 12-08 03:58 · 单值换算：把本地/免费 token 按对应付费单价算出「若付费要花多少」',
      'v2 · 12-08 04:10 · 换算矩阵：行=本地模型/免费API，列=各收费档位，附全部合计',
      'v3 · 12-08 05:00 · 双口径单价(绝对/参考) + 本地电费估算 + 电价可设置',
      'v4 · 12-08 05:09 · 四个页面 + 本次/今日/7天/30天/全部区间 + 实时功耗采样 + API 单价与倍率自定义',
      'v5 · 12-08 06:04 · 整机功耗(GPU+其他硬件可设) + 全部 18 档位收录',
      'v6 · 12-08 06:16 · 功耗四口径自选：仅GPU / GPU+其他 / LibreHardwareMonitor / HWiNFO64，自动检测接口是否就绪',
      'v7 · 12-08 08:20 · 每轮对话下显示本轮白嫖/本轮电费徽标（挂 assistant-actions，与费用插件共存不冲突）',
      'v8 · 12-08 08:43 · 缓存命中纳入显示（矩阵命中列+徽标命中率，统一用账本 cacheRead 口径）',
      'v9 · 12-08 09:15 · 付费轮徽标改为「付费API·不计算」+ 概览补数据来源依赖说明 + 本轮改用 usage-cache 精确切片',
      'v10 · 12-08 11:50 · 徽标改走费用插件权威接口 getTurnCost（从会话日志精确切 turn，历史徽标也能显示）',
      'v11 · 12-08 12:00 · 单端口命中 + 新回复延迟重试，切窗口不再卡、新回复徽标自动出现',
      'v12 · 12-08 12:40 · 电费改两阶段公式（prefill 读输入 + decode 生成输出分开算），35b 虚高降约 18 倍',
      'v13 · 12-08 13:00 · 本地命中率改用 KV streaming 口径，非本轮精确值带「~」标记',
      'v14 · 12-08 13:20 · 命中率通用化（KV 日志→账本→0 兜底，适配所有引擎），本地 provider 从 profile 自动识别',
      'v15 · 12-08 13:35 · 新增「徽标说明」页，概览补实现历程',
      'v16 · 12-08 13:48 · 迭代编号重排对齐运行版本，README 增加实现历程，全量同步发布',
    ]

    function fmtMoney(n, digits) {
      if (n === null || n === undefined) return '—'
      if (n === 0) return '¥0'
      const d = digits != null ? digits : (n < 0.01 ? 4 : 2)
      return '¥' + n.toFixed(d)
    }
    function fmtTok(n) {
      if (!n) return '0'
      if (n >= 1e8) return (n / 1e8).toFixed(2) + '亿'
      if (n >= 1e4) return (n / 1e4).toFixed(0) + '万'
      return String(n)
    }
    function priceStr(p) { return p ? `${p.miss}/${p.hit}/${p.out}` : '无价' }

    async function api(path, opts) {
      for (const port of PORTS) {
        try {
          const r = await fetch('http://127.0.0.1:' + port + path, Object.assign({ cache: 'no-store' }, opts || {}))
          const j = await r.json()
          if (j && j.ok !== false) return j
        } catch (e) {}
      }
      return null
    }
    const getCost = range => api('/api/cost?range=' + range)
    const getSources = () => api('/api/power/sources')
    const post = (p, o) => api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) })

    function CostApp() {
      const [tab, setTab] = useState('overview')
      const [range, setRange] = useState('all')
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(true)
      const [priceInput, setPriceInput] = useState('')
      const [otherWInput, setOtherWInput] = useState('')
      const [editPrices, setEditPrices] = useState({})
      const [flash, setFlash] = useState('')
      const [sourceProbe, setSourceProbe] = useState(null)

      useEffect(() => {
        let alive = true
        const load = async () => {
          const j = await getCost(range)
          if (!alive) return
          if (j) { setData(j); setError(''); if (j.config && document.activeElement?.type !== 'number') { setPriceInput(String(j.config.pricePerKwh)); setOtherWInput(String(j.config.otherHardwareW ?? 0)) } }
          else setError('本地换算服务未启动')
          setLoading(false)
        }
        const probe = async () => { const p = await getSources(); if (alive && p) setSourceProbe(p) }
        load(); probe()
        const timer = setInterval(() => { load(); probe() }, 15000)
        return () => { alive = false; clearInterval(timer) }
      }, [range])

      const doFlash = m => { setFlash(m); setTimeout(() => setFlash(''), 1500) }
      const savePrice = async () => {
        const v = parseFloat(priceInput)
        if (isNaN(v) || v < 0 || v > 100) { setError('电价需为 0~100'); return }
        const w = parseFloat(otherWInput)
        if (isNaN(w) || w < 0 || w > 2000) { setError('其他硬件功耗需为 0~2000'); return }
        const r = await post('/api/config', { pricePerKwh: v, otherHardwareW: w })
        if (r) { doFlash('已保存'); setData(await getCost(range)) } else setError('保存失败')
      }
      const savePrices = async () => {
        const r = await post('/api/prices', editPrices)
        if (r) { doFlash('价格已保存'); setData(await getCost(range)); setEditPrices({}) } else setError('保存失败')
      }
      const setSource = async id => {
        const r = await post('/api/config', { powerSource: id })
        if (r) { doFlash('功耗口径已切换'); setData(await getCost(range)); const p = await getSources(); if (p) setSourceProbe(p) }
        else setError('切换失败')
      }

      const s = {
        wrap: { padding: '8px 2px 20px', color: 'var(--dsw-alias-fg-default, inherit)', fontSize: 13 },
        tabs: { display: 'flex', gap: 4, borderBottom: '1px solid var(--dsw-alias-border-subtle, #444)', marginBottom: 14, flexWrap: 'wrap' },
        tab: { padding: '7px 14px', cursor: 'pointer', borderRadius: '6px 6px 0 0', border: 'none', background: 'transparent', color: 'inherit', opacity: 0.6 },
        tabOn: { padding: '7px 14px', cursor: 'pointer', borderRadius: '6px 6px 0 0', border: 'none', background: 'var(--dsw-alias-bg-subtle, #2a2a2a)', color: 'inherit', fontWeight: 600, opacity: 1 },
        h2: { fontSize: 17, fontWeight: 600, margin: '0 0 8px' },
        h3: { fontSize: 14, fontWeight: 600, margin: '16px 0 8px' },
        intro: { opacity: 0.65, margin: '0 0 10px', lineHeight: 1.6 },
        note: { fontSize: 11, opacity: 0.5, margin: '6px 0', lineHeight: 1.5 },
        row: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 },
        rng: { padding: '4px 11px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-subtle, #555)', background: 'transparent', color: 'inherit', cursor: 'pointer' },
        rngOn: { padding: '4px 11px', borderRadius: 6, border: 'none', background: '#2f7d5b', color: '#fff', cursor: 'pointer' },
        box: { padding: '12px 14px', borderRadius: 10, background: 'var(--dsw-alias-bg-subtle, #1a1a1a)', border: '1px solid var(--dsw-alias-border-subtle, #333)', marginBottom: 12 },
        big: { fontSize: 20, fontWeight: 700, color: '#4ec27f' },
        scroll: { width: '100%', overflowX: 'auto' },
        table: { borderCollapse: 'collapse', fontSize: 12, minWidth: '100%' },
        th: { textAlign: 'left', padding: '7px 9px', borderBottom: '1px solid var(--dsw-alias-border-subtle, #444)', opacity: 0.65, fontWeight: 500, whiteSpace: 'nowrap' },
        num: { textAlign: 'right' },
        td: { padding: '7px 9px', borderBottom: '1px solid var(--dsw-alias-border-subtle, #333)', whiteSpace: 'nowrap' },
        tdn: { padding: '7px 9px', borderBottom: '1px solid var(--dsw-alias-border-subtle, #333)', whiteSpace: 'nowrap', textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
        total: { background: 'var(--dsw-alias-bg-subtle, #233)', fontWeight: 700 },
        green: { color: '#4ec27f' },
        dim: { opacity: 0.4 },
        tag: { fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'var(--dsw-alias-bg-subtle, #333)', marginLeft: 5 },
        sub: { fontSize: 10, opacity: 0.45, display: 'block' },
        input: { width: 76, padding: '4px 7px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-subtle, #555)', background: 'transparent', color: 'inherit' },
        btn: { padding: '5px 14px', borderRadius: 6, border: 'none', cursor: 'pointer', background: '#2f7d5b', color: '#fff' },
        err: { padding: 12, border: '1px solid #a33', borderRadius: 8, color: '#e88', marginBottom: 10 },
        flash: { color: '#4ec27f', fontSize: 12 },
      }

      const rangeRow = h('div', { style: s.row },
        ...RANGES.map(r => h('button', { key: r.id, style: range === r.id ? s.rngOn : s.rng, onClick: () => setRange(r.id) }, r.label))
      )

      // 功耗口径选择器（四口径）+ 就绪状态
      const curSrc = data?.config?.powerSource || 'gpu'
      const probe = sourceProbe?.sources || {}
      const sourceRow = h('div', null,
        h('div', { style: s.note }, '功耗口径（选一个，整机功耗按它读取）：'),
        h('div', { style: s.row },
          ...POWER_SOURCES.map(src => {
            const st = probe[src.id]
            const on = curSrc === src.id
            const ready = st ? st.ok : null
            return h('button', { key: src.id, style: on ? s.rngOn : s.rng, onClick: () => setSource(src.id) },
              src.label + (ready === true ? ' ✓' : ready === false ? ' (未就绪)' : '')
            )
          })
        ),
        ...POWER_SOURCES.map(src => {
          const st = probe[src.id]
          if (!st || st.ok) return null
          return h('div', { key: src.id, style: s.note },
            `${src.label}：${st.msg}` + (st.link ? h('a', { href: st.link, target: '_blank', style: { color: '#4ec27f', marginLeft: 6 } }, '下载/说明') : null)
          )
        })
      )

      // 概览里的"更精确电费"说明卡
      const preciseCard = h('div', { style: s.box },
        h('div', { style: s.note }, '想要更精确的电费？建议直接用 LibreHardwareMonitor（LHM）——本机已装好、Web 服务已开、能读到整机功耗、无时间限制。在「价格设置」把口径切到 LibreHardwareMonitor 即可'),
        h('div', { style: s.note },
          'LibreHardwareMonitor（免费开源，需开 Remote Web Server）：',
          h('a', { href: LINKS.lhm, target: '_blank', style: { color: '#4ec27f', marginLeft: 6 } }, '下载 v0.9.6')
        ),
        h('div', { style: s.note }, 'HWiNFO64 口径已保留，但本机用不了：进程在跑却没建立共享内存段（Shared Memory Support 没真正生效，免费版还有 12 小时限制）。别折腾它了，直接用 LHM；你若找到可用的版本/配置，可以让 agent 接入，插件会自动探测并读取'),
        h('div', { style: s.note },
          'HWiNFO64 下载：',
          h('a', { href: LINKS.hwinfo, target: '_blank', style: { color: '#4ec27f', marginLeft: 6 } }, '下载')
        ),
        h('div', { style: s.note }, '微星小飞机(MSI Afterburner)只提供 GPU 功耗、没有整机功耗，和 nvidia-smi 重复，故未接入。'),
        h('div', { style: s.note }, 'EN: Want more power interfaces? You can ask your own AI agent to add them for your machine. The host layer has four pluggable readers (gpu / gpuOther / lhm / hwinfo); just add a new read*Power() function, register it in SOURCES and powerSource, and the UI will detect and show it automatically.')
      )

      // 资源占用说明
      const resourceCard = h('div', { style: s.box },
        h('h3', { style: { ...s.h3, marginTop: 0 } }, '资源占用'),
        h('div', { style: s.note }, '插件没有独立进程，随 DSH 一起运行，不会多开一个常驻进程。'),
        h('div', { style: s.note }, '插件文件约 46 KB（index.js 23 KB + client.js 21 KB + 配置/图标/文档），运行数据（配置/价格/功耗累计）不到 1 KB。'),
        h('div', { style: s.note }, '运行时只做本地文件读取、回环 HTTP（127.0.0.1）与每 3 秒一次 nvidia-smi 采样，开销极小，内存并入 DSH 主进程、无法单独计量。'),
        h('div', { style: s.note }, '只读账本、不联网、数据全部留在本机。'),
      )

      // 数据来源与依赖说明
      const depCard = h('div', { style: s.box },
        h('h3', { style: { ...s.h3, marginTop: 0 } }, '数据来源与依赖'),
        h('div', { style: s.note }, '本插件的数据来自 dsh-cost-meter（第三方插件，作者 Han-1413141，MIT 许可），账本 ledger.json 与本轮切片用的 usage-cache 都由它产出维护。没装它，本插件就没有数据来源。'),
        h('div', { style: s.note },
          '仓库：',
          h('a', { href: 'https://github.com/Han-1413141/dsh-cost-meter', target: '_blank', style: { color: '#4ec27f', marginLeft: 6 } }, 'Han-1413141/dsh-cost-meter')
        ),
        h('div', { style: s.note }, '换算与电费对比是本插件自己的算法，和费用插件显示的本轮费用互不干扰，两者在对话下方共存。'),
      )

      // ---- 页面内容 ----
      let content
      // 徽标说明是纯静态页，不依赖账本数据，放最前保证服务未启动时也能看
      if (tab === 'badge') {
        content = h('div', null,
          h('h2', { style: s.h2 }, '对话徽标说明'),
          h('div', { style: s.intro }, '徽标出现在每条 assistant 回复下方，说明这一轮用的模型是怎么计费或换算的。只看这一轮，切换模型或窗口都不会变。'),

          h('h3', { style: s.h3 }, '三种徽标'),
          h('div', { style: s.box },
            h('div', { style: { ...s.note, fontWeight: 600, opacity: 0.8 } }, '免费 API → 本轮白嫖 ¥X · 命中Y%'),
            h('div', { style: s.note }, '把本轮消耗的 token，按最便宜的付费档单价换算成「如果这是付费 API 要花多少钱」。命中 Y% 是缓存命中占比。显示 ¥0 不一定是没消耗，也可能是换算结果为 0 或该模型没配付费价。')
          ),
          h('div', { style: s.box },
            h('div', { style: { ...s.note, fontWeight: 600, opacity: 0.8 } }, '本地模型 → 本轮电费 ¥Y · 命中Z%'),
            h('div', { style: s.note }, '按两阶段算推理时长再乘整机功耗与电价：prefill（读入你的输入和上下文）+ decode（生成回复）。有 turn 的真实起止时间时优先用真实时长，取不到才用日志速度估算，所以是接近真实的估值。')
          ),
          h('div', { style: s.box },
            h('div', { style: { ...s.note, fontWeight: 600, opacity: 0.8 } }, '付费 API → 付费API · 不计算'),
            h('div', { style: s.note }, '这一轮已按真实单价计费，插件不做换算，只标明它是付费调用。')
          ),

          h('h3', { style: s.h3 }, '命中率与「~」标记'),
          h('div', { style: s.box },
            h('div', { style: s.note }, '命中率 = 缓存读取 token ÷ 本轮总 token，表示有多少输入是从缓存读的。'),
            h('div', { style: s.note }, '命中率后面带「~」表示这是近似值，不是本轮精确值：Strata 用 KV streaming 日志最近一次读数（日志没有时间戳，无法对应到单轮）；其他引擎用账本里该模型的汇总命中率（账本没有逐轮本地记录）。'),
            h('div', { style: s.note }, '显示 0 表示这个引擎不向账本报告缓存数据（如 ollama / locmod / m-seek），不是插件算错。')
          ),

          h('h3', { style: s.h3 }, '为什么每条徽标固定不变'),
          h('div', { style: s.box },
            h('div', { style: s.note }, '徽标按「会话 ID + 本轮起止 seq」精确取数，所以切换模型或来回翻窗口时，每条都保留它当时那一轮的模型与数值，不会串台。'),
            h('div', { style: s.note }, '数据优先来自费用插件的权威接口 getTurnCost（直接读会话日志），取不到才回退本机 usage-cache；两者都没有就不显示，不拿别的轮次乱填。'),
            h('div', { style: s.note }, '新回复结算落盘后，最新那条徽标会自动出现（有短暂延迟重试兜底）。')
          ),

          h('h3', { style: s.h3 }, '鼠标悬停看详情'),
          h('div', { style: s.box },
            h('div', { style: s.note }, '把鼠标停在徽标上，会显示版本、数据来源、provider:model、分类、三类 token 分布、命中 token 明细。'),
            h('div', { style: s.note }, '徽标是估算参考，准确的消费金额以费用插件显示的本轮费用为准。')
          )
        )
      }
      else if (loading) content = h('p', { style: s.intro }, '正在读取账本…')
      else if (error) content = h('div', { style: s.err }, error)
      else if (!data || !data.ok) content = h('div', { style: s.err }, (data && data.error) || '无数据')
      else if (tab === 'overview') {
        const p = data.power || {}
        content = h('div', null,
          h('h2', { style: s.h2 }, '概览'),
          h('div', { style: { ...s.box, border: '1px solid #4ec27f', background: 'rgba(78,194,127,0.08)', fontWeight: 600 } },
            '✨ 本插件完全由主人 M 许愿，鲸鲸小 M 负责实现',
            h('div', { style: { ...s.note, fontWeight: 400, marginTop: 4 } }, '白嫖api/本地模型电费换算付费对比'),
            h('div', { style: { ...s.note, fontWeight: 400, marginTop: 4 } },
              '仓库：',
              h('a', { href: 'https://github.com/Meliodas941-git/dsh-api-cost-viewer', target: '_blank', style: { color: '#4ec27f' } }, 'Meliodas941-git/dsh-api-cost-viewer'),
              ' · 觉得有用请给仓库点个 ⭐')),
          h('div', { style: s.box },
            h('div', { style: s.row },
              h('div', null, h('div', { style: s.big }, fmtMoney(data.totalRow ? Math.min(...Object.values(data.totalRow).filter(v => v != null && v > 0)) : 0)), h('div', { style: s.note }, '最便宜档位换算(全部)')),
              h('div', null, h('div', { style: s.big }, fmtMoney(data.powerReal?.cost, 4)), h('div', { style: s.note }, '实测电费(运行后采样)')),
              h('div', null, h('div', { style: s.big }, fmtMoney(data.powerEst?.cost, 4)), h('div', { style: s.note }, '估算电费(历史token)')),
              h('div', null, h('div', { style: s.big }, fmtTok(data.totalTokens)), h('div', { style: s.note }, '免费/本地 token 合计')),
            ),
            h('div', { style: s.note }, '实测与估算口径不同(实测时段包含在历史token里)，不相加，各自独立对比'),
            h('div', { style: s.note }, `GPU ${p.gpuW != null ? p.gpuW.toFixed(1) + 'W' : '未监测'} · CPU ${p.cpuUtil != null ? p.cpuUtil.toFixed(0) + '%' : '—'}(参考) · 电价 ¥${data.config?.pricePerKwh}/度 · ${p.localRunning ? '本地推理中' : '本地空闲'}`),
          ),
          sourceRow,
          preciseCard,
          resourceCard,
          depCard,
          h('h3', { style: s.h3 }, '功能'),
          h('div', { style: s.intro },
            '把本机本地模型和免费 API 消耗的 token，按各家收费 API 的单价换算成"若付费会花多少钱"，并估算本地电费做对比。数据全部读自本机账本，自动适配当前电脑的配置。',
            h('div', { style: s.note }, '每条回复下方徽标的含义与近似口径，见 ',
              h('a', { href: '#', onClick: e => { e.preventDefault(); setTab('badge') }, style: { color: '#4ec27f', cursor: 'pointer' } }, '「徽标说明」页'))),
          h('h3', { style: s.h3 }, '实现历程'),
          h('div', { style: s.box },
            h('div', { style: s.note }, '徽标一度不显示、切窗口还卡：根因是只读了费用插件不完整的缓存（有淘汰上限、只在读过该会话时才生成）。改成优先调费用插件的权威接口直接读会话日志，按「会话ID+本轮起止seq」精确切片；取不到才回退缓存，再没有就不显示。同时改为单端口命中 + 新回复延迟重试，卡顿和串台一并解决。'),
            h('div', { style: s.note }, '本地模型电费虚高约 18 倍：根因是把输入和输出 token 全按 decode（生成）速度算时长，把 prefill（读输入/上下文）当成了慢速生成。改成两阶段——输入按 prefill 速度、输出按 decode 速度，有 turn 真实起止时间时优先用真实时长。'),
            h('div', { style: s.note }, '本地徽标命中率恒为 0：账本没有本地模型的逐轮缓存记录。改成 KV streaming 日志 → 账本汇总 → 0 的兜底链，近似值带「~」标注，诚实区分精确值与估算。'),
            h('div', { style: s.note }, '通用性：不硬编码引擎名，本地 provider 从 profile 的 baseURL 自动识别，命中率走账本通用口径，别的模型/引擎也能正常显示。'),
            h('div', { style: s.note }, '走过的弯路：有几次「验证通过但实际还是不对」，最后靠加诊断端点实测运行态才定位到真正根因——光靠模拟数据验证不够。')
          ),
          h('h3', { style: s.h3 }, '迭代日志'),
          ...CHANGELOG.map(c => h('div', { key: c, style: s.note }, c)),
        )
      } else if (tab === 'matrix') {
        const tiers = data.tiers || []
        const cellById = {}; for (const m of (data.matrix || [])) cellById[m.sourceId] = m.cells
        const head = h('tr', null,
          h('th', { style: s.th }, '免费/本地源'), h('th', { style: { ...s.th, ...s.num } }, 'Token'),
          h('th', { style: { ...s.th, ...s.num } }, '命中'),
          ...tiers.map(t => h('th', { key: t.id, style: { ...s.th, ...s.num } },
            t.name + ' ×' + t.rate + (t.free ? ' (免费档)' : ''), h('span', { style: s.sub }, '绝对 ' + priceStr(t.absPrice)), h('span', { style: s.sub }, '参考 ' + priceStr(t.ratePrice))
          )))
        const rows = (data.sources || []).map(src => h('tr', { key: src.id },
          h('td', { style: s.td }, String(src.model).slice(0, 36), h('span', { style: s.tag }, ['strata','ollma','ollama','locmod','mnn'].includes(src.provider) ? '本地' : '免费')),
          h('td', { style: s.tdn }, fmtTok(src.tokens)),
          h('td', { style: s.tdn }, `${src.hitRate ?? 0}%`, h('span', { style: s.sub }, fmtTok(src.cache || 0))),
          ...tiers.map(t => h('td', { key: t.id, style: { ...s.tdn, ...(cellById[src.id]?.[t.id] == null ? s.dim : s.green) } }, fmtMoney(cellById[src.id]?.[t.id])))
        ))
        const total = h('tr', { style: s.total },
          h('td', { style: s.td }, `全部合计 · ${data.meta?.label || ''}`), h('td', { style: s.tdn }, fmtTok(data.totalTokens)),
          h('td', { style: s.tdn }, `${data.totalHitRate ?? 0}%`),
          ...tiers.map(t => h('td', { key: t.id, style: { ...s.tdn, ...s.green } }, fmtMoney(data.totalRow?.[t.id])))
        )
        content = h('div', null,
          h('h2', { style: s.h2 }, '白嫖/电费换算'),
          h('p', { style: s.note }, '单元格=若走该收费 API 的花费。绝对=账本实付口径(金额用它)，参考=绝对×倍率(仅标识)。' + (data.meta?.sessions ? ` 本次统计 ${data.meta.sessions} 个会话` : '')),
          rangeRow,
          h('div', { style: s.scroll }, h('table', { style: s.table }, h('thead', null, head), h('tbody', null, ...rows, total))),
        )
      } else if (tab === 'power') {
        const real = data.powerReal || {}, est = data.powerEst || {}
        const p = data.power || {}
        const elec = data.electricity || []
        const cheapestApi = data.totalRow ? Math.min(...Object.values(data.totalRow).filter(v => v != null && v > 0)) : 0
        content = h('div', null,
          h('h2', { style: s.h2 }, '电费对比'),
          rangeRow,
          sourceRow,
          h('div', { style: s.box },
            h('div', { style: s.row },
              h('div', null, h('div', { style: s.big }, fmtMoney(real.cost, 4)), h('div', { style: s.note }, `实测电费 (${(real.wh||0).toFixed(1)} 瓦时)`)),
              h('div', null, h('div', { style: s.big }, fmtMoney(est.cost, 4)), h('div', { style: s.note }, '估算电费 (历史token)')),
              h('div', null, h('div', { style: s.big }, fmtMoney(cheapestApi)), h('div', { style: s.note }, '最便宜档位API价')),
            ),
            h('div', { style: s.note }, `当前口径：${(POWER_SOURCES.find(x => x.id === curSrc) || {}).label || curSrc} · 整机功耗 ${p.machineW != null ? p.machineW.toFixed(0)+'W' : '—'}${p.sourceMsg ? ' (' + p.sourceMsg + ')' : ''} · CPU ${p.cpuUtil != null ? p.cpuUtil.toFixed(0)+'%' : '—'}(参考) · 电价 ¥${data.config?.pricePerKwh}/度`),
            h('div', { style: s.note }, `电费公式：整机W ÷ 1000 × 电价(元/度) × 运行小时，1度=1kWh。仅在推理中累计，挂载模型但不推理不计费。`),
            h('div', { style: s.note }, '实测与估算口径不同(实测时段包含在历史token里)，不相加，各自独立对比。选 LHM/HWiNFO 时直接读软件给的整机功耗，不再用 GPU+其他硬件。'),
          ),
          elec.length ? h('div', { style: s.scroll }, h('table', { style: s.table },
            h('thead', null, h('tr', null, h('th', { style: s.th }, '本地模型'), h('th', { style: { ...s.th, ...s.num } }, 'Token'), h('th', { style: { ...s.th, ...s.num } }, '速度'), h('th', { style: { ...s.th, ...s.num } }, '估算耗时'), h('th', { style: { ...s.th, ...s.num } }, '估算电费'))),
            h('tbody', null, ...elec.map(e => h('tr', { key: e.sourceId },
              h('td', { style: s.td }, String(e.model).slice(0, 32), h('span', { style: s.tag }, e.speedFromLog ? '日志速度' : '默认速度')),
              h('td', { style: s.tdn }, fmtTok(e.tokens)), h('td', { style: s.tdn }, e.speed + ' tok/s'),
              h('td', { style: s.tdn }, (e.seconds/60).toFixed(1) + ' 分'), h('td', { style: { ...s.tdn, ...s.green } }, fmtMoney(e.cost, 4))
            )))
          )) : null,
          h('h3', { style: s.h3 }, '电费 vs 各 API（实测 / 估算 分开）'),
          h('div', { style: s.box }, ...(data.tiers || []).slice().sort((a,b) => (data.totalRow[a.id]||1e9)-(data.totalRow[b.id]||1e9)).slice(0,4).map(t =>
            h('div', { style: { marginBottom: 8 } },
              h('div', { style: { fontWeight: 600, marginBottom: 2 } }, `${t.name} ×${t.rate} — 全部走付费 ${fmtMoney(data.totalRow?.[t.id])}`),
              h('div', { style: s.note }, `实测: 电费 ${fmtMoney(real.cost,4)} ｜ 省 ${fmtMoney(real.savedByTier?.[t.id])}`),
              h('div', { style: s.note }, `估算: 电费 ${fmtMoney(est.cost,4)} ｜ 省 ${fmtMoney(est.savedByTier?.[t.id])}`)
            )
          )),
        )
      } else if (tab === 'prices') {
        const tiers = data.tiers || []
        const pv = id => editPrices[id] || {}
        content = h('div', null,
          h('h2', { style: s.h2 }, '价格设置'),
          h('div', { style: s.box },
            h('div', { style: s.note }, '功耗口径（四选一）：'),
            sourceRow,
          ),
          h('div', { style: s.box },
            h('div', { style: s.row },
              h('span', null, '电价 ¥/千瓦时'),
              h('input', { style: s.input, type: 'number', step: '0.1', min: '0', max: '100', value: priceInput, onChange: e => setPriceInput(e.target.value) }),
              h('span', null, '其他硬件功耗 W'),
              h('input', { style: s.input, type: 'number', step: '10', min: '0', max: '2000', value: otherWInput, onChange: e => setOtherWInput(e.target.value) }),
              h('button', { style: s.btn, onClick: savePrice }, '保存设置'),
            ),
            h('div', { style: s.note }, '其他硬件功耗 = 推理时 CPU/主板/内存/硬盘/风扇的合计瓦数，不含 GPU。默认 0W：不填就只按 GPU 功耗算，可按自己机器调。仅在「GPU+其他硬件」口径下生效；选 LHM/HWiNFO 时直接读软件给的整机功耗。'),
          ),
          h('p', { style: s.note }, '改 API 倍率和单价(元/百万token: 输入/缓存/输出)，留空用账本默认。改完点保存，其它页面立即重算。标"自定义"的是你改过的。'),
          h('div', { style: s.scroll }, h('table', { style: s.table },
            h('thead', null, h('tr', null, h('th', { style: s.th }, '档位'), h('th', { style: s.th }, '倍率'), h('th', { style: s.th }, '输入'), h('th', { style: s.th }, '缓存'), h('th', { style: s.th }, '输出'))),
            h('tbody', null, ...tiers.map(t => h('tr', { key: t.id },
              h('td', { style: s.td }, t.name, t.custom ? h('span', { style: s.tag }, '自定义') : null),
              h('td', { style: s.td }, h('input', { style: { ...s.input, width: 58 }, type: 'number', step: '0.01', placeholder: String(t.rate), value: pv(t.id).rate ?? '', onChange: e => setEditPrices({ ...editPrices, [t.id]: { ...pv(t.id), rate: e.target.value } }) })),
              ...['miss','hit','out'].map((k, i) => h('td', { key: k, style: s.td }, h('input', { style: { ...s.input, width: 66 }, type: 'number', step: '0.001', placeholder: String([t.absPrice?.miss,t.absPrice?.hit,t.absPrice?.out][i] ?? ''), value: pv(t.id)[k] ?? '', onChange: e => setEditPrices({ ...editPrices, [t.id]: { ...pv(t.id), [k]: e.target.value } }) })))
            )))
          )),
          h('div', { style: s.row, marginTop: 12 }, h('button', { style: s.btn, onClick: savePrices }, '保存全部价格')),
        )
      }

      return h('div', { style: s.wrap },
        h('div', { style: s.tabs }, ...TABS.map(t => h('button', { key: t.id, style: tab === t.id ? s.tabOn : s.tab, onClick: () => setTab(t.id) }, t.label))),
        flash ? h('div', { style: s.flash }, flash) : null,
        content
      )
    }

    // 每条回复下方的白嫖/电费徽标（挂 turnTail，每条消息自带 turn.start/end.seq，固定不随切换模型变）
    function makeTurnBadge(t) {
      return function TurnBadge(props) {
        const sid = props?.sessionId || props?.session?.id
        const turn = props?.turn
        const start = turn?.start?.seq
        const end = turn?.end?.seq
        const [info, setInfo] = useState(null)
        useEffect(() => {
          setInfo(null)
          // turnTail 一定带 start/end，缺一不显示，绝不取"最近一轮"兜底
          if (!sid || start == null || end == null) return
          let alive = true
          const url = '/api/turn?sessionId=' + encodeURIComponent(sid) + '&start=' + start + '&end=' + end
          const fetchOnce = async () => {
            // 命中过的端口直接用，避免每条徽标试3个端口导致切窗口卡顿
            const order = hitPort != null ? [hitPort, ...PORTS.filter(p => p !== hitPort)] : PORTS
            for (const port of order) {
              try {
                const r = await fetch('http://127.0.0.1:' + port + url, { cache: 'no-store' })
                const j = await r.json()
                if (j && j.ok) { hitPort = port; if (alive) setInfo(j); return true }
              } catch (e) {}
            }
            return false
          }
          const load = async () => {
            const got = await fetchOnce()
            // 新回复可能日志尚未落盘，延迟重试一次，让最新徽标自动出现（等同刷新一次）
            if (!got && alive) setTimeout(async () => { if (alive) await fetchOnce() }, 2000)
          }
          load()
          return () => { alive = false }
        }, [sid, start, end])
        if (!info) return null
        // 只按当前这一轮的单一 kind 渲染一个徽标，切换模型不串台
        const bits = []
        if (info.kind === 'free' && info.freeCost != null) bits.push(`${t('turnFree')} ¥${info.freeCost} · ${t('hit')}${info.freeHitRate ?? 0}%`)
        else if (info.kind === 'local' && info.elecCost != null) bits.push(`${t('turnElec')} ¥${info.elecCost} · ${t('hit')}${info.localHitRate ?? 0}%${info.localHitFromLog ? '~' : ''}`)
        else if (info.kind === 'paid') bits.push(`${t('paid')} · ${t('notCalc')}`)
        if (!bits.length) return null
        return h('span', {
          style: {
            display: 'inline-flex', gap: 6, alignItems: 'center', margin: '2px 4px',
            padding: '1px 8px', borderRadius: 10, fontSize: 11, opacity: 0.75,
            background: 'var(--dsw-alias-bg-subtle, rgba(127,127,127,0.12))',
            color: 'var(--dsw-alias-fg-muted, inherit)',
          },
          title: `v16 · ${info.source || ''} · ${info.provider || ''}:${info.model || ''} · ${info.kind || ''} · 免费${info.freeTokens || 0}/本地${info.localTokens || 0}/付费${info.paidTokens || 0} tokens · ${t('hit')} ${info.freeCacheTokens || 0}/${info.localCacheTokens || 0}${info.turn != null ? ' · turn' + info.turn : ''}`,
        }, ...bits.map((b, i) => h('span', { key: i }, b)))
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, {
          zh: { nav: '白嫖/电费换算', title: '白嫖/电费换算', turnFree: '本轮白嫖', turnElec: '本轮电费', paid: '付费API', notCalc: '不计算', approx: '约', hit: '命中' },
          en: { nav: 'Free/Elec', title: 'Free/Elec', turnFree: 'Turn free', turnElec: 'Turn power', paid: 'Paid API', notCalc: 'not counted', approx: '~', hit: 'hit' },
        }), 'api-cost-viewer: locale')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'api-cost', order: 90, label: () => t('nav'),
        }, CostApp))
        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail', id: 'api-cost-turn-badge', order: 20, select: X => X,
        }, makeTurnBadge(t)))
      },
    }
  },
})
