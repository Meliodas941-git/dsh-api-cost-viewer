# 技术细节 / Technical Details

## 它做什么

把本机本地模型和免费 API 消耗的 token，换算成「若走各家收费 API 要花多少钱」，并估算本地电费做对比。四个页面：概览 / 白嫖/电费换算 / 电费对比 / 价格设置；五个时间区间：本次 / 今日 / 7 天 / 30 天 / 全部。

## 数据链路

| 来源 | 路径 | 用途 | 读写 |
|---|---|---|---|
| 账本 | `~/.dsh/storages/cost-meter/ledger.json` | token、成本、会话时间、各模型价格表 | 只读 |
| Profile | `~/.dsh/profiles/<profile>/cordis.patch.yml` | 收费档位（id / name / creditMultiplier） | 只读 |
| Strata 日志 | `~/AppData/Local/Strata/install/*.log` | 推理速度（tok/s） | 只读 |
| 插件配置 | `~/.dsh/dsh-api-cost-viewer-config.json` | 电价、功耗口径、其他硬件功耗等 | 写（仅本文件） |
| 功耗累计 | `~/.dsh/dsh-api-cost-viewer-power.json` | 实测功耗瓦时累计 | 写（仅本文件） |
| 自定义价格 | `~/.dsh/dsh-api-cost-viewer-prices.json` | 用户改的单价/倍率 | 写（仅本文件） |

## 换算规则

- **免费/本地源**：账本里 `costCny === 0` 且 token 总量 > 0 的模型
- **收费档位**：从 profile 的 `lastCatalog` 解析全部条目（含倍率 0 的免费档）
- **金额**：用账本的绝对单价（`cacheMiss / cacheHit / output`，元/百万 token），与 `creditMultiplier` 无关
- **倍率**：`creditMultiplier` 是积分系数、不直接算人民币，只作参考展示（`绝对 × 倍率`）
- 每列显示两种单价口径：绝对（账本实付口径，金额用它算）/ 参考（绝对×倍率，仅标识）

## 电费

- 公式：`电费(元) = 整机功率(W) ÷ 1000 × 电价(元/度) × 运行小时`，1 度 = 1 kWh
- **实测**：检测到本地模型推理中时，每 3 秒采样功耗并累计瓦时 × 电价；挂载不推理不计费
- **估算**：历史 token ÷ 速度 ÷ 3600 × 功耗 ÷ 1000 × 电价
- 两者口径不同（实测时段包含在历史 token 里），**分开显示、不相加**，各自与收费 API 对比「省了多少」

## 功耗四口径

1. **仅 GPU** — nvidia-smi 读 GPU 实时功耗（默认）
2. **GPU + 其他硬件** — GPU 读数 + 可配置的「其他硬件功耗」（CPU/主板/内存/硬盘/风扇基线，默认 0W）
3. **LibreHardwareMonitor** — 开启 Remote Web Server（默认端口 8085）后读 `http://127.0.0.1:8085/data.json`，取 CPU Package + GPU 功耗之和（推荐）
4. **HWiNFO64** — 读共享内存 `Global\HWiNFO_SENS_SM2` 的功耗传感器（需开启 Shared Memory Support；免费版 12 小时限制）

每个口径自动检测就绪状态；未就绪时给出设置指引/下载链接。MSI Afterburner 因只提供 GPU 功耗、与 nvidia-smi 重复，未接入。

## HTTP 接口（仅 127.0.0.1）

服务监听 `18237 / 18238 / 18239` 三个端口，客户端探测可用端口。

- `GET /api/cost?range=session|today|7d|30d|all` — 汇总数据
- `GET /api/power` — 实时功耗与瓦时累计
- `GET /api/power/sources` — 四口径就绪状态
- `GET /api/turn?sessionId=&start=&end=` — 本轮白嫖/电费（按 session 近似）
- `POST /api/config` — 保存电价/功耗口径等（白名单校验）
- `POST /api/prices` — 保存自定义单价/倍率

支持 CORS（含 OPTIONS 预检）；所有响应 `no-store`。

## 隐私与资源

只读账本/profile/日志；写入仅限插件自己的三个 json；不联网、数据留本机。插件无独立进程，随 DSH 运行；文件约 46 KB，运行数据 < 1 KB，开销极小。
