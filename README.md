# 白嫖api/本地模型电费换算付费对比

> ✨ 本插件完全由主人 M 许愿，鲸鲸小 M 负责实现

[English](README.en.md)

一个 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/DeepSeek-Harness) 设置页插件：把本机本地模型和免费 API 消耗掉的 token，换算成「如果走各家收费 API 要花多少钱」，并估算本地模型的电费做对比。

所有数据都读自本机 DSH 账本，自动适配当前电脑的配置，不联网、不上传。

## 功能

**每轮对话徽标**：每条 assistant 回复下方显示一个小徽标——本轮用了免费 API 就显示「本轮白嫖 ¥X」（本轮 token 若走最便宜付费档要花的钱），用了本地模型就显示「本轮电费 ¥Y」（本轮运行时长 × 整机功耗 × 电价），付费 API 则只显示「付费API · N tokens」标记（不计算金额）。徽标同时显示缓存命中率（统一按账本 `cacheRead ÷ 总token` 口径）。挂 `conversation.chat.assistant-actions` 插槽，与 dsh-cost-meter 费用插件共存、互不遮挡。数据按 session 近似（标"约"）。

设置页里新增一个「白嫖/电费换算」分区，四个页面：

### 概览
- 关键数字速览（最便宜档位换算、实测电费、估算电费、免费/本地 token 合计）
- 功耗口径切换（四选一）
- 更精确电费的接入说明、资源占用说明、迭代日志

### 白嫖/电费换算
- 换算矩阵：行 = 本地模型 / 免费 API，列 = 各收费档位，单元格 = 若走该 API 的花费
- 每列两种单价口径：`绝对`（账本实付口径，金额用它算）/ `参考`（绝对 × 倍率，仅标识）
- 支持账本里全部收费档位（含倍率 0 的免费档，标注「免费档」）
- 五个时间区间：本次 / 今日 / 7 天 / 30 天 / 全部

### 电费对比
- 实测电费（只在本地模型推理时累计功耗 × 电价）
- 估算电费（历史 token ÷ 速度 × 功耗 × 电价）
- 两者口径不同、分开显示、不相加，各自与收费 API 对比「省了多少」
- 电费公式：`电费 = 整机功率(W) ÷ 1000 × 电价(元/度) × 运行小时`，1 度 = 1 kWh

### 价格设置
- 电价（元/千瓦时，默认 1.5）
- 功耗口径四选一，自动检测每个口径是否就绪：
  1. **仅 GPU** — nvidia-smi 实时读数（默认）
  2. **GPU + 其他硬件** — GPU 读数 + 可设置的「其他硬件功耗」（默认 0W，不填就只按 GPU 算）
  3. **LibreHardwareMonitor** — 读取整机功耗（推荐，需开启 Remote Web Server）
  4. **HWiNFO64** — 读取整机功耗（需开启 Shared Memory Support，免费版有 12 小时限制）
- 每个收费档位的倍率与单价（元/百万 token：输入 / 缓存 / 输出）都可自定义，标「自定义」的是你改过的

> 微星小飞机（MSI Afterburner）只提供 GPU 功耗、没有整机功耗，与 nvidia-smi 重复，故未接入。
> 想要更精确的电费，推荐 **LibreHardwareMonitor**：免费开源、能读整机功耗、无时间限制。
> HWiNFO64 口径已保留，若你的版本/配置能让共享内存正常工作，插件会自动探测并读取。

## 安装

作为一个 DSH bundle 安装到你的 profile：

```bash
# 在 DSH profile 目录（默认 ~/.dsh/profiles/<profile>/）里
npm install <本仓库地址>
```

插件通过 `cordis.patch.yml` 自动注册：

```yaml
- insert:
    - id: api-cost-viewer
      name: 'dsh-api-cost-viewer'
```

客户端通过 `dsh.client.inject` 注入 `@deepseek-ai/dsh-client-ui-settings`，在设置页渲染分区。安装后重启 DSH 生效。

## 数据来源与隐私

- 账本：`~/.dsh/storages/cost-meter/ledger.json`（只读）
- 配置：`~/.dsh/profiles/<profile>/cordis.patch.yml`（只读，解析收费档位与倍率）
- Strata 日志：`~/AppData/Local/Strata/install/*.log`（只读，解析推理速度）
- 插件配置/数据（仅写这几个文件）：
  - `~/.dsh/dsh-api-cost-viewer-config.json`（电价、功耗口径等）
  - `~/.dsh/dsh-api-cost-viewer-power.json`（实测功耗累计）
  - `~/.dsh/dsh-api-cost-viewer-prices.json`（自定义单价/倍率）

Host 层只监听 `127.0.0.1` 的 `18237/18238/18239` 端口，客户端探测可用端口。支持 CORS OPTIONS 预检。数据全部留在本机，不联网、不上传。

## 资源占用

插件没有独立进程，随 DSH 一起运行，不会多开一个常驻进程。插件文件约 46 KB，运行数据不到 1 KB。运行时只做本地文件读取、回环 HTTP 与每 3 秒一次 nvidia-smi 采样，开销极小；内存并入 DSH 主进程，无法单独计量。

## 迭代日志

- v1 · 2026-12-08 03:58 · 单值换算：把本地/免费 token 按对应付费单价算出「若付费要花多少」
- v2 · 2026-12-08 04:10 · 换算矩阵：行=本地模型/免费API，列=各收费档位，附全部合计
- v3 · 2026-12-08 05:00 · 双口径单价(绝对/参考) + 本地电费估算 + 电价可设置
- v4 · 2026-12-08 05:09 · 四个页面 + 五个时间区间 + 实时功耗采样 + API 单价与倍率自定义
- v5 · 2026-12-08 06:04 · 整机功耗(GPU+其他硬件可设) + 全部 18 档位收录
- v6 · 2026-12-08 06:16 · 功耗四口径自选 + 接口就绪检测

> 时间为大致时间（按本机开发时间线估算）。

## 许可证

MIT
