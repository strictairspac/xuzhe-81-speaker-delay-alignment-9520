# 今晚延时档交接 · 交付包（XZ-81）

工作台给共用补声听区交接一个延时档。本目录是该工单的**单一事实来源与可执行核验包**，
同时被浏览器工作台新增页面「今晚延时交接」（`src/pages/TonightHandoff.vue`，导航栏第 5 项 `/tonight`）复用。

## 结论：选 **21 ms** 档

口径：选档 `G` 对听点 `i` 的偏差 `δ = G − a_i`（`a_i` 为该点按**最新测次**认定的对齐读数）；
容差带为闭区间 `|δ| ≤ 1 ms`（边界计入）；**超差量 = max(0, |δ| − 1 ms)**。

| 档位 | 容差内 | 前区六点（对齐 20 ms） | 后区 R1（对齐 28 ms） | 最大绝对偏差 | 最大超差量 |
|---|---:|---|---|---:|---:|
| **21 ms（选用）** | **6/7** | δ=+1.0，贴边合格，**超差 0 / 点** | δ=−7.0，**超差 6.0 ms** | 7.0 ms（R1） | 6.0 ms |
| 24 ms（备选） | 0/7 | δ=+4.0，六点全部出容差，**超差 3.0 ms / 点** | δ=−4.0，超差 3.0 ms | 4.0 ms（R1） | 3.0 ms |

决策规则（`engine.mjs > rankGears`）：① 容差内点数最多优先 → 21（6:0）；
② 同分才以“最大绝对偏差最小”把最远听点拉回来；③ 再比最大超差量；④ 档位号兜底。
24 ms 虽把最远的后区点从 7 ms 拉回 4 ms，却让前区六点全部失格，不符合“尽量多听点落在容差内”的首要目标。
后区 R1 在两档下都进不了 ±1 ms，21 档下超差 6 ms，已在单上逐点记录并挂晚场脉冲复测/分区复核（见 `交接单.md` 复核跟进）。

## 流程规则的落地

- **测次认新旧**：同一听点多条复测按 `session` 序号取最大者为当前读数，与 `arrivedAt` 到达先后无关；全部测次进台账。
- **迟到记录留底**：任何记录都保留；签发后到达的记录标 `post-sign`，进 `bundle.json > archive.archivedLateRecords` 与页面“签发后迟到留底”区。
- **签发前失效/重算**：已存在有效建议时收到新读数，旧建议版本标记 `superseded`、状态转 `stale`，`canSign` 拒绝签发；必须 `runRecompute` 生成新版本后才能签。
- **签发后不重复开单**：`issueTicket` 后状态 `signed`，重复签发、再次演算均被拒绝；已签 `ticket` 为冻结快照（含签发时原始读数），签发后记录只进归档，不改原单。
- **原读数随单留存**：`ticket.ledger.operativeReadings`（各点最新测次快照）+ `allReadings`（全部测次）+ `workflow.auditEvents`（审计轨迹）。

## 文件

| 文件 | 作用 |
|---|---|
| `tonight.json` | 工单输入：两档 [21,24]、容差 1、7 个听点（前区 F1–F6 / 后区 R1）、测次台账与规则文案 |
| `engine.mjs` | 纯 ESM 领域引擎（无依赖，浏览器/Node 通用）：逐点核算、排序选档、工作流状态机、凭证打包 |
| `engine.d.mts` | 供 Vue + vue-tsc 使用的类型声明 |
| `engine.test.mjs` | `node:test` 规则测试（6 组，覆盖数值、边界、测次新旧、失效/重算/签发/留底/防重单） |
| `generate-ticket.mjs` | 用引擎跑 canonical 流程并生成下面三件产物 |
| `ticket.json` | 机器可读交接单（选档、两档全量逐点行、台账快照、版本轨迹、审计） |
| `bundle.json` | 完整导出包（冻结单据 + 签发后留底台账 + 完整审计） |
| `交接单.md` | 人读工单（主表 + 两档对比 + 台账 + 合规说明 + 跟进） |
| `browser-verify.mjs` | Playwright 端到端核验：驱动 `/tonight` 走完整个流程并把导出凭证存为 `app-credential.json` |
| `smoke-app.mjs` | 原有四个页面 + 今晚页的路由冒烟（样例 6 条记录不被破坏） |
| `app-credential.json` | 浏览器实测导出的凭证包（含演练的测次2 失效重算 v2、签发后 R1 测次3=27.8 留底） |
| `tonight-page.png` | 最终页面全页截图证据 |

## 复现与核验

```sh
# 单元/规则测试（6 组全过）
npm run test:handoff
# 或：node --test handoff/engine.test.mjs

# 重新生成正式工单（ticket.json / bundle.json / 交接单.md）
npm run ticket:handoff

# 应用类型检查与生产构建（含新增 /tonight 页面）
npm run check && npm run build

# 起静态服务后跑浏览器端到端核验（脚本使用镜像内缓存的 Chromium）
npm run preview -- --port 18865 --host 127.0.0.1 &
node handoff/smoke-app.mjs
node handoff/browser-verify.mjs
```

浏览器工作台用法：顶部身份切到「录入员」可录入复测（默认即录入员，首屏已按原始台账自动演算）；
录入签发前新读数会看到“旧建议已失效”，点「按最新测次重新演算」；再把顶部身份切到「复核员」、
填写交接说明后「签发交接单」；签发后切回录入员补录迟到复测，记录进入留底区且原单不变；
「导出交接凭证 JSON」下载的就是 `bundle` 结构。页面状态存于浏览器 localStorage
（键 `xuzhe-81-speaker-delay-alignment:tonight:v1`），「重置演练台账」可恢复初始 7 条记录。

> 说明：`app-credential.json` 与截图中的测次2/测次3 事件是端到端核验脚本按工单流程演练产生的
> （测次2 为 R1 同值确认 28 ms，测次3 为签发后迟到回传 27.8 ms）；正式 canonical 工单
> `ticket.json` / `交接单.md` 严格只采用题面给定的七组对齐读数（前区 20、后区 28，均测次1）。
