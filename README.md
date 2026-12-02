<h1 align="center">Gemini MCP &amp; Task Auto Always Allow (+ Prompt Queue)</h1>

<p align="center">
  面向 Google Gemini 网页端（聊天模式与任务模式）的自动权限审批 + 消息排队油猴脚本：自动放行权限卡片、支持生成中回车消息排队（逐条发送 / 与上条合并自由混排）、SPA 切会话状态重置与多标签运行总览。
</p>

<p align="center">
  <a href="https://raw.githubusercontent.com/myh333777/gemini-auto-allow-userscript/main/gemini-mcp-auto-allow.user.js"><img src="https://img.shields.io/badge/%E4%B8%80%E9%94%AE%E5%AE%89%E8%A3%85_Userscript-v4.0.0-2B5B84?style=for-the-badge&amp;logo=tampermonkey&amp;logoColor=white" alt="一键安装 Userscript v4.0.0"></a>
</p>

<p align="center">
  <a href="https://raw.githubusercontent.com/myh333777/gemini-auto-allow-userscript/main/gemini-mcp-auto-allow.user.js"><img src="https://img.shields.io/badge/Version-v4.0.0-3776AB?style=flat-square" alt="Version v4.0.0"></a>
  <img src="https://img.shields.io/badge/Target-gemini.google.com-4B5563?style=flat-square" alt="Target gemini.google.com">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-22C55E?style=flat-square" alt="License: MIT"></a>
</p>

## 核心功能（v4.0.0）

- **v4.0.0 融合多账号 5小时/周度额度监控（右侧双圆环进度条）**：
  - **贴边双圆环进度条**：右侧极简竖条新增「5小时额度」与「周度额度」两个矢量 SVG 圆环进度条（中间直显当前账号百分比，绿/蓝/黄/红动态变色，悬停看精准重置倒计时）。
  - **全量多账号动态探测**：点开任一圆环即可查看全部已登录 Google 账号（自动动态探测 `/u/0`~`/u/9`，不再受限于 3 个账号，支持一键新标签切换账号）。
  - **智能刷新优化**：跨标签页共享 `localStorage` 缓存（2 分钟 TTL）+ 仅前台标签每 3 分钟自动刷新 + 单轮回复结束后 12 秒自动刷新当前账号，多开标签零冗余请求。

- **v3.9.2 后台 Subagent 运行态精准识别**：
  - 新增 `remy-subagents-status-row` + `thinking-dots-animation` 监测：当主回复气泡已结束但后台仍有子代理（Subagent）运行时，自动判定为运行态，侧边栏标签页显示 **`【🤖子代理1/2】`**（不再误标 `【✅完成】`、不再提前触发 S1/S2 自动回复或误关标签）。

- **v3.9.0 决策链路升级与防闪烁治理**：
  - **S1 判断 → 全量交由 S2（`vllm-sr/auto`）写精准回复**：不再在检测到“继续”信号时机械发送空泛的「继续」二字，默认关闭正则盲发；只要 S1 判定可低风险推进，统一交由 S2 结合上下文撰写具体、带目标的回复指令（高风险或分歧自动标 `【🙋待选】` 停给人工）。
  - **根治界面与标题一闪一闪**：新增 `1.2s` 生成态去抖滞回（任务模式多步工具切换间隙不再误闪空闲）+ `120ms` 扫描节流。

- **v3.8.0 重点修复与体验优化**：
  - **修复排队消息滞留输入框不发送**：严格限定 `getSendButton()` 仅从底部主输入区匹配（`aria-label="发送"` / `arrow_upward`），彻底杜绝左侧边栏历史对话标题含“发送”时误点侧边栏菜单的 Bug。
  - **零干扰提示词唤出（替代双空格）**：取消双空格触发以免影响中文输入法；改为**输入框为空时点击即自动弹出提示词菜单（不抢焦点）**，开始打字立即自动收起，已有文字时不打扰。
  - **侧边栏标签页 `【】` 状态优化**：新增 `【✅完成】` 状态，清晰区分 `【⚡运行】`、`【✅完成】`、`【⏳审批】`、`【🙋待选】`、`【📋排队N】`、`【⏸暂停N】`。

- **v3.7.0 重点升级**：
  - **彻底隔离用户输入防误判**：在输入框打字（如输入「继续」「允许」等词）期间自动抑制自动续跑与滞留审批补发，并过滤输入框自身 DOM 变动，不再误判乱跳。
  - **vLLM S1+S2 内置试用 Key 开箱即用 + 一键「替换 Key」**：默认开启 vLLM S1+S2 智能判断与回复并预置试用 Key；首次生效时弹出温和提示建议替换，控制台内提供独立「🔑 替换 Key」按钮随时更换为你自己的免费 Key。
  - **矢量 SVG 图标与视觉升级**：右下角浮窗升级为单行磨砂渐变微徽章（盾牌审批 / 堆叠队列 / 循环续跑 / 多标签 + vLLM 呼吸灯点），控制台升级为 iOS 风格滑动开关。

0. **双空格自定义提示词快捷菜单 & 词库管理 + 新对话默认「任务」模式（v3.6.0 新增）**
   - **快速双空格（Space ×2）唤出提示词菜单**：在 Gemini 输入框内连续敲两次空格即弹出快捷选词面板，支持关键词实时搜索、分类筛选、`↑/↓` 切换、`1-9` 数字快选、`Enter` 插入、`Shift+Enter` 插入并发送、`Tab` 仅插入、`Esc` 关闭，自动清理触发空格不留多余空白，并支持 `{{cursor}}` 光标占位符。
   - **自定义提示词管理面板**：可从选词菜单右上角 `⚙️ 管理` 或右下角控制台 `📝 管理自定义提示词` 打开，支持增删改、置顶、分类/快捷词、选中直发开关、跨标签实时同步以及 JSON 一键导入/导出备份。
   - **新对话默认切换「任务」模式**：打开新对话（`/app`）或点击「发起新对话」时自动点击底部「任务 / Task」分段按钮；若当前会话手动切回「对话」，脚本会尊重你的选择，不会反复抢切。
   - **修复多会话侧边栏误判生成中导致的错误排队**：严格隔离左侧边栏（`<main>` 包裹侧边栏导致的跨会话 `in-progress` 转圈串台），已回复完成的会话不再误判为「等待本轮回复结束」。

1. **全覆盖自动审批**
   - 同时监听 `remy-confirmation-card`、`remy-confirmation-card-v2`、`spark-waiting-for-user-banner` 以及 `[role="dialog"]` / `[role="alertdialog"]`（内置删除对话/清空记录类危险弹窗黑名单防误点）。
   - 放宽按钮前缀匹配，兼容带工具名/角标的按钮（如「始终允许 @mac3」「Always allow for ...」「允许一次 (shell)」），并优先排除「不允许 / Don't allow」。
   - 自动补发滞留在输入框里的审批文本（兼容任务模式外部横幅与普通聊天模式），防止后台失焦态下点击后卡住不提交。
2. **vLLM S1 + S2 双系统智能判断与恰当回复（单 Key 开箱即用）**
   - 默认预填官方统一网关 [app.vllm-sr.ai](https://app.vllm-sr.ai)，在右下角控制台粘贴一次免费 `sk-vsr-` Key（仅保存在本机 `localStorage`）即可同时驱动 **System One（`vllm-sr/d3-flash`）** 与 **System Two（`vllm-sr/auto`）**。
   - **S1 四分类 + 风险闸门**：单次请求同时判断 `auto_continue`（直接发「继续」）、`auto_reply_s2`（交给 S2 生成恰当短回复）、`need_human`（标 `[🙋待选择]` 并保留标签页）、`done_no_reply`（无需回复）以及 `is_high_risk` 高风险拦截（涉及删除/外发/付费/凭据强制交人工）。
   - **S2 两种模式**：支持「**低风险直接发**」或「**入队待审**」（自动填入排队栏并暂停，等你扫一眼再发）；默认开启「仅含问句/待续信号时调 S1」省额度门控，接口不可达或限流时自动回退正则。
3. **任务模式与一般聊天模式深度兼容**
   - 运行态检测同步读取侧边栏当前会话的 `remy-goal-status-badge` 转圈状态与任务进度条，防止任务后台执行中被误判为空闲而提前关标签或抢发队列。
   - 优先锁定底部主聊天输入区（`input-area-v2` / `.input-area-container`），避免任务模式弹窗或追问卡片抢占输入焦点；自动将结构化多选提问卡片纳入 S1/S2 上下文。
4. **远程任务侧边栏「小旗子」全自动闭环 & 紧凑窄窗主题**
   - 直接盯住 `<remy-goal-status-badge>` 中的 `needs-input` / `flag` 图标，后台静默通过 `GM_openInTab` 打开处理（自动排除转圈 `in-progress` 和未读圆点 `unread`）。
   - **完工自动关闭临时标签**：由监控自动打开的标签页（`#gaa_auto=1`）在任务彻底跑完、无新审批且在后台持续空闲 15 秒后，通过子标签 `window.close()` + 父标签 `GM_openInTab` 句柄双保险自动关闭，不再堆积一堆旧标签。
   - **状态跳变锁防缓存残留**：即使主监控页侧边栏短暂缓存未刷新导致旧小旗子没立刻消失，脚本会锁住该会话直到小旗子真正消失后再重新出现时才再次触发，绝不反复重开，也不影响监控其他会话。
   - **紧凑窄窗主题 & 可自由拖动浮窗**：在 `≥ 640px` 窄窗下保持 216px 紧凑侧边栏并排不收缩；状态浮窗与排队栏均支持自由拖动并记忆位置（含一键复位）。
5. **输入消息排队（Prompt Queue）**
   - Gemini 回复生成中、等待审批或已有排队项时，在输入框直接打字按 **Enter**（或点击发送），内容会立刻收进**输入框正上方的排队浮层**，不再被吞掉或干等；空闲时按 `Alt + Enter` 也可强制先入队。
   - **合并 / 逐条自由混排**：
     - 顶部可一键切换默认行为：`✂️ 逐条发` 或 `🔗 合并上条`；
     - 队列中除第 1 条外，每一条都可单独点 `🔗 合并` / `✂️ 独立` 实时切换。相邻的 `🔗 合并` 条目会归入同一轮拼成一条发送，`✂️ 独立` 条目则等 Gemini 回复完上一轮再发。
   - 支持 **⏸ 暂停派发 / ▶ 继续派发**、**⚡ 立即发下轮**、**上移排序**、**双击/点击编辑**、**删除**，并按当前会话路径隔离持久化到 `sessionStorage`。
   - 派发时使用 Quill 兼容注入 + 发送校验重试，确保内容真正发出后再出队；有排队消息时优先发队列，不会被自动“继续”插队。
6. **SPA 切会话状态重置 + 独立开关**
   - 监听 `history.pushState` / `replaceState` / `popstate`，切换对话时自动重置连续“继续”计数并加载目标会话的排队列表。
   - 右下角控制台可独立开关「自动审批」「回退允许」「消息排队」「默认合并」「自动继续」「vLLM S1+S2」「标签页标题状态」，所有设置持久化到 `localStorage`。
7. **多标签状态总览**
   - 通过 `BroadcastChannel` 跨标签同步同源 Gemini 标签页状态，点击右下角胶囊可一眼看到所有标签处于「运行中 / 卡审批 / 排队中 / 空闲 / 可能已冻结」。
   - 标签页标题自动附加状态前缀（`[⏳审批]`、`[🙋待选择]`、`[📋排队N]`、`[⚡运行]`），不用切标签也能发现异常。

## 后台多标签防冻结建议

由于 Chromium 内核会对后台标签页启用「内存节省程序（Tab Freeze）」并节流定时器，若同时挂多个 Gemini 任务标签，建议在浏览器设置中将 `gemini.google.com` 加入始终保持活跃名单：

- **Chrome / Edge / Dia**：打开 `chrome://settings/performance` → 在「始终让这些网站保持活跃状态」中添加 `gemini.google.com`。

## 一键安装

1. 安装用户脚本管理器：[Tampermonkey](https://www.tampermonkey.net/)、[Violentmonkey](https://violentmonkey.github.io/) 或 [ScriptCat](https://docs.scriptcat.org/)。
2. 点击上方「一键安装 Userscript」按钮，或直接打开 [`gemini-mcp-auto-allow.user.js`](./gemini-mcp-auto-allow.user.js) 点击 **Raw** 安装。

## 安全提示

自动放行「始终允许」与「允许」会让 Gemini 在无人工确认的情况下调用已连接的 MCP 工具或执行命令。请仅在个人可控或隔离环境中长期启用。

## 致谢与许可证

- 早期思路参考 Greasyfork 脚本 [Gemini Spark MCP Auto Allow (#593120)](https://greasyfork.org/en/scripts/593120-gemini-spark-mcp-auto-allow)（MIT License）。
- 本项目基于 [MIT License](./LICENSE) 开源。
