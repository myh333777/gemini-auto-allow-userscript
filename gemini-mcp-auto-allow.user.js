// ==UserScript==
// @name         Gemini MCP & Task Auto Always Allow (+ Prompt Queue & Multi-Tab)
// @namespace    https://github.com/myh333777/gemini-auto-allow-userscript
// @version      5.2.5
// @description  全能 Gemini 网页版增强助手：发送前自动识别补全 @MCP 芯片（默认 @Mac，支持自定义如 @mac3/@Win）；MCP 不可用/未附带 @MCP/工具调用数量上限自动补全续跑；多账号 5小时/周度额度监控（Free/Pro/Ultra 识别 + 限额熔断推荐切号）；// 快捷项目路径与提示词 JSON 导入导出；假小旗 24 小时静默与空任务过滤；纯推广弹窗自动 Esc 放行；S1+S2（vllm-sr/auto）精准代答；自动审批、消息排队与多标签总览。
// @author       myh333777
// @match        https://gemini.google.com/*
// @homepageURL  https://github.com/myh333777/gemini-auto-allow-userscript
// @supportURL   https://github.com/myh333777/gemini-auto-allow-userscript/issues
// @updateURL    https://raw.githubusercontent.com/myh333777/gemini-auto-allow-userscript/main/gemini-mcp-auto-allow.user.js
// @downloadURL  https://raw.githubusercontent.com/myh333777/gemini-auto-allow-userscript/main/gemini-mcp-auto-allow.user.js
// @run-at       document-idle
// @grant        GM_openInTab
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      *
// @license      MIT
// ==/UserScript==

(function () {
  'use strict';

  const SCRIPT_VERSION = '5.2.5';

  // 双注入防冲突护栏（避免与扩展或重复脚本同时运行造成双份浮窗与抢发）
  if (
    (document.documentElement && document.documentElement.dataset && document.documentElement.dataset.geminiAutoAllowLoaded) ||
    document.getElementById('gemini-aa-root')
  ) {
    console.info('[Gemini Auto Allow] 检测到已有实例运行，跳过重复注入');
    return;
  }
  if (document.documentElement && document.documentElement.dataset) {
    document.documentElement.dataset.geminiAutoAllowLoaded = SCRIPT_VERSION;
  }

  const STORAGE_SETTINGS_KEY = 'gemini_aa_settings_v3';
  const STORAGE_QUEUE_PREFIX = 'gemini_aa_queue_v3:';
  const STORAGE_OPENED_FLAGS_KEY = 'gemini_aa_opened_flags_v3';
  const STORAGE_MUTED_FLAGS_KEY = 'gemini_aa_muted_flags_v1';
  const STORAGE_UI_POS_KEY = 'gemini_aa_ui_pos_v3';
  const STORAGE_PROMPTS_KEY = 'gemini_aa_prompts_v1';
  const STORAGE_PROJECTS_KEY = 'gemini_aa_projects_v1';
  const STORAGE_TRIAL_HINT_KEY = 'gemini_aa_trial_key_hint_v1';
  const STORAGE_QUOTA_CACHE_KEY = 'gemini_aa_quota_cache_v1';
  const TAB_CHANNEL_NAME = 'gemini-auto-allow-v3-tabs';
  const TAB_ID = `tab_${Math.random().toString(36).slice(2, 9)}`;

  // ==================== 基础参数 ====================
  const CLICK_DELAY_MS = 180; // 前台点击轻微防抖；后台立即点击
  const RETRY_COOLDOWN_MS = 1500;
  const MAX_RETRIES = 5;
  const FALLBACK_POLL_MS = 1800;
  const CONTINUE_TEXT = '继续';
  const CONTINUE_STABLE_MS = 2000;
  const MAX_CONSECUTIVE_CONTINUES = 10;
  const MAC_RECONNECT_REPLY_TEXT = '@Mac 继续';
  const MAX_CONSECUTIVE_MAC_RECONNECTS = 2; // 连续最多自动重连 2 次，若仍断开交人工检查 AgentDock
  const QUEUE_DISPATCH_STABLE_MS = 1300;
  const POST_DISPATCH_COOLDOWN_MS = 3200;
  const STUCK_APPROVAL_SEND_DELAY_MS = 600;
  const SIDEBAR_OPEN_COOLDOWN_MS = 90000; // 同一待审批会话 90 秒内不重复后台打开
  const SIDEBAR_OPEN_GLOBAL_GAP_MS = 2500; // 两次自动打开标签之间至少间隔 2.5 秒
  const SIDEBAR_MUTED_FLAG_TTL_MS = 24 * 60 * 60 * 1000; // 打开后无任何审批/生成动作的假小旗会话静默 24 小时（小旗消失或重新开始生成即自动解除）
  const AUTO_CLOSE_IDLE_MS = 15000; // 自动打开的任务标签在完工后持续空闲 15 秒即自动关闭
  const AUTO_CLOSE_NO_ACTION_GRACE_MS = 28000; // 若打开后一直无审批也无生成，28 秒后自动关闭
  const DECISION_TIMEOUT_MS = 4500; // Decision API 超时即回退默认正则
  const S2_TIMEOUT_MS = 18000; // System Two 生成回复超时
  const DECISION_BACKOFF_MS = 60000; // Decision API 不可达时 60 秒熔断直走正则
  const DECISION_AUTH_BACKOFF_MS = 300000; // 401/403 Key 无效时 5 分钟熔断（修改 Key 立即解除）
  const DECISION_MIN_CONTINUE_PROB = 0.55; // 四分类 softmax 下单类达到 55% 即显著领先（均匀基线 25%）
  const DECISION_MIN_S2_PROB = 0.55; // 达到该置信度或合计推进概率 >= 65% 即交由 S2 生成精准回复
  const DECISION_MIN_PROCEED_COMBINED_PROB = 0.65; // auto_continue + auto_reply_s2 联合推进概率阈值
  const DECISION_MAX_RISK_PROB = 0.35; // S1 风险概率达到或超过该阈值强制交人工
  const DEFAULT_VLLM_BASE_URL = 'https://app.vllm-sr.ai';
  const DEFAULT_S1_MODEL = 'vllm-sr/d3-flash';
  const DEFAULT_S2_MODEL = 'vllm-sr/auto';
  const DEFAULT_TRIAL_VLLM_KEY = 'sk-vsr-st6mspw5AtlK7h6RZkPB4qBPAmf3VUY3fOahOgTPSqI';
  const GENERATING_HYSTERESIS_MS = 1200; // 工具调用间隙停止按钮短暂消失时不立刻翻空闲，消除界面/标题闪烁
  const SCAN_THROTTLE_MS = 120; // DOM 变动扫描节流，避免高频重绘抖动
  const LOW_FREQ_SCAN_INTERVAL_MS = 1500; // 侧边栏巡检/主题/自动关标签低频节奏
  const QUOTA_CACHE_TTL_MS = 3 * 60 * 1000; // 多标签共享额度缓存 3 分钟（防滥用限频）
  const QUOTA_AUTO_REFRESH_MS = 3 * 60 * 1000; // 前台标签每 3 分钟仅刷新当前账号
  const QUOTA_MAX_ACCOUNT_SCAN = 10; // 动态探测 /u/0 ~ /u/9（连续 2 个未登录自动早停）
  const SIDEBAR_EMPTY_TASK_TITLE_PATTERN =
    /\b(?:Awaiting Task Details|Awaiting First Request)\b|(?:等待任务详情|等待首个请求)/i;
  const QUOTA_BANNER_RE =
    /已达到当前用量限额|已达到上限[\s·.。]*额度将于|任务功能将在.{1,30}再次使用|用量已达上限|reached your(?: current)? usage limit|usage limit[\s\S]{0,60}(?:reset|try again|upgrade)|quota exceeded/i;
  const PROJECT_TRIGGER_RE = /(?:^|[\s\u00A0])(\/\/([^\s/]*))$/;
  // ================================================

  const DEFAULT_SETTINGS = {
    autoApprove: true,
    fallbackToChatOrOnce: true,
    autoContinue: true,
    decisionEnabled: true, // 默认开启 vLLM S1+S2 双系统（内置试用 Key 开箱即用，可一键替换为自己的 Key）
    decisionApiUrl: DEFAULT_VLLM_BASE_URL, // 默认官方统一网关（支持填基址或完整 /v1/systemone 地址，仅存本机 localStorage）
    decisionModel: DEFAULT_S1_MODEL,
    decisionApiKey: DEFAULT_TRIAL_VLLM_KEY, // 内置试用 Key，建议在面板点击「替换 Key」换为自己的免费 Key
    vllmTrialMigrated: true,
    s2DirectReaderMigrated: true,
    s2AutoReplyEnabled: true, // 默认由思考二 (vllm-sr/auto) 直接通读每条回复，按语义统一决定是否回复/自动挂载 @Mac/结束/交人工
    s2SendMode: 'direct', // 'direct' = 低风险直接发出；'queue' = 填入排队栏暂停等你确认
    allowRegexBlindContinue: false, // 默认关闭正则盲发「继续」，统一由 S1 判断 + S2 生成精准回复
    decisionSmartGate: false, // 关闭正则关键词门控，让思考二直接按语义通读每条回复，避免写死漏判
    queueEnabled: true,
    queueMergeByDefault: false, // false = 默认逐条独立发；true = 默认合并到上一条
    sidebarFlagWatch: true, // 监测侧边栏带小旗子/待审批图标的会话并后台自动打开
    autoCloseHandledTab: true, // 自动打开的待审批标签在任务彻底跑完后自动关闭
    compactNarrowTheme: true, // 紧凑窄窗主题：收紧留白并在窄窗下保持侧边栏并排不收缩
    titleStatusEnabled: true,
    promptMenuEnabled: true, // 空输入框点击唤出自定义提示词快捷菜单
    autoTaskModeOnNewChat: true, // 打开新对话时默认自动切换到「任务」模式
    quotaMonitorEnabled: true, // 右侧边栏显示当前账号 5小时/周度额度圆环进度条，点击查看全部账号
    mcpMentionName: 'Mac', // 目标 MCP 提及名（不含 @，默认 Mac；学生可手动改为自己的 MCP 名如 mac3 / Win / Local）
    preSendAgentAutoAttach: true, // 发送消息忘加 @MCP 时自动补全真实实体芯片
    preSendMcpMode: 'always', // 'always' = 每次发送自动补全 @MCP；'smart' = 会话粘性 + S1 智能判断
    autoMacReconnect: true, // 即使关闭普通自动续跑，遇到 MCP 不可用/未附带 @MCP/断连/工具调用数量上限时仍自动补全 @MCP 续跑
    autoDismissAnnouncements: true, // 非交互纯推广/更新公告弹窗自动 Esc 关闭（绝不误关表单或审批框）
    projectPickerEnabled: true, // 输入 `//` 触发快捷项目/路径库选择器
    projectInsertPrefix: '项目路径:', // 选中项目路径时自动附加的前缀（可清空为纯路径）
  };

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const merged = { ...DEFAULT_SETTINGS, ...parsed };
        if (!merged.decisionApiUrl || !String(merged.decisionApiUrl).trim()) {
          merged.decisionApiUrl = DEFAULT_VLLM_BASE_URL;
        }
        if (!merged.decisionModel || !String(merged.decisionModel).trim()) {
          merged.decisionModel = DEFAULT_S1_MODEL;
        }
        if (!parsed.vllmTrialMigrated) {
          if (!merged.decisionApiKey || !String(merged.decisionApiKey).trim()) {
            merged.decisionApiKey = DEFAULT_TRIAL_VLLM_KEY;
            merged.decisionEnabled = true;
          }
          merged.vllmTrialMigrated = true;
        }
        if (!parsed.s2DirectReaderMigrated) {
          merged.s2DirectReaderMigrated = true;
          merged.decisionSmartGate = false;
          merged.s2AutoReplyEnabled = true;
        }
        if (merged.s2SendMode !== 'direct' && merged.s2SendMode !== 'queue') {
          merged.s2SendMode = 'direct';
        }
        merged.mcpMentionName =
          String(merged.mcpMentionName || 'Mac')
            .trim()
            .replace(/^@+/, '')
            .replace(/\s+/g, '') || 'Mac';
        merged.projectInsertPrefix =
          merged.projectInsertPrefix === undefined || merged.projectInsertPrefix === null
            ? '项目路径:'
            : String(merged.projectInsertPrefix);
        return merged;
      }
    } catch (_) {
      // 忽略隐私模式或存储异常
    }
    return { ...DEFAULT_SETTINGS };
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
    } catch (_) {
      // 忽略存储异常
    }
  }

  const settings = loadSettings();

  function escapeRegExp(s) {
    return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalizeMcpName(raw) {
    const cleaned = String(raw || '')
      .trim()
      .replace(/^@+/, '')
      .replace(/\s+/g, '');
    return cleaned || 'Mac';
  }

  function getMcpMentionToken() {
    return `@${normalizeMcpName(settings.mcpMentionName)}`;
  }

  function resolveMcpPlaceholders(text) {
    const token = getMcpMentionToken();
    const raw = String(text || '');
    if (raw.includes('{{mcp}}')) {
      return raw.replace(/\{\{mcp\}\}/g, token);
    }
    if (token !== '@Mac') {
      return raw.replace(/@Mac(?![A-Za-z0-9_.-])/g, token);
    }
    return raw;
  }

  // ==================== 审批选择器与文案规则 ====================
  const PRIMARY_CARD_SELECTOR =
    'remy-confirmation-card, remy-confirmation-card-v2, spark-waiting-for-user-banner';
  const QUESTION_CARD_SELECTOR =
    'remy-question-card, spark-question-card, [data-test-id*="question-card"], .question-card, [role="radiogroup"]';
  const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';

  // 危险弹窗黑名单：对通用 dialog 生效，绝不自动点击
  const DANGEROUS_DIALOG_PATTERN =
    /(?:删除此对话|删除对话|永久删除|删除记录|清空记录|清除历史|退出登录|注销账号|反馈问题|举报|delete\s+(?:this\s+)?chat|delete\s+conversation|permanently\s+delete|clear\s+history|sign\s+out|log\s+out|report\s+legal)/i;

  // 拒绝/取消类按钮（用于确认这是权限审批卡片，同时用于排除误匹配）
  const DENY_PATTERNS = [
    /^(不允许|拒绝|取消|不同意|暂不允许|禁止)(?:\s|$|[（(@·\-:：])/i,
    /^(deny|don['’]t\s+allow|disallow|decline|cancel|reject)\b/i,
  ];

  // 优先级 1：始终允许（放宽前缀匹配，兼容“始终允许 @mac3”等带工具名/角标的按钮）
  const ALWAYS_ALLOW_PATTERNS = [
    /^(始终允许|总是允许|永久允许)(?:\s|$|[（(@·\-:：])/i,
    /^(always\s+allow|allow\s+always)\b/i,
  ];

  // 优先级 2：本对话允许 / 允许一次 / 允许
  const FALLBACK_ALLOW_PATTERNS = [
    /^(在此对话中允许|本对话允许|本次对话允许)(?:\s|$|[（(@·\-:：])/i,
    /^allow\s+for\s+this\s+(?:chat|conversation)\b/i,
    /^(允许一次|允许|同意|批准|继续运行)(?:\s|$|[（(@·\-:：])/i,
    /^(allow\s+once|allow|approve)\b/i,
  ];

  // 识别“请求回复继续 / 确认进入下一步”的规则（收紧到最后 800 字内明确提问句）
  const CONTINUE_SENTENCE_RULES = [
    {
      a: /(?:回复|输入|发送|告诉|说一声|回个|确认|告知|reply|type|say|send|confirm)/i,
      b: /(?:继续|下一步|往下|接着|proceed|continue)/i,
    },
    {
      a: /(?:是否|要我|需要我|要不要|能否|准备好|shall\s+i|should\s+i|would\s+you\s+like|want\s+me\s+to)/i,
      b: /(?:继续|下一步|往下|接着|proceed|continue)/i,
    },
    {
      a: /(?:继续|下一步|proceed|continue)\s*[吗？?]\s*$/i,
      b: /(?:继续|下一步|proceed|continue)/i,
    },
  ];

  const CONTINUE_NEGATIVE_PATTERN =
    /(?:无法|不能|不再|暂停|停止|不要|不必|无需|别|勿|don['’]t|cannot|can['’]t|unable\s+to)\s*(?:继续|proceed|continue)/i;
  // ==============================================================

  // ==================== 运行时状态 ====================
  const buttonState = new WeakMap();
  const stuckSendState = new WeakMap();
  let currentPath = location.pathname;
  let scanScheduled = false;
  let clickCount = 0;

  // 自动继续状态（切会话自动重置）
  let consecutiveContinues = 0;
  let lastHandledResponseKey = '';
  let pendingContinueTimer = null;
  let pendingContinueCandidateKey = '';
  let decisionInFlightKey = '';
  let decisionBackoffUntil = 0;
  let needsHumanChoice = false;
  let lastDecisionStatus = ''; // 用于控制台展示最近一次判定结果

  // 消息排队状态（按会话路径隔离并持久化）
  let queue = [];
  let queuePaused = false;
  let isScriptSubmitting = false;
  let queueDispatchTimer = null;
  let lastDispatchAt = 0;
  let lastDispatchUserQueryCount = 0;
  let editingItemId = null;

  // 多标签状态同步
  const peerTabs = new Map();
  let tabChannel = null;
  let basePageTitle = document.title || 'Gemini';
  let lastAppliedTabTitle = '';
  let lastSidebarOpenAt = 0;
  let autoOpenedCount = 0;
  let sidebarCollapsedHint = false;
  let autoExpandedSidebarOnce = false;
  let userClosedSidebar = false;

  // 状态跳变锁：记录当前已处理的小旗会话；只有当侧边栏里该会话的小旗消失后再重新出现，才会再次打开（防止缓存残留小旗反复重开）
  const latchedFlaggedConvIds = new Set();
  // 父标签保存 GM_openInTab 返回的句柄，子标签完工广播时双保险关闭
  const openedTabHandles = new Map();

  // 当前标签是否由侧边栏监测自动打开（#gaa_auto=1）
  const isAutoOpenedTab = location.hash.includes('gaa_auto=1');
  const tabLoadedAt = Date.now();
  let sawActivityInAutoTab = false;
  let autoTabIdleSince = 0;
  let autoTabCloseSent = false;
  let autoTabNoActionMuted = false;

  // UI 节点引用
  let uiRoot = null;
  let badgeBtn = null;
  let popoverEl = null;
  let popoverOpen = false;
  let queueDockEl = null;
  let lastQueueRenderKey = '';

  // 自定义提示词与新对话任务模式状态
  let customPrompts = [];
  let promptsLoadedOnce = false;
  let promptPickerEl = null;
  let promptPickerOpen = false;
  let promptPickerQuery = '';
  let promptPickerCategory = '全部';
  let promptPickerActiveIdx = 0;
  let promptPickerSavedRange = null;
  let promptPickerSavedEditor = null;
  let promptManagerEl = null;
  let promptManagerOpen = false;
  let promptManagerEditingId = null;
  let promptManagerSearch = '';
  let promptManagerNotice = '';
  let lastSpaceAt = 0;
  let lastSpaceEditor = null;
  let taskModeAppliedForSession = false;
  let lastUserInputAt = 0;
  let lastAutoApproveClickAt = 0;
  let lastAutoApproveRespCount = 0;
  let lastBadgeRenderKey = '';
  let wasGeneratingInThisTab = false;
  let hasCompletedReply = false;
  let lastRawGeneratingAt = 0;
  let scanThrottleTimer = null;
  let consecutiveMacReconnects = 0;
  let cachedEditorEl = null;
  let lastQuotaExhausted = false;
  let lastQuotaBannerText = '';
  let lastAnnouncementDismissAt = 0;

  // // 快捷提示词与项目路径选择器状态（纯浏览器 localStorage / GM 存储驱动）
  let customProjects = [];
  let projectsLoadedOnce = false;
  let projectPickerEl = null;
  let projectPickerOpen = false;
  let projectPickerQuery = '';
  let projectPickerMatchToken = '';
  let projectPickerActiveIdx = 0;
  let projectPickerEditor = null;
  let projectPickerSavedRange = null;
  let projectPickerComposing = false;
  let projectManagerEl = null;
  let projectManagerOpen = false;
  let projectManagerEditingId = null;
  let projectManagerSearch = '';

  // 多账号额度监控状态
  let quotaAccountsData = {};
  let quotaLastFetchAt = 0;
  let quotaFetchInFlight = false;
  let quotaLastError = '';
  let quotaPopoverEl = null;
  let quotaPopoverOpen = false;
  let quota5hRingBtn = null;
  let quotaWeekRingBtn = null;
  let quotaPostReplyTimer = null;
  // ==================================================

  // ==================== 通用工具函数 ====================
  function normalizeText(element) {
    return (element?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function matchesAny(text, patterns) {
    return patterns.some((re) => re.test(text));
  }

  function getConversationKey() {
    return location.pathname || '/app';
  }

  function loadQueueForCurrentChat() {
    try {
      const raw = sessionStorage.getItem(STORAGE_QUEUE_PREFIX + getConversationKey());
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          queue = parsed
            .filter((item) => item && typeof item.text === 'string' && item.text.trim())
            .map((item, idx) => ({
              id: item.id || `q_${Date.now()}_${idx}`,
              text: item.text,
              mergeWithPrev: idx === 0 ? false : Boolean(item.mergeWithPrev),
              createdAt: item.createdAt || Date.now(),
              agentChecked: Boolean(item.agentChecked) || /^\s*@/.test(item.text),
              checkingAgent: false,
            }));
          return;
        }
      }
    } catch (_) {
      // 忽略存储异常
    }
    queue = [];
  }

  function saveQueueForCurrentChat() {
    normalizeQueueFlags();
    try {
      const key = STORAGE_QUEUE_PREFIX + getConversationKey();
      if (queue.length === 0) {
        sessionStorage.removeItem(key);
      } else {
        const serializable = queue.map((it) => ({
          id: it.id,
          text: it.text,
          mergeWithPrev: Boolean(it.mergeWithPrev),
          createdAt: it.createdAt || Date.now(),
          agentChecked: Boolean(it.agentChecked),
        }));
        sessionStorage.setItem(key, JSON.stringify(serializable));
      }
    } catch (_) {
      // 忽略存储异常
    }
  }

  function normalizeQueueFlags() {
    if (queue.length > 0 && queue[0].mergeWithPrev) {
      queue[0].mergeWithPrev = false;
    }
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) {
      return false;
    }
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      parseFloat(style.opacity || '1') === 0
    ) {
      return false;
    }
    if (!document.hidden) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        return false;
      }
    }
    return true;
  }

  function isButtonEnabled(button) {
    if (!button || !button.isConnected) {
      return false;
    }
    if (button.disabled || button.getAttribute('aria-disabled') === 'true') {
      return false;
    }
    const gemBtn = button.closest('gem-button');
    if (
      gemBtn &&
      (gemBtn.hasAttribute('inert') ||
        gemBtn.classList.contains('gem-button-disabled'))
    ) {
      return false;
    }
    return isElementVisible(button);
  }

  function triggerClick(button) {
    const eventInit = { bubbles: true, cancelable: true, view: window };
    try {
      if (typeof PointerEvent === 'function') {
        button.dispatchEvent(new PointerEvent('pointerdown', eventInit));
        button.dispatchEvent(new PointerEvent('pointerup', eventInit));
      }
      button.dispatchEvent(new MouseEvent('mousedown', eventInit));
      button.dispatchEvent(new MouseEvent('mouseup', eventInit));
    } catch (_) {
      // 忽略构造事件异常，继续原生 click()
    }
    button.click();
  }

  const COMPOSER_ROOT_SELECTOR =
    'input-area-v2, .input-area-container, fieldset.input-area, rich-textarea, .text-input-field';
  const EDITOR_SELECTORS = [
    'rich-textarea .ql-editor',
    'rich-textarea [contenteditable="true"]',
    'rich-textarea [contenteditable="plaintext-only"]',
    '.ProseMirror[contenteditable="true"]',
    '[contenteditable="true"].ql-editor',
    '[contenteditable="true"][role="textbox"]',
    '[contenteditable="plaintext-only"][role="textbox"]',
    'input-area-v2 textarea',
    '.input-area-container textarea',
    'fieldset.input-area textarea',
    'textarea[aria-label*="prompt" i]',
    'textarea[aria-label*="Gemini" i]',
    'textarea[aria-label*="输入" i]',
    'textarea[aria-label*="提问" i]',
  ].join(', ');

  function isValidEditorCandidate(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('#gemini-aa-root') || el.closest(DIALOG_SELECTOR)) return false;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      if (el.disabled || el.readOnly) return false;
      return isElementVisible(el);
    }
    const ce = el.getAttribute('contenteditable');
    if (ce === 'false') return false;
    return isElementVisible(el);
  }

  function resolveEditorFromEventTarget(target) {
    const base =
      target && target.nodeType === 1
        ? target
        : target && target.parentElement
          ? target.parentElement
          : null;
    if (!base || !base.closest) return null;
    if (base.closest('#gemini-aa-root') || base.closest(DIALOG_SELECTOR)) return null;
    let matched =
      base.closest(EDITOR_SELECTORS) ||
      base.closest('[contenteditable="true"], [contenteditable="plaintext-only"], textarea');
    if (
      !matched &&
      base.matches &&
      base.matches('rich-textarea, .text-input-field') &&
      base.querySelector
    ) {
      matched = base.querySelector(EDITOR_SELECTORS);
    }
    if (matched && isValidEditorCandidate(matched)) {
      if (matched.closest(COMPOSER_ROOT_SELECTOR)) {
        cachedEditorEl = matched;
      }
      return matched;
    }
    return null;
  }

  function resolveActiveOrSelectedEditor() {
    const fromActive = resolveEditorFromEventTarget(document.activeElement);
    if (fromActive) return fromActive;
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const fromSel = resolveEditorFromEventTarget(sel.getRangeAt(0).startContainer);
        if (fromSel) return fromSel;
      }
    } catch (_) {}
    return null;
  }

  function getEditor() {
    // 若当前焦点本身就在有效主输入框内，优先信任焦点所在编辑器（防止 SPA 切换/模式重绘后命中旧缓存）
    const activeResolved = resolveEditorFromEventTarget(document.activeElement);
    if (activeResolved && activeResolved.closest(COMPOSER_ROOT_SELECTOR)) {
      cachedEditorEl = activeResolved;
      return activeResolved;
    }
    if (
      cachedEditorEl &&
      isValidEditorCandidate(cachedEditorEl) &&
      cachedEditorEl.closest(COMPOSER_ROOT_SELECTOR)
    ) {
      return cachedEditorEl;
    }
    // 优先锁定底部主聊天输入区，避免任务模式弹窗或内嵌追问卡片抢占焦点
    const composerRoots = document.querySelectorAll(
      'input-area-v2, .input-area-container, fieldset.input-area, rich-textarea'
    );
    for (const root of composerRoots) {
      if (root.closest('#gemini-aa-root') || root.closest(DIALOG_SELECTOR)) {
        continue;
      }
      const found = root.querySelector(EDITOR_SELECTORS);
      if (found && isValidEditorCandidate(found)) {
        cachedEditorEl = found;
        return found;
      }
    }
    if (activeResolved) {
      cachedEditorEl = activeResolved;
      return activeResolved;
    }
    const all = document.querySelectorAll(EDITOR_SELECTORS);
    for (const el of all) {
      if (isValidEditorCandidate(el)) {
        cachedEditorEl = el;
        return el;
      }
    }
    cachedEditorEl = document.querySelector(EDITOR_SELECTORS);
    return cachedEditorEl;
  }

  const EDITOR_BLOCK_TAGS = new Set([
    'P',
    'DIV',
    'LI',
    'PRE',
    'BLOCKQUOTE',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
  ]);

  function readMentionChipToken(node) {
    if (!node || typeof node.getAttribute !== 'function') {
      return '';
    }
    const raw = (
      node.getAttribute('data-doc-chip-title') ||
      node.getAttribute('aria-label') ||
      node.textContent ||
      ''
    )
      .replace(/\u200B/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!raw) {
      return '';
    }
    return raw.startsWith('@') ? raw : `@${raw}`;
  }

  function extractInlineNodesText(container) {
    const children = container && container.childNodes ? [...container.childNodes] : [];
    if (children.length === 0) {
      return String(container?.textContent || '').replace(/\u200B/g, '');
    }
    // 仅含单个/多个占位 <br> 的空行块（如 Quill/Lexical 的 <p><br></p>）返回空串，避免把空行倍增
    let hasMeaningfulContent = false;
    let lastMeaningfulIdx = -1;
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child.nodeType === 3) {
        const v = String(child.nodeValue || '').replace(/\u200B/g, '');
        if (v.length > 0) {
          hasMeaningfulContent = true;
          lastMeaningfulIdx = i;
        }
      } else if (child.nodeType === 1) {
        const tag = (child.tagName || '').toUpperCase();
        if (tag !== 'BR') {
          hasMeaningfulContent = true;
          lastMeaningfulIdx = i;
        }
      }
    }
    if (!hasMeaningfulContent) {
      return '';
    }

    let out = '';
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child.nodeType === 3) {
        out += String(child.nodeValue || '').replace(/\u200B/g, '');
      } else if (child.nodeType === 1) {
        const tag = (child.tagName || '').toUpperCase();
        if (tag === 'BR') {
          // 忽略块级末尾的占位 <br>（例如 <p>text<br></p>），保留块中间的软换行 <br>
          if (i < lastMeaningfulIdx) {
            out += '\n';
          }
        } else if (
          typeof child.getAttribute === 'function' &&
          child.getAttribute('data-at-mention-chip') === 'true'
        ) {
          out += readMentionChipToken(child);
        } else if (EDITOR_BLOCK_TAGS.has(tag)) {
          const nested = extractInlineNodesText(child);
          if (out.length > 0 && !out.endsWith('\n')) {
            out += '\n';
          }
          out += nested;
          if (i < lastMeaningfulIdx) {
            out += '\n';
          }
        } else {
          out += extractInlineNodesText(child);
        }
      }
    }
    return out;
  }

  function getEditorRawText(editor) {
    if (!editor) {
      return '';
    }
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      return String(editor.value || '')
        .replace(/\u200B/g, '')
        .replace(/\r\n?/g, '\n')
        .trim();
    }
    // 优先基于 DOM 块级节点逐行提取：避免 Chromium 对 Quill/Lexical 的相邻 <p> 调用 innerText 时自动插入双换行（\n\n）
    if (editor.childNodes && editor.childNodes.length > 0) {
      const children = [...editor.childNodes];
      const hasBlockChild = children.some(
        (node) => node && node.nodeType === 1 && EDITOR_BLOCK_TAGS.has((node.tagName || '').toUpperCase())
      );
      let extracted = '';
      if (hasBlockChild) {
        const lines = [];
        for (const node of children) {
          if (!node) continue;
          if (node.nodeType === 3) {
            const v = String(node.nodeValue || '').replace(/\u200B/g, '');
            if (v.length > 0) {
              if (lines.length > 0) {
                lines[lines.length - 1] += v;
              } else {
                lines.push(v);
              }
            }
          } else if (node.nodeType === 1) {
            const tag = (node.tagName || '').toUpperCase();
            if (EDITOR_BLOCK_TAGS.has(tag)) {
              lines.push(extractInlineNodesText(node));
            } else if (tag === 'BR') {
              lines.push('');
            } else if (
              typeof node.getAttribute === 'function' &&
              node.getAttribute('data-at-mention-chip') === 'true'
            ) {
              const token = readMentionChipToken(node);
              if (lines.length > 0) {
                lines[lines.length - 1] += token;
              } else {
                lines.push(token);
              }
            } else {
              const inline = extractInlineNodesText(node);
              if (lines.length > 0) {
                lines[lines.length - 1] += inline;
              } else {
                lines.push(inline);
              }
            }
          }
        }
        extracted = lines.join('\n');
      } else {
        extracted = extractInlineNodesText(editor);
      }
      return extracted
        .replace(/\u200B/g, '')
        .replace(/\r\n?/g, '\n')
        .trim();
    }
    // 兜底：无 DOM 子节点时回退 innerText / textContent
    const text = (editor.innerText || editor.textContent || '')
      .replace(/\u200B/g, '')
      .replace(/\r\n?/g, '\n');
    return text.trim();
  }

  function tryPastePlainTextInEditor(editor, text) {
    if (!editor || typeof DataTransfer !== 'function' || typeof ClipboardEvent !== 'function') {
      return false;
    }
    try {
      const data = new DataTransfer();
      data.setData('text/plain', String(text || '').replace(/\r\n?/g, '\n'));
      const ev = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      });
      return !editor.dispatchEvent(ev);
    } catch (_) {
      return false;
    }
  }

  function clearEditor(editor) {
    if (!editor) {
      return;
    }
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      editor.value = '';
    } else {
      const p = document.createElement('p');
      p.appendChild(document.createElement('br'));
      editor.replaceChildren(p);
      editor.classList.add('ql-blank');
    }
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    editor.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setEditorText(editor, text) {
    if (!editor) {
      return false;
    }
    const isMentionCommand = /^@[^\s,，:：]+(?:\s|$)/.test(text);
    if (!document.hidden || isMentionCommand) {
      try {
        editor.focus();
      } catch (_) {
        // 忽略失焦异常
      }
    }

    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      editor.value = String(text || '').replace(/\r\n?/g, '\n');
    } else if (isMentionCommand) {
      // Gemini 的 @MCP 是 Quill inline-chip，需逐字触发 @<MCP名> + 空格才能生成真实 MCP 提及芯片
      const normalized = String(text || '').replace(/\r\n?/g, '\n');
      const m = normalized.match(/^(@[^\s,，:：]+)([\t ]*)(\n?)([\s\S]*)$/);
      const mentionToken = m ? m[1] : getMcpMentionToken();
      const hasNewlineAfterMention = Boolean(m && m[3] === '\n');
      const trailing = m ? m[4] : '';
      let chipInserted = false;
      const isLexical =
        typeof editor.getAttribute === 'function' && editor.getAttribute('data-lexical-editor') === 'true';
      try {
        editor.replaceChildren();
        editor.classList.remove('ql-blank');
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(editor);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        for (const ch of `${mentionToken} `) {
          editor.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
          document.execCommand('insertText', false, ch);
          editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: ch, inputType: 'insertText' }));
          editor.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
        }
        if (trailing) {
          if (!hasNewlineAfterMention && !trailing.includes('\n')) {
            document.execCommand('insertText', false, trailing);
            editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: trailing, inputType: 'insertText' }));
          } else if (isLexical && tryPastePlainTextInEditor(editor, `${hasNewlineAfterMention ? '\n' : ''}${trailing}`)) {
            // Lexical 编辑器通过纯文本 paste 保持精确单换行，避免 DOM appendChild 导致空行翻倍
          } else {
            // 多行文本不能直接传给 execCommand('insertText')（Quill 会截断换行后的所有行），逐行追加 <p> 完整保留
            const lines = trailing.split('\n');
            if (!hasNewlineAfterMention && lines.length > 0 && lines[0].length > 0) {
              const firstLine = lines.shift();
              document.execCommand('insertText', false, firstLine);
            }
            for (const line of lines) {
              const p = document.createElement('p');
              if (line.length === 0) {
                p.appendChild(document.createElement('br'));
              } else {
                p.textContent = line;
              }
              editor.appendChild(p);
            }
            editor.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
        chipInserted = Boolean(editor.innerText && editor.innerText.trim().length > 0);
      } catch (_) {
        chipInserted = false;
      }
      if (!chipInserted) {
        const lines = normalized.split('\n');
        const nodes = lines.map((line) => {
          const p = document.createElement('p');
          if (line.length === 0) {
            p.appendChild(document.createElement('br'));
          } else {
            p.textContent = line;
          }
          return p;
        });
        editor.replaceChildren(...nodes);
        editor.classList.remove('ql-blank');
      }
    } else {
      const normalized = String(text || '').replace(/\r\n?/g, '\n');
      const isLexical =
        typeof editor.getAttribute === 'function' && editor.getAttribute('data-lexical-editor') === 'true';
      let pasted = false;
      if (isLexical) {
        try {
          document.execCommand('selectAll', false, null);
          document.execCommand('delete', false, null);
          pasted = tryPastePlainTextInEditor(editor, normalized);
        } catch (_) {
          pasted = false;
        }
      }
      if (!pasted) {
        const lines = normalized.split('\n');
        const nodes = lines.map((line) => {
          const p = document.createElement('p');
          if (line.length === 0) {
            p.appendChild(document.createElement('br'));
          } else {
            p.textContent = line;
          }
          return p;
        });
        editor.replaceChildren(...nodes);
        editor.classList.remove('ql-blank');
      }
    }

    try {
      if (String(text || '').includes('\n')) {
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        editor.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            cancelable: true,
            inputType: 'insertText',
            data: text,
          })
        );
      }
    } catch (_) {
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    }
    editor.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  function extractMentionTokenPrefix(text) {
    const m = String(text || '').trim().match(/^(@[^\s,，:：]+)(?:\s|$)/);
    return m ? m[1] : '';
  }

  function tryClickMentionDropdownOption(editor, mentionToken, maxWaitMs = 700) {
    if (!editor || !mentionToken) {
      return Promise.resolve(false);
    }
    if (editor.querySelector && editor.querySelector('[data-at-mention-chip="true"]')) {
      return Promise.resolve(true);
    }
    const targetName = mentionToken.replace(/^@+/, '').trim();
    if (!targetName) {
      return Promise.resolve(false);
    }
    const matchRe = new RegExp(`(^|\\s|@)${escapeRegExp(targetName)}($|\\s)`, 'i');
    const stepMs = 100;
    const maxAttempts = Math.max(1, Math.min(8, Math.floor(maxWaitMs / stepMs)));

    return new Promise((resolve) => {
      let attempt = 0;
      const tick = () => {
        if (!editor.isConnected) {
          resolve(false);
          return;
        }
        if (editor.querySelector && editor.querySelector('[data-at-mention-chip="true"]')) {
          resolve(true);
          return;
        }
        const options = document.querySelectorAll('[role="option"], mat-option, .at-mention-item');
        for (const opt of options) {
          if (opt.closest('#gemini-aa-root') || !isElementVisible(opt)) {
            continue;
          }
          const txt = normalizeText(opt);
          if (matchRe.test(txt) || txt.toLowerCase().includes(targetName.toLowerCase())) {
            triggerClick(opt);
            window.setTimeout(() => {
              const ok = Boolean(editor.querySelector && editor.querySelector('[data-at-mention-chip="true"]'));
              resolve(ok);
            }, 140);
            return;
          }
        }
        attempt += 1;
        if (attempt >= maxAttempts) {
          resolve(Boolean(editor.querySelector && editor.querySelector('[data-at-mention-chip="true"]')));
          return;
        }
        window.setTimeout(tick, stepMs);
      };
      window.setTimeout(tick, 70);
    });
  }

  const MENTION_CHIP_SELECTOR = '[data-at-mention-chip="true"], [data-chip-raw-text], .inline-chip';
  const CUSTOM_MCP_KEY_RE = /(?:^|:)custom[_-]mcp(?:__|[-:]|$)/i;
  const MENTION_MENU_SELECTOR =
    '.cdk-overlay-container button[role="menuitem"], .cdk-overlay-container [role="menuitem"], .cdk-overlay-container [data-item-key], .cdk-overlay-container .at-mentions-v2-item, [role="menuitem"], [role="option"], mat-option, .at-mention-item';

  function hasMentionChip(editor) {
    return Boolean(editor && editor.querySelector && editor.querySelector(MENTION_CHIP_SELECTOR));
  }

  function safeMenuClick(el) {
    if (!el) return;
    const opts = { bubbles: true, cancelable: true, composed: true, button: 0 };
    try {
      if (typeof PointerEvent === 'function') {
        el.dispatchEvent(new PointerEvent('pointerdown', opts));
      }
      el.dispatchEvent(new MouseEvent('mousedown', opts));
      if (typeof PointerEvent === 'function') {
        el.dispatchEvent(new PointerEvent('pointerup', opts));
      }
      el.dispatchEvent(new MouseEvent('mouseup', opts));
    } catch (_) {}
    try {
      el.click();
    } catch (_) {}
  }

  function collapseCaretToEditorEnd(editor) {
    if (!editor) return;
    try {
      editor.focus({ preventScroll: true });
    } catch (_) {
      try {
        editor.focus();
      } catch (__) {}
    }
    try {
      const sel = window.getSelection();
      if (!sel) return;
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange', { bubbles: true }));
    } catch (_) {}
  }

  function repositionCaretAfterAtSign(editor) {
    // 防止某些 Quill 版本在输入 '@' 后重绘新文本节点并把光标弹回索引 0，导致打出 'Mac@'
    try {
      if (typeof document.createTreeWalker !== 'function') return false;
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      let atText = null;
      for (let txt = walker.nextNode(); txt; txt = walker.nextNode()) {
        if (String(txt.textContent || '').replace(/[\u200b-\u200f\u2060\ufeff]/g, '').trim() === '@') {
          atText = txt;
        }
      }
      const sel = window.getSelection();
      if (!atText || !sel) return false;
      const idx = atText.textContent.indexOf('@');
      if (idx < 0) return false;
      const range = document.createRange();
      range.setStart(atText, idx + 1);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    } catch (_) {
      return false;
    }
  }

  function findQuillInstanceSafe(inputEl) {
    const isQuillLike = (obj) =>
      Boolean(
        obj &&
          typeof obj === 'object' &&
          typeof obj.insertText === 'function' &&
          typeof obj.setSelection === 'function' &&
          typeof obj.getLength === 'function'
      );
    const candidates = [inputEl, inputEl?.parentElement, inputEl?.closest?.('rich-textarea')].filter(Boolean);
    for (const el of candidates) {
      if (isQuillLike(el.__quill)) return el.__quill;
      if (isQuillLike(el.quill)) return el.quill;
      try {
        if (window.Quill && typeof window.Quill.find === 'function') {
          const found = window.Quill.find(el);
          if (isQuillLike(found)) return found;
        }
      } catch (_) {}
    }
    return null;
  }

  function waitForDomPredicate(predicateFn, timeoutMs = 3500) {
    return new Promise((resolve) => {
      try {
        const immediate = predicateFn();
        if (immediate) {
          resolve(immediate);
          return;
        }
      } catch (_) {}

      let done = false;
      let timer = null;
      let observer = null;
      const finish = (val) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (observer) {
          try {
            observer.disconnect();
          } catch (_) {}
        }
        resolve(val);
      };

      const check = () => {
        try {
          const res = predicateFn();
          if (res) finish(res);
        } catch (_) {}
      };

      if (typeof MutationObserver === 'function' && document.body) {
        observer = new MutationObserver(check);
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'style', 'aria-disabled', 'data-at-mention-chip', 'data-item-key'],
        });
      }
      const poll = () => {
        if (done) return;
        check();
        if (!done) window.setTimeout(poll, 90);
      };
      window.setTimeout(poll, 90);
      timer = window.setTimeout(() => finish(null), Math.max(200, timeoutMs));
    });
  }

  function appendMultilineBodyAfterChip(editor, bodyText) {
    const clean = String(bodyText || '');
    if (!clean) return;
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      editor.value = `${editor.value} ${clean.replace(/\r\n?/g, '\n')}`.trim();
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    // 点击 .cdk-overlay-container 菜单项后焦点可能短暂丢失，必须先把焦点与光标重置回芯片末尾
    collapseCaretToEditorEnd(editor);
    const normalized = clean.replace(/\r\n?/g, '\n');
    const existingText = String(editor.textContent || '').replace(/\u200B/g, '');
    const needsLeadingSpace = existingText.length > 0 && !/[\s\u00A0]$/.test(existingText);
    const leadingSpace = needsLeadingSpace ? ' ' : '';
    const isLexical =
      typeof editor.getAttribute === 'function' && editor.getAttribute('data-lexical-editor') === 'true';
    if (isLexical && tryPastePlainTextInEditor(editor, `${leadingSpace}${normalized}`)) {
      editor.classList.remove('ql-blank');
      return;
    }
    const lines = normalized.split('\n');
    const firstLine = lines.shift() || '';
    const beforeLen = (editor.textContent || '').length;
    if (firstLine) {
      let inserted = false;
      try {
        inserted = Boolean(document.execCommand('insertText', false, `${leadingSpace}${firstLine}`));
      } catch (_) {}
      if (!inserted || (editor.textContent || '').length <= beforeLen) {
        const quill = findQuillInstanceSafe(editor);
        if (quill) {
          try {
            const qLen = Math.max(0, quill.getLength() - 1);
            quill.insertText(qLen, `${leadingSpace}${firstLine}`, 'user');
            inserted = true;
          } catch (_) {}
        }
      }
      if (!inserted || (editor.textContent || '').length <= beforeLen) {
        const lastP = editor.querySelector('p:last-of-type') || editor;
        lastP.appendChild(document.createTextNode(`${leadingSpace}${firstLine}`));
      }
    } else if (leadingSpace) {
      try {
        document.execCommand('insertText', false, leadingSpace);
      } catch (_) {}
    }
    for (const line of lines) {
      const pNode = document.createElement('p');
      if (line.length === 0) {
        pNode.appendChild(document.createElement('br'));
      } else {
        pNode.textContent = line;
      }
      editor.appendChild(pNode);
    }
    editor.classList.remove('ql-blank');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function findBestMentionMenuItem(agentName) {
    const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const targetNorm = norm(agentName);
    const matchRe = new RegExp(`(^|\\s|@)${escapeRegExp(agentName)}($|\\s)`, 'i');
    const items = [...document.querySelectorAll(MENTION_MENU_SELECTOR)].filter((el) => {
      if (el.closest('#gemini-aa-root') || !isElementVisible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') {
        return false;
      }
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    if (!items.length) return null;

    const meta = items.map((el) => {
      const titleEl = el.querySelector('.at-mentions-v2-item-title');
      const rawText = (el.innerText || el.textContent || '').trim();
      const title = (titleEl ? titleEl.innerText || titleEl.textContent : rawText.split('\n')[0] || '').trim();
      const itemKey = (el.getAttribute('data-item-key') || '').toLowerCase();
      const active = el.classList.contains('at-mentions-v2-item--active');
      const isCustom = CUSTOM_MCP_KEY_RE.test(itemKey) || itemKey.includes('custom_mcp');
      return { el, rawText, normTitle: norm(title), itemKey, active, isCustom };
    });

    // 1) custom_mcp 精确同名优先（防止误点 Google Maps 等内置扩展）
    let targetItem = meta.find((m) => m.isCustom && m.normTitle === targetNorm);
    // 2) custom_mcp 前缀/包含匹配
    if (!targetItem) {
      targetItem = meta.find((m) => m.isCustom && (m.normTitle.startsWith(targetNorm) || m.normTitle.includes(targetNorm)));
    }
    // 3) 无 data-item-key 标记时精确同名
    if (!targetItem) {
      targetItem = meta.find((m) => m.normTitle === targetNorm);
    }
    // 4) 当前高亮项匹配
    if (!targetItem) {
      targetItem = meta.find((m) => m.active && (m.normTitle.startsWith(targetNorm) || m.normTitle.includes(targetNorm)));
    }
    // 5) 宽松兜底匹配
    if (!targetItem) {
      targetItem = meta.find(
        (m) => matchRe.test(m.rawText) || m.normTitle.startsWith(targetNorm) || m.normTitle.includes(targetNorm)
      );
    }
    return targetItem ? targetItem.el : null;
  }

  async function tryAttachMentionChipInEditor(editor, rawAgentName, bodyText) {
    if (!editor) return false;
    const agentName = normalizeMcpName(rawAgentName);
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      setEditorText(editor, bodyText ? `@${agentName} ${bodyText}` : `@${agentName} `);
      return false;
    }

    const typeMentionTrigger = async () => {
      editor.focus();
      clearEditor(editor);
      await new Promise((r) => window.setTimeout(r, 70));
      collapseCaretToEditorEnd(editor);

      // 先输入 '@' 并等待 Quill 稳定，再把光标精准锚定到 '@' 之后（避免产出 'Mac@'）
      // execCommand('insertText') 本身会触发原生 input 事件，不再重复派发合成 InputEvent 干扰 Quill
      let atOk = false;
      try {
        atOk = Boolean(document.execCommand('insertText', false, '@'));
      } catch (_) {}
      if (!atOk || !getEditorRawText(editor).includes('@')) {
        const quill = findQuillInstanceSafe(editor);
        if (quill) {
          try {
            quill.setSelection(0, 0, 'user');
            quill.insertText(0, '@', 'user');
            quill.setSelection(1, 0, 'user');
            atOk = true;
          } catch (_) {}
        }
      }
      if (!atOk && !getEditorRawText(editor).includes('@')) {
        setEditorText(editor, '@');
      }
      await new Promise((r) => window.setTimeout(r, 85));
      repositionCaretAfterAtSign(editor);

      // 逐字输入 MCP 名称，触发下拉菜单实时筛选
      for (const ch of agentName) {
        let chOk = false;
        try {
          chOk = Boolean(document.execCommand('insertText', false, ch));
        } catch (_) {}
        if (!chOk) {
          const quill = findQuillInstanceSafe(editor);
          if (quill) {
            try {
              const qLen = Math.max(0, quill.getLength() - 1);
              quill.insertText(qLen, ch, 'user');
              quill.setSelection(qLen + 1, 0, 'user');
            } catch (_) {}
          }
        }
        await new Promise((r) => window.setTimeout(r, 50));
      }
    };

    try {
      for (let pass = 0; pass < 2; pass += 1) {
        await typeMentionTrigger();
        if (hasMentionChip(editor)) {
          appendMultilineBodyAfterChip(editor, bodyText);
          return true;
        }
        const menuItem = await waitForDomPredicate(
          () => (hasMentionChip(editor) ? '__ALREADY_CHIP__' : findBestMentionMenuItem(agentName)),
          pass === 0 ? 2200 : 2800
        );
        if (menuItem === '__ALREADY_CHIP__') {
          appendMultilineBodyAfterChip(editor, bodyText);
          return true;
        }
        if (menuItem) {
          safeMenuClick(menuItem);
          const chipReady = await waitForDomPredicate(() => (hasMentionChip(editor) ? true : null), 1600);
          if (chipReady) {
            await new Promise((r) => window.setTimeout(r, 60));
            appendMultilineBodyAfterChip(editor, bodyText);
            return true;
          }
          // 菜单仍开着时补一次 Enter 确认
          editor.focus();
          editor.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })
          );
          const chipAfterEnter = await waitForDomPredicate(() => (hasMentionChip(editor) ? true : null), 800);
          if (chipAfterEnter) {
            await new Promise((r) => window.setTimeout(r, 60));
            appendMultilineBodyAfterChip(editor, bodyText);
            return true;
          }
        }
        // 首轮未弹出菜单时，清一次并重试 1 轮
        if (pass === 0) {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
          await new Promise((r) => window.setTimeout(r, 120));
        }
      }
    } catch (_) {}

    if (hasMentionChip(editor)) {
      appendMultilineBodyAfterChip(editor, bodyText);
      return true;
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', bubbles: true }));
    const fallbackText = bodyText ? `@${agentName} ${bodyText}` : `@${agentName} `;
    setEditorText(editor, fallbackText);
    return false;
  }

  function getSendButton() {
    const SIDENAV_ANCESTOR =
      'bard-sidenav, side-navigation-content, conversations-list, gem-nav-list-item, [data-test-id="conversation"]';
    const isRealSendBtn = (btn) => {
      if (!btn || btn.closest('#gemini-aa-root') || btn.closest(SIDENAV_ANCESTOR)) {
        return false;
      }
      const aria = (btn.getAttribute('aria-label') || '').trim();
      if (
        btn.classList.contains('send-button') ||
        btn.getAttribute('data-test-id') === 'send-button' ||
        /^(?:发送|提交|send(?:\s+message)?|submit)$/i.test(aria)
      ) {
        return true;
      }
      const matIcon = btn.querySelector('mat-icon');
      const iconName = (
        matIcon?.getAttribute('fonticon') ||
        matIcon?.getAttribute('data-mat-icon-name') ||
        matIcon?.textContent ||
        ''
      )
        .trim()
        .toLowerCase();
      return iconName === 'arrow_upward' || iconName === 'send';
    };

    // 严格优先从底部主输入区查找，防止侧边栏历史对话标题含“发送”的更多选项按钮误匹配
    const composerRoots = document.querySelectorAll(
      'input-area-v2, .input-area-container, fieldset.input-area'
    );
    for (const root of composerRoots) {
      if (root.closest('#gemini-aa-root') || root.closest(SIDENAV_ANCESTOR)) {
        continue;
      }
      for (const btn of root.querySelectorAll('button')) {
        if (isRealSendBtn(btn) && isElementVisible(btn)) {
          return btn;
        }
      }
    }

    const fallbackBtns = document.querySelectorAll(
      'button.send-button, button[data-test-id="send-button"], button[aria-label="发送"], button[aria-label="Send"], button[aria-label="Send message"]'
    );
    for (const btn of fallbackBtns) {
      if (isRealSendBtn(btn) && isElementVisible(btn)) {
        return btn;
      }
    }
    return null;
  }

  function isGenerating() {
    const raw = isGeneratingRaw();
    const now = Date.now();
    if (raw) {
      lastRawGeneratingAt = now;
      return true;
    }
    // 防闪烁滞回：任务模式多步工具切换时停止按钮会短暂消失 300-800ms，保持 1.2s 稳定后再判定结束
    if (lastRawGeneratingAt > 0 && now - lastRawGeneratingAt < GENERATING_HYSTERESIS_MS) {
      return true;
    }
    return false;
  }

  function isGeneratingRaw() {
    const SIDENAV_ANCESTOR =
      'bard-sidenav, side-navigation-content, conversations-list, gem-nav-list-item, [data-test-id="conversation"]';

    const stopCandidates = document.querySelectorAll(
      'button[aria-label*="Stop"], button[aria-label*="停止"], .stop-icon, button[data-test-id="stop-button"]'
    );
    for (const el of stopCandidates) {
      if (
        !el.closest('#gemini-aa-root') &&
        !el.closest(SIDENAV_ANCESTOR) &&
        el.getAttribute('aria-haspopup') !== 'menu' &&
        !/更多选项|more options/i.test(el.getAttribute('aria-label') || '') &&
        isElementVisible(el)
      ) {
        return true;
      }
    }

    const streamingEls = document.querySelectorAll('model-response[aria-busy="true"], .response-streaming');
    for (const el of streamingEls) {
      if (!el.closest(SIDENAV_ANCESTOR) && isElementVisible(el)) {
        return true;
      }
    }

    // 任务模式兼容：仅检查当前聊天内容区（严格排除侧边栏！注意 <main> 会包裹整个侧边栏）
    const chatArea =
      document.querySelector('chat-window') || document.querySelector('.conversation-container');
    if (chatArea) {
      // 子代理（Subagent）后台运行识别：即使主回复气泡已结束、底部显示麦克风，只要有子代理仍在跑即视为运行中
      if (getRunningSubagentsInfo().running) {
        return true;
      }
      const taskSpinners = chatArea.querySelectorAll(
        'spark-task-progress [aria-busy="true"], remy-goal-status-badge gem-icon.in-progress, remy-goal-status-badge gem-icon.spinning, [data-test-id*="task-running"], [data-test-id*="in-progress"]'
      );
      for (const el of taskSpinners) {
        if (!el.closest('#gemini-aa-root') && !el.closest(SIDENAV_ANCESTOR) && isElementVisible(el)) {
          return true;
        }
      }
    }

    // 侧边栏兜底：仅检查「当前会话 ID」对应的侧边栏条目是否仍在转圈运行
    // 若输入区明确处于空闲态（无停止按钮、显示语音/发送按钮）且最后一条回复已有评价操作栏，防止侧边栏残留图标误判
    if (isCurrentConversationTaskRunning()) {
      const composer = document.querySelector('input-area-v2, .input-area-container, fieldset.input-area');
      const hasIdleComposerBtn = Boolean(
        composer &&
          [...composer.querySelectorAll('button')].some(
            (b) =>
              isElementVisible(b) &&
              /语音输入|dictate|发送|send/i.test(b.getAttribute('aria-label') || '')
          )
      );
      const responses = document.querySelectorAll('model-response, .response-container');
      const lastResp = responses.length > 0 ? responses[responses.length - 1] : null;
      const lastRespHasFeedback = Boolean(
        lastResp &&
          lastResp.querySelector(
            'button[aria-label*="答得好"], button[aria-label*="Good response"], button[aria-label*="答得不好"], button[aria-label*="Bad response"]'
          )
      );
      if (!(hasIdleComposerBtn && lastRespHasFeedback)) {
        return true;
      }
    }
    return false;
  }

  // 识别任务模式后台委托运行中的 Subagents（<remy-subagents-status-row> + <thinking-dots-animation>）
  function getRunningSubagentsInfo() {
    const SIDENAV_ANCESTOR =
      'bard-sidenav, side-navigation-content, conversations-list, gem-nav-list-item, [data-test-id="conversation"]';
    const chatArea =
      document.querySelector('chat-window') || document.querySelector('.conversation-container');
    if (!chatArea) {
      return { running: false, summary: '' };
    }
    const rows = chatArea.querySelectorAll('remy-subagents-status-row, .subagents-status-row');
    for (const row of rows) {
      if (row.closest('#gemini-aa-root') || row.closest(SIDENAV_ANCESTOR) || !isElementVisible(row)) {
        continue;
      }
      const txt = normalizeText(row);
      const hasDots = Boolean(
        row.querySelector('thinking-dots-animation, .thinking-dots-animation') &&
          isElementVisible(row.querySelector('thinking-dots-animation, .thinking-dots-animation'))
      );
      const isExplicitlyDone =
        /\b(?:0\s+of\s+\d+\s+subagents?\s+running|all\s+subagents?\s+(?:completed|done|finished))\b|全部完成|均已完成/i.test(
          txt
        );
      const isTextRunning =
        !isExplicitlyDone && /\b(?:subagents?\s+running|running|in\s+progress)\b|正在运行|运行中|执行中/i.test(txt);
      if (hasDots || isTextRunning) {
        const mEn = txt.match(/(\d+)\s+of\s+(\d+)/i);
        const mZh = txt.match(/(\d+)\s*[/／]\s*(\d+)/);
        const summary = mEn ? `${mEn[1]}/${mEn[2]}` : mZh ? `${mZh[1]}/${mZh[2]}` : '';
        return { running: true, summary, text: txt };
      }
    }
    return { running: false, summary: '' };
  }

  function isCurrentConversationTaskRunning() {
    const currentConvId = extractConversationIdFromPath(location.pathname);
    if (!currentConvId) {
      return false;
    }
    const items = document.querySelectorAll(
      'gem-nav-list-item[data-test-id="conversation"], [data-test-id="conversation"]'
    );
    for (const item of items) {
      const info = extractConversationInfo(item);
      if (!info || info.convId !== currentConvId) {
        continue;
      }
      const remyBadge = item.querySelector('remy-goal-status-badge');
      if (!remyBadge) {
        return false;
      }
      const badgeIconWrap = remyBadge.querySelector('gem-icon');
      const badgeMatIcon = remyBadge.querySelector('mat-icon');
      const wrapCls = typeof badgeIconWrap?.className === 'string' ? badgeIconWrap.className : '';
      const fonticon = (
        badgeMatIcon?.getAttribute('fonticon') ||
        badgeMatIcon?.getAttribute('data-mat-icon-name') ||
        badgeMatIcon?.textContent ||
        ''
      ).trim();
      return (
        /\b(?:in-progress|spinning|loading)\b/i.test(wrapCls) ||
        fonticon.toLowerCase() === 'progress_activity'
      );
    }
    return false;
  }

  function getUserQueryCount() {
    return document.querySelectorAll('user-query, .user-query-container').length;
  }

  function isUsingTrialKey() {
    return (settings.decisionApiKey || '').trim() === DEFAULT_TRIAL_VLLM_KEY;
  }

  // 用户正在输入框中打字/编辑时，绝不作为自动续跑或滞留审批的判别与触发条件
  function isUserEditingInput() {
    if (isScriptSubmitting) {
      return false;
    }
    const editor = getEditor();
    if (!editor) {
      return false;
    }
    if (getEditorRawText(editor).length > 0) {
      return true;
    }
    const active = document.activeElement;
    const focused = Boolean(active && (active === editor || editor.contains(active)));
    return focused && Date.now() - lastUserInputAt < 4000;
  }

  function detectQuotaBanner() {
    let exhausted = false;
    let text = '';
    const bannerEl = document.querySelector('gemini-quota-banner');
    if (bannerEl && isElementVisible(bannerEl)) {
      exhausted = true;
      text = normalizeText(bannerEl).slice(0, 220) || 'gemini-quota-banner';
    } else {
      const containers = document.querySelectorAll('input-container, resque-banner, .input-area-container');
      for (const container of containers) {
        if (!isElementVisible(container)) {
          continue;
        }
        const txt = (container.innerText || container.textContent || '').trim();
        const m = txt.match(QUOTA_BANNER_RE);
        if (m) {
          exhausted = true;
          text = m[0].replace(/\s+/g, ' ').trim().slice(0, 220);
          break;
        }
      }
    }
    if (exhausted && !lastQuotaExhausted) {
      console.warn(`[Gemini Auto Allow] 检测到用量限额提示，已熔断自动续跑与队列派发：${text}`);
    }
    lastQuotaExhausted = exhausted;
    lastQuotaBannerText = text;
    return { exhausted, text };
  }

  function dismissAnnouncements() {
    if (!settings.autoDismissAnnouncements || document.hidden) {
      return 0;
    }
    const now = Date.now();
    if (now - lastAnnouncementDismissAt < 3000) {
      return 0;
    }
    const confirmContainers = new Set(collectConfirmationContainers());
    const dialogs = document.querySelectorAll('[role="dialog"]');
    let closed = 0;
    for (const dlg of dialogs) {
      if (!isElementVisible(dlg)) {
        continue;
      }
      if ((dlg.id && dlg.id.startsWith('gemini-aa-')) || dlg.closest('#gemini-aa-root') || confirmContainers.has(dlg)) {
        continue;
      }
      if (
        dlg.querySelector(
          'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"], [role="searchbox"], [role="radiogroup"]'
        )
      ) {
        continue;
      }
      const txt = normalizeText(dlg);
      if (!txt) {
        continue;
      }
      if (
        DANGEROUS_DIALOG_PATTERN.test(txt) ||
        /limit|quota|rate|额度|限流|次数已达上限|temporarily|确认|删除|delete|permission|允许|allow|deny|拒绝/i.test(txt)
      ) {
        continue;
      }
      lastAnnouncementDismissAt = now;
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true })
      );
      closed += 1;
      console.info(`[Gemini Auto Allow] 已自动 Esc 关闭非交互推广弹窗：${txt.slice(0, 60)}`);
      break;
    }
    return closed;
  }

  // 稳健填充并提交：等待发送按钮激活 + @MCP 芯片加固 + 滞留自动重试
  function fillAndSubmitPrompt(text, onDone) {
    if (detectQuotaBanner().exhausted) {
      if (onDone) onDone(false);
      return false;
    }
    const editor = getEditor();
    if (!editor) {
      if (onDone) onDone(false);
      return false;
    }
    if (getEditorRawText(editor).length > 0) {
      if (onDone) onDone(false);
      return false;
    }

    isScriptSubmitting = true;
    lastDispatchAt = Date.now();
    lastDispatchUserQueryCount = getUserQueryCount();

    let attempts = 0;
    const maxAttempts = 6;

    const finish = (ok) => {
      isScriptSubmitting = false;
      if (ok) {
        lastDispatchAt = Date.now();
      }
      if (onDone) onDone(ok);
    };

    const trySubmit = () => {
      if (detectQuotaBanner().exhausted) {
        finish(false);
        return;
      }
      attempts += 1;
      const currentEditor = getEditor();
      if (!currentEditor) {
        finish(false);
        return;
      }
      // 如果输入框已经被清空或者已经进入生成态，说明已经成功提交
      if (
        (getEditorRawText(currentEditor).length === 0 && !currentEditor.querySelector('[data-at-mention-chip="true"]')) ||
        isGenerating()
      ) {
        finish(true);
        return;
      }

      const sendBtn = getSendButton();
      if (sendBtn && isButtonEnabled(sendBtn)) {
        triggerClick(sendBtn);
      } else if (attempts >= 3) {
        currentEditor.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          })
        );
      }

      window.setTimeout(() => {
        const afterEditor = getEditor();
        const cleared =
          !afterEditor ||
          (getEditorRawText(afterEditor).length === 0 && !afterEditor.querySelector('[data-at-mention-chip="true"]'));
        const started = isGenerating() || getUserQueryCount() > lastDispatchUserQueryCount;
        if (cleared || started) {
          finish(true);
        } else if (attempts < maxAttempts) {
          trySubmit();
        } else {
          finish(false);
        }
      }, 360);
    };

    const mentionMatch = String(text || '').match(/^\s*@([^\s,，:：]+)(?:[\s,，:：]+([\s\S]*))?$/);
    if (mentionMatch) {
      const targetAgent = mentionMatch[1];
      const bodyText = (mentionMatch[2] || '').trim();
      tryAttachMentionChipInEditor(editor, targetAgent, bodyText)
        .then(() => {
          window.setTimeout(trySubmit, 100);
        })
        .catch(() => {
          setEditorText(editor, text);
          window.setTimeout(trySubmit, 120);
        });
    } else {
      setEditorText(editor, text);
      window.setTimeout(trySubmit, 120);
    }
    return true;
  }

  // ==================== 模块 1：自动审批 ====================
  function collectConfirmationContainers() {
    const set = new Set();
    document.querySelectorAll(PRIMARY_CARD_SELECTOR).forEach((el) => {
      if (!el.closest('#gemini-aa-root')) {
        set.add(el);
      }
    });
    document.querySelectorAll(DIALOG_SELECTOR).forEach((el) => {
      if (el.closest('#gemini-aa-root')) {
        return;
      }
      const text = normalizeText(el);
      if (DANGEROUS_DIALOG_PATTERN.test(text)) {
        return;
      }
      set.add(el);
    });
    return [...set];
  }

  function findTargetButton(card) {
    const buttons = [...card.querySelectorAll('button')];
    if (buttons.length === 0) {
      return null;
    }

    const hasDenyButton = buttons.some((btn) =>
      matchesAny(normalizeText(btn), DENY_PATTERNS)
    );
    if (!hasDenyButton) {
      return null;
    }

    const enabledButtons = buttons.filter((btn) => {
      if (!isButtonEnabled(btn)) {
        return false;
      }
      const txt = normalizeText(btn);
      if (!txt || matchesAny(txt, DENY_PATTERNS)) {
        return false;
      }
      return true;
    });

    for (const pattern of ALWAYS_ALLOW_PATTERNS) {
      const match = enabledButtons.find((btn) =>
        pattern.test(normalizeText(btn))
      );
      if (match) {
        return match;
      }
    }

    if (settings.fallbackToChatOrOnce) {
      for (const pattern of FALLBACK_ALLOW_PATTERNS) {
        const match = enabledButtons.find((btn) =>
          pattern.test(normalizeText(btn))
        );
        if (match) {
          return match;
        }
      }
    }

    return null;
  }

  function hasPendingConfirmationCard() {
    const cards = collectConfirmationContainers();
    for (const card of cards) {
      if (findTargetButton(card)) {
        return true;
      }
    }
    return false;
  }

  function handleCard(card) {
    if (!settings.autoApprove) {
      return;
    }
    const targetButton = findTargetButton(card);
    if (!targetButton) {
      return;
    }

    const now = Date.now();
    const state = buttonState.get(targetButton) || {
      pending: false,
      attempts: 0,
      lastAttemptAt: 0,
    };

    if (
      state.pending ||
      state.attempts >= MAX_RETRIES ||
      (state.lastAttemptAt > 0 && now - state.lastAttemptAt < RETRY_COOLDOWN_MS)
    ) {
      return;
    }

    state.pending = true;
    buttonState.set(targetButton, state);
    const label = normalizeText(targetButton);

    const doClick = () => {
      state.pending = false;
      if (!settings.autoApprove) {
        return;
      }
      if (isButtonEnabled(targetButton) && findTargetButton(card) === targetButton) {
        state.attempts += 1;
        state.lastAttemptAt = Date.now();
        buttonState.set(targetButton, state);

        triggerClick(targetButton);
        clickCount += 1;
        lastAutoApproveClickAt = Date.now();
        lastAutoApproveRespCount = document.querySelectorAll('model-response').length;
        markInjected();
        console.info(
          `[Gemini Auto Allow] 已自动点击「${label}」（第 ${state.attempts} 次尝试，${document.hidden ? '后台' : '前台'}）`
        );
      }
    };

    if (document.hidden) {
      doClick();
    } else {
      window.setTimeout(doClick, CLICK_DELAY_MS);
    }
  }

  // 滞留审批文本自动补发（点击允许后偶发卡在输入框未提交）
  function flushStuckApprovalInput() {
    if (!settings.autoApprove || isScriptSubmitting || isGenerating() || hasPendingConfirmationCard()) {
      return;
    }
    // 仅在脚本刚自动点过审批按钮的 12 秒内兜底补发，且绝不干扰用户正在输入的内容
    if (!lastAutoApproveClickAt || Date.now() - lastAutoApproveClickAt > 12000) {
      return;
    }
    if (Date.now() - lastUserInputAt < 3000) {
      return;
    }
    const activeEl = document.activeElement;
    const editorForFocus = getEditor();
    if (editorForFocus && activeEl && (activeEl === editorForFocus || editorForFocus.contains(activeEl))) {
      return;
    }

    const responses = [...document.querySelectorAll('model-response')];
    // 若审批后已产出新回复，或当前已进入 gemini-agent 后台等待/托管态，立即终止兜底补发，防止二次发「允许」把前端打死
    if (responses.length > lastAutoApproveRespCount || isLastReplyDaemonBackgroundWait()) {
      lastAutoApproveClickAt = 0;
      return;
    }
    const lastResp = responses.length > 0 ? responses[responses.length - 1] : null;
    // 任务模式中审批横幅/卡片可能挂在 model-response 外部，仅匹配最新回复内或非旧回复的全局卡片
    const globalCards = [...document.querySelectorAll(PRIMARY_CARD_SELECTOR)].filter((el) => {
      if (el.closest('#gemini-aa-root') || !isElementVisible(el)) return false;
      const ownerResp = el.closest('model-response');
      return !ownerResp || ownerResp === lastResp;
    });
    const card =
      (lastResp && lastResp.querySelector(PRIMARY_CARD_SELECTOR)) ||
      (globalCards.length > 0 ? globalCards[globalCards.length - 1] : null);
    if (!card) {
      return;
    }

    const editor = getEditor();
    if (!editor) {
      return;
    }
    const editorText = getEditorRawText(editor);
    if (
      !editorText ||
      matchesAny(editorText, DENY_PATTERNS) ||
      (!matchesAny(editorText, ALWAYS_ALLOW_PATTERNS) &&
        !matchesAny(editorText, FALLBACK_ALLOW_PATTERNS))
    ) {
      return;
    }

    const sendBtn = getSendButton();
    if (!sendBtn || !isButtonEnabled(sendBtn)) {
      return;
    }

    const now = Date.now();
    const state = stuckSendState.get(card) || {
      pending: false,
      attempts: 0,
      lastAttemptAt: 0,
    };
    if (
      state.pending ||
      state.attempts >= MAX_RETRIES ||
      (state.lastAttemptAt > 0 && now - state.lastAttemptAt < RETRY_COOLDOWN_MS)
    ) {
      return;
    }

    state.pending = true;
    stuckSendState.set(card, state);

    const doSend = () => {
      state.pending = false;
      if (isGenerating() || hasPendingConfirmationCard() || isScriptSubmitting) {
        return;
      }
      const currentText = getEditorRawText(editor);
      if (currentText !== editorText) {
        return;
      }
      const currentSendBtn = getSendButton();
      if (!currentSendBtn || !isButtonEnabled(currentSendBtn)) {
        return;
      }
      state.attempts += 1;
      state.lastAttemptAt = Date.now();
      stuckSendState.set(card, state);

      triggerClick(currentSendBtn);
      console.info(
        `[Gemini Auto Allow] 检测到滞留审批文本「${editorText}」，已自动补发（第 ${state.attempts} 次）`
      );
    };

    if (document.hidden) {
      doSend();
    } else {
      window.setTimeout(doSend, STUCK_APPROVAL_SEND_DELAY_MS);
    }
  }

  // ==================== 模块 2：消息排队（Prompt Queue） ====================
  function getNextDispatchBatch(items) {
    if (!items || items.length === 0) {
      return null;
    }
    let endIdx = 1;
    while (endIdx < items.length && items[endIdx].mergeWithPrev) {
      endIdx += 1;
    }
    const batchItems = items.slice(0, endIdx);
    const combinedText = batchItems.map((it) => it.text).join('\n\n');
    return {
      items: batchItems,
      count: endIdx,
      combinedText,
    };
  }

  function enqueuePrompt(text, forceMerge, options) {
    const cleaned = (text || '').trim();
    if (!cleaned) {
      return false;
    }
    const opts = options && typeof options === 'object' ? options : {};
    const shouldMerge =
      queue.length > 0 &&
      (typeof forceMerge === 'boolean' ? forceMerge : settings.queueMergeByDefault);

    const alreadyHasMention = /^\s*@/.test(cleaned);
    let finalText = cleaned;
    let agentChecked = Boolean(opts.agentChecked) || alreadyHasMention;
    let needsAsyncCheck = false;
    if (opts.autoAttachAgent && !agentChecked && shouldCheckPreSendAgentText(finalText)) {
      if (settings.preSendMcpMode !== 'smart' || didRecentUserQueriesHaveMcpChip(6)) {
        const token = getMcpMentionToken();
        finalText = `${token} ${finalText}`;
        agentChecked = true;
        lastDecisionStatus = `✨ 排队已自动补全 ${token}`;
      } else {
        needsAsyncCheck = true;
      }
    }

    const item = {
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      text: finalText,
      mergeWithPrev: shouldMerge,
      createdAt: Date.now(),
      agentChecked,
      checkingAgent: false,
    };
    queue.push(item);
    saveQueueForCurrentChat();
    renderQueueDock();
    markInjected();
    scheduleScan();
    if (needsAsyncCheck) {
      autoAttachAgentForQueueItem(item.id);
    }
    return item;
  }

  function shouldInterceptForQueue(forceQueue) {
    if (!settings.queueEnabled) {
      return false;
    }
    if (isScriptSubmitting) {
      return false;
    }
    if (forceQueue) {
      return true;
    }
    // 正在生成、存在未审批卡片、已有排队项、或队列暂停时，回车直接入队
    return (
      isGenerating() ||
      hasPendingConfirmationCard() ||
      queue.length > 0 ||
      queuePaused
    );
  }

  function interceptEditorSubmit(event, forceQueue) {
    if (!shouldInterceptForQueue(forceQueue)) {
      return false;
    }
    const editor = getEditor();
    if (!editor) {
      return false;
    }
    const hadChip = Boolean(editor.querySelector('[data-at-mention-chip="true"]'));
    const text = getEditorRawText(editor);
    if (!text) {
      return false;
    }

    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === 'function') {
      event.stopImmediatePropagation();
    }

    clearEditor(editor);
    enqueuePrompt(text, undefined, { autoAttachAgent: !hadChip, agentChecked: hadChip });
    console.info(`[Gemini Auto Allow] 已加入发送队列（当前共 ${queue.length} 条）`);
    return true;
  }

  let preSendChecking = false;
  let queueDispatchChecking = false;

  function didRecentUserQueriesHaveMcpChip(limit = 6) {
    const queries = [...document.querySelectorAll('user-query, [data-test-id="user-query"]')];
    if (queries.length === 0) return false;
    const slice = queries.slice(-Math.max(1, limit));
    for (const q of slice) {
      if (q.querySelector('[data-at-mention-chip="true"]')) return true;
      const t = normalizeText(q);
      const token = getMcpMentionToken();
      if (t && (t.includes(token) || /^@Mac(?:\s|$)/i.test(t))) return true;
    }
    return false;
  }

  function shouldCheckPreSendAgentText(text) {
    if (document.documentElement?.dataset?.gaManaged) return false;
    if (!settings.preSendAgentAutoAttach) return false;
    const trimmed = String(text || '').trim();
    if (!trimmed || /^@/.test(trimmed)) return false;
    // 「每次都加」模式：只要没带 @ 芯片就直接触发补全（零延迟、不依赖 S1）
    if (settings.preSendMcpMode !== 'smart') return true;
    // 「智能判断」模式：若本会话已经挂过 MCP 芯片，直接粘性补全
    if (didRecentUserQueriesHaveMcpChip(6)) return true;
    if (trimmed.length < 4) return false;
    if (/^(?:好|好的|收到|谢谢|确认|取消|ok|yes|no|\d+)$/i.test(trimmed)) return false;
    if (
      !settings.decisionEnabled ||
      !(settings.decisionApiKey || '').trim() ||
      Date.now() < decisionBackoffUntil ||
      !resolveSystemOneUrl(settings.decisionApiUrl)
    ) {
      return false;
    }
    return true;
  }

  async function autoAttachAgentForQueueItem(itemId) {
    const item = queue.find((it) => it.id === itemId);
    if (!item || item.checkingAgent || item.agentChecked) {
      return false;
    }
    if (!shouldCheckPreSendAgentText(item.text)) {
      item.agentChecked = true;
      saveQueueForCurrentChat();
      return false;
    }
    item.checkingAgent = true;
    const snapshotText = item.text;
    const token = getMcpMentionToken();
    lastDecisionStatus = `🔍 排队消息识别是否需补全 ${token}…`;
    renderQueueDock();
    markInjected();
    try {
      const res = await queryPreSendAgentChoice(snapshotText, buildPreSendRecentContext());
      const current = queue.find((it) => it.id === itemId);
      if (!current) {
        return false;
      }
      const resolvedToken = (res && res.token) || token;
      if (
        res &&
        res.ok &&
        res.attach &&
        editingItemId !== itemId &&
        current.text === snapshotText &&
        !/^\s*@/.test(current.text)
      ) {
        current.text = `${resolvedToken} ${current.text}`;
        lastDecisionStatus = `✨ 排队已自动补全 ${resolvedToken}`;
      } else if (res && res.ok) {
        lastDecisionStatus = `💬 排队消息无需补全 ${token}`;
      } else {
        lastDecisionStatus = `⚠️ 排队 ${token} 识别跳过`;
      }
    } catch (err) {
      console.warn('[Gemini Auto Allow] 排队 preSendAgentAutoAttach 异常:', err);
      lastDecisionStatus = `⚠️ 排队 ${token} 识别跳过`;
    } finally {
      const current = queue.find((it) => it.id === itemId);
      if (current) {
        current.checkingAgent = false;
        current.agentChecked = true;
      }
      saveQueueForCurrentChat();
      renderQueueDock();
      markInjected();
      scheduleScan();
    }
    return true;
  }

  function shouldCheckPreSendAgent(editor, text) {
    if (isScriptSubmitting || preSendChecking) return false;
    if (!editor || editor.querySelector('[data-at-mention-chip="true"]')) return false;
    return shouldCheckPreSendAgentText(text);
  }

  function buildPreSendRecentContext() {
    const token = getMcpMentionToken();
    const parts = [];
    parts.push(
      `[前序对话是否挂过 ${token}]: ${didRecentUserQueriesHaveMcpChip(6) ? '是' : '否'}（紧邻上一条：${didLastUserQueryHaveMacChip() ? '是' : '否'}）`
    );
    const recentUser = getRecentUserContext(600);
    if (recentUser) parts.push(`[最近用户消息]\n${recentUser}`);
    const responses = [...document.querySelectorAll('model-response, [data-test-id="model-response"]')];
    if (responses.length > 0) {
      const last = responses[responses.length - 1];
      const contentEl = last.querySelector('message-content') || last.querySelector('.markdown') || last;
      const lastText = normalizeText(contentEl).slice(-800);
      if (lastText) parts.push(`[AI 最近回复末尾]\n${lastText}`);
    }
    return parts.join('\n\n');
  }

  function queryPreSendAgentChoice(userText, recentContext) {
    return new Promise((resolve) => {
      const token = getMcpMentionToken();
      // 「每次都加」模式或会话已挂过 MCP 芯片时直接补全，零延迟不烧 API
      if (settings.preSendMcpMode !== 'smart' || didRecentUserQueriesHaveMcpChip(6)) {
        resolve({ ok: true, attach: true, sticky: true, token });
        return;
      }
      const url = resolveSystemOneUrl(settings.decisionApiUrl);
      if (
        !settings.decisionEnabled ||
        !settings.preSendAgentAutoAttach ||
        !url ||
        typeof GM_xmlhttpRequest !== 'function'
      ) {
        resolve({ ok: false, kind: 'disabled' });
        return;
      }
      const headers = { 'Content-Type': 'application/json' };
      const key = (settings.decisionApiKey || '').trim();
      if (key) headers.Authorization = `Bearer ${key}`;

      const stateParts = [];
      if (recentContext) stateParts.push(String(recentContext).slice(-1600));
      stateParts.push(`[用户即将发送的新消息]\n${String(userText || '').slice(-1000)}`);

      try {
        GM_xmlhttpRequest({
          method: 'POST',
          url,
          headers,
          timeout: 2800,
          data: JSON.stringify({
            model: (settings.decisionModel || DEFAULT_S1_MODEL).trim(),
            state: stateParts.join('\n\n'),
            questions: {
              select_agent: {
                type: 'choice',
                instructions: `判断用户即将发送的消息是否需要自动补全 ${token} 挂载本机 MCP 工具。若涉及读写本机文件/目录/代码/脚本/终端命令、或 AI 上一轮提示需带 ${token}/本地工具、或前序对话已挂过 ${token}，请选择 attach_mcp；仅在纯知识问答或闲聊无需本地工具时选 none。`,
                criteria: {
                  none: '不需要调用本机 MCP 工具（纯知识问答、概念解释、文本翻译/润色、常规闲聊）',
                  attach_mcp: `${token}：需要访问本机文件、项目代码、日志、终端命令、或延续已挂载本地 MCP 的任务`,
                },
              },
            },
          }),
          onload: (res) => {
            if (res.status >= 200 && res.status < 300) {
              try {
                const parsed = JSON.parse(res.responseText);
                const ans = parsed?.answers?.select_agent;
                if (ans && typeof ans.choice === 'string') {
                  const probs = ans.probabilities && typeof ans.probabilities === 'object' ? ans.probabilities : {};
                  const prob =
                    typeof probs[ans.choice] === 'number'
                      ? probs[ans.choice]
                      : typeof ans.confidence === 'number'
                        ? ans.confidence
                        : 0;
                  resolve({ ok: true, attach: ans.choice === 'attach_mcp' && prob >= 0.45, prob, token });
                  return;
                }
              } catch (_) {}
            }
            resolve({ ok: false, kind: 'parse' });
          },
          onerror: () => resolve({ ok: false, kind: 'network' }),
          ontimeout: () => resolve({ ok: false, kind: 'timeout' }),
        });
      } catch (_) {
        resolve({ ok: false, kind: 'network' });
      }
    });
  }

  async function handlePreSendAgentAndSubmit(editor, text) {
    preSendChecking = true;
    const token = getMcpMentionToken();
    lastDecisionStatus = `🔍 识别是否需补全 ${token}…`;
    markInjected();
    let res = null;
    try {
      res = await queryPreSendAgentChoice(text, buildPreSendRecentContext());
    } catch (_) {
      res = { ok: false, kind: 'error' };
    } finally {
      preSendChecking = false;
    }

    const currentEditor = getEditor() || editor;
    const finalText = res && res.ok && res.attach ? `${token} ${text}` : text;

    if (shouldInterceptForQueue(false)) {
      if (currentEditor) clearEditor(currentEditor);
      enqueuePrompt(finalText, undefined, { autoAttachAgent: false, agentChecked: true });
      return;
    }

    if (res && res.ok && res.attach) {
      lastDecisionStatus = `✨ 已自动补全 ${token}`;
      markInjected();
    } else {
      lastDecisionStatus = res && res.ok ? `💬 无需补全 ${token}` : `⚠️ ${token}识别跳过→直发`;
      markInjected();
    }

    if (currentEditor) clearEditor(currentEditor);
    fillAndSubmitPrompt(finalText);
  }

  function tryHandlePreSendSubmit(event, forceQueue) {
    if (interceptEditorSubmit(event, forceQueue)) {
      return true;
    }
    if (forceQueue) {
      return false;
    }
    const editor = getEditor();
    if (!editor) {
      return false;
    }
    const text = getEditorRawText(editor);
    if (!shouldCheckPreSendAgent(editor, text)) {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === 'function') {
      event.stopImmediatePropagation();
    }
    handlePreSendAgentAndSubmit(editor, text);
    return true;
  }

  function setupQueueInputInterception() {
    // 捕获阶段拦截回车
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.isComposing || e.keyCode === 229) {
          return;
        }
        if (projectPickerOpen || document.documentElement?.dataset?.gaProjectPickerOpen === '1') {
          return;
        }
        if (e.key !== 'Enter') {
          return;
        }
        const editor = getEditor();
        if (!editor) {
          return;
        }
        const target = e.target;
        if (!target || (target !== editor && !editor.contains(target))) {
          return;
        }
        // Shift+Enter 保留原生换行
        if (e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
          return;
        }
        // Alt+Enter：无论空闲与否强制入队
        const forceQueue = Boolean(e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey);
        if (forceQueue || (!e.ctrlKey && !e.metaKey && !e.altKey)) {
          tryHandlePreSendSubmit(e, forceQueue);
        }
      },
      true
    );

    // 捕获阶段拦截点击发送按钮（防止生成中/有队列时原生误吞或插队）
    document.addEventListener(
      'click',
      (e) => {
        if (isScriptSubmitting || !e.isTrusted) {
          return;
        }
        const sendBtn = getSendButton();
        if (!sendBtn) {
          return;
        }
        if (e.target === sendBtn || sendBtn.contains(e.target)) {
          tryHandlePreSendSubmit(e, false);
        }
      },
      true
    );
  }

  function dispatchNextQueueBatchNow(ignorePaused) {
    if (queue.length === 0 || isScriptSubmitting || queueDispatchChecking) {
      return false;
    }
    if (!ignorePaused && queuePaused) {
      return false;
    }
    if (detectQuotaBanner().exhausted) {
      return false;
    }
    if (isGenerating() || hasPendingConfirmationCard()) {
      return false;
    }
    const editor = getEditor();
    if (!editor || getEditorRawText(editor).length > 0) {
      // 用户正在输入框里打字，等用户打完/入队后再发
      return false;
    }

    const batch = getNextDispatchBatch(queue);
    if (!batch) {
      return false;
    }

    // 正在编辑该批次内条目时不自动发出
    if (editingItemId && batch.items.some((it) => it.id === editingItemId)) {
      return false;
    }

    // 正在异步识别 @MCP 时等待识别完成再发（识别结束后会自动 scheduleScan 派发）
    if (batch.items.some((it) => it.checkingAgent)) {
      return false;
    }

    const batchIds = new Set(batch.items.map((it) => it.id));
    const submitBatchText = (finalText) => {
      console.info(
        `[Gemini Auto Allow] 正在派发队列消息（合并 ${batch.count} 条，剩余 ${queue.length - batch.count} 条）`
      );
      return fillAndSubmitPrompt(finalText, (ok) => {
        if (ok) {
          queue = queue.filter((it) => !batchIds.has(it.id));
          saveQueueForCurrentChat();
          consecutiveContinues = 0; // 新任务发出，重置自动继续计数
          renderQueueDock();
          markInjected();
        } else {
          console.warn('[Gemini Auto Allow] 队列派发未成功，已保留在队列中等待重试');
          renderQueueDock();
        }
      });
    };

    // 派发前兜底：若队列批次尚未检查 @MCP 且不以 @ 开头，则先补全再发
    const needsPreDispatchAgentCheck =
      !/^\s*@/.test(batch.combinedText) &&
      batch.items.some((it) => !it.agentChecked) &&
      shouldCheckPreSendAgentText(batch.combinedText);
    if (needsPreDispatchAgentCheck) {
      const token = getMcpMentionToken();
      if (settings.preSendMcpMode !== 'smart' || didRecentUserQueriesHaveMcpChip(6)) {
        const activeItems = queue.filter((it) => batchIds.has(it.id));
        activeItems.forEach((it) => {
          it.agentChecked = true;
        });
        const finalText = `${token} ${batch.combinedText}`;
        if (activeItems[0] && !/^\s*@/.test(activeItems[0].text)) {
          activeItems[0].text = `${token} ${activeItems[0].text}`;
        }
        lastDecisionStatus = `✨ 排队已自动补全 ${token}`;
        saveQueueForCurrentChat();
        renderQueueDock();
        markInjected();
        return submitBatchText(finalText);
      }
      queueDispatchChecking = true;
      lastDecisionStatus = `🔍 派发前识别是否需补全 ${token}…`;
      markInjected();
      queryPreSendAgentChoice(batch.combinedText, buildPreSendRecentContext())
        .then((res) => {
          let finalText = batch.combinedText;
          const activeItems = queue.filter((it) => batchIds.has(it.id));
          activeItems.forEach((it) => {
            it.agentChecked = true;
          });
          const resolvedToken = (res && res.token) || token;
          if (res && res.ok && res.attach && !/^\s*@/.test(finalText)) {
            finalText = `${resolvedToken} ${finalText}`;
            if (activeItems[0] && !/^\s*@/.test(activeItems[0].text)) {
              activeItems[0].text = `${resolvedToken} ${activeItems[0].text}`;
            }
            lastDecisionStatus = `✨ 排队已自动补全 ${resolvedToken}`;
          } else if (res && res.ok) {
            lastDecisionStatus = `💬 排队消息无需补全 ${token}`;
          }
          saveQueueForCurrentChat();
          renderQueueDock();
          markInjected();
          queueDispatchChecking = false;
          if (activeItems.length === 0) {
            return;
          }
          if (!ignorePaused && queuePaused) {
            return;
          }
          if (detectQuotaBanner().exhausted || isGenerating() || hasPendingConfirmationCard()) {
            return;
          }
          const curEditor = getEditor();
          if (!curEditor || getEditorRawText(curEditor).length > 0) {
            return;
          }
          submitBatchText(finalText);
        })
        .catch((err) => {
          console.warn('[Gemini Auto Allow] 派发前 preSendAgentAutoAttach 异常:', err);
          queue.filter((it) => batchIds.has(it.id)).forEach((it) => {
            it.agentChecked = true;
          });
          saveQueueForCurrentChat();
          queueDispatchChecking = false;
          submitBatchText(batch.combinedText);
        });
      return true;
    }

    return submitBatchText(batch.combinedText);
  }

  function checkQueueDispatch() {
    if (!settings.queueEnabled || queuePaused || queue.length === 0 || isScriptSubmitting) {
      if (queueDispatchTimer) {
        clearTimeout(queueDispatchTimer);
        queueDispatchTimer = null;
      }
      return;
    }

    if (detectQuotaBanner().exhausted || isGenerating() || hasPendingConfirmationCard()) {
      if (queueDispatchTimer) {
        clearTimeout(queueDispatchTimer);
        queueDispatchTimer = null;
      }
      return;
    }

    // 刚派发完给 Gemini 一段缓冲期，避免在 Stop 按钮出现前连续连发两条
    const sinceLastDispatch = Date.now() - lastDispatchAt;
    if (sinceLastDispatch < POST_DISPATCH_COOLDOWN_MS) {
      if (!queueDispatchTimer) {
        queueDispatchTimer = window.setTimeout(() => {
          queueDispatchTimer = null;
          checkQueueDispatch();
        }, POST_DISPATCH_COOLDOWN_MS - sinceLastDispatch + 100);
      }
      return;
    }

    if (queueDispatchTimer) {
      return;
    }

    const waitMs = document.hidden ? 200 : QUEUE_DISPATCH_STABLE_MS;
    queueDispatchTimer = window.setTimeout(() => {
      queueDispatchTimer = null;
      dispatchNextQueueBatchNow(false);
    }, waitMs);
  }

  // ==================== 模块 3：自动回复“继续” ====================
  function getRecentUserContext(maxChars = 600) {
    const queries = [...document.querySelectorAll('user-query, .user-query-container')];
    if (queries.length === 0) {
      return '';
    }
    const recent = queries.slice(-2).map((q) => normalizeText(q)).filter(Boolean);
    if (recent.length === 0) {
      return '';
    }
    return recent.join('\n---\n').slice(-maxChars);
  }

  function didLastUserQueryHaveMacChip() {
    const queries = [...document.querySelectorAll('user-query')];
    if (queries.length === 0) {
      return false;
    }
    const lastQ = queries[queries.length - 1];
    const chips = [...lastQ.querySelectorAll('[data-at-mention-chip="true"]')];
    return chips.some((c) => {
      const label = normalizeText(c);
      const tool = c.getAttribute('data-mention-tool-name') || '';
      return /^Mac$/i.test(label) || /custom_mcp__/i.test(tool);
    });
  }

  function getVisibleQuestionCardText() {
    const mainArea =
      document.querySelector('chat-window') ||
      document.querySelector('.conversation-container') ||
      document.body;
    if (!mainArea) {
      return '';
    }
    const texts = [];
    const qCards = mainArea.querySelectorAll(QUESTION_CARD_SELECTOR);
    for (const card of qCards) {
      if (card.closest('#gemini-aa-root') || !isElementVisible(card)) {
        continue;
      }
      const txt = normalizeText(card);
      if (txt && txt.length >= 6) {
        texts.push(txt.slice(0, 600));
      }
    }
    // 任务模式中的等待输入横幅（非允许/拒绝审批卡）
    const banners = mainArea.querySelectorAll('spark-waiting-for-user-banner');
    for (const banner of banners) {
      if (banner.closest('#gemini-aa-root') || !isElementVisible(banner) || findTargetButton(banner)) {
        continue;
      }
      const txt = normalizeText(banner);
      if (txt && txt.length >= 4) {
        texts.push(txt.slice(0, 400));
      }
    }
    return texts.join('\n').trim();
  }

  function getLastModelResponseInfo() {
    const responses = [...document.querySelectorAll('model-response')];
    const questionCardText = getVisibleQuestionCardText();
    if (responses.length === 0 && !questionCardText) {
      return null;
    }
    const last = responses.length > 0 ? responses[responses.length - 1] : null;
    if (hasPendingConfirmationCard()) {
      return null;
    }
    const contentEl = last ? last.querySelector('message-content') || last : null;
    const fullText = contentEl ? normalizeText(contentEl) : '';
    if (!fullText && !questionCardText) {
      return null;
    }
    const tail = fullText.slice(-1500);
    const userContext = getRecentUserContext(600);
    const lastUserHasMacChip = didLastUserQueryHaveMacChip();
    const parts = [];
    parts.push(`[当前会话状态]\n上一轮用户消息是否已挂载 @Mac 芯片：${lastUserHasMacChip ? '是' : '否'}`);
    if (userContext) {
      parts.push(`[用户最近需求]\n${userContext}`);
    }
    if (tail) {
      parts.push(`[AI 最后回复]\n${tail}`);
    }
    if (questionCardText) {
      parts.push(`[任务模式追问/选项卡片]\n${questionCardText}`);
    }
    const combinedContext = parts.join('\n\n');
    const key = `${responses.length}:${fullText.length}:${questionCardText.length}:${tail.slice(-80)}`;
    return {
      key,
      tail,
      combinedContext,
      hasStructuredQuestionCard: Boolean(questionCardText),
    };
  }

  function matchesContinueTail(tail) {
    const sentences = tail
      .split(/[\n。！？!?；;]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    return sentences.some((sentence) => {
      if (CONTINUE_NEGATIVE_PATTERN.test(sentence)) {
        return false;
      }
      return CONTINUE_SENTENCE_RULES.some(
        (rule) => rule.a.test(sentence) && rule.b.test(sentence)
      );
    });
  }

  function stripQuotedAndCodeSnippets(text) {
    return String(text || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`[^`\n]+`/g, ' ')
      .replace(/[「『“"][^」』”"\n]{2,220}[」』”"]/g, ' ');
  }

  function matchesMacDisconnectCue(tail) {
    if (!tail) {
      return false;
    }
    // 排除更新日志/已完成汇报中引用旧报错文案的误触发
    if (/(?:已推送至\s*GitHub|已更新并推送|检查更新.*刷新页面|本次.*升级|本次更新)/i.test(tail)) {
      return false;
    }
    const cleaned = stripQuotedAndCodeSnippets(tail);
    const mentionsMac =
      /@Mac|Mac\s*MCP|Mac\s*本地|本机\s*Mac|AgentDock|本地桥接|Mac\s*连接|连接[^\n。]{0,8}Mac|读写[^\n。]{0,8}Mac|挂载[^\n。]{0,12}Mac/i.test(
        cleaned
      );
    if (!mentionsMac) {
      return false;
    }
    const saysDisconnected =
      /(?:没有挂载|尚未挂载|没挂载|未挂载|没有触发\s*@?Mac|未触发\s*@?Mac|没触发\s*@?Mac|缺少[^\n。]{0,12}Mac|已断开|断开了|暂时断开|连接中断|未连接|连接丢失|连接失败|掉线|重新挂载|重连\s*@?Mac|重新连接|在挂载了[^\n。]{0,12}Mac|(?:回复|直接回|回一句|下一句(?:回复|发)|发送|输入)\s*@Mac|请(?:先)?(?:确认|重连|重新挂载)|(?:暂时)?(?:访问不到|连不上|读不到|调不到|操作不到)|无法直接(?:读写|访问|修改|执行|连接)|云端沙盒关闭了外网|not\s+connected|disconnected|offline|reconnect)/i.test(
        cleaned
      );
    return saysDisconnected;
  }

  function matchesDaemonBackgroundWait(tail) {
    if (!tail) {
      return false;
    }
    const cleaned = stripQuotedAndCodeSnippets(tail);
    return /(?:后台任务\s*[A-Za-z0-9_-]*\s*已交由本地守护进程接管|已交由本地守护进程接管|当前暂停等待回调|等待本地守护进程回调|等待后台(?:任务)?回调|本地守护进程(?:正在)?(?:接管|监听|托管)[\s\S]{0,40}(?:暂停|等待回调|无需继续))/i.test(
      cleaned
    );
  }

  function matchesExplicitHumanChoiceWait(tail) {
    if (!tail) {
      return false;
    }
    return /【等待人工选择】|请回复序号[，,]?\s*当前暂停等待/i.test(tail);
  }

  function isGeminiAgentManagedTab() {
    return Boolean(document.documentElement && document.documentElement.dataset && document.documentElement.dataset.gaManaged);
  }

  function isLastReplyDaemonBackgroundWait() {
    if (isGeminiAgentManagedTab()) {
      return true;
    }
    const responses = document.querySelectorAll('model-response');
    if (!responses.length) {
      return false;
    }
    const last = responses[responses.length - 1];
    const contentEl = last.querySelector('message-content') || last;
    const tail = normalizeText(contentEl).slice(-600);
    return matchesDaemonBackgroundWait(tail);
  }

  const INTERACTIVE_CUE_PATTERN =
    /[？?]|(?:是否|要不要|需要我|请确认|请回复|回复|直接回|请选择|倾向哪个|哪一种|方案\s*[A-Da-d1-4]|继续|下一步|告诉我|@Mac|proceed|continue|confirm|choose|which\s+option|would\s+you\s+like|let\s+me\s+know)/i;

  function hasInteractiveCue(info) {
    if (!info) {
      return false;
    }
    if (info.hasStructuredQuestionCard) {
      return true;
    }
    const recentTail = (info.tail || '').slice(-600);
    return INTERACTIVE_CUE_PATTERN.test(recentTail) || matchesContinueTail(recentTail);
  }

  function resolveSystemOneUrl(rawUrl) {
    const base = (rawUrl || DEFAULT_VLLM_BASE_URL).trim().replace(/\/+$/, '');
    if (!base) {
      return `${DEFAULT_VLLM_BASE_URL}/v1/systemone`;
    }
    if (/\/v1\/systemone$/i.test(base)) {
      return base;
    }
    if (/\/v1\/chat\/completions$/i.test(base)) {
      return base.replace(/\/v1\/chat\/completions$/i, '/v1/systemone');
    }
    if (/\/v1$/i.test(base)) {
      return `${base}/systemone`;
    }
    return `${base}/v1/systemone`;
  }

  function resolveSystemTwoUrl(rawUrl) {
    const base = (rawUrl || DEFAULT_VLLM_BASE_URL).trim().replace(/\/+$/, '');
    if (!base) {
      return `${DEFAULT_VLLM_BASE_URL}/v1/chat/completions`;
    }
    // 兼容旧版 decision.vllm-sr.ai 域名（该域名仅提供 S1，S2 统一在 app.vllm-sr.ai）
    if (/^https?:\/\/decision\.vllm-sr\.ai(?:\/|$)/i.test(base)) {
      return `${DEFAULT_VLLM_BASE_URL}/v1/chat/completions`;
    }
    if (/\/v1\/chat\/completions$/i.test(base)) {
      return base;
    }
    if (/\/v1\/systemone$/i.test(base)) {
      return base.replace(/\/v1\/systemone$/i, '/v1/chat/completions');
    }
    if (/\/v1$/i.test(base)) {
      return `${base}/chat/completions`;
    }
    return `${base}/v1/chat/completions`;
  }

  function parseRetryAfterMs(headersStr) {
    if (!headersStr) {
      return 0;
    }
    const m = String(headersStr).match(/^retry-after:\s*([^\r\n]+)/im);
    if (!m) {
      return 0;
    }
    const val = m[1].trim();
    const secs = Number(val);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(300000, Math.max(30000, Math.round(secs * 1000)));
    }
    return 60000;
  }

  function buildDecisionPayload(contextText, model) {
    return {
      model: (model || DEFAULT_S1_MODEL).trim(),
      state: String(contextText || '').slice(-2200),
      questions: {
        reply_action: {
          type: 'choice',
          instructions:
            '根据用户最近需求与 AI 最后回复，判断无人值守脚本应该如何处理。',
          criteria: {
            auto_continue:
              '模型只是在阶段性汇报后询问是否继续下一步、确认按原计划推进，没有要求用户做多选决策或补充新信息，直接回复继续即可',
            auto_reply_s2:
              '模型提出了低风险的轻量细节确认、默认参数确认、给出了明确推荐方案询问是否采用，或提示当前窗口未挂载/断开了 @Mac（缺少本机 Mac MCP / 云端沙盒无外网无法执行），可由助手结合用户需求生成一句简洁恰当的回复（必要时以 @Mac 开头自动挂载本机工具）直接推进',
            need_human:
              '模型给出了无明显默认项的多选决策、索要个人私密信息/账号/凭据/路径、涉及删除/外发/付费等高风险操作，或遇到报错需要人工拍板',
            done_no_reply:
              '任务已经完整结束、只是普通回答/总结，或已将后台任务交由 gemini-agent 本地守护进程接管等待回调，不需要回复继续',
          },
        },
        is_high_risk: {
          type: 'noul',
          instructions:
            '如果自动继续或自动回复可能触发不可逆或高风险操作（删除文件/数据、发送外部邮件或消息、付款下单、修改账号权限、提交密码/凭据），返回 yes；否则返回 no。',
        },
      },
    };
  }

  function parseDecisionResponse(data) {
    const ans = data?.answers?.reply_action;
    if (!ans || typeof ans.choice !== 'string') {
      return null;
    }
    const probs = ans.probabilities && typeof ans.probabilities === 'object' ? ans.probabilities : {};
    const prob =
      typeof probs[ans.choice] === 'number'
        ? probs[ans.choice]
        : typeof ans.confidence === 'number'
          ? ans.confidence
          : 0;
    const proceedProb =
      (typeof probs.auto_continue === 'number' ? probs.auto_continue : 0) +
      (typeof probs.auto_reply_s2 === 'number' ? probs.auto_reply_s2 : 0);
    const riskAns = data?.answers?.is_high_risk;
    let riskProb = 0;
    if (riskAns) {
      if (typeof riskAns.probability === 'number') {
        riskProb = riskAns.probability;
      } else if (typeof riskAns.probabilities?.yes === 'number') {
        riskProb = riskAns.probabilities.yes;
      } else if (riskAns.answer === 'yes' || riskAns.value === true) {
        riskProb = 1;
      }
    }
    return { choice: ans.choice, prob, proceedProb, riskProb };
  }

  function queryDecisionModel(contextText) {
    return new Promise((resolve) => {
      const url = resolveSystemOneUrl(settings.decisionApiUrl);
      if (!settings.decisionEnabled || !url || Date.now() < decisionBackoffUntil) {
        resolve({ ok: false, kind: 'disabled' });
        return;
      }
      if (typeof GM_xmlhttpRequest !== 'function') {
        resolve({ ok: false, kind: 'unsupported' });
        return;
      }

      const headers = { 'Content-Type': 'application/json' };
      const key = (settings.decisionApiKey || '').trim();
      if (key) {
        headers.Authorization = `Bearer ${key}`;
      }

      try {
        GM_xmlhttpRequest({
          method: 'POST',
          url,
          headers,
          timeout: DECISION_TIMEOUT_MS,
          data: JSON.stringify(buildDecisionPayload(contextText, settings.decisionModel)),
          onload: (res) => {
            if (res.status >= 200 && res.status < 300) {
              try {
                const parsed = parseDecisionResponse(JSON.parse(res.responseText));
                if (parsed) {
                  resolve({ ok: true, ...parsed });
                  return;
                }
              } catch (_) {}
              resolve({ ok: false, kind: 'parse', status: res.status });
              return;
            }
            if (res.status === 401 || res.status === 403) {
              decisionBackoffUntil = Date.now() + DECISION_AUTH_BACKOFF_MS;
              resolve({ ok: false, kind: 'auth', status: res.status });
              return;
            }
            if (res.status === 429) {
              const waitMs = parseRetryAfterMs(res.responseHeaders) || DECISION_BACKOFF_MS;
              decisionBackoffUntil = Date.now() + waitMs;
              resolve({ ok: false, kind: 'ratelimit', status: 429, retryAfterMs: waitMs });
              return;
            }
            decisionBackoffUntil = Date.now() + DECISION_BACKOFF_MS;
            resolve({ ok: false, kind: 'http', status: res.status });
          },
          onerror: () => {
            decisionBackoffUntil = Date.now() + DECISION_BACKOFF_MS;
            resolve({ ok: false, kind: 'network' });
          },
          ontimeout: () => {
            decisionBackoffUntil = Date.now() + DECISION_BACKOFF_MS;
            resolve({ ok: false, kind: 'timeout' });
          },
        });
      } catch (_) {
        decisionBackoffUntil = Date.now() + DECISION_BACKOFF_MS;
        resolve({ ok: false, kind: 'network' });
      }
    });
  }

  function cleanS2ReplyText(raw) {
    if (!raw || typeof raw !== 'string') {
      return '';
    }
    let text = raw
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .trim();
    // 去掉包裹整句的中英文引号
    text = text.replace(/^[“"「『]+|[”"」』]+$/g, '').trim();
    if (!text || /\bNEED_HUMAN\b/i.test(text)) {
      return '';
    }
    return text.slice(0, 240);
  }

  function parseS2DecisionResponse(raw) {
    if (!raw || typeof raw !== 'string') {
      return null;
    }
    const stripped = raw
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const jsonMatch = stripped.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const obj = JSON.parse(jsonMatch[0]);
        const rawAction = String(obj.action || '').trim().toLowerCase();
        const validActions = new Set(['done', 'need_human', 'reply', 'reply_with_mac']);
        if (validActions.has(rawAction)) {
          const reason = String(obj.reason || '').trim().slice(0, 24);
          const reply = cleanS2ReplyText(String(obj.reply || ''));
          return { action: rawAction, reply, reason };
        }
      } catch (_) {}
    }
    // 兜底兼容非 JSON 纯文本返回
    if (/\bNEED_HUMAN\b/i.test(stripped)) {
      return { action: 'need_human', reply: '', reason: '需人工确认' };
    }
    if (/^(?:DONE|NO_REPLY|无需回复)$/i.test(stripped)) {
      return { action: 'done', reply: '', reason: '已完成' };
    }
    const reply = cleanS2ReplyText(stripped);
    if (!reply) {
      return { action: 'done', reply: '', reason: '空回复' };
    }
    const curToken = getMcpMentionToken();
    const curTokenRe = new RegExp(`^(?:${escapeRegExp(curToken)}|@Mac)(?:\\s|$)`, 'i');
    if (curTokenRe.test(reply)) {
      return { action: 'reply_with_mac', reply, reason: `需挂载${curToken}` };
    }
    return { action: 'reply', reply, reason: '继续推进' };
  }

  function querySystemTwoReply(contextText, options = {}) {
    return new Promise((resolve) => {
      const url = resolveSystemTwoUrl(settings.decisionApiUrl);
      if (!settings.decisionEnabled || !settings.s2AutoReplyEnabled || !url) {
        resolve({ ok: false, kind: 'disabled' });
        return;
      }
      if (typeof GM_xmlhttpRequest !== 'function') {
        resolve({ ok: false, kind: 'unsupported' });
        return;
      }

      const headers = { 'Content-Type': 'application/json' };
      const key = (settings.decisionApiKey || '').trim();
      if (key) {
        headers.Authorization = `Bearer ${key}`;
      }

      const payload = {
        model: DEFAULT_S2_MODEL,
        messages: [
          {
            role: 'system',
            content:
              '你是用户的无人值守语义判断与代答代理（思考二）。请通读[当前会话状态]、[用户最近需求]与[AI 最后回复]，直接理解 AI 这一轮的真实意图，再决定如何处理。\n' +
              '严格只输出一个 JSON 对象（不要输出任何 Markdown 标记或多余文字）：\n' +
              '{"action":"done|need_human|reply|reply_with_mac","reply":"要发送的正文，done/need_human 时为空字符串","reason":"10字以内简短理由"}\n\n' +
              '四个 action 的判定规则：\n' +
              '1) "done"：AI 已完整完成任务、给出最终报告/总结/版本更新说明、普通问答/闲聊，或已将后台任务交由本地守护进程接管等待回调，无需再发回复。\n' +
              '2) "need_human"：AI 要求用户做无明显默认项的多选拍板、显式标明【等待人工选择】、索要个人私密信息/账号/凭据/未提供路径，或涉及删除/外发邮件消息/付费等高风险不可逆操作。\n' +
              '3) "reply_with_mac"：只要从语义上看，AI 遇到以下任一情况，必须选此项：' +
              '(a) 当前窗口没有挂载/没有附带/未触发/断开了 ' + getMcpMentionToken() + '，或提示 MCP 不让用/无权限/访问不到本机文件、目录、数据库、脚本；' +
              '(b) AI 明确让你回复 @MCP 来启动本机操作；' +
              '(c) 本轮工具调用数量/次数/步数达到上限而停下需要继续推进（且上下文涉及本机任务）。' +
              'reply 必须严格以 "' + getMcpMentionToken() + ' " 开头（脚本会自动生成真实挂载芯片），紧接着下达要在本地直接执行的下一步具体指令，绝不建议用户手动开新窗口或自己去终端跑命令。\n' +
              '4) "reply"：AI 在阶段性汇报后询问是否继续下一步、确认低风险默认参数/推荐方案，或需要一句明确推进指令即可继续往下跑（且无需新挂载 ' +
              getMcpMentionToken() +
              '）。reply 禁止只写空泛的“继续”二字，写 1-2 句具体明确的下一步指令（不超过 140 字，与对话语言一致）。',
          },
          {
            role: 'user',
            content: String(contextText || '').slice(-3200),
          },
        ],
        max_tokens: 320,
        temperature: 0.15,
        stream: false,
      };

      try {
        GM_xmlhttpRequest({
          method: 'POST',
          url,
          headers,
          timeout: S2_TIMEOUT_MS,
          data: JSON.stringify(payload),
          onload: (res) => {
            if (res.status >= 200 && res.status < 300) {
              try {
                const parsed = JSON.parse(res.responseText);
                const rawContent = parsed?.choices?.[0]?.message?.content || '';
                const servedModel = parsed?.model || DEFAULT_S2_MODEL;
                const decision = parseS2DecisionResponse(rawContent);
                if (decision) {
                  resolve({ ok: true, ...decision, servedModel });
                } else {
                  resolve({ ok: false, kind: 'need_human', servedModel });
                }
                return;
              } catch (_) {
                resolve({ ok: false, kind: 'parse', status: res.status });
                return;
              }
            }
            if (res.status === 401 || res.status === 403) {
              decisionBackoffUntil = Date.now() + DECISION_AUTH_BACKOFF_MS;
              resolve({ ok: false, kind: 'auth', status: res.status });
              return;
            }
            if (res.status === 429) {
              const waitMs = parseRetryAfterMs(res.responseHeaders) || DECISION_BACKOFF_MS;
              decisionBackoffUntil = Date.now() + waitMs;
              resolve({ ok: false, kind: 'ratelimit', status: 429 });
              return;
            }
            resolve({ ok: false, kind: 'http', status: res.status });
          },
          onerror: () => resolve({ ok: false, kind: 'network' }),
          ontimeout: () => resolve({ ok: false, kind: 'timeout' }),
        });
      } catch (_) {
        resolve({ ok: false, kind: 'network' });
      }
    });
  }

  function formatDecisionErrorStatus(res) {
    if (!res) return '⚠️ 不可达→回退正则';
    if (res.kind === 'auth') return `❌ Key无效(${res.status})→回退正则`;
    if (res.kind === 'ratelimit') return '⏳ 限流(429)→回退正则';
    if (res.kind === 'timeout') return '⚠️ 超时→回退正则';
    if (res.kind === 'http') return `⚠️ HTTP ${res.status}→回退正则`;
    return '⚠️ 不可达→回退正则';
  }

  function matchesMcpProblemTail(tail) {
    const t = String(tail || '');
    if (!t) return false;
    return /没有(?:挂载|附带|触发|连接|检测到).{0,16}(?:@|MCP|Mac|本地工具)|未(?:附带|挂载|连接|开启).{0,16}(?:@|MCP|Mac)|(?:MCP|Mac).{0,16}(?:不可用|不让用|断开|断连|失败|未授权|无权限|被拒绝)|访问不到.{0,12}(?:本机|本地)|请(?:在消息中|重新)?(?:附带|加上|输入|回复).{0,10}@/i.test(
      t
    );
  }

  function matchesToolCallLimitTail(tail) {
    const t = String(tail || '');
    if (!t) return false;
    return /(?:工具调用|步骤|轮次|调用次数|tool\s*calls?|steps?).{0,18}(?:达到上限|已达上限|上限|limit|maximum|exceeded)|reached\s+the\s+maximum\s+number\s+of\s+(?:tool\s*calls?|steps?)/i.test(
      t
    );
  }

  function checkAutoContinue() {
    // 队列里有待发消息时，优先发队列，不插队回复“继续”
    if (
      (!settings.autoContinue && !settings.autoMacReconnect) ||
      queue.length > 0 ||
      isScriptSubmitting ||
      isUserEditingInput()
    ) {
      if (pendingContinueTimer) {
        clearTimeout(pendingContinueTimer);
        pendingContinueTimer = null;
      }
      return;
    }

    if (detectQuotaBanner().exhausted) {
      if (pendingContinueTimer) {
        clearTimeout(pendingContinueTimer);
        pendingContinueTimer = null;
      }
      lastDecisionStatus = '🚫 当前账号已达用量限额（已暂停自动续跑）';
      return;
    }

    if (isGenerating() || hasPendingConfirmationCard()) {
      if (needsHumanChoice) {
        needsHumanChoice = false;
        updateTabTitle();
      }
      if (pendingContinueTimer) {
        clearTimeout(pendingContinueTimer);
        pendingContinueTimer = null;
      }
      return;
    }

    if (Date.now() - lastDispatchAt < POST_DISPATCH_COOLDOWN_MS) {
      return;
    }

    const info = getLastModelResponseInfo();
    if (!info || info.key === lastHandledResponseKey || info.key === decisionInFlightKey) {
      return;
    }

    // gemini-agent 协议硬拦截：后台守护接管 / 显式等待人工选择，直接跳过 S1/S2 绝不自动回复
    if (isGeminiAgentManagedTab() || matchesDaemonBackgroundWait(info.tail)) {
      lastHandledResponseKey = info.key;
      needsHumanChoice = false;
      consecutiveMacReconnects = 0;
      lastDecisionStatus = '🔄 后台守护接管中（等待回调）';
      updateTabTitle();
      markInjected();
      return;
    }
    if (matchesExplicitHumanChoiceWait(info.tail)) {
      lastHandledResponseKey = info.key;
      needsHumanChoice = true;
      consecutiveMacReconnects = 0;
      lastDecisionStatus = '🙋 等待人工选择（已暂停）';
      updateTabTitle();
      markInjected();
      return;
    }

    const isMcpProblem = matchesMcpProblemTail(info.tail);
    const isToolLimit = matchesToolCallLimitTail(info.tail);
    const reconnectOnlyMode = !settings.autoContinue;
    if (reconnectOnlyMode && !isMcpProblem && !isToolLimit) {
      return;
    }
    if (!isToolLimit && !isMcpProblem && consecutiveContinues >= MAX_CONSECUTIVE_CONTINUES) {
      if (pendingContinueTimer) {
        clearTimeout(pendingContinueTimer);
        pendingContinueTimer = null;
      }
      return;
    }

    const canUseDecision =
      settings.decisionEnabled &&
      Boolean(resolveSystemOneUrl(settings.decisionApiUrl)) &&
      Date.now() >= decisionBackoffUntil &&
      typeof GM_xmlhttpRequest === 'function';
    const canUseS2Direct =
      canUseDecision && settings.s2AutoReplyEnabled && Boolean(resolveSystemTwoUrl(settings.decisionApiUrl));

    // 未启用 Decision 或处于熔断期时：命中 MCP 异常或工具调用数量上限时允许补全 @MCP 续跑
    if (!canUseDecision) {
      if (settings.autoMacReconnect && (isMcpProblem || isToolLimit)) {
        // 允许进入定时兜底补全
      } else if (!settings.allowRegexBlindContinue) {
        return;
      }
      if (info.hasStructuredQuestionCard) {
        return;
      }
      if (!matchesContinueTail(info.tail)) {
        return;
      }
    } else if (!canUseS2Direct && settings.decisionSmartGate && !hasInteractiveCue(info)) {
      // 仅在未启用 S2 直读且用户手动开启门控时跳过
      lastHandledResponseKey = info.key;
      return;
    }

    if (pendingContinueCandidateKey === info.key && pendingContinueTimer) {
      return;
    }

    if (pendingContinueTimer) {
      clearTimeout(pendingContinueTimer);
    }
    pendingContinueCandidateKey = info.key;

    const doSendReply = (replyText, sourceTag) => {
      fillAndSubmitPrompt(replyText, (ok) => {
        if (ok) {
          lastHandledResponseKey = info.key;
          needsHumanChoice = false;
          consecutiveContinues += 1;
          const preview = replyText.length > 14 ? `${replyText.slice(0, 14)}…` : replyText;
          lastDecisionStatus = `${sourceTag}→「${preview}」`;
          markInjected();
          console.info(
            `[Gemini Auto Allow] ${sourceTag}已自动回复「${replyText}」（${consecutiveContinues}/${MAX_CONSECUTIVE_CONTINUES}）`
          );
        }
      });
    };

    const executeContinue = async () => {
      pendingContinueTimer = null;
      if (
        (!settings.autoContinue && !settings.autoMacReconnect) ||
        queue.length > 0 ||
        isScriptSubmitting ||
        isUserEditingInput() ||
        isGenerating() ||
        hasPendingConfirmationCard()
      ) {
        return;
      }
      const latest = getLastModelResponseInfo();
      if (!latest || latest.key !== info.key || latest.key === lastHandledResponseKey) {
        return;
      }

      // 主路径：直接由思考二 (S2) 语义通读每条回复，自主判定 done / need_human / reply / reply_with_mac
      if (canUseS2Direct) {
        decisionInFlightKey = info.key;
        lastDecisionStatus = '思考二语义判读中…';
        markInjected();
        const s2Res = await querySystemTwoReply(latest.combinedContext);
        decisionInFlightKey = '';

        if (
          (!settings.autoContinue && !settings.autoMacReconnect) ||
          queue.length > 0 ||
          isScriptSubmitting ||
          isUserEditingInput() ||
          isGenerating() ||
          hasPendingConfirmationCard()
        ) {
          return;
        }
        const afterS2Latest = getLastModelResponseInfo();
        if (!afterS2Latest || afterS2Latest.key !== info.key || afterS2Latest.key === lastHandledResponseKey) {
          return;
        }

        if (s2Res && s2Res.ok) {
          maybeShowTrialKeyHint();
          const reasonTag = s2Res.reason ? `(${s2Res.reason})` : '';
          if (s2Res.action === 'reply_with_mac' || ((isMcpProblem || isToolLimit) && s2Res.action === 'reply')) {
            const mcpToken = getMcpMentionToken();
            if (isMcpProblem && !isToolLimit && consecutiveMacReconnects >= MAX_CONSECUTIVE_MAC_RECONNECTS) {
              lastHandledResponseKey = info.key;
              needsHumanChoice = true;
              lastDecisionStatus = `⚠️ ${mcpToken} 重连2次仍受阻→待人工`;
              markInjected();
              return;
            }
            if (!isToolLimit) consecutiveMacReconnects += 1;
            const macReply = s2Res.reply
              ? /^@[^\s,，:：]+(?:\s|$)/.test(s2Res.reply)
                ? resolveMcpPlaceholders(s2Res.reply)
                : `${mcpToken} ${s2Res.reply}`
              : resolveMcpPlaceholders(MAC_RECONNECT_REPLY_TEXT);
            const tag = isToolLimit
              ? `工具上限+${mcpToken}`
              : `S2+${mcpToken}(${consecutiveMacReconnects}/${MAX_CONSECUTIVE_MAC_RECONNECTS})`;
            if (settings.s2SendMode === 'queue') {
              lastHandledResponseKey = info.key;
              needsHumanChoice = true;
              queuePaused = true;
              enqueuePrompt(macReply, false);
              lastDecisionStatus = `S2:${mcpToken}草稿已入队${reasonTag}`;
              markInjected();
            } else {
              doSendReply(macReply, tag);
            }
            return;
          }

          consecutiveMacReconnects = 0;

          if (s2Res.action === 'reply' && s2Res.reply) {
            if (settings.s2SendMode === 'queue') {
              lastHandledResponseKey = info.key;
              needsHumanChoice = true;
              queuePaused = true;
              enqueuePrompt(s2Res.reply, false);
              lastDecisionStatus = `S2草稿已入队${reasonTag}`;
              markInjected();
            } else {
              doSendReply(s2Res.reply, `S2${reasonTag}`);
            }
            return;
          }

          lastHandledResponseKey = info.key;
          if (s2Res.action === 'need_human') {
            needsHumanChoice = true;
            lastDecisionStatus = `S2:待人工${reasonTag}`;
          } else {
            needsHumanChoice = false;
            lastDecisionStatus = `S2:已结束${reasonTag}`;
          }
          markInjected();
          return;
        }

        // S2 请求失败时：若明确命中 MCP 异常或工具调用数量上限，直接兜底补全 @MCP 继续
        if (settings.autoMacReconnect && (isMcpProblem || isToolLimit)) {
          const mcpToken = getMcpMentionToken();
          if (!isToolLimit && consecutiveMacReconnects >= MAX_CONSECUTIVE_MAC_RECONNECTS) {
            lastHandledResponseKey = info.key;
            needsHumanChoice = true;
            lastDecisionStatus = `⚠️ ${mcpToken} 重连2次仍受阻→待人工`;
            markInjected();
            return;
          }
          if (!isToolLimit) consecutiveMacReconnects += 1;
          doSendReply(`${mcpToken} 继续完成剩余步骤`, isToolLimit ? `工具上限兜底+${mcpToken}` : `异常兜底+${mcpToken}`);
          return;
        }
        lastDecisionStatus = `S2异常(${s2Res?.kind || 'err'})`;
        markInjected();
        return;
      }

      if (canUseDecision) {
        decisionInFlightKey = info.key;
        const verdict = await queryDecisionModel(latest.combinedContext);
        decisionInFlightKey = '';

        // 异步返回后再次校验状态
        if (
          !settings.autoContinue ||
          queue.length > 0 ||
          isScriptSubmitting ||
          isUserEditingInput() ||
          isGenerating() ||
          hasPendingConfirmationCard()
        ) {
          return;
        }
        const afterLatest = getLastModelResponseInfo();
        if (!afterLatest || afterLatest.key !== info.key || afterLatest.key === lastHandledResponseKey) {
          return;
        }

        if (verdict && verdict.ok) {
          maybeShowTrialKeyHint();
          const pct = Math.round(verdict.prob * 100);
          const riskPct = Math.round((verdict.riskProb || 0) * 100);
          const isHighRisk = (verdict.riskProb || 0) >= DECISION_MAX_RISK_PROB;

          if (isHighRisk && (verdict.choice === 'auto_continue' || verdict.choice === 'auto_reply_s2')) {
            lastHandledResponseKey = info.key;
            needsHumanChoice = true;
            lastDecisionStatus = `S1风险拦截(${riskPct}%)→待人工`;
            console.info(
              `[Gemini Auto Allow] S1 检测到高风险操作（风险 ${riskPct}%），已拦截自动回复并保留标签页`
            );
            markInjected();
            return;
          }

          // 无论 S1 判定 auto_continue 还是 auto_reply_s2，优先交由 S2（思考2模型）撰写贴合上下文的精准回复，不再机械发“继续”
          const isProceedChoice = verdict.choice === 'auto_reply_s2' || verdict.choice === 'auto_continue';
          const proceedConfident =
            (verdict.choice === 'auto_reply_s2' && verdict.prob >= DECISION_MIN_S2_PROB) ||
            (verdict.choice === 'auto_continue' && verdict.prob >= DECISION_MIN_CONTINUE_PROB) ||
            (isProceedChoice && (verdict.proceedProb || 0) >= DECISION_MIN_PROCEED_COMBINED_PROB);
          const shouldCallS2 =
            settings.s2AutoReplyEnabled && isProceedChoice && proceedConfident;

          if (shouldCallS2) {
            decisionInFlightKey = info.key;
            lastDecisionStatus = `S1(${pct}%)→S2生成中…`;
            markInjected();
            const s2Res = await querySystemTwoReply(afterLatest.combinedContext);
            decisionInFlightKey = '';

            if (
              !settings.autoContinue ||
              queue.length > 0 ||
              isScriptSubmitting ||
              isUserEditingInput() ||
              isGenerating() ||
              hasPendingConfirmationCard()
            ) {
              return;
            }
            const afterS2Latest = getLastModelResponseInfo();
            if (!afterS2Latest || afterS2Latest.key !== info.key || afterS2Latest.key === lastHandledResponseKey) {
              return;
            }

            if (s2Res && s2Res.ok && s2Res.reply) {
              if (settings.s2SendMode === 'queue') {
                lastHandledResponseKey = info.key;
                needsHumanChoice = true;
                queuePaused = true;
                enqueuePrompt(s2Res.reply, false);
                lastDecisionStatus = `S2草稿已入队待确认`;
                console.info(
                  `[Gemini Auto Allow] S2 已生成建议回复并暂停入队，等待人工确认：「${s2Res.reply}」`
                );
                markInjected();
              } else {
                doSendReply(s2Res.reply, `S2`);
              }
              return;
            }

            lastHandledResponseKey = info.key;
            needsHumanChoice = true;
            lastDecisionStatus =
              s2Res && s2Res.kind === 'need_human'
                ? 'S2建议人工拍板'
                : `S2失败(${s2Res?.kind || 'err'})→待人工`;
            markInjected();
            return;
          }

          lastHandledResponseKey = info.key;
          if (verdict.choice === 'need_human' || verdict.choice === 'auto_reply_s2') {
            needsHumanChoice = true;
            lastDecisionStatus = `S1:需人工选择(${pct}%)`;
            console.info(
              `[Gemini Auto Allow] S1 判定需人工选择（${pct}%），已暂停自动继续并保留标签页`
            );
          } else {
            needsHumanChoice = false;
            lastDecisionStatus = `S1:已结束无需续(${pct}%)`;
          }
          markInjected();
          return;
        }

        // Decision API 不通/超时 -> 自动静默回退默认正则模式
        lastDecisionStatus = formatDecisionErrorStatus(verdict);
        markInjected();
        if (!settings.allowRegexBlindContinue) {
          console.warn(`[Gemini Auto Allow] Decision API 异常 (${verdict?.kind || 'unknown'})，已跳过盲发「继续」`);
          return;
        }
        console.warn(`[Gemini Auto Allow] Decision API 异常 (${verdict?.kind || 'unknown'})，已自动回退正则模式`);
        if (afterLatest.hasStructuredQuestionCard || !matchesContinueTail(afterLatest.tail)) {
          return;
        }
        doSendReply(CONTINUE_TEXT, '正则回退');
        return;
      }

      if (settings.autoMacReconnect && (isMcpProblem || isToolLimit)) {
        const mcpToken = getMcpMentionToken();
        if (!isToolLimit && consecutiveMacReconnects >= MAX_CONSECUTIVE_MAC_RECONNECTS) {
          lastHandledResponseKey = info.key;
          needsHumanChoice = true;
          lastDecisionStatus = `⚠️ ${mcpToken} 重连2次仍受阻→待人工`;
          markInjected();
          return;
        }
        if (!isToolLimit) consecutiveMacReconnects += 1;
        doSendReply(`${mcpToken} 继续完成剩余步骤`, isToolLimit ? `工具上限+${mcpToken}` : `异常重连+${mcpToken}`);
        return;
      }

      if (settings.allowRegexBlindContinue) {
        doSendReply(CONTINUE_TEXT, '正则模式');
      }
    };

    if (document.hidden) {
      executeContinue();
    } else {
      pendingContinueTimer = window.setTimeout(executeContinue, CONTINUE_STABLE_MS);
    }
  }

  // ==================== 模块 4：SPA 路由监听与状态重置 ====================
  function onRouteChange() {
    const nextPath = location.pathname;
    if (nextPath === currentPath) {
      return;
    }
    currentPath = nextPath;
    consecutiveContinues = 0;
    lastHandledResponseKey = '';
    pendingContinueCandidateKey = '';
    decisionInFlightKey = '';
    needsHumanChoice = false;
    editingItemId = null;
    wasGeneratingInThisTab = false;
    hasCompletedReply = false;
    lastRawGeneratingAt = 0;
    consecutiveMacReconnects = 0;
    cachedEditorEl = null;
    projectPickerComposing = false;
    lastQuotaExhausted = false;
    lastQuotaBannerText = '';
    if (isNewChatPath(nextPath)) {
      taskModeAppliedForSession = false;
    }
    closePromptPicker(false);
    if (typeof closeProjectPicker === 'function') {
      closeProjectPicker(false);
    }
    if (pendingContinueTimer) {
      clearTimeout(pendingContinueTimer);
      pendingContinueTimer = null;
    }
    if (queueDispatchTimer) {
      clearTimeout(queueDispatchTimer);
      queueDispatchTimer = null;
    }
    loadQueueForCurrentChat();
    renderQueueDock();
    markInjected();
    console.info(`[Gemini Auto Allow] 检测到切换会话 (${currentPath})，已重置自动继续计数并加载对应队列（${queue.length} 条）`);
  }

  function installRouteWatcher() {
    const origPush = history.pushState;
    const origReplace = history.replaceState;
    history.pushState = function (...args) {
      const ret = origPush.apply(this, args);
      onRouteChange();
      return ret;
    };
    history.replaceState = function (...args) {
      const ret = origReplace.apply(this, args);
      onRouteChange();
      return ret;
    };
    window.addEventListener('popstate', onRouteChange);
  }

  // ==================== 模块 5：多标签 BroadcastChannel 总览 ====================
  function getCurrentTabState() {
    if (hasPendingConfirmationCard()) return 'approval';
    if (isGenerating()) return 'generating';
    if (lastQuotaExhausted) return 'quota_exhausted';
    if (queue.length > 0) return 'queued';
    if (isLastReplyDaemonBackgroundWait()) return 'background';
    return 'idle';
  }

  function cleanTitle(raw) {
    return String(raw || 'Gemini')
      .replace(/\s*[-–—]\s*(?:Google\s+)?Gemini\s*$/i, '')
      .replace(
        /^(?:\[|【)(?:⏳审批|🚫限额|🙋待选择|🙋待选|⚡运行|🤖子代理[^】\]]*|🔄后台|✅完成|📋排队\d+|⏸暂停\d+)(?:\]|】)\s*/g,
        ''
      )
      .trim() || 'Gemini';
  }

  function updateTabTitle() {
    if (document.title && document.title !== lastAppliedTabTitle) {
      const currentClean = cleanTitle(document.title);
      if (currentClean) {
        basePageTitle = currentClean;
      }
    }
    if (!settings.titleStatusEnabled) {
      if (document.title !== basePageTitle) {
        lastAppliedTabTitle = basePageTitle;
        document.title = basePageTitle;
      }
      return;
    }
    const state = getCurrentTabState();
    if (state === 'generating') {
      wasGeneratingInThisTab = true;
      hasCompletedReply = false;
    } else if ((state === 'idle' || state === 'background') && wasGeneratingInThisTab) {
      wasGeneratingInThisTab = false;
      hasCompletedReply = state === 'idle';
      schedulePostReplyQuotaRefresh();
    }
    let prefix = '';
    if (state === 'approval') {
      prefix = '【⏳审批】';
    } else if (state === 'quota_exhausted') {
      prefix = '【🚫限额】';
    } else if (needsHumanChoice) {
      prefix = '【🙋待选】';
    } else if (queuePaused && queue.length > 0) {
      prefix = `【⏸暂停${queue.length}】`;
    } else if (queue.length > 0) {
      prefix = `【📋排队${queue.length}】`;
    } else if (state === 'generating') {
      const sub = getRunningSubagentsInfo();
      prefix = sub.running ? `【🤖子代理${sub.summary || '运行'}】` : '【⚡运行】';
    } else if (state === 'background') {
      prefix = '【🔄后台】';
    } else if (hasCompletedReply) {
      prefix = '【✅完成】';
    }
    const targetTitle = prefix + basePageTitle;
    if (document.title !== targetTitle) {
      lastAppliedTabTitle = targetTitle;
      document.title = targetTitle;
    }
  }

  function broadcastTabState() {
    if (!tabChannel) {
      return;
    }
    try {
      const sub = getRunningSubagentsInfo();
      tabChannel.postMessage({
        type: 'heartbeat',
        tabId: TAB_ID,
        title: basePageTitle,
        path: currentPath,
        accountIndex: getUrlAccountIndex(),
        state: getCurrentTabState(),
        quotaExhausted: Boolean(lastQuotaExhausted),
        needsHumanChoice: Boolean(needsHumanChoice),
        subagentSummary: sub && sub.running ? sub.summary || '运行' : '',
        queueCount: queue.length,
        paused: queuePaused,
        clickCount,
        hidden: document.hidden,
        ts: Date.now(),
      });
    } catch (_) {
      // 忽略通道关闭异常
    }
  }

  function initTabChannel() {
    if (typeof BroadcastChannel !== 'function') {
      return;
    }
    try {
      tabChannel = new BroadcastChannel(TAB_CHANNEL_NAME);
      tabChannel.onmessage = (ev) => {
        const data = ev.data;
        if (!data || !data.tabId || data.tabId === TAB_ID) {
          return;
        }
        if (data.type === 'bye') {
          peerTabs.delete(data.tabId);
        } else if (data.type === 'heartbeat') {
          peerTabs.set(data.tabId, data);
        } else if (data.type === 'opening-conv' && data.convId) {
          const map = loadOpenedFlagsMap();
          map[data.convId] = Math.max(map[data.convId] || 0, data.ts || Date.now());
          try {
            localStorage.setItem(STORAGE_OPENED_FLAGS_KEY, JSON.stringify(map));
          } catch (_) {}
        } else if (data.type === 'mute-flag-conv' && data.convId) {
          latchedFlaggedConvIds.add(data.convId);
        } else if (data.type === 'unmute-flag-conv' && data.convId) {
          latchedFlaggedConvIds.delete(data.convId);
        } else if (data.type === 'auto-tab-done' && data.convId) {
          const handle = openedTabHandles.get(data.convId);
          if (handle && typeof handle.close === 'function') {
            try {
              handle.close();
            } catch (_) {}
          }
          openedTabHandles.delete(data.convId);
        }
        updateBadge();
        if (popoverOpen) {
          renderPopover();
        }
      };
      window.addEventListener('beforeunload', () => {
        try {
          tabChannel.postMessage({ type: 'bye', tabId: TAB_ID });
        } catch (_) {}
      });
    } catch (_) {
      tabChannel = null;
    }
  }

  function getActivePeerTabs() {
    const now = Date.now();
    const list = [];
    for (const [id, info] of peerTabs.entries()) {
      if (now - info.ts > 60000) {
        peerTabs.delete(id);
        continue;
      }
      list.push({
        ...info,
        maybeFrozen: now - info.ts > 12000,
      });
    }
    return list;
  }

  // ==================== 模块 5.5：侧边栏待审批小旗监测 & 后台自动打开 ====================
  const SIDEBAR_IGNORED_ICONS = new Set([
    'push_pin',
    'keep',
    'more_vert',
    'more_horiz',
    'edit',
    'delete',
    'share',
    'chat',
    'chat_bubble',
    'gemini_chat',
    'lock',
    'public',
  ]);

  const SIDEBAR_FLAG_ICON_PATTERN =
    /(?:^|_)(?:flag|outlined_flag|flag_2|flag_circle|assistant_flag|tour|priority_high|notification_important|notifications_active|approval|pending_actions|action_required|waiting|attention|warning|error_outline)(?:$|_)/i;

  const SIDEBAR_FLAG_ATTR_PATTERN =
    /(?:waiting|action[\s_-]*required|needs?[\s_-]*(?:your[\s_-]*)?(?:input|approval|review|attention)|permission|flag|等待|需要审批|需要操作|待审批|待确认|待处理)/i;

  function extractConversationIdFromPath(pathOrUrl) {
    if (!pathOrUrl) {
      return '';
    }
    const m = String(pathOrUrl).match(/\/(?:app|spark)\/([a-zA-Z0-9_-]+)/);
    return m ? m[1] : '';
  }

  function extractConversationInfo(item) {
    const rawAttrId = (item.getAttribute('data-conversation-id') || '').replace(/^c_/, '');
    const anchor = item.tagName === 'A' ? item : item.querySelector('a[href]');
    const rawHref = anchor ? anchor.getAttribute('href') : '';
    const hrefId = extractConversationIdFromPath(rawHref);
    const convId = rawAttrId || hrefId;
    if (!convId) {
      return null;
    }

    let url = '';
    if (rawHref) {
      try {
        const parsed = new URL(rawHref, location.origin);
        if (parsed.origin === location.origin) {
          url = parsed.href;
        }
      } catch (_) {}
    }
    if (!url) {
      const accountPrefixMatch = location.pathname.match(/^(\/u\/\d+)/);
      const prefix = accountPrefixMatch ? accountPrefixMatch[1] : '';
      url = `${location.origin}${prefix}/app/${convId}`;
    }

    const title = normalizeText(anchor || item).slice(0, 60) || convId;
    return { convId, url, title, rendered: Boolean(anchor) };
  }

  const REMY_BADGE_NON_APPROVAL_ICONS = new Set([
    'progress_activity',
    'check',
    'check_circle',
    'check_circle_outline',
    'done',
    'done_all',
    'task_alt',
  ]);

  function detectSidebarFlagReason(item) {
    // 0. 最高精度：直接检测 Gemini 任务状态徽章 <remy-goal-status-badge>
    // 空徽章=普通会话；in-progress/spinning/progress_activity=后台运行中（在转圈）；
    // completed/check=已完成；其余任意图标（小旗子/等待审批/需要输入等）均视为待审批/待处理！
    const remyBadge = item.querySelector('remy-goal-status-badge');
    if (remyBadge) {
      const badgeIconWrap = remyBadge.querySelector('gem-icon');
      const badgeMatIcon = remyBadge.querySelector('mat-icon');
      if (badgeIconWrap || badgeMatIcon) {
        const wrapCls = typeof badgeIconWrap?.className === 'string' ? badgeIconWrap.className : '';
        const fonticon = (
          badgeMatIcon?.getAttribute('fonticon') ||
          badgeMatIcon?.getAttribute('data-mat-icon-name') ||
          badgeMatIcon?.textContent ||
          ''
        ).trim();
        const isSpinning =
          /\b(?:in-progress|spinning|loading)\b/i.test(wrapCls) ||
          fonticon.toLowerCase() === 'progress_activity';
        const isCompleted =
          /\b(?:completed|success|done)\b/i.test(wrapCls) ||
          REMY_BADGE_NON_APPROVAL_ICONS.has(fonticon.toLowerCase());
        if (!isSpinning && !isCompleted) {
          return `remy-badge:${fonticon || wrapCls.slice(0, 40) || 'waiting'}`;
        }
      }
    }

    // 1. 兜底检查其他位置的 mat-icon（排除置顶 push_pin、更多菜单 more_vert 等常规图标）
    const icons = item.querySelectorAll('mat-icon');
    for (const ic of icons) {
      if (ic.closest('button[aria-label*="More options"], button[aria-label*="更多"]')) {
        continue;
      }
      const fonticon = (ic.getAttribute('fonticon') || '').trim();
      const matName = (ic.getAttribute('data-mat-icon-name') || '').trim();
      const iconText = (ic.textContent || '').trim();
      const aria = (ic.getAttribute('aria-label') || '').trim();
      const cls = typeof ic.className === 'string' ? ic.className : '';

      const primaryName = fonticon || matName || iconText;
      if (primaryName && SIDEBAR_IGNORED_ICONS.has(primaryName.toLowerCase())) {
        continue;
      }
      if (
        (primaryName && SIDEBAR_FLAG_ICON_PATTERN.test(primaryName)) ||
        (aria && SIDEBAR_FLAG_ATTR_PATTERN.test(aria)) ||
        (cls && /\b(?:flag|waiting|attention|needs-input|approval)\b/i.test(cls))
      ) {
        return `icon:${primaryName || aria || 'flag'}`;
      }
    }

    // 2. 检查非操作按钮区域的语义属性 / data-test-id / 可见状态标记
    const taggedNodes = item.querySelectorAll(
      '[aria-label], [title], [data-test-id], [class*="flag"], [class*="waiting"], [class*="attention"], [class*="needs-input"]'
    );
    for (const el of taggedNodes) {
      if (el.closest('button[aria-label*="More options"], button[aria-label*="更多"]')) {
        continue;
      }
      const aria = el.getAttribute('aria-label') || '';
      const titleAttr = el.getAttribute('title') || '';
      const testId = el.getAttribute('data-test-id') || '';
      const cls = typeof el.className === 'string' ? el.className : '';
      if (testId === 'conversation') {
        continue;
      }
      if (
        SIDEBAR_FLAG_ATTR_PATTERN.test(aria) ||
        SIDEBAR_FLAG_ATTR_PATTERN.test(titleAttr) ||
        SIDEBAR_FLAG_ATTR_PATTERN.test(testId) ||
        /\b(?:flag|waiting|attention|needs-input|approval-badge)\b/i.test(cls)
      ) {
        return `attr:${testId || aria || titleAttr || cls.slice(0, 30)}`;
      }
    }

    return null;
  }

  function loadOpenedFlagsMap() {
    try {
      const raw = localStorage.getItem(STORAGE_OPENED_FLAGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const now = Date.now();
          const cleaned = {};
          for (const [k, ts] of Object.entries(parsed)) {
            if (typeof ts === 'number' && now - ts < SIDEBAR_OPEN_COOLDOWN_MS * 4) {
              cleaned[k] = ts;
            }
          }
          return cleaned;
        }
      }
    } catch (_) {}
    return {};
  }

  function markFlagOpened(convId) {
    const map = loadOpenedFlagsMap();
    map[convId] = Date.now();
    try {
      localStorage.setItem(STORAGE_OPENED_FLAGS_KEY, JSON.stringify(map));
    } catch (_) {}
    if (tabChannel) {
      try {
        tabChannel.postMessage({ type: 'opening-conv', tabId: TAB_ID, convId, ts: Date.now() });
      } catch (_) {}
    }
  }

  function loadMutedFlagsMap() {
    try {
      const raw = localStorage.getItem(STORAGE_MUTED_FLAGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const now = Date.now();
          const cleaned = {};
          let dirty = false;
          for (const [k, ts] of Object.entries(parsed)) {
            if (typeof ts === 'number' && now - ts < SIDEBAR_MUTED_FLAG_TTL_MS) {
              cleaned[k] = ts;
            } else {
              dirty = true;
            }
          }
          if (dirty) {
            try {
              localStorage.setItem(STORAGE_MUTED_FLAGS_KEY, JSON.stringify(cleaned));
            } catch (_) {}
          }
          return cleaned;
        }
      }
    } catch (_) {}
    return {};
  }

  function muteFlagConv(convId) {
    if (!convId) return;
    const map = loadMutedFlagsMap();
    map[convId] = Date.now();
    try {
      localStorage.setItem(STORAGE_MUTED_FLAGS_KEY, JSON.stringify(map));
    } catch (_) {}
    latchedFlaggedConvIds.add(convId);
    if (tabChannel) {
      try {
        tabChannel.postMessage({ type: 'mute-flag-conv', tabId: TAB_ID, convId, ts: Date.now() });
      } catch (_) {}
    }
  }

  function unmuteFlagConv(convId) {
    if (!convId) return;
    const map = loadMutedFlagsMap();
    if (!Object.prototype.hasOwnProperty.call(map, convId)) {
      return;
    }
    delete map[convId];
    try {
      localStorage.setItem(STORAGE_MUTED_FLAGS_KEY, JSON.stringify(map));
    } catch (_) {}
    latchedFlaggedConvIds.delete(convId);
    if (tabChannel) {
      try {
        tabChannel.postMessage({ type: 'unmute-flag-conv', tabId: TAB_ID, convId, ts: Date.now() });
      } catch (_) {}
    }
  }

  function clearAllMutedFlags() {
    try {
      localStorage.removeItem(STORAGE_MUTED_FLAGS_KEY);
    } catch (_) {}
    latchedFlaggedConvIds.clear();
  }

  function isConversationOpenInAnyTab(convId) {
    if (!convId) {
      return false;
    }
    if (extractConversationIdFromPath(location.pathname) === convId) {
      return true;
    }
    const peers = getActivePeerTabs();
    return peers.some(
      (p) => !p.maybeFrozen && extractConversationIdFromPath(p.path) === convId
    );
  }

  function openUrlInBackground(url, convId) {
    const targetUrl = url.includes('#') ? url : `${url}#gaa_auto=1`;
    try {
      if (typeof GM_openInTab === 'function') {
        const handle = GM_openInTab(targetUrl, {
          active: false,
          insert: true,
          setParent: true,
        });
        if (handle && convId) {
          openedTabHandles.set(convId, handle);
        }
        return true;
      }
    } catch (err) {
      console.warn('[Gemini Auto Allow] GM_openInTab 调用失败，尝试回退 window.open:', err);
    }
    try {
      const win = window.open(targetUrl, '_blank', 'noopener');
      if (win && convId) {
        openedTabHandles.set(convId, win);
      }
      return Boolean(win);
    } catch (_) {
      return false;
    }
  }

  function checkAutoCloseHandledTab() {
    if (!isAutoOpenedTab) {
      return;
    }
    const currentConvId = extractConversationIdFromPath(location.pathname);
    // 如果用户主动切到这个标签页查看或正在输入框打字，暂不关闭，避免打断用户
    const editor = getEditor();
    const userTyping = editor && getEditorRawText(editor).length > 0;
    const busy =
      isGenerating() ||
      hasPendingConfirmationCard() ||
      queue.length > 0 ||
      isScriptSubmitting ||
      Boolean(pendingContinueTimer) ||
      Boolean(decisionInFlightKey) ||
      needsHumanChoice;

    if (clickCount > 0 || consecutiveContinues > 0 || isGenerating() || hasPendingConfirmationCard() || isScriptSubmitting) {
      sawActivityInAutoTab = true;
      if (autoTabNoActionMuted && currentConvId) {
        autoTabNoActionMuted = false;
        unmuteFlagConv(currentConvId);
      }
    }

    const now = Date.now();
    // 打开满 8 秒仍无任何审批/生成动作：说明只是挂着待输入徽章的空任务或残留小旗，写入 24h 静默表防重弹
    if (!sawActivityInAutoTab && !busy && !userTyping && !autoTabNoActionMuted && currentConvId && now - tabLoadedAt >= 8000) {
      autoTabNoActionMuted = true;
      muteFlagConv(currentConvId);
    }

    if (!settings.autoCloseHandledTab || autoTabCloseSent) {
      return;
    }

    if (busy || userTyping || !document.hidden) {
      autoTabIdleSince = 0;
      return;
    }

    if (!autoTabIdleSince) {
      autoTabIdleSince = now;
      return;
    }

    const requiredIdle = sawActivityInAutoTab
      ? AUTO_CLOSE_IDLE_MS
      : AUTO_CLOSE_NO_ACTION_GRACE_MS;

    if (now - autoTabIdleSince >= requiredIdle && now - tabLoadedAt >= 8000) {
      autoTabCloseSent = true;
      const convId = currentConvId;
      if (!sawActivityInAutoTab && convId) {
        autoTabNoActionMuted = true;
        muteFlagConv(convId);
      }
      console.info(
        `[Gemini Auto Allow] 自动打开的任务标签（${convId || location.pathname}）已完工并持续空闲，正在自动关闭`
      );
      if (tabChannel && convId) {
        try {
          tabChannel.postMessage({ type: 'auto-tab-done', tabId: TAB_ID, convId });
        } catch (_) {}
      }
      try {
        window.close();
      } catch (_) {}
      window.setTimeout(() => {
        autoTabCloseSent = false;
      }, 6000);
    }
  }

  function checkSidebarApprovalFlags() {
    // 禁止 #gaa_auto=1 自动打开的后台临时标签套娃扫描侧边栏再开其他标签
    if (isAutoOpenedTab || !settings.sidebarFlagWatch || !settings.autoApprove) {
      return;
    }
    const items = [
      ...document.querySelectorAll(
        'gem-nav-list-item[data-test-id="conversation"], [data-test-id="conversation"]'
      ),
    ];
    if (items.length === 0) {
      sidebarCollapsedHint = false;
      return;
    }

    const renderedCount = items.filter((el) => Boolean(el.querySelector('a[href]'))).length;
    sidebarCollapsedHint = renderedCount === 0;
    if (sidebarCollapsedHint) {
      return;
    }

    const mutedMap = loadMutedFlagsMap();

    // 先统计当前侧边栏仍带小旗子的会话集合，并释放已消失小旗的状态锁与静默锁
    const currentFlagged = [];
    const currentFlaggedIds = new Set();
    for (const item of items) {
      const reason = detectSidebarFlagReason(item);
      if (!reason) {
        continue;
      }
      const info = extractConversationInfo(item);
      if (!info) {
        continue;
      }
      if (SIDEBAR_EMPTY_TASK_TITLE_PATTERN.test(info.title || '')) {
        continue;
      }
      currentFlaggedIds.add(info.convId);
      currentFlagged.push({ info, reason });
    }
    for (const latchedId of [...latchedFlaggedConvIds]) {
      if (!currentFlaggedIds.has(latchedId)) {
        latchedFlaggedConvIds.delete(latchedId);
      }
    }
    for (const mutedId of Object.keys(mutedMap)) {
      if (!currentFlaggedIds.has(mutedId)) {
        unmuteFlagConv(mutedId);
      }
    }

    const now = Date.now();
    if (now - lastSidebarOpenAt < SIDEBAR_OPEN_GLOBAL_GAP_MS) {
      return;
    }

    const openedMap = loadOpenedFlagsMap();

    for (const { info, reason } of currentFlagged) {
      // 如果该会话此前自动打开后无任何审批/生成动作（在持久静默期内），跳过避免关了又弹
      if (Object.prototype.hasOwnProperty.call(mutedMap, info.convId)) {
        latchedFlaggedConvIds.add(info.convId);
        continue;
      }
      // 如果这个会话的小旗子自上次处理后从未消失（侧边栏缓存未刷新），跳过避免反复重开
      if (latchedFlaggedConvIds.has(info.convId)) {
        continue;
      }
      if (isConversationOpenInAnyTab(info.convId)) {
        latchedFlaggedConvIds.add(info.convId);
        continue;
      }
      const lastOpened = openedMap[info.convId] || 0;
      if (now - lastOpened < SIDEBAR_OPEN_COOLDOWN_MS) {
        latchedFlaggedConvIds.add(info.convId);
        continue;
      }

      // 抢占锁并后台打开
      latchedFlaggedConvIds.add(info.convId);
      markFlagOpened(info.convId);
      lastSidebarOpenAt = now;
      if (openUrlInBackground(info.url, info.convId)) {
        autoOpenedCount += 1;
        console.info(
          `[Gemini Auto Allow] 监测到侧边栏待审批任务「${info.title}」(${reason})，已后台自动打开处理：${info.url}`
        );
        markInjected();
      }
      break; // 每轮最多打开 1 个，避免连弹标签
    }
  }

  function applyCompactTheme() {
    if (!document.documentElement) {
      return;
    }
    const enabled = Boolean(settings.compactNarrowTheme);
    document.documentElement.classList.toggle('gaa-compact-theme', enabled);

    // 窄窗（>= 640px）且开启紧凑主题 + 小旗监测时，自动展开一次侧边栏使其并排常驻
    if (
      enabled &&
      settings.sidebarFlagWatch &&
      !autoExpandedSidebarOnce &&
      !userClosedSidebar &&
      window.innerWidth >= 640
    ) {
      const sidenav = document.querySelector('mat-sidenav, bard-sidenav');
      if (sidenav && !sidenav.classList.contains('mat-drawer-opened')) {
        const menuBtn = document.querySelector(
          'button[aria-label="Main menu"], button[aria-label="Open sidebar"], button[aria-label*="展开侧边栏"], button[aria-label*="主菜单"]'
        );
        if (menuBtn && isButtonEnabled(menuBtn)) {
          autoExpandedSidebarOnce = true;
          menuBtn.click();
          window.setTimeout(positionQueueDock, 260);
        }
      } else if (sidenav && sidenav.classList.contains('mat-drawer-opened')) {
        autoExpandedSidebarOnce = true;
      }
    }
  }

  // ==================== 模块 6：UI（输入框上方队列面板 + 右下角控制台） ====================
  function ensureStyles() {
    if (document.getElementById('gemini-aa-style')) {
      return;
    }
    const style = document.createElement('style');
    style.id = 'gemini-aa-style';
    style.textContent = `
      #gemini-aa-root {
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        color: #e8eaed;
      }
      /* 右侧贴边极简双钮竖条（不挡正文与底部按钮） */
      #gemini-aa-edge-dock {
        position: fixed;
        right: 0;
        top: 50%;
        transform: translateY(-50%);
        z-index: 2147483599;
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 5px 4px 5px 5px;
        border-radius: 12px 0 0 12px;
        border: 1px solid rgba(138, 180, 248, 0.22);
        border-right: none;
        background: rgba(22, 25, 33, 0.88);
        backdrop-filter: blur(12px);
        box-shadow: -4px 4px 18px rgba(0,0,0,0.32);
        transition: background 0.16s ease, border-color 0.16s ease;
      }
      #gemini-aa-edge-dock:hover {
        background: rgba(24, 27, 37, 0.96);
        border-color: rgba(138, 180, 248, 0.5);
      }
      .gaa-edge-btn {
        position: relative;
        width: 34px;
        height: 32px;
        padding: 0;
        border: none;
        border-radius: 8px;
        background: transparent;
        color: #bdc1c6;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background 0.14s ease, color 0.14s ease;
      }
      .gaa-edge-btn:hover {
        background: rgba(138, 180, 248, 0.18);
        color: #8ab4f8;
      }
      .gaa-edge-btn.prompt-btn { color: #fdd663; }
      .gaa-edge-btn.prompt-btn:hover { background: rgba(253, 214, 99, 0.18); color: #fde293; }
      .gaa-edge-btn.active { background: rgba(138, 180, 248, 0.22); color: #8ab4f8; }
      .gaa-edge-divider {
        height: 1px;
        margin: 2px 4px;
        background: rgba(255,255,255,0.1);
      }
      .gaa-edge-grip {
        height: 10px;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: ns-resize;
        color: rgba(255,255,255,0.28);
        font-size: 9px;
        letter-spacing: 1px;
        user-select: none;
        touch-action: none;
      }
      .gaa-edge-grip:hover { color: rgba(138, 180, 248, 0.85); }
      .gaa-ring-btn {
        position: relative;
        width: 34px;
        height: 34px;
        padding: 0;
        border: none;
        border-radius: 9px;
        background: transparent;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background 0.14s ease, transform 0.14s ease;
      }
      .gaa-ring-btn:hover {
        background: rgba(255,255,255,0.09);
        transform: scale(1.06);
      }
      .gaa-ring-btn.active {
        background: rgba(138, 180, 248, 0.2);
      }
      #gemini-aa-quota-popover {
        position: fixed;
        right: 48px;
        top: 50%;
        transform: translateY(-50%);
        z-index: 2147483599;
        width: 316px;
        max-height: 82vh;
        overflow-y: auto;
        border-radius: 14px;
        border: 1px solid rgba(138, 180, 248, 0.24);
        background: linear-gradient(160deg, rgba(24, 27, 36, 0.97), rgba(16, 18, 25, 0.98));
        box-shadow: 0 14px 42px rgba(0,0,0,0.56), inset 0 1px 0 rgba(255,255,255,0.06);
        backdrop-filter: blur(16px);
        padding: 12px;
        font-size: 12px;
        color: #e8eaed;
        display: none;
      }
      #gemini-aa-quota-popover.open { display: block; }
      .gaa-q-card {
        padding: 9px 10px;
        border-radius: 10px;
        border: 1px solid rgba(255,255,255,0.08);
        background: rgba(255,255,255,0.035);
        margin-bottom: 8px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        cursor: pointer;
        transition: border-color 0.16s ease, background-color 0.16s ease, transform 0.16s ease;
      }
      .gaa-q-card:hover {
        border-color: rgba(138, 180, 248, 0.55);
        background: rgba(138, 180, 248, 0.11);
        transform: translateY(-1px);
      }
      .gaa-q-card.current {
        border-color: rgba(138, 180, 248, 0.45);
        background: rgba(138, 180, 248, 0.08);
      }
      .gaa-q-card.recommended {
        border-color: rgba(129, 201, 149, 0.58);
        background: rgba(129, 201, 149, 0.09);
      }
      .gaa-q-card.non-paid {
        opacity: 0.78;
      }
      .gaa-q-limit-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 7px 9px;
        margin-bottom: 8px;
        border-radius: 9px;
        border: 1px solid rgba(242, 139, 130, 0.48);
        background: rgba(242, 139, 130, 0.12);
        color: #f6aea8;
        font-size: 11px;
        line-height: 1.4;
      }
      .gaa-q-tier {
        font-size: 10px;
        font-weight: 700;
        padding: 1px 6px;
        border-radius: 999px;
        letter-spacing: 0.2px;
        white-space: nowrap;
      }
      .gaa-q-tier.ultra {
        background: linear-gradient(135deg, rgba(251, 191, 36, 0.25), rgba(167, 139, 250, 0.25));
        color: #fde68a;
        border: 1px solid rgba(251, 191, 36, 0.45);
      }
      .gaa-q-tier.pro {
        background: rgba(96, 165, 250, 0.2);
        color: #93c5fd;
        border: 1px solid rgba(96, 165, 250, 0.42);
      }
      .gaa-q-tier.free {
        background: rgba(255, 255, 255, 0.07);
        color: #9aa0a6;
        border: 1px solid rgba(255, 255, 255, 0.14);
      }
      .gaa-q-card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .gaa-q-email {
        font-weight: 600;
        font-size: 12px;
        color: #e8eaed;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .gaa-q-bar-row {
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .gaa-q-bar-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        color: #bdc1c6;
      }
      .gaa-q-bar-track {
        height: 5px;
        border-radius: 999px;
        background: rgba(255,255,255,0.1);
        overflow: hidden;
      }
      .gaa-q-bar-fill {
        height: 100%;
        border-radius: 999px;
        transition: width 0.3s ease;
      }
      .gaa-edge-badge {
        position: absolute;
        top: 1px;
        right: 1px;
        min-width: 13px;
        height: 13px;
        padding: 0 3px;
        border-radius: 999px;
        background: #8ab4f8;
        color: #13151c;
        font-size: 9px;
        font-weight: 700;
        line-height: 13px;
        text-align: center;
      }
      .gaa-edge-badge.alert { background: #f28b82; color: #1b1111; }
      .gaa-edge-badge.queue { background: #fdd663; color: #1b160a; }
      .gaa-details {
        margin-top: 8px;
        border-top: 1px solid rgba(255,255,255,0.08);
        padding-top: 6px;
      }
      .gaa-details > summary {
        list-style: none;
        cursor: pointer;
        font-size: 11px;
        font-weight: 600;
        color: #9aa0a6;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 3px 2px;
        user-select: none;
      }
      .gaa-details > summary::-webkit-details-marker { display: none; }
      .gaa-details > summary:hover { color: #e8eaed; }
      .gaa-mini-stats {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: wrap;
        margin: 6px 0 8px;
      }
      .gaa-b-chip {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 1px 6px;
        border-radius: 999px;
        background: rgba(255,255,255,0.05);
        color: #d2e3fc;
        font-variant-numeric: tabular-nums;
      }
      .gaa-b-chip.off { opacity: 0.45; color: #9aa0a6; }
      .gaa-b-chip.approve { color: #81c995; background: rgba(129,201,149,0.12); }
      .gaa-b-chip.queue.has-items { color: #fdd663; background: rgba(253,214,99,0.16); }
      .gaa-b-chip.cont { color: #8ab4f8; background: rgba(138,180,248,0.12); }
      .gaa-b-chip.tabs { color: #c58af9; background: rgba(197,138,249,0.12); }
      .gaa-b-chip.tabs.alert { color: #f28b82; background: rgba(242,139,130,0.18); }
      .gaa-b-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: #81c995;
        box-shadow: 0 0 6px rgba(129,201,149,0.85);
        flex-shrink: 0;
      }
      .gaa-b-dot.trial {
        background: #fdd663;
        box-shadow: 0 0 6px rgba(253,214,99,0.85);
      }
      #gemini-aa-toast {
        position: fixed;
        right: 18px;
        bottom: 162px;
        z-index: 2147483602;
        max-width: 340px;
        padding: 10px 12px;
        border-radius: 12px;
        border: 1px solid rgba(253, 214, 99, 0.45);
        background: rgba(24, 26, 34, 0.96);
        backdrop-filter: blur(12px);
        box-shadow: 0 12px 32px rgba(0,0,0,0.48);
        color: #e8eaed;
        font-size: 12px;
        line-height: 1.5;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      #gemini-aa-popover {
        position: fixed;
        right: 48px;
        top: 50%;
        transform: translateY(-50%);
        z-index: 2147483599;
        width: 278px;
        max-height: 82vh;
        overflow-y: auto;
        border-radius: 14px;
        border: 1px solid rgba(138, 180, 248, 0.22);
        background: linear-gradient(160deg, rgba(25, 28, 37, 0.97), rgba(18, 20, 27, 0.98));
        box-shadow: 0 14px 40px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.06);
        backdrop-filter: blur(16px);
        padding: 12px;
        font-size: 12px;
        display: none;
      }
      #gemini-aa-popover.open { display: block; }
      .gaa-section-title {
        font-size: 11px;
        font-weight: 600;
        color: #9aa0a6;
        margin: 8px 0 6px;
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .gaa-section-title:first-child { margin-top: 0; }
      .gaa-toggle-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 5px 0;
        gap: 8px;
      }
      .gaa-switch {
        position: relative;
        width: 34px;
        height: 18px;
        padding: 0;
        border-radius: 999px;
        border: 1px solid rgba(255,255,255,0.16);
        background: rgba(255,255,255,0.1);
        color: transparent;
        font-size: 0;
        cursor: pointer;
        flex-shrink: 0;
        transition: background 0.18s ease, border-color 0.18s ease;
      }
      .gaa-switch::after {
        content: '';
        position: absolute;
        top: 2px;
        left: 2px;
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: #9aa0a6;
        transition: transform 0.18s ease, background 0.18s ease;
      }
      .gaa-switch.on {
        background: rgba(138, 180, 248, 0.32);
        border-color: rgba(138, 180, 248, 0.78);
      }
      .gaa-switch.on::after {
        transform: translateX(16px);
        background: #8ab4f8;
      }
      .gaa-switch-text {
        padding: 2px 9px;
        border-radius: 999px;
        border: 1px solid rgba(255,255,255,0.18);
        background: rgba(255,255,255,0.06);
        color: #bdc1c6;
        font-size: 11px;
        cursor: pointer;
      }
      .gaa-switch-text.on {
        background: rgba(138, 180, 248, 0.22);
        border-color: rgba(138, 180, 248, 0.65);
        color: #8ab4f8;
      }
      .gaa-tab-row {
        padding: 5px 7px;
        border-radius: 7px;
        background: rgba(255,255,255,0.04);
        margin-bottom: 5px;
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 6px;
      }
      .gaa-tab-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        max-width: 175px;
        color: #e8eaed;
      }
      .gaa-pill {
        font-size: 10px;
        padding: 1px 6px;
        border-radius: 999px;
        white-space: nowrap;
      }
      .gaa-pill.approval { background: rgba(242,139,130,0.22); color: #f28b82; }
      .gaa-pill.generating { background: rgba(138,180,248,0.22); color: #8ab4f8; }
      .gaa-pill.queued { background: rgba(253,214,99,0.2); color: #fdd663; }
      .gaa-pill.idle { background: rgba(129,201,149,0.18); color: #81c995; }
      .gaa-pill.frozen { background: rgba(154,160,166,0.22); color: #9aa0a6; }

      /* 输入框正上方的排队浮层 */
      #gemini-aa-queue-dock {
        position: fixed;
        z-index: 2147483590;
        left: 50%;
        transform: translateX(-50%);
        bottom: 122px;
        width: min(740px, calc(100vw - 48px));
        border-radius: 14px;
        border: 1px solid rgba(138, 180, 248, 0.28);
        background: rgba(24, 26, 32, 0.94);
        backdrop-filter: blur(12px);
        box-shadow: 0 8px 28px rgba(0,0,0,0.38);
        padding: 8px 10px;
        font-size: 12px;
        display: none;
      }
      #gemini-aa-queue-dock.visible { display: block; }
      #gemini-aa-queue-dock.hint-only {
        padding: 4px 12px;
        border-color: rgba(255,255,255,0.12);
        background: rgba(24, 26, 32, 0.78);
        width: auto;
        max-width: min(680px, calc(100vw - 48px));
      }
      .gaa-q-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 6px;
        flex-wrap: wrap;
        cursor: grab;
        user-select: none;
      }
      .gaa-q-header:active { cursor: grabbing; }
      #gemini-aa-queue-dock.hint-only { cursor: grab; user-select: none; }
      .gaa-q-title {
        font-weight: 600;
        color: #e8eaed;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .gaa-q-actions {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: wrap;
      }
      .gaa-btn {
        border: 1px solid rgba(255,255,255,0.16);
        background: rgba(255,255,255,0.06);
        color: #e8eaed;
        border-radius: 7px;
        padding: 2px 8px;
        font-size: 11px;
        line-height: 18px;
        cursor: pointer;
        transition: background 0.12s ease, border-color 0.12s ease;
      }
      .gaa-btn:hover { background: rgba(255,255,255,0.14); }
      .gaa-btn.active {
        background: rgba(138, 180, 248, 0.22);
        border-color: rgba(138, 180, 248, 0.6);
        color: #8ab4f8;
      }
      .gaa-btn.warn {
        background: rgba(253, 214, 99, 0.18);
        border-color: rgba(253, 214, 99, 0.55);
        color: #fdd663;
      }
      .gaa-btn.danger:hover {
        background: rgba(242, 139, 130, 0.22);
        border-color: rgba(242, 139, 130, 0.6);
        color: #f28b82;
      }

      /* 快捷提示词菜单 */
      #gemini-aa-prompt-picker {
        position: fixed;
        z-index: 2147483600;
        left: 50%;
        transform: translateX(-50%);
        bottom: 130px;
        width: min(520px, calc(100vw - 36px));
        max-height: min(320px, 44vh);
        display: none;
        flex-direction: column;
        border-radius: 14px;
        border: 1px solid rgba(138, 180, 248, 0.42);
        background: rgba(22, 24, 30, 0.97);
        backdrop-filter: blur(14px);
        box-shadow: 0 14px 40px rgba(0,0,0,0.52);
        overflow: hidden;
        font-size: 12px;
      }
      #gemini-aa-prompt-picker.open { display: flex; }
      .gaa-pp-top {
        display: flex;
        align-items: center;
        gap: 5px;
        padding: 6px 8px;
        border-bottom: 1px solid rgba(255,255,255,0.09);
        background: rgba(255,255,255,0.02);
      }
      .gaa-pp-search {
        flex: 1;
        min-width: 110px;
        padding: 4px 8px;
        border-radius: 8px;
        border: 1px solid rgba(255,255,255,0.16);
        background: rgba(14, 15, 20, 0.92);
        color: #e8eaed;
        font-size: 12px;
        outline: none;
      }
      .gaa-pp-search:focus { border-color: rgba(138, 180, 248, 0.72); }
      .gaa-pp-cats {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 5px 8px;
        border-bottom: 1px solid rgba(255,255,255,0.07);
        flex-shrink: 0;
      }
      .gaa-pp-cat-tabs {
        display: flex;
        align-items: center;
        gap: 4px;
        overflow-x: auto;
        min-width: 0;
      }
      .gaa-pp-cat {
        border: 1px solid rgba(255,255,255,0.14);
        background: rgba(255,255,255,0.05);
        color: #bdc1c6;
        border-radius: 999px;
        padding: 1px 8px;
        font-size: 11px;
        cursor: pointer;
        white-space: nowrap;
      }
      .gaa-pp-cat.active {
        background: rgba(138, 180, 248, 0.24);
        border-color: rgba(138, 180, 248, 0.65);
        color: #8ab4f8;
      }
      .gaa-pp-mcp-box {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
        padding: 2px 6px;
        border-radius: 7px;
        border: 1px solid rgba(255,255,255,0.14);
        background: rgba(14, 15, 20, 0.85);
        font-size: 11px;
        color: #9aa0a6;
      }
      .gaa-pp-mcp-input {
        width: 58px;
        border: none;
        background: transparent;
        color: #8ab4f8;
        font-size: 11px;
        font-weight: 600;
        outline: none;
        padding: 0;
      }
      .gaa-pp-list {
        overflow-y: auto;
        padding: 5px;
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .gaa-pp-item {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 6px;
        padding: 6px 8px;
        border-radius: 8px;
        border: 1px solid transparent;
        background: rgba(255,255,255,0.03);
        cursor: pointer;
        transition: background 0.1s ease, border-color 0.1s ease;
      }
      .gaa-pp-item:hover, .gaa-pp-item.active {
        background: rgba(138, 180, 248, 0.16);
        border-color: rgba(138, 180, 248, 0.48);
      }
      .gaa-pp-item-main { flex: 1; min-width: 0; }
      .gaa-pp-item-head {
        display: flex;
        align-items: center;
        gap: 5px;
        margin-bottom: 1px;
        flex-wrap: wrap;
      }
      .gaa-pp-idx {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 15px;
        height: 15px;
        padding: 0 4px;
        border-radius: 5px;
        background: rgba(255,255,255,0.1);
        color: #9aa0a6;
        font-size: 10px;
        font-weight: 600;
      }
      .gaa-pp-title { font-weight: 600; color: #e8eaed; font-size: 12px; }
      .gaa-pp-tag {
        font-size: 10px;
        padding: 0 5px;
        border-radius: 999px;
        background: rgba(138, 180, 248, 0.16);
        color: #8ab4f8;
      }
      .gaa-pp-tag.send { background: rgba(129, 201, 149, 0.2); color: #81c995; }
      .gaa-pp-preview {
        color: #9aa0a6;
        font-size: 11px;
        line-height: 1.35;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .gaa-pp-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 4px 8px;
        border-top: 1px solid rgba(255,255,255,0.08);
        font-size: 10px;
        color: #9aa0a6;
        background: rgba(255,255,255,0.02);
        flex-shrink: 0;
      }

      /* // 快捷项目路径选择器 */
      #gemini-aa-project-picker {
        position: fixed;
        z-index: 2147483601;
        left: 50%;
        transform: translateX(-50%);
        bottom: 130px;
        width: min(540px, calc(100vw - 36px));
        max-height: min(330px, 46vh);
        display: none;
        flex-direction: column;
        border-radius: 14px;
        border: 1px solid rgba(129, 201, 149, 0.44);
        background: rgba(20, 23, 29, 0.98);
        backdrop-filter: blur(14px);
        box-shadow: 0 14px 40px rgba(0,0,0,0.56);
        overflow: hidden;
        font-size: 12px;
      }
      #gemini-aa-project-picker.open { display: flex; }
      .gaa-pj-path {
        color: #8ab4f8;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #gemini-aa-project-modal {
        position: fixed;
        inset: 0;
        z-index: 2147483606;
        background: rgba(0, 0, 0, 0.58);
        backdrop-filter: blur(4px);
        display: none;
        align-items: center;
        justify-content: center;
        padding: 18px;
      }
      #gemini-aa-project-modal.open { display: flex; }

      /* 自定义提示词管理弹窗 */
      #gemini-aa-prompt-modal {
        position: fixed;
        inset: 0;
        z-index: 2147483605;
        background: rgba(0, 0, 0, 0.58);
        backdrop-filter: blur(4px);
        display: none;
        align-items: center;
        justify-content: center;
        padding: 18px;
      }
      #gemini-aa-prompt-modal.open { display: flex; }
      .gaa-pm-card {
        width: min(820px, 96vw);
        max-height: 86vh;
        display: flex;
        flex-direction: column;
        border-radius: 16px;
        border: 1px solid rgba(255,255,255,0.16);
        background: rgba(24, 26, 32, 0.98);
        box-shadow: 0 20px 56px rgba(0,0,0,0.6);
        overflow: hidden;
        font-size: 12px;
        color: #e8eaed;
      }
      .gaa-pm-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 12px 14px;
        border-bottom: 1px solid rgba(255,255,255,0.1);
        flex-wrap: wrap;
      }
      .gaa-pm-body {
        display: grid;
        grid-template-columns: 1.15fr 1fr;
        gap: 12px;
        padding: 12px 14px;
        overflow-y: auto;
        min-height: 360px;
      }
      @media (max-width: 720px) {
        .gaa-pm-body { grid-template-columns: 1fr; }
      }
      .gaa-pm-col {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
      }
      .gaa-pm-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
        overflow-y: auto;
        max-height: 58vh;
        padding-right: 2px;
      }
      .gaa-pm-row {
        padding: 8px 10px;
        border-radius: 10px;
        border: 1px solid rgba(255,255,255,0.1);
        background: rgba(255,255,255,0.035);
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .gaa-pm-row.editing {
        border-color: rgba(138, 180, 248, 0.65);
        background: rgba(138, 180, 248, 0.1);
      }
      .gaa-pm-form {
        padding: 10px 12px;
        border-radius: 12px;
        border: 1px solid rgba(255,255,255,0.12);
        background: rgba(255,255,255,0.03);
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .gaa-pm-input, .gaa-pm-textarea {
        width: 100%;
        box-sizing: border-box;
        padding: 6px 9px;
        border-radius: 8px;
        border: 1px solid rgba(255,255,255,0.16);
        background: rgba(14, 15, 20, 0.92);
        color: #e8eaed;
        font-size: 12px;
        font-family: inherit;
      }
      .gaa-pm-textarea {
        min-height: 150px;
        resize: vertical;
        line-height: 1.5;
      }
      .gaa-pm-input:focus, .gaa-pm-textarea:focus {
        outline: none;
        border-color: rgba(138, 180, 248, 0.72);
      }
      .gaa-pm-checks {
        display: flex;
        align-items: center;
        gap: 14px;
        flex-wrap: wrap;
        font-size: 11px;
        color: #bdc1c6;
      }
      .gaa-pm-checks label {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        cursor: pointer;
      }
      .gaa-q-list {
        max-height: 220px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .gaa-q-item {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 8px;
        border-radius: 9px;
        background: rgba(255,255,255,0.05);
        border: 1px solid rgba(255,255,255,0.08);
      }
      .gaa-q-item.merged {
        margin-top: -2px;
        margin-left: 16px;
        border-left: 2px solid #8ab4f8;
        background: rgba(138, 180, 248, 0.08);
      }
      .gaa-q-left {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: flex-start;
        gap: 6px;
      }
      .gaa-q-badge {
        flex-shrink: 0;
        font-size: 10px;
        padding: 1px 6px;
        border-radius: 5px;
        background: rgba(255,255,255,0.1);
        color: #bdc1c6;
        margin-top: 1px;
      }
      .gaa-q-item.merged .gaa-q-badge {
        background: rgba(138, 180, 248, 0.22);
        color: #8ab4f8;
      }
      .gaa-q-text {
        flex: 1;
        min-width: 0;
        white-space: pre-wrap;
        word-break: break-word;
        color: #e8eaed;
        line-height: 1.4;
        max-height: 60px;
        overflow-y: auto;
      }
      .gaa-q-edit-area {
        width: 100%;
        min-height: 44px;
        border-radius: 6px;
        border: 1px solid rgba(138, 180, 248, 0.6);
        background: rgba(16, 17, 22, 0.95);
        color: #e8eaed;
        padding: 4px 6px;
        font-size: 12px;
        font-family: inherit;
        resize: vertical;
      }
      .gaa-q-item-ops {
        flex-shrink: 0;
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .gaa-icon-btn {
        border: 1px solid rgba(255,255,255,0.14);
        background: rgba(255,255,255,0.05);
        color: #bdc1c6;
        border-radius: 6px;
        padding: 1px 6px;
        font-size: 11px;
        cursor: pointer;
      }
      .gaa-icon-btn:hover { background: rgba(255,255,255,0.14); color: #fff; }
      .gaa-icon-btn.merged-on {
        background: rgba(138, 180, 248, 0.24);
        border-color: rgba(138, 180, 248, 0.6);
        color: #8ab4f8;
      }

      /* ===== 紧凑窄窗主题（防止小窗口侧边栏收缩 & 收紧留白） ===== */
      @media (min-width: 640px) {
        html.gaa-compact-theme mat-sidenav.mat-drawer,
        html.gaa-compact-theme bard-sidenav.mat-drawer {
          width: 216px !important;
          min-width: 216px !important;
          max-width: 216px !important;
        }
        html.gaa-compact-theme mat-sidenav.mat-drawer-over.mat-drawer-opened,
        html.gaa-compact-theme bard-sidenav.mat-drawer-over.mat-drawer-opened {
          box-shadow: none !important;
          border-right: 1px solid rgba(128, 128, 128, 0.22) !important;
        }
        html.gaa-compact-theme .mat-drawer-backdrop.mat-drawer-shown {
          display: none !important;
          pointer-events: none !important;
        }
        html.gaa-compact-theme mat-sidenav.mat-drawer-over.mat-drawer-opened ~ mat-sidenav-content,
        html.gaa-compact-theme bard-sidenav.mat-drawer-over.mat-drawer-opened ~ mat-sidenav-content {
          margin-left: 216px !important;
          width: calc(100% - 216px) !important;
        }
        html.gaa-compact-theme gem-nav-list-item[data-test-id="conversation"] a.mat-mdc-list-item {
          padding-left: 8px !important;
          padding-right: 6px !important;
          min-height: 32px !important;
          height: 32px !important;
          font-size: 12.5px !important;
        }
        html.gaa-compact-theme .input-area-container,
        html.gaa-compact-theme chat-window .conversation-container,
        html.gaa-compact-theme chat-window-content {
          padding-left: 10px !important;
          padding-right: 10px !important;
        }
        html.gaa-compact-theme .input-area-container {
          max-width: 100% !important;
          width: 100% !important;
        }
      }
    `;
    document.head.appendChild(style);
  }

  function loadUiPositions() {
    try {
      const raw = localStorage.getItem(STORAGE_UI_POS_KEY);
      if (raw) {
        return JSON.parse(raw) || {};
      }
    } catch (_) {}
    return {};
  }

  function saveUiPosition(key, pos) {
    try {
      const all = loadUiPositions();
      if (pos === null) {
        delete all[key];
      } else {
        all[key] = pos;
      }
      localStorage.setItem(STORAGE_UI_POS_KEY, JSON.stringify(all));
    } catch (_) {}
  }

  function applySavedFixedPos(el, key) {
    const pos = loadUiPositions()[key];
    if (!el || !pos || typeof pos.left !== 'number' || typeof pos.top !== 'number') {
      return false;
    }
    const w = el.offsetWidth || 160;
    const h = el.offsetHeight || 28;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, pos.left));
    const top = Math.max(8, Math.min(window.innerHeight - h - 8, pos.top));
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    el.style.transform = 'none';
    return true;
  }

  function positionPopover() {
    if (!popoverEl || !badgeBtn || !popoverOpen) {
      return;
    }
    const br = badgeBtn.getBoundingClientRect();
    const popW = 300;
    const popH = Math.min(popoverEl.offsetHeight || 360, window.innerHeight * 0.7);
    let left = br.right - popW;
    left = Math.max(8, Math.min(window.innerWidth - popW - 8, left));
    let top = br.top - popH - 8;
    if (top < 8) {
      top = Math.min(window.innerHeight - popH - 8, br.bottom + 8);
    }
    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(Math.max(8, top))}px`;
    popoverEl.style.right = 'auto';
    popoverEl.style.bottom = 'auto';
  }

  function makeDraggable(el, storageKey, options = {}) {
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;
    let dragging = false;
    let moved = false;

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) {
        return;
      }
      if (options.handleSelector) {
        const isHandle =
          e.target.closest(options.handleSelector) ||
          (options.allowWhenClass && el.classList.contains(options.allowWhenClass));
        if (!isHandle || e.target.closest('button, textarea, input')) {
          return;
        }
      }
      const r = el.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = r.left;
      origTop = r.top;
      dragging = true;
      moved = false;
      try {
        el.setPointerCapture(e.pointerId);
      } catch (_) {}
    });

    el.addEventListener('pointermove', (e) => {
      if (!dragging) {
        return;
      }
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 5) {
        return;
      }
      moved = true;
      const w = el.offsetWidth || 160;
      const h = el.offsetHeight || 28;
      const left = Math.max(8, Math.min(window.innerWidth - w - 8, origLeft + dx));
      const top = Math.max(8, Math.min(window.innerHeight - h - 8, origTop + dy));
      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      el.style.transform = 'none';
      if (options.onMove) {
        options.onMove();
      }
    });

    const endDrag = (e) => {
      if (!dragging) {
        return;
      }
      dragging = false;
      try {
        el.releasePointerCapture(e.pointerId);
      } catch (_) {}
      if (moved) {
        const r = el.getBoundingClientRect();
        saveUiPosition(storageKey, { left: Math.round(r.left), top: Math.round(r.top) });
        el.dataset.gaaJustDragged = '1';
        window.setTimeout(() => {
          delete el.dataset.gaaJustDragged;
        }, 80);
      }
    };

    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
  }

  function ensureUI() {
    if (!document.body) {
      return;
    }
    ensureStyles();
    if (!uiRoot || !uiRoot.isConnected) {
      uiRoot = document.createElement('div');
      uiRoot.id = 'gemini-aa-root';

      queueDockEl = document.createElement('div');
      queueDockEl.id = 'gemini-aa-queue-dock';

      popoverEl = document.createElement('div');
      popoverEl.id = 'gemini-aa-popover';

      quotaPopoverEl = document.createElement('div');
      quotaPopoverEl.id = 'gemini-aa-quota-popover';

      const edgeDock = document.createElement('div');
      edgeDock.id = 'gemini-aa-edge-dock';

      // 顶部极简抓手：支持沿右侧边缘自由上下拖动并记忆高度
      const edgeGrip = document.createElement('div');
      edgeGrip.className = 'gaa-edge-grip';
      edgeGrip.textContent = '•••';
      edgeGrip.title = '按住上下拖动右侧边栏位置';

      // 右侧贴边：双圆环额度进度条（5小时 + 周度，默认当前账号，点击查看全部账号）
      quota5hRingBtn = document.createElement('button');
      quota5hRingBtn.type = 'button';
      quota5hRingBtn.className = 'gaa-ring-btn';
      quota5hRingBtn.title = '当前账号 5小时额度（点击展开多账号详情）';
      quota5hRingBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleQuotaPopover();
      });

      quotaWeekRingBtn = document.createElement('button');
      quotaWeekRingBtn.type = 'button';
      quotaWeekRingBtn.className = 'gaa-ring-btn';
      quotaWeekRingBtn.title = '当前账号 周度额度（点击展开多账号详情）';
      quotaWeekRingBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleQuotaPopover();
      });

      const edgeDiv = document.createElement('div');
      edgeDiv.id = 'gemini-aa-edge-quota-div';
      edgeDiv.className = 'gaa-edge-divider';

      const quickPromptBtn = document.createElement('button');
      quickPromptBtn.type = 'button';
      quickPromptBtn.className = 'gaa-edge-btn prompt-btn';
      quickPromptBtn.title = '插入自定义提示词（空输入框点击也可自动弹出）';
      quickPromptBtn.appendChild(createSvgIcon('sparkles', 15));
      quickPromptBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (popoverOpen) {
          popoverOpen = false;
          popoverEl.classList.remove('open');
          badgeBtn.classList.remove('active');
        }
        closeQuotaPopover();
        openPromptPicker(getEditor(), false);
      });

      badgeBtn = document.createElement('button');
      badgeBtn.type = 'button';
      badgeBtn.id = 'gemini-aa-badge';
      badgeBtn.className = 'gaa-edge-btn';
      badgeBtn.title = `Gemini 自动助手 v${SCRIPT_VERSION}（点击展开极简设置）`;
      badgeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeQuotaPopover();
        popoverOpen = !popoverOpen;
        popoverEl.classList.toggle('open', popoverOpen);
        badgeBtn.classList.toggle('active', popoverOpen);
        if (popoverOpen) {
          renderPopover();
        }
      });

      edgeDock.append(edgeGrip, quota5hRingBtn, quotaWeekRingBtn, edgeDiv, quickPromptBtn, badgeBtn);

      uiRoot.appendChild(queueDockEl);
      uiRoot.appendChild(popoverEl);
      uiRoot.appendChild(quotaPopoverEl);
      uiRoot.appendChild(edgeDock);
      document.body.appendChild(uiRoot);
      makeEdgeDockVerticallyDraggable(edgeDock);
      renderQuotaRings();

      makeDraggable(queueDockEl, 'dock', {
        handleSelector: '.gaa-q-header',
        allowWhenClass: 'hint-only',
      });
    }
  }

  function positionQueueDock() {
    if (!queueDockEl || !queueDockEl.classList.contains('visible')) {
      return;
    }
    if (applySavedFixedPos(queueDockEl, 'dock')) {
      return;
    }
    const anchor =
      document.querySelector('input-area-v2, .input-area-container, rich-textarea') ||
      getEditor();
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      if (rect.width > 120 && rect.top > 80 && rect.top < window.innerHeight) {
        const bottomPx = Math.max(96, Math.round(window.innerHeight - rect.top + 18));
        const centerX = Math.round(rect.left + rect.width / 2);
        queueDockEl.style.top = 'auto';
        queueDockEl.style.right = 'auto';
        queueDockEl.style.transform = 'translateX(-50%)';
        queueDockEl.style.bottom = `${bottomPx}px`;
        queueDockEl.style.left = `${centerX}px`;
        if (!queueDockEl.classList.contains('hint-only')) {
          const targetWidth = Math.min(760, Math.max(360, Math.round(rect.width)));
          queueDockEl.style.width = `${targetWidth}px`;
        } else {
          queueDockEl.style.width = 'auto';
        }
        return;
      }
    }
    queueDockEl.style.top = 'auto';
    queueDockEl.style.bottom = '136px';
    queueDockEl.style.left = '50%';
    queueDockEl.style.transform = 'translateX(-50%)';
  }

  function renderQueueDock(force) {
    ensureUI();
    if (!queueDockEl) {
      return;
    }

    const generating = isGenerating();
    const pendingCard = hasPendingConfirmationCard();

    // 正在编辑某条内容且非主动重绘时，不破坏当前输入框焦点
    if (!force && editingItemId) {
      positionQueueDock();
      return;
    }

    const renderKey = [
      settings.queueEnabled,
      settings.queueMergeByDefault,
      queuePaused,
      editingItemId || '',
      generating,
      pendingCard,
      queue.map((it) => `${it.id}:${it.mergeWithPrev ? 1 : 0}:${it.checkingAgent ? 1 : 0}:${it.text}`).join('|'),
    ].join('::');

    if (!force && renderKey === lastQueueRenderKey) {
      positionQueueDock();
      return;
    }
    lastQueueRenderKey = renderKey;

    if (!settings.queueEnabled) {
      queueDockEl.classList.remove('visible', 'hint-only');
      return;
    }

    // 队列为空时：仅在模型生成中显示一行轻提示，空闲时彻底隐藏
    if (queue.length === 0) {
      if (generating) {
        queueDockEl.className = 'visible hint-only';
        const span = document.createElement('span');
        span.style.color = '#bdc1c6';
        span.textContent = `📋 回复生成中：直接打字按回车即可加入上方排队（新条默认：${settings.queueMergeByDefault ? '并入上条' : '逐条独立发'}）`;
        queueDockEl.replaceChildren(span);
        positionQueueDock();
      } else {
        queueDockEl.className = '';
      }
      return;
    }

    queueDockEl.className = 'visible';
    queueDockEl.replaceChildren();

    // 计算当前共几轮（合并组算同一轮）
    let batchCount = 0;
    queue.forEach((item, idx) => {
      if (idx === 0 || !item.mergeWithPrev) {
        batchCount += 1;
      }
    });

    // Header
    const header = document.createElement('div');
    header.className = 'gaa-q-header';

    const title = document.createElement('div');
    title.className = 'gaa-q-title';
    title.textContent = `📋 待发队列（${queue.length} 条 → 分 ${batchCount} 轮发送）`;
    if (queuePaused) {
      const pTag = document.createElement('span');
      pTag.className = 'gaa-pill queued';
      pTag.textContent = '已暂停';
      title.appendChild(pTag);
    } else if (isGenerating()) {
      const gTag = document.createElement('span');
      gTag.className = 'gaa-pill generating';
      gTag.textContent = '等待本轮回复结束';
      title.appendChild(gTag);
    }

    const actions = document.createElement('div');
    actions.className = 'gaa-q-actions';

    // 默认合并模式切换按钮
    const modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.className = `gaa-btn ${settings.queueMergeByDefault ? 'active' : ''}`;
    modeBtn.title = '切换新回车消息的默认行为：并入上一条合并发送 / 独立作为下一轮发送';
    modeBtn.textContent = settings.queueMergeByDefault ? '新条默认: 🔗合并上条' : '新条默认: ✂️逐条发';
    modeBtn.addEventListener('click', () => {
      settings.queueMergeByDefault = !settings.queueMergeByDefault;
      saveSettings();
      renderQueueDock();
      if (popoverOpen) renderPopover();
    });
    actions.appendChild(modeBtn);

    // 暂停/继续派发
    const pauseBtn = document.createElement('button');
    pauseBtn.type = 'button';
    pauseBtn.className = `gaa-btn ${queuePaused ? 'warn' : ''}`;
    pauseBtn.textContent = queuePaused ? '▶ 继续派发' : '⏸ 暂停';
    pauseBtn.addEventListener('click', () => {
      queuePaused = !queuePaused;
      renderQueueDock();
      markInjected();
      if (!queuePaused) {
        scheduleScan();
      }
    });
    actions.appendChild(pauseBtn);

    // 若空闲，允许立即发下一轮
    if (!isGenerating() && !hasPendingConfirmationCard()) {
      const sendNowBtn = document.createElement('button');
      sendNowBtn.type = 'button';
      sendNowBtn.className = 'gaa-btn active';
      sendNowBtn.textContent = '⚡ 立即发下轮';
      sendNowBtn.addEventListener('click', () => {
        dispatchNextQueueBatchNow(true);
      });
      actions.appendChild(sendNowBtn);
    }

    // 清空队列
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'gaa-btn danger';
    clearBtn.textContent = '清空';
    clearBtn.addEventListener('click', () => {
      queue = [];
      editingItemId = null;
      saveQueueForCurrentChat();
      renderQueueDock();
      markInjected();
    });
    actions.appendChild(clearBtn);

    header.appendChild(title);
    header.appendChild(actions);
    queueDockEl.appendChild(header);

    // 列表
    const listEl = document.createElement('div');
    listEl.className = 'gaa-q-list';

    let roundIdx = 0;
    queue.forEach((item, idx) => {
      const isMerged = idx > 0 && item.mergeWithPrev;
      if (!isMerged) {
        roundIdx += 1;
      }

      const row = document.createElement('div');
      row.className = `gaa-q-item ${isMerged ? 'merged' : ''}`;

      const left = document.createElement('div');
      left.className = 'gaa-q-left';

      const badge = document.createElement('span');
      badge.className = 'gaa-q-badge';
      const baseBadge = isMerged ? `↳ 并入第${roundIdx}轮` : `第${roundIdx}轮`;
      badge.textContent = item.checkingAgent ? `${baseBadge} · 🔍@` : baseBadge;
      left.appendChild(badge);

      if (editingItemId === item.id) {
        const ta = document.createElement('textarea');
        ta.className = 'gaa-q-edit-area';
        ta.value = item.text;
        ta.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            item.text = ta.value.trim() || item.text;
            item.agentChecked = true;
            editingItemId = null;
            saveQueueForCurrentChat();
            renderQueueDock(true);
          } else if (e.key === 'Escape') {
            editingItemId = null;
            renderQueueDock(true);
          }
        });
        left.appendChild(ta);

        const ops = document.createElement('div');
        ops.className = 'gaa-q-item-ops';
        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'gaa-icon-btn merged-on';
        saveBtn.textContent = '保存';
        saveBtn.addEventListener('click', () => {
          item.text = ta.value.trim() || item.text;
          item.agentChecked = true;
          editingItemId = null;
          saveQueueForCurrentChat();
          renderQueueDock(true);
        });
        ops.appendChild(saveBtn);
        row.appendChild(left);
        row.appendChild(ops);
      } else {
        const txt = document.createElement('div');
        txt.className = 'gaa-q-text';
        txt.textContent = item.text;
        txt.title = '双击编辑';
        txt.addEventListener('dblclick', () => {
          editingItemId = item.id;
          renderQueueDock(true);
        });
        left.appendChild(txt);

        const ops = document.createElement('div');
        ops.className = 'gaa-q-item-ops';

        // 单条切换：与上条合并 vs 独立发（第 1 条除外）
        if (idx > 0) {
          const mergeToggle = document.createElement('button');
          mergeToggle.type = 'button';
          mergeToggle.className = `gaa-icon-btn ${item.mergeWithPrev ? 'merged-on' : ''}`;
          mergeToggle.title = item.mergeWithPrev
            ? '当前会与上一条合并成同一轮发送，点击改为单独发'
            : '当前会单独作为下一轮发送，点击改为并入上一条';
          mergeToggle.textContent = item.mergeWithPrev ? '🔗 合并' : '✂️ 独立';
          mergeToggle.addEventListener('click', () => {
            item.mergeWithPrev = !item.mergeWithPrev;
            saveQueueForCurrentChat();
            renderQueueDock();
          });
          ops.appendChild(mergeToggle);
        }

        // 上移
        if (idx > 0) {
          const upBtn = document.createElement('button');
          upBtn.type = 'button';
          upBtn.className = 'gaa-icon-btn';
          upBtn.title = '上移';
          upBtn.textContent = '↑';
          upBtn.addEventListener('click', () => {
            [queue[idx - 1], queue[idx]] = [queue[idx], queue[idx - 1]];
            saveQueueForCurrentChat();
            renderQueueDock();
          });
          ops.appendChild(upBtn);
        }

        // 编辑
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'gaa-icon-btn';
        editBtn.title = '编辑内容';
        editBtn.textContent = '✎';
        editBtn.addEventListener('click', () => {
          editingItemId = item.id;
          renderQueueDock(true);
        });
        ops.appendChild(editBtn);

        // 删除
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'gaa-icon-btn';
        delBtn.title = '删除此条';
        delBtn.textContent = '×';
        delBtn.addEventListener('click', () => {
          queue.splice(idx, 1);
          saveQueueForCurrentChat();
          renderQueueDock();
          markInjected();
        });
        ops.appendChild(delBtn);

        row.appendChild(left);
        row.appendChild(ops);
      }

      listEl.appendChild(row);
    });

    queueDockEl.appendChild(listEl);
    positionQueueDock();
  }

  function exportAllConfigBundleJson() {
    const safeSettings = { ...settings };
    const payload = JSON.stringify(
      {
        schema: 'gemini-auto-allow-bundle-v1',
        exportedAt: new Date().toISOString(),
        scriptVersion: SCRIPT_VERSION,
        settings: safeSettings,
        prompts: customPrompts,
        projects: customProjects,
      },
      null,
      2
    );
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    a.href = url;
    a.download = `gemini-auto-allow-bundle-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function applyImportedBundleObject(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    let settingsApplied = 0;
    let promptsAdded = 0;
    let projectsAdded = 0;

    if (parsed.settings && typeof parsed.settings === 'object') {
      const allowedKeys = Object.keys(DEFAULT_SETTINGS);
      for (const k of allowedKeys) {
        if (Object.prototype.hasOwnProperty.call(parsed.settings, k)) {
          if (k === 'decisionApiKey' && !String(parsed.settings[k] || '').trim()) {
            continue;
          }
          settings[k] = parsed.settings[k];
          settingsApplied += 1;
        }
      }
      settings.mcpMentionName = normalizeMcpName(settings.mcpMentionName);
      saveSettings();
    }

    if (Array.isArray(parsed.prompts)) {
      const existingPromptKeys = new Set(customPrompts.map((x) => `${x.title}\u0000${x.content}`));
      for (const item of parsed.prompts) {
        if (!item || typeof item.content !== 'string' || !item.content.trim()) continue;
        const title = String(item.title || '导入提示词').trim();
        const key = `${title}\u0000${item.content}`;
        if (existingPromptKeys.has(key)) continue;
        existingPromptKeys.add(key);
        customPrompts.push({
          id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          title,
          category: String(item.category || '常用').trim() || '常用',
          shortcut: String(item.shortcut || '').trim(),
          summary: String(item.summary || '').trim(),
          content: String(item.content),
          pinned: Boolean(item.pinned),
          autoSend: Boolean(item.autoSend),
          useCount: Number(item.useCount) || 0,
          updatedAt: Date.now(),
        });
        promptsAdded += 1;
      }
      if (promptsAdded > 0) saveCustomPrompts();
    }

    if (Array.isArray(parsed.projects)) {
      const existingPaths = new Set(customProjects.map((x) => x.path));
      for (const item of parsed.projects) {
        if (!item || typeof item.path !== 'string' || !item.path.trim()) continue;
        const pStr = item.path.trim();
        if (existingPaths.has(pStr)) continue;
        existingPaths.add(pStr);
        customProjects.push({
          id: `pj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: String(item.name || '').trim() || extractProjectNameFromPath(pStr),
          path: pStr,
          tags: String(item.tags || '').trim(),
          useCount: Number(item.useCount) || 0,
          lastUsedAt: Number(item.lastUsedAt) || 0,
        });
        projectsAdded += 1;
      }
      if (projectsAdded > 0) saveCustomProjects();
    }

    return { settingsApplied, promptsAdded, projectsAdded };
  }

  function importAllConfigBundleFromFile(file, onDone) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        const summary = applyImportedBundleObject(parsed);
        if (!summary) {
          alert('导入失败：全套配置 JSON 顶层必须是对象格式（含 settings / prompts / projects）。');
          return;
        }
        markInjected();
        renderPopover();
        if (onDone) onDone(summary);
        alert(
          `全套配置导入完成：\n• 设置项更新：${summary.settingsApplied} 项\n• 新增提示词：${summary.promptsAdded} 条\n• 新增项目路径：${summary.projectsAdded} 个`
        );
      } catch (err) {
        alert(`导入失败：${err?.message || 'JSON 解析错误'}`);
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  function renderPopover() {
    if (!popoverEl) {
      return;
    }
    popoverEl.replaceChildren();

    const peers = getActivePeerTabs();
    const approvalPeers = peers.filter((p) => p.state === 'approval').length;
    const quotaAlertCount =
      (lastQuotaExhausted ? 1 : 0) +
      peers.filter((p) => p.state === 'quota_exhausted' || p.quotaExhausted).length;
    const totalTabs = peers.length + 1;

    // 顶部极简标题栏
    const title = document.createElement('div');
    title.className = 'gaa-section-title';
    const titleLeft = document.createElement('span');
    titleLeft.style.cssText = 'display:inline-flex;align-items:center;gap:5px;color:#e8eaed;font-size:12px;';
    titleLeft.append(createSvgIcon('shield', 13), document.createTextNode(`Gemini 助手 v${SCRIPT_VERSION}`));
    const closePanelBtn = document.createElement('button');
    closePanelBtn.type = 'button';
    closePanelBtn.className = 'gaa-icon-btn';
    closePanelBtn.textContent = '×';
    closePanelBtn.title = '收起';
    closePanelBtn.addEventListener('click', () => {
      popoverOpen = false;
      popoverEl.classList.remove('open');
      if (badgeBtn) badgeBtn.classList.remove('active');
    });
    title.append(titleLeft, closePanelBtn);
    popoverEl.appendChild(title);

    // 紧凑一行状态摘要
    const statsBar = document.createElement('div');
    statsBar.className = 'gaa-mini-stats';
    const mkStat = (icon, text, cls, tip) => {
      const s = document.createElement('span');
      s.className = `gaa-b-chip ${cls}`;
      s.title = tip;
      s.append(createSvgIcon(icon, 11), document.createTextNode(text));
      return s;
    };
    statsBar.append(
      mkStat('shield', String(clickCount), settings.autoApprove ? 'approve' : 'off', '已自动审批次数'),
      mkStat('queue', String(queue.length), queue.length > 0 ? 'queue has-items' : 'queue', '当前待发队列'),
      mkStat('repeat', `${consecutiveContinues}/${MAX_CONSECUTIVE_CONTINUES}`, 'cont', '自动续跑次数'),
      mkStat('tabs', String(totalTabs), approvalPeers > 0 ? 'tabs alert' : 'tabs', `共 ${totalTabs} 个 Gemini 标签`)
    );
    popoverEl.appendChild(statsBar);

    // 最常用：一键插入提示词 + // 项目路径 + 管理词库
    const promptEntryRow = document.createElement('div');
    promptEntryRow.style.cssText = 'display:flex;gap:5px;margin:4px 0 8px;';
    const quickOpenBtn = document.createElement('button');
    quickOpenBtn.type = 'button';
    quickOpenBtn.className = 'gaa-btn active';
    quickOpenBtn.style.cssText = 'flex:1;padding:5px 7px;display:inline-flex;align-items:center;justify-content:center;gap:4px;font-weight:600;';
    quickOpenBtn.append(createSvgIcon('sparkles', 12), document.createTextNode(`提示词 (${customPrompts.length})`));
    quickOpenBtn.title = '打开提示词选单（空输入框点击也可自动唤出）';
    quickOpenBtn.addEventListener('click', () => {
      popoverOpen = false;
      popoverEl.classList.remove('open');
      if (badgeBtn) badgeBtn.classList.remove('active');
      openPromptPicker(getEditor(), false);
    });
    const quickProjBtn = document.createElement('button');
    quickProjBtn.type = 'button';
    quickProjBtn.className = 'gaa-btn';
    quickProjBtn.style.cssText = 'padding:5px 8px;white-space:nowrap;';
    quickProjBtn.textContent = `路径// (${customProjects.length})`;
    quickProjBtn.title = '快速插入常用项目路径（在输入框打 // 也可直接唤出）';
    quickProjBtn.addEventListener('click', () => {
      popoverOpen = false;
      popoverEl.classList.remove('open');
      if (badgeBtn) badgeBtn.classList.remove('active');
      if (customProjects.length === 0) {
        openProjectManager();
      } else {
        openProjectPicker(getEditor(), '', '');
      }
    });
    const openMgrBtn = document.createElement('button');
    openMgrBtn.type = 'button';
    openMgrBtn.className = 'gaa-btn';
    openMgrBtn.style.cssText = 'padding:5px 8px;white-space:nowrap;';
    openMgrBtn.textContent = '词库';
    openMgrBtn.title = '新增 / 编辑 / 导入导出自定义提示词';
    openMgrBtn.addEventListener('click', () => {
      popoverOpen = false;
      popoverEl.classList.remove('open');
      if (badgeBtn) badgeBtn.classList.remove('active');
      openPromptManager();
    });
    promptEntryRow.append(quickOpenBtn, quickProjBtn, openMgrBtn);
    popoverEl.appendChild(promptEntryRow);

    const renderToggleRow = (item) => {
      const row = document.createElement('div');
      row.className = 'gaa-toggle-row';
      const lbl = document.createElement('span');
      lbl.textContent = item.label;
      const btn = document.createElement('button');
      btn.type = 'button';
      const isOn = Boolean(settings[item.key]);
      btn.className = `gaa-switch ${isOn ? 'on' : ''}`;
      btn.title = isOn ? '已开启' : '已关闭';
      btn.addEventListener('click', () => {
        settings[item.key] = !settings[item.key];
        if (item.key === 'autoContinue' && settings.autoContinue) {
          consecutiveContinues = 0;
        }
        if (item.key === 'compactNarrowTheme') {
          autoExpandedSidebarOnce = false;
          userClosedSidebar = false;
          applyCompactTheme();
          window.setTimeout(positionQueueDock, 200);
        }
        if (item.key === 'autoTaskModeOnNewChat' && settings.autoTaskModeOnNewChat) {
          taskModeAppliedForSession = false;
        }
        if (item.key === 'quotaMonitorEnabled') {
          renderQuotaRings();
          if (settings.quotaMonitorEnabled) {
            loadAllQuotaAccounts(false, true);
          } else {
            closeQuotaPopover();
          }
        }
        saveSettings();
        renderQueueDock();
        markInjected();
        renderPopover();
        scheduleScan();
      });
      row.appendChild(lbl);
      row.appendChild(btn);
      return row;
    };

    // 仅展示 5 个核心日常开关，保持干净克制
    const coreToggles = [
      { label: '自动审批权限', key: 'autoApprove' },
      { label: '发送前自动补全 @MCP', key: 'preSendAgentAutoAttach' },
      { label: '自动续跑 + vLLM 智能回复', key: 'autoContinue' },
      { label: '回车消息排队', key: 'queueEnabled' },
      { label: '新对话默认「任务」模式', key: 'autoTaskModeOnNewChat' },
      { label: '空输入框点击弹出提示词', key: 'promptMenuEnabled' },
    ];
    for (const item of coreToggles) {
      popoverEl.appendChild(renderToggleRow(item));
    }

    // 目标 MCP 名称快捷配置（默认 Mac，学生可按自己电脑修改）
    const mcpRow = document.createElement('div');
    mcpRow.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:6px;padding:5px 8px;border-radius:8px;background:rgba(138,180,248,0.08);border:1px solid rgba(138,180,248,0.22);font-size:11px;';
    const mcpLbl = document.createElement('span');
    mcpLbl.style.cssText = 'color:#aecbfa;white-space:nowrap;';
    mcpLbl.textContent = '目标 MCP 名（默认 Mac）';
    const mcpNameInput = document.createElement('input');
    mcpNameInput.type = 'text';
    mcpNameInput.value = normalizeMcpName(settings.mcpMentionName);
    mcpNameInput.placeholder = 'Mac';
    mcpNameInput.title = '自动补全、异常重连、工具上限续跑与 {{mcp}} 模板统一使用此名称（学生可改为自己的 MCP 名）';
    mcpNameInput.style.cssText =
      'width:96px;padding:2px 6px;border-radius:6px;border:1px solid rgba(138,180,248,0.38);background:rgba(17,19,24,0.85);color:#e8eaed;font-size:11px;text-align:right;outline:none;';
    const commitMcpName = () => {
      const nextName = normalizeMcpName(mcpNameInput.value);
      mcpNameInput.value = nextName;
      if (settings.mcpMentionName !== nextName) {
        settings.mcpMentionName = nextName;
        saveSettings();
        lastDecisionStatus = `✅ 目标 MCP 已设为 @${nextName}`;
        markInjected();
      }
    };
    mcpNameInput.addEventListener('change', commitMcpName);
    mcpNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitMcpName();
        mcpNameInput.blur();
      }
    });
    const mcpModeBtn = document.createElement('button');
    mcpModeBtn.type = 'button';
    mcpModeBtn.className = `gaa-icon-btn ${settings.preSendMcpMode !== 'smart' ? 'merged-on' : ''}`;
    mcpModeBtn.textContent = settings.preSendMcpMode === 'smart' ? '智能判断' : '每次都加';
    mcpModeBtn.title = '点击切换：每次发送都自动补全 @MCP / 仅智能判断需要时补全';
    mcpModeBtn.addEventListener('click', () => {
      settings.preSendMcpMode = settings.preSendMcpMode === 'smart' ? 'always' : 'smart';
      saveSettings();
      renderPopover();
    });
    const mcpRight = document.createElement('span');
    mcpRight.style.cssText = 'display:inline-flex;align-items:center;gap:4px;';
    mcpRight.append(mcpNameInput, mcpModeBtn);
    mcpRow.append(mcpLbl, mcpRight);
    popoverEl.appendChild(mcpRow);

    // 极简一行 vLLM Key 状态 + 独立「替换 Key」按钮
    const keyBar = document.createElement('div');
    keyBar.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:8px;padding:6px 8px;border-radius:8px;font-size:11px;' +
      (isUsingTrialKey()
        ? 'background:rgba(253,214,99,0.1);border:1px solid rgba(253,214,99,0.28);color:#fdd663;'
        : 'background:rgba(129,201,149,0.1);border:1px solid rgba(129,201,149,0.28);color:#81c995;');
    const keyBarTxt = document.createElement('span');
    keyBarTxt.textContent = isUsingTrialKey()
      ? 'vLLM 试用 Key（建议替换）'
      : settings.decisionApiKey
        ? 'vLLM 自定义 Key 已生效'
        : 'vLLM 未填 Key（走正则）';
    const replaceKeyBtn = document.createElement('button');
    replaceKeyBtn.type = 'button';
    replaceKeyBtn.className = 'gaa-btn active';
    replaceKeyBtn.style.cssText = 'white-space:nowrap;display:inline-flex;align-items:center;gap:4px;';
    replaceKeyBtn.append(createSvgIcon('key', 11), document.createTextNode('替换 Key'));
    replaceKeyBtn.addEventListener('click', () => {
      const current = isUsingTrialKey() ? '' : settings.decisionApiKey || '';
      const next = window.prompt(
        '请输入你的 vLLM-SR Key（sk-vsr-...，可到 app.vllm-sr.ai 免费领取；留空则恢复内置试用 Key）：',
        current
      );
      if (next === null) {
        return;
      }
      const trimmed = next.trim();
      settings.decisionApiKey = trimmed || DEFAULT_TRIAL_VLLM_KEY;
      decisionBackoffUntil = 0;
      lastHandledResponseKey = '';
      lastDecisionStatus = trimmed ? '✅ 已替换为自定义 Key' : '已恢复内置试用 Key';
      saveSettings();
      markInjected();
      renderPopover();
    });
    keyBar.append(keyBarTxt, replaceKeyBtn);
    popoverEl.appendChild(keyBar);

    // 一键导入/导出全套配置（设置 + 提示词 + 项目路径）
    const bundleBar = document.createElement('div');
    bundleBar.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:6px;padding:5px 8px;border-radius:8px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);font-size:11px;';
    const bundleLbl = document.createElement('span');
    bundleLbl.style.cssText = 'color:#bdc1c6;';
    bundleLbl.textContent = '配置包 (设置+提示词+路径)';
    const bundleOps = document.createElement('span');
    bundleOps.style.cssText = 'display:inline-flex;gap:4px;';
    const bundleFileInput = document.createElement('input');
    bundleFileInput.type = 'file';
    bundleFileInput.accept = '.json,application/json';
    bundleFileInput.style.display = 'none';
    bundleFileInput.addEventListener('change', () => {
      const f = bundleFileInput.files && bundleFileInput.files[0];
      if (f) importAllConfigBundleFromFile(f);
      bundleFileInput.value = '';
    });
    const bundleImportBtn = document.createElement('button');
    bundleImportBtn.type = 'button';
    bundleImportBtn.className = 'gaa-icon-btn merged-on';
    bundleImportBtn.textContent = '📥 导入JSON';
    bundleImportBtn.title = '一键导入包含设置、提示词与项目路径的整合 JSON';
    bundleImportBtn.addEventListener('click', () => bundleFileInput.click());
    const bundleExportBtn = document.createElement('button');
    bundleExportBtn.type = 'button';
    bundleExportBtn.className = 'gaa-icon-btn';
    bundleExportBtn.textContent = '📤 导出';
    bundleExportBtn.title = '导出当前全部设置、提示词与项目路径为单个 JSON';
    bundleExportBtn.addEventListener('click', exportAllConfigBundleJson);
    bundleOps.append(bundleImportBtn, bundleExportBtn, bundleFileInput);
    bundleBar.append(bundleLbl, bundleOps);
    popoverEl.appendChild(bundleBar);

    if (settings.sidebarFlagWatch && sidebarCollapsedHint) {
      const tip = document.createElement('div');
      tip.style.cssText = 'font-size:11px;color:#fdd663;margin:6px 0 2px;line-height:1.4;';
      tip.textContent = '⚠️ 请保持左侧对话栏展开，以监测远端小旗子。';
      popoverEl.appendChild(tip);
    }

    // 折叠区 1：更多设置（默认收起）
    const advDetails = document.createElement('details');
    advDetails.className = 'gaa-details';
    const advSum = document.createElement('summary');
    advSum.textContent = '▸ 更多设置与 vLLM 调试';
    advDetails.appendChild(advSum);

    const advToggles = [
      { label: 'MCP异常/未挂载/工具上限自动补全', key: 'autoMacReconnect' },
      { label: '无“始终允许”时回退“允许”', key: 'fallbackToChatOrOnce' },
      { label: `监测侧边栏小旗${autoOpenedCount > 0 ? `(${autoOpenedCount})` : ''}`, key: 'sidebarFlagWatch' },
      { label: '自动打开的标签完工自动关', key: 'autoCloseHandledTab' },
      { label: '// 快捷项目路径选择器', key: 'projectPickerEnabled' },
      { label: '自动关闭纯推广弹窗', key: 'autoDismissAnnouncements' },
      { label: '紧凑窄窗主题', key: 'compactNarrowTheme' },
      { label: '排队新条默认并入上一条', key: 'queueMergeByDefault' },
      { label: '右侧边栏显示 5h/周 额度圆环', key: 'quotaMonitorEnabled' },
      { label: '启用 vLLM S1+S2 决策引擎', key: 'decisionEnabled' },
      { label: '标签页标题显示状态', key: 'titleStatusEnabled' },
    ];
    for (const item of advToggles) {
      advDetails.appendChild(renderToggleRow(item));
    }

    const mutedCount = Object.keys(loadMutedFlagsMap()).length;
    const mutedRow = document.createElement('div');
    mutedRow.className = 'gaa-toggle-row';
    const mutedLbl = document.createElement('span');
    mutedLbl.style.cssText = 'font-size:11px;color:#9aa0a6;';
    mutedLbl.textContent = `假小旗 24h 静默名单 (${mutedCount})`;
    const mutedOps = document.createElement('span');
    mutedOps.style.cssText = 'display:inline-flex;gap:4px;';
    const projMgrLink = document.createElement('button');
    projMgrLink.type = 'button';
    projMgrLink.className = 'gaa-icon-btn';
    projMgrLink.textContent = '管理路径';
    projMgrLink.addEventListener('click', () => {
      popoverOpen = false;
      popoverEl.classList.remove('open');
      if (badgeBtn) badgeBtn.classList.remove('active');
      openProjectManager();
    });
    const resetPromptsQuickBtn = document.createElement('button');
    resetPromptsQuickBtn.type = 'button';
    resetPromptsQuickBtn.className = 'gaa-icon-btn';
    resetPromptsQuickBtn.textContent = '恢复默认词库';
    resetPromptsQuickBtn.title = '恢复内置默认提示词列表（需二次确认）';
    resetPromptsQuickBtn.addEventListener('click', () => {
      confirmAndResetDefaultPrompts();
    });
    const clearMutedBtn = document.createElement('button');
    clearMutedBtn.type = 'button';
    clearMutedBtn.className = `gaa-icon-btn ${mutedCount > 0 ? 'merged-on' : ''}`;
    clearMutedBtn.textContent = '清空';
    clearMutedBtn.disabled = mutedCount === 0;
    clearMutedBtn.title = '清空假小旗 24h 静默列表，重新巡检这些会话';
    clearMutedBtn.addEventListener('click', () => {
      clearAllMutedFlags();
      renderPopover();
    });
    mutedOps.append(projMgrLink, resetPromptsQuickBtn, clearMutedBtn);
    mutedRow.append(mutedLbl, mutedOps);
    advDetails.appendChild(mutedRow);

    if (settings.decisionEnabled) {
      const box = document.createElement('div');
      box.style.cssText =
        'margin:6px 0 8px;padding:8px;border-radius:8px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);display:flex;flex-direction:column;gap:6px;';

      const keyHeader = document.createElement('div');
      keyHeader.style.cssText =
        'display:flex;align-items:center;justify-content:space-between;font-size:11px;color:#bdc1c6;';
      const keyTitle = document.createElement('span');
      keyTitle.style.cssText = 'display:inline-flex;align-items:center;gap:5px;font-weight:600;color:#e8eaed;';
      keyTitle.append(createSvgIcon('sparkles', 13), document.createTextNode('vLLM S1+S2 双系统'));
      const getKeyLink = document.createElement('a');
      getKeyLink.href = DEFAULT_VLLM_BASE_URL;
      getKeyLink.target = '_blank';
      getKeyLink.rel = 'noopener noreferrer';
      getKeyLink.textContent = '免费领 Key ↗';
      getKeyLink.style.cssText = 'color:#8ab4f8;text-decoration:none;font-size:11px;';
      keyHeader.append(keyTitle, getKeyLink);
      box.appendChild(keyHeader);

      let inputSaveTimer = null;
      const mkInput = (placeholder, value, onSave, isSecret) => {
        const inp = document.createElement('input');
        inp.type = isSecret ? 'password' : 'text';
        inp.placeholder = placeholder;
        inp.value = value || '';
        inp.style.cssText =
          'width:100%;box-sizing:border-box;padding:4px 7px;border-radius:6px;border:1px solid rgba(255,255,255,0.16);background:rgba(16,17,22,0.9);color:#e8eaed;font-size:11px;';
        const commit = () => {
          onSave(inp.value.trim());
          decisionBackoffUntil = 0;
          lastHandledResponseKey = '';
          saveSettings();
        };
        inp.addEventListener('input', () => {
          if (inputSaveTimer) clearTimeout(inputSaveTimer);
          inputSaveTimer = window.setTimeout(commit, 220);
        });
        inp.addEventListener('change', () => {
          if (inputSaveTimer) clearTimeout(inputSaveTimer);
          commit();
        });
        inp.addEventListener('keydown', (e) => e.stopPropagation());
        return inp;
      };

      box.appendChild(
        mkInput(
          '粘贴 sk-vsr-...（免费 Key，仅存本机）',
          settings.decisionApiKey,
          (v) => {
            settings.decisionApiKey = v;
          },
          true
        )
      );

      // S2 恰当回复开关与发送方式
      const s2Row = document.createElement('div');
      s2Row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;';
      const s2ToggleBtn = document.createElement('button');
      s2ToggleBtn.type = 'button';
      s2ToggleBtn.className = `gaa-switch-text ${settings.s2AutoReplyEnabled ? 'on' : ''}`;
      s2ToggleBtn.textContent = settings.s2AutoReplyEnabled ? 'S2 恰当回复: 开' : 'S2 恰当回复: 关';
      s2ToggleBtn.addEventListener('click', () => {
        settings.s2AutoReplyEnabled = !settings.s2AutoReplyEnabled;
        saveSettings();
        renderPopover();
      });
      const s2ModeBtn = document.createElement('button');
      s2ModeBtn.type = 'button';
      s2ModeBtn.className = `gaa-icon-btn ${settings.s2SendMode === 'direct' ? 'merged-on' : ''}`;
      s2ModeBtn.title = '切换 S2 生成回复的处理方式：低风险直接自动发出 / 先填入排队栏暂停等你确认';
      s2ModeBtn.textContent = settings.s2SendMode === 'direct' ? '模式: 直接发' : '模式: 入队待审';
      s2ModeBtn.addEventListener('click', () => {
        settings.s2SendMode = settings.s2SendMode === 'direct' ? 'queue' : 'direct';
        saveSettings();
        renderPopover();
      });
      s2Row.append(s2ToggleBtn, s2ModeBtn);
      box.appendChild(s2Row);

      // 省额度智能门控开关
      const gateRow = document.createElement('div');
      gateRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;';
      const gateLbl = document.createElement('span');
      gateLbl.style.color = '#bdc1c6';
      gateLbl.textContent = '仅含问句/待续信号时调 S1';
      const gateBtn = document.createElement('button');
      gateBtn.type = 'button';
      gateBtn.className = `gaa-switch ${settings.decisionSmartGate ? 'on' : ''}`;
      gateBtn.textContent = settings.decisionSmartGate ? '已开启' : '已关闭';
      gateBtn.addEventListener('click', () => {
        settings.decisionSmartGate = !settings.decisionSmartGate;
        saveSettings();
        renderPopover();
      });
      gateRow.append(gateLbl, gateBtn);
      box.appendChild(gateRow);

      // 高级选项（默认已填官方网关与 d3-flash，普通用户无需修改）
      box.appendChild(
        mkInput(
          `网关地址（默认 ${DEFAULT_VLLM_BASE_URL}）`,
          settings.decisionApiUrl,
          (v) => {
            settings.decisionApiUrl = v || DEFAULT_VLLM_BASE_URL;
          },
          false
        )
      );
      box.appendChild(
        mkInput(
          `S1 模型（默认 ${DEFAULT_S1_MODEL}）`,
          settings.decisionModel,
          (v) => {
            settings.decisionModel = v || DEFAULT_S1_MODEL;
          },
          false
        )
      );

      const foot = document.createElement('div');
      foot.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;';
      const statusSpan = document.createElement('span');
      statusSpan.style.cssText = 'font-size:10px;color:#9aa0a6;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      statusSpan.textContent =
        lastDecisionStatus ||
        (settings.decisionApiKey ? '已填 Key（S1+S2 就绪）' : '未填 Key（可免费领取或走正则）');

      const testBtn = document.createElement('button');
      testBtn.type = 'button';
      testBtn.className = 'gaa-icon-btn';
      testBtn.textContent = '测试 S1+S2';
      testBtn.addEventListener('click', async () => {
        decisionBackoffUntil = 0;
        statusSpan.textContent = '测试 S1 中...';
        const s1Res = await queryDecisionModel(
          '[用户最近需求]\n帮我整理一份会议纪要。\n\n[AI 最后回复]\n第一步大纲已完成，是否继续生成正文？'
        );
        if (!s1Res || !s1Res.ok) {
          lastDecisionStatus = formatDecisionErrorStatus(s1Res);
          statusSpan.textContent = lastDecisionStatus;
          return;
        }
        const s1Tag = `S1:${s1Res.choice}(${Math.round(s1Res.prob * 100)}%)`;
        if (!settings.s2AutoReplyEnabled) {
          lastDecisionStatus = `✅ ${s1Tag}`;
          statusSpan.textContent = lastDecisionStatus;
          return;
        }
        statusSpan.textContent = `${s1Tag} | 测 S2...`;
        const s2Res = await querySystemTwoReply(
          '[用户最近需求]\n帮我整理一份会议纪要。\n\n[AI 最后回复]\n我建议按「结论优先 + 待办清单」的默认模板输出，可以吗？'
        );
        if (s2Res && s2Res.ok) {
          lastDecisionStatus = `✅ ${s1Tag} | S2通`;
        } else {
          lastDecisionStatus = `✅ ${s1Tag} | S2:${s2Res?.kind || '异常'}`;
        }
        statusSpan.textContent = lastDecisionStatus;
      });

      foot.append(statusSpan, testBtn);
      box.appendChild(foot);
      advDetails.appendChild(box);
    }
    popoverEl.appendChild(advDetails);

    // 折叠区 2：多标签状态总览（默认收起，有卡审批或限额自动高亮提醒）
    const tabsDetails = document.createElement('details');
    tabsDetails.className = 'gaa-details';
    const tabsSum = document.createElement('summary');
    const summaryAlerts = [];
    if (approvalPeers > 0) summaryAlerts.push(`⚠️ ${approvalPeers} 待审批`);
    if (quotaAlertCount > 0) summaryAlerts.push(`🚫 ${quotaAlertCount} 限额`);
    tabsSum.textContent =
      summaryAlerts.length > 0
        ? `▸ 多标签状态（共 ${totalTabs} 个 · ${summaryAlerts.join(' · ')}）`
        : `▸ 多标签状态（共 ${totalTabs} 个）`;
    tabsDetails.appendChild(tabsSum);

    const stateLabelMap = {
      approval: ['卡审批', 'approval'],
      quota_exhausted: ['已限额', 'approval'],
      generating: ['运行中', 'generating'],
      background: ['后台中', 'generating'],
      queued: ['排队中', 'queued'],
      idle: ['空闲', 'idle'],
    };

    const curSub = getRunningSubagentsInfo();
    const allTabs = [
      {
        title: `${basePageTitle}（当前）`,
        accountIndex: getUrlAccountIndex(),
        state: getCurrentTabState(),
        quotaExhausted: Boolean(lastQuotaExhausted),
        needsHumanChoice: Boolean(needsHumanChoice),
        subagentSummary: curSub.running ? curSub.summary || '运行' : '',
        queueCount: queue.length,
        maybeFrozen: false,
      },
      ...peers,
    ];

    for (const t of allTabs) {
      const row = document.createElement('div');
      row.className = 'gaa-tab-row';
      const accIdx = t.accountIndex !== undefined && t.accountIndex !== null ? String(t.accountIndex) : '0';
      const accTag = document.createElement('span');
      accTag.className = 'gaa-pp-tag';
      accTag.style.cssText = 'flex-shrink:0;font-size:9.5px;padding:0 4px;';
      accTag.textContent = `u/${accIdx}`;

      const name = document.createElement('span');
      name.className = 'gaa-tab-name';
      name.style.flex = '1';
      name.textContent = t.title || t.path || 'Gemini';
      name.title = `[u/${accIdx}] ${t.title || t.path || 'Gemini'}`;

      const pill = document.createElement('span');
      if (t.maybeFrozen) {
        pill.className = 'gaa-pill frozen';
        pill.textContent = '可能已冻结';
      } else if (t.state === 'quota_exhausted' || t.quotaExhausted) {
        pill.className = 'gaa-pill approval';
        pill.textContent = '已限额';
      } else if (t.needsHumanChoice && t.state !== 'approval' && t.state !== 'generating') {
        pill.className = 'gaa-pill queued';
        pill.textContent = '待选择';
      } else {
        const [baseLabel, cls] = stateLabelMap[t.state] || ['空闲', 'idle'];
        const label =
          t.state === 'generating' && t.subagentSummary
            ? `子代理${t.subagentSummary}`
            : baseLabel;
        pill.className = `gaa-pill ${cls}`;
        pill.textContent = t.queueCount > 0 ? `${label}·队${t.queueCount}` : label;
      }
      row.append(accTag, name, pill);
      tabsDetails.appendChild(row);
    }
    popoverEl.appendChild(tabsDetails);

    // 防休眠提醒：避免浏览器标签页休眠/内存节省暂停后台自动化
    const hasFrozenTab = allTabs.some((t) => t.maybeFrozen);
    const sleepTip = document.createElement('div');
    sleepTip.style.cssText = hasFrozenTab
      ? 'margin-top:8px;padding:7px 9px;border-radius:8px;background:rgba(253,214,99,0.12);border:1px solid rgba(253,214,99,0.38);color:#fde293;font-size:10.5px;line-height:1.45;'
      : 'margin-top:8px;padding:7px 9px;border-radius:8px;background:rgba(138,180,248,0.08);border:1px solid rgba(138,180,248,0.2);color:#9aa0a6;font-size:10.5px;line-height:1.45;';
    const sleepTitle = document.createElement('div');
    sleepTitle.style.cssText = `font-weight:600;margin-bottom:2px;color:${hasFrozenTab ? '#fdd663' : '#bdc1c6'};`;
    sleepTitle.textContent = hasFrozenTab
      ? '⚠️ 检测到后台标签可能已休眠'
      : '💡 防休眠建议（保持后台自动化）';
    const sleepDesc = document.createElement('div');
    sleepDesc.textContent =
      '浏览器标签休眠 / 内存节省会暂停自动审批与自动回复。建议在浏览器「设置 → 性能 / 内存节省程序」中将 gemini.google.com 加入“始终保持活跃”白名单。';
    sleepTip.append(sleepTitle, sleepDesc);
    popoverEl.appendChild(sleepTip);
  }

  function createSvgIcon(name, size = 13) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.style.flexShrink = '0';

    const paths = {
      shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', 'M9 12l2 2 4-4'],
      queue: ['M12 2L2 7l10 5 10-5-10-5z', 'M2 17l10 5 10-5', 'M2 12l10 5 10-5'],
      repeat: ['M21 12a9 9 0 1 1-2.64-6.36', 'M21 3v6h-6'],
      tabs: ['M4 6h16M4 12h16M4 18h10'],
      sparkles: [
        'M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z',
        'M19 3v4M17 5h4',
      ],
      key: ['M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.78 7.78 5.5 5.5 0 0 1 7.78-7.78zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4'],
    };
    for (const d of paths[name] || paths.sparkles) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  function maybeShowTrialKeyHint() {
    if (!isUsingTrialKey()) {
      return;
    }
    try {
      if (localStorage.getItem(STORAGE_TRIAL_HINT_KEY) === '1') {
        return;
      }
      localStorage.setItem(STORAGE_TRIAL_HINT_KEY, '1');
    } catch (_) {
      return;
    }
    ensureUI();
    if (!uiRoot || document.getElementById('gemini-aa-toast')) {
      return;
    }
    const toast = document.createElement('div');
    toast.id = 'gemini-aa-toast';
    const msg = document.createElement('div');
    msg.textContent =
      '✨ vLLM S1+S2 智能决策已使用内置试用 Key 生效！为避免共享额度限流，建议替换为你自己的免费专属 Key。';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;justify-content:flex-end;gap:6px;';
    const goBtn = document.createElement('button');
    goBtn.type = 'button';
    goBtn.className = 'gaa-btn active';
    goBtn.textContent = '🔑 立即替换 Key';
    goBtn.addEventListener('click', () => {
      toast.remove();
      popoverOpen = true;
      if (popoverEl) {
        popoverEl.classList.add('open');
        renderPopover();
        if (badgeBtn) badgeBtn.classList.add('active');
      }
    });
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'gaa-btn';
    closeBtn.textContent = '知道了';
    closeBtn.addEventListener('click', () => toast.remove());
    row.append(closeBtn, goBtn);
    toast.append(msg, row);
    uiRoot.appendChild(toast);
    window.setTimeout(() => {
      if (toast.isConnected) toast.remove();
    }, 15000);
  }

  function updateBadge() {
    ensureUI();
    if (!badgeBtn) {
      return;
    }
    const peers = getActivePeerTabs();
    const approvalPeers = peers.filter((p) => p.state === 'approval').length;
    const quotaAlertCount =
      (lastQuotaExhausted ? 1 : 0) +
      peers.filter((p) => p.state === 'quota_exhausted' || p.quotaExhausted).length;
    const anyQuotaAlert = quotaAlertCount > 0;
    const totalTabs = peers.length + 1;
    const renderKey = [
      settings.autoApprove ? clickCount : 'off',
      settings.queueEnabled ? queue.length : 'off',
      settings.autoContinue ? consecutiveContinues : 'off',
      totalTabs,
      approvalPeers,
      anyQuotaAlert ? 'qlim' : 'qok',
      settings.decisionEnabled ? (isUsingTrialKey() ? 'trial' : 'custom') : 'off',
    ].join('|');
    if (renderKey === lastBadgeRenderKey && badgeBtn.childElementCount > 0) {
      return;
    }
    lastBadgeRenderKey = renderKey;
    badgeBtn.replaceChildren();

    badgeBtn.appendChild(createSvgIcon('shield', 15));
    if (approvalPeers > 0) {
      const b = document.createElement('span');
      b.className = 'gaa-edge-badge alert';
      b.textContent = String(approvalPeers);
      badgeBtn.appendChild(b);
    } else if (anyQuotaAlert) {
      const b = document.createElement('span');
      b.className = 'gaa-edge-badge alert';
      b.textContent = '!';
      badgeBtn.appendChild(b);
    } else if (queue.length > 0) {
      const b = document.createElement('span');
      b.className = 'gaa-edge-badge queue';
      b.textContent = String(queue.length);
      badgeBtn.appendChild(b);
    }

    badgeBtn.title = `Gemini 助手 v${SCRIPT_VERSION}｜审批:${clickCount} 排队:${queue.length} 续:${consecutiveContinues}/${MAX_CONSECUTIVE_CONTINUES} 标签:${totalTabs}${lastQuotaExhausted ? '（当前账号已限额）' : ''}`;
  }

  function markInjected() {
    if (document.documentElement) {
      document.documentElement.dataset.geminiAutoAllow = SCRIPT_VERSION;
      document.documentElement.dataset.geminiAutoAllowClicks = String(clickCount);
      document.documentElement.dataset.geminiAutoContinue = String(settings.autoContinue);
      document.documentElement.dataset.geminiQueueLength = String(queue.length);
    }
    updateBadge();
    updateTabTitle();
    broadcastTabState();
  }

  // ==================== 主扫描循环 ====================
  // ==================== 模块 7：新对话默认自动切换「任务」模式 ====================
  function isNewChatPath(pathname) {
    const p = pathname || location.pathname || '';
    return /^\/(?:u\/\d+\/)?app\/?$/i.test(p);
  }

  function isSegmentedButtonSelected(btn) {
    if (!btn) {
      return false;
    }
    if (
      btn.getAttribute('aria-pressed') === 'true' ||
      btn.getAttribute('aria-checked') === 'true' ||
      btn.getAttribute('aria-selected') === 'true'
    ) {
      return true;
    }
    const cls = typeof btn.className === 'string' ? btn.className : '';
    if (/\b(?:selected|active|checked|mdc-tab--active|mat-mdc-button-toggle-checked|gem-segmented-button-action-selected)\b/i.test(cls)) {
      return true;
    }
    const parent = btn.parentElement;
    if (parent) {
      const pCls = typeof parent.className === 'string' ? parent.className : '';
      if (
        parent.getAttribute('aria-pressed') === 'true' ||
        parent.getAttribute('aria-checked') === 'true' ||
        /\b(?:selected|active|checked|gem-segmented-button-selected)\b/i.test(pCls)
      ) {
        return true;
      }
    }
    return false;
  }

  function ensureTaskModeOnNewChat() {
    if (!settings.autoTaskModeOnNewChat) {
      return;
    }
    if (taskModeAppliedForSession) {
      return;
    }
    if (!isNewChatPath(location.pathname)) {
      return;
    }
    if (getUserQueryCount() > 0) {
      taskModeAppliedForSession = true;
      return;
    }
    const composer =
      document.querySelector('input-area-v2, .input-area-container, fieldset.input-area') ||
      document.querySelector('chat-window');
    if (!composer) {
      return;
    }
    const segBtns = composer.querySelectorAll(
      'button.gem-segmented-button-action, .gem-segmented-button-action'
    );
    if (!segBtns || segBtns.length === 0) {
      return;
    }
    let taskBtn = null;
    for (const btn of segBtns) {
      if (!isElementVisible(btn)) {
        continue;
      }
      const txt = normalizeText(btn).toLowerCase();
      if (txt === '任务' || txt === 'task' || txt === 'tasks') {
        taskBtn = btn;
        break;
      }
    }
    if (!taskBtn) {
      return;
    }
    if (isSegmentedButtonSelected(taskBtn)) {
      taskModeAppliedForSession = true;
      return;
    }
    if (isButtonEnabled(taskBtn)) {
      taskModeAppliedForSession = true;
      triggerClick(taskBtn);
      console.info('[Gemini Auto Allow] 新对话已自动切换到「任务」模式');
    }
  }

  // ==================== 模块 8：自定义提示词快捷菜单与管理 ====================
  const DEFAULT_CUSTOM_PROMPTS = [
    {
      id: 'p_default_mac',
      title: '调用 {{mcp}} 本地执行',
      category: '常用',
      shortcut: 'mcp',
      summary: '快速挂载本地 MCP 工具并输入指令',
      content: '{{mcp}} ',
      pinned: true,
      autoSend: false,
      useCount: 0,
      updatedAt: 1,
    },
    {
      id: 'p_default_plan_exec',
      title: '先规划后执行（定方案→确认再改）',
      category: '常用',
      shortcut: 'planexec',
      summary: '先只读定位并给修改方案，确认后再一次执行与验证',
      content:
        '请先采用「先规划后执行」方式：\n1. 只读排查相关代码/资料与报错，暂不直接修改，给出清晰修改方案、影响范围与验证方法。\n2. 等我确认后再按方案改动，并汇报真实验证结果。',
      pinned: true,
      autoSend: false,
      useCount: 0,
      updatedAt: 2,
    },
    {
      id: 'p_default_plan',
      title: '直接给根因与可执行方案',
      category: '常用',
      shortcut: 'plan',
      summary: '跳过套话，直接输出根因结论与落地步骤',
      content: '请直接给出根因分析、核心结论与一步步可执行的落地方案，避免空泛套话。',
      pinned: false,
      autoSend: false,
      useCount: 0,
      updatedAt: 3,
    },
    {
      id: 'p_default_verify',
      title: '继续推进并端到端验收',
      category: '任务',
      shortcut: 'verify',
      summary: '推进剩余步骤并完成真实端到端验证',
      content: '请继续推进剩余步骤，完成后做端到端真实验证并汇报结果。',
      pinned: false,
      autoSend: false,
      useCount: 0,
      updatedAt: 4,
    },
  ];

  function buildPromptSummary(item) {
    if (!item) return '';
    const explicit = String(item.summary || '').trim();
    if (explicit) return resolveMcpPlaceholders(explicit);
    return resolveMcpPlaceholders(String(item.content || '')).replace(/\s+/g, ' ').trim();
  }

  function cloneDefaultCustomPrompts() {
    return DEFAULT_CUSTOM_PROMPTS.map((p, idx) => ({
      ...p,
      useCount: 0,
      updatedAt: idx + 1,
    }));
  }

  function readStoredJsonRaw(key) {
    try {
      const lsRaw = localStorage.getItem(key);
      if (lsRaw !== null && lsRaw !== undefined && String(lsRaw).trim() !== '') {
        return lsRaw;
      }
    } catch (_) {
      // 忽略 localStorage 读取异常
    }
    try {
      if (typeof GM_getValue === 'function') {
        const gmVal = GM_getValue(key, null);
        if (gmVal !== null && gmVal !== undefined) {
          return typeof gmVal === 'string' ? gmVal : JSON.stringify(gmVal);
        }
      }
    } catch (_) {
      // 忽略 GM_getValue 读取异常
    }
    return null;
  }

  function writeStoredJsonRaw(key, valueObj) {
    const serialized = JSON.stringify(valueObj);
    try {
      localStorage.setItem(key, serialized);
    } catch (_) {
      // 忽略 localStorage 写入异常
    }
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, serialized);
      }
    } catch (_) {
      // 忽略 GM_setValue 写入异常
    }
  }

  function loadCustomPrompts() {
    promptsLoadedOnce = true;
    try {
      const raw = readStoredJsonRaw(STORAGE_PROMPTS_KEY);
      if (raw) {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (Array.isArray(parsed)) {
          customPrompts = parsed
            .filter((p) => p && typeof p.content === 'string')
            .map((p, i) => ({
              id: p.id || `p_${Date.now()}_${i}`,
              title: String(p.title || '未命名提示词').trim(),
              category: String(p.category || '常用').trim() || '常用',
              shortcut: String(p.shortcut || '').trim(),
              summary: String(p.summary || '').trim(),
              content: String(p.content || ''),
              pinned: Boolean(p.pinned),
              autoSend: Boolean(p.autoSend),
              useCount: Number(p.useCount) || 0,
              updatedAt: Number(p.updatedAt) || Date.now(),
            }));
          // 温和升级早期默认条目（不覆盖用户自定义条目）
          let upgraded = false;
          for (const def of DEFAULT_CUSTOM_PROMPTS) {
            const cur = customPrompts.find((x) => x.id === def.id);
            if (cur) {
              if (!cur.summary && def.summary) {
                cur.summary = def.summary;
                upgraded = true;
              }
              if (def.id === 'p_default_mac' && cur.title === '调用 @Mac 本地执行') {
                cur.title = def.title;
                if (cur.content === '@Mac ') cur.content = def.content;
                upgraded = true;
              }
            } else if (
              customPrompts.length > 0 &&
              def.id === 'p_default_plan_exec' &&
              !customPrompts.some((x) => x.id === 'p_default_plan_exec')
            ) {
              customPrompts.splice(1, 0, { ...def });
              upgraded = true;
            }
          }
          if (upgraded) {
            saveCustomPrompts();
          } else {
            // 确保 localStorage 与 GM_setValue 双端对齐
            writeStoredJsonRaw(STORAGE_PROMPTS_KEY, customPrompts);
          }
          return;
        }
      }
    } catch (_) {
      // 忽略存储异常并回退内置默认
    }
    customPrompts = cloneDefaultCustomPrompts();
    saveCustomPrompts();
  }

  function saveCustomPrompts() {
    writeStoredJsonRaw(STORAGE_PROMPTS_KEY, customPrompts);
  }

  function ensurePromptsLoaded() {
    if (!promptsLoadedOnce || !Array.isArray(customPrompts)) {
      loadCustomPrompts();
    }
  }

  function resetCustomPromptsToDefault() {
    customPrompts = cloneDefaultCustomPrompts();
    promptsLoadedOnce = true;
    promptManagerEditingId = null;
    promptManagerSearch = '';
    promptPickerQuery = '';
    promptPickerCategory = '全部';
    promptPickerActiveIdx = 0;
    promptManagerNotice = `✅ 已恢复内置默认提示词（共 ${customPrompts.length} 条）`;
    saveCustomPrompts();
    if (promptManagerOpen) {
      renderPromptManager();
    }
    if (promptPickerOpen) {
      renderPromptPicker(false);
    }
    if (projectPickerOpen) {
      renderProjectPicker();
    }
    if (popoverOpen) {
      renderPopover();
    }
    return customPrompts;
  }

  function confirmAndResetDefaultPrompts() {
    const ok = window.confirm(
      `确定要恢复内置默认提示词（共 ${DEFAULT_CUSTOM_PROMPTS.length} 条）吗？\n\n此操作会将当前提示词列表重置为默认初始状态（如需保留自定义条目，请先点击「导出 JSON」备份）。`
    );
    if (!ok) {
      return false;
    }
    resetCustomPromptsToDefault();
    return true;
  }

  function getSortedPrompts() {
    return [...customPrompts].sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) {
        return a.pinned ? -1 : 1;
      }
      if ((b.useCount || 0) !== (a.useCount || 0)) {
        return (b.useCount || 0) - (a.useCount || 0);
      }
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }

  function getPromptCategories() {
    const set = new Set(['全部']);
    for (const p of customPrompts) {
      if (p.category) {
        set.add(p.category);
      }
    }
    return [...set];
  }

  function getFilteredPrompts(query, category) {
    const q = (query || '').trim().toLowerCase();
    const cat = category || '全部';
    return getSortedPrompts().filter((p) => {
      if (cat !== '全部' && p.category !== cat) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        resolveMcpPlaceholders(p.title || '').toLowerCase().includes(q) ||
        (p.category || '').toLowerCase().includes(q) ||
        (p.shortcut || '').toLowerCase().includes(q) ||
        (p.summary || '').toLowerCase().includes(q) ||
        resolveMcpPlaceholders(p.content || '').toLowerCase().includes(q)
      );
    });
  }

  function placeCaretAtEnd(editor) {
    if (!editor) {
      return;
    }
    try {
      editor.focus();
      if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
        const len = editor.value.length;
        editor.setSelectionRange(len, len);
        return;
      }
      const sel = window.getSelection();
      if (!sel) {
        return;
      }
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (_) {
      // 忽略选区异常
    }
  }

  function removeOnePrecedingSpace(editor) {
    if (!editor) {
      return;
    }
    try {
      if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
        const pos = editor.selectionStart;
        if (typeof pos === 'number' && pos > 0 && editor.value[pos - 1] === ' ') {
          editor.value = editor.value.slice(0, pos - 1) + editor.value.slice(pos);
          editor.setSelectionRange(pos - 1, pos - 1);
          editor.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return;
      }
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) {
        return;
      }
      const range = sel.getRangeAt(0);
      if (!range.collapsed) {
        return;
      }
      const container = range.startContainer;
      const offset = range.startOffset;
      if (container.nodeType === Node.TEXT_NODE && offset > 0) {
        const ch = container.textContent[offset - 1];
        if (ch === ' ' || ch === '\u00A0') {
          container.deleteData(offset - 1, 1);
          const nextRange = document.createRange();
          nextRange.setStart(container, offset - 1);
          nextRange.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nextRange);
          editor.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
    } catch (_) {
      // 忽略删除空格异常
    }
  }

  function insertPromptIntoEditor(promptItem, forceSend) {
    const editor = promptPickerSavedEditor || getEditor();
    if (!editor || !promptItem) {
      return;
    }
    const rawContent = resolveMcpPlaceholders(promptItem.content || '');
    const hasCursorToken = rawContent.includes('{{cursor}}');
    const finalContent = rawContent.replace('{{cursor}}', '');

    promptItem.useCount = (Number(promptItem.useCount) || 0) + 1;
    promptItem.updatedAt = Date.now();
    saveCustomPrompts();

    try {
      editor.focus();
    } catch (_) {
      // 忽略聚焦异常
    }

    const existing = getEditorRawText(editor);
    if (!existing) {
      setEditorText(editor, finalContent);
      placeCaretAtEnd(editor);
      const mentionToken = extractMentionTokenPrefix(finalContent);
      if (mentionToken && editor.querySelector && !editor.querySelector('[data-at-mention-chip="true"]')) {
        tryClickMentionDropdownOption(editor, mentionToken, 650);
      }
    } else if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      const start = typeof editor.selectionStart === 'number' ? editor.selectionStart : editor.value.length;
      const end = typeof editor.selectionEnd === 'number' ? editor.selectionEnd : start;
      editor.value = editor.value.slice(0, start) + finalContent + editor.value.slice(end);
      const caret = hasCursorToken ? start + rawContent.indexOf('{{cursor}}') : start + finalContent.length;
      editor.setSelectionRange(caret, caret);
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      // Quill / contenteditable：尽量在原光标处插入；若选区已失效则追加到末尾
      let insertedViaRange = false;
      try {
        const sel = window.getSelection();
        if (promptPickerSavedRange && editor.contains(promptPickerSavedRange.startContainer)) {
          sel.removeAllRanges();
          sel.addRange(promptPickerSavedRange);
          if (!finalContent.includes('\n')) {
            const range = sel.getRangeAt(0);
            range.deleteContents();
            const textNode = document.createTextNode(finalContent);
            range.insertNode(textNode);
            const caretOffset = hasCursorToken ? rawContent.indexOf('{{cursor}}') : finalContent.length;
            const afterRange = document.createRange();
            afterRange.setStart(textNode, caretOffset);
            afterRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(afterRange);
            editor.classList.remove('ql-blank');
            editor.dispatchEvent(
              new InputEvent('input', {
                bubbles: true,
                cancelable: true,
                inputType: 'insertText',
                data: finalContent,
              })
            );
            insertedViaRange = true;
          }
        }
      } catch (_) {
        insertedViaRange = false;
      }
      if (!insertedViaRange) {
        const sep = existing.endsWith('\n') || existing.endsWith(' ') ? '' : '\n';
        setEditorText(editor, `${existing}${sep}${finalContent}`);
        placeCaretAtEnd(editor);
      }
    }

    const shouldSend = typeof forceSend === 'boolean' ? forceSend : Boolean(promptItem.autoSend);
    if (shouldSend) {
      window.setTimeout(() => {
        const curEditor = getEditor();
        if (!curEditor) return;
        if (shouldInterceptForQueue(false)) {
          const hadChip = Boolean(curEditor.querySelector('[data-at-mention-chip="true"]'));
          const txt = getEditorRawText(curEditor);
          if (txt) {
            clearEditor(curEditor);
            enqueuePrompt(txt, undefined, { autoAttachAgent: !hadChip, agentChecked: hadChip });
          }
          return;
        }
        const sendBtn = getSendButton();
        if (sendBtn && isButtonEnabled(sendBtn)) {
          triggerClick(sendBtn);
        }
      }, 90);
    }
  }

  function ensurePromptUI() {
    ensureUI();
    if (!uiRoot) {
      return;
    }
    if (!promptPickerEl) {
      promptPickerEl = document.createElement('div');
      promptPickerEl.id = 'gemini-aa-prompt-picker';
    }
    if (!promptPickerEl.isConnected || promptPickerEl.parentElement !== uiRoot) {
      uiRoot.appendChild(promptPickerEl);
    }
    if (!promptManagerEl) {
      promptManagerEl = document.createElement('div');
      promptManagerEl.id = 'gemini-aa-prompt-modal';
      promptManagerEl.addEventListener('click', (e) => {
        if (e.target === promptManagerEl) {
          closePromptManager();
        }
      });
    }
    if (!promptManagerEl.isConnected || promptManagerEl.parentElement !== uiRoot) {
      uiRoot.appendChild(promptManagerEl);
    }
  }

  function positionFloatingPickerAboveEditor(pickerEl, editorHint, maxW = 540, idealMaxH = 330) {
    if (!pickerEl) return;
    const vw = Math.max(360, window.innerWidth || document.documentElement?.clientWidth || 1024);
    const vh = Math.max(320, window.innerHeight || document.documentElement?.clientHeight || 768);
    const ed = (editorHint && editorHint.isConnected ? editorHint : null) || getEditor();
    let anchor =
      (ed && ed.closest && ed.closest('input-area-v2, .input-area-container, rich-textarea, fieldset.input-area')) ||
      ed;
    if (!anchor || !anchor.isConnected) {
      anchor = document.querySelector('input-area-v2, .input-area-container, rich-textarea');
    }
    if (anchor && anchor.getBoundingClientRect) {
      const rect = anchor.getBoundingClientRect();
      if (rect.width > 80 && rect.bottom > 0 && rect.top < vh) {
        const boxW = Math.min(maxW, Math.max(300, Math.min(vw - 24, Math.round(rect.width))));
        const halfW = boxW / 2;
        const rawCenterX = rect.left + rect.width / 2;
        const clampedCenterX = Math.round(
          Math.max(12 + halfW, Math.min(vw - 12 - halfW, rawCenterX))
        );
        const spaceAbove = rect.top - 12;
        pickerEl.style.width = `${boxW}px`;
        pickerEl.style.left = `${clampedCenterX}px`;
        pickerEl.style.right = 'auto';
        pickerEl.style.transform = 'translateX(-50%)';
        if (spaceAbove >= 160) {
          const bottomPx = Math.max(64, Math.min(vh - 160, Math.round(vh - rect.top + 10)));
          const availH = Math.max(148, vh - bottomPx - 14);
          pickerEl.style.top = 'auto';
          pickerEl.style.bottom = `${bottomPx}px`;
          pickerEl.style.maxHeight = `${Math.min(idealMaxH, availH)}px`;
        } else {
          // 多行超长输入撑满屏幕高度时，尝试锚定在光标上方，否则安全吸附在视口中部偏下，绝不溢出视口顶部
          let placedNearCaret = false;
          try {
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0) {
              const cr = sel.getRangeAt(0).getBoundingClientRect();
              if (cr && (cr.height > 0 || cr.top > 0) && cr.top >= 180 && cr.top < vh) {
                const bottomPx = Math.max(64, Math.min(vh - 168, Math.round(vh - cr.top + 10)));
                const availH = Math.max(150, vh - bottomPx - 14);
                pickerEl.style.top = 'auto';
                pickerEl.style.bottom = `${bottomPx}px`;
                pickerEl.style.maxHeight = `${Math.min(idealMaxH, availH)}px`;
                placedNearCaret = true;
              }
            }
          } catch (_) {
            // 忽略光标测量异常
          }
          if (!placedNearCaret) {
            const safeMaxH = Math.min(240, Math.max(150, Math.floor(vh * 0.42)));
            const safeBottom = Math.max(24, Math.min(120, vh - safeMaxH - 20));
            pickerEl.style.top = 'auto';
            pickerEl.style.bottom = `${safeBottom}px`;
            pickerEl.style.maxHeight = `${safeMaxH}px`;
          }
        }
        return;
      }
    }
    pickerEl.style.top = 'auto';
    pickerEl.style.right = 'auto';
    pickerEl.style.bottom = '130px';
    pickerEl.style.left = '50%';
    pickerEl.style.transform = 'translateX(-50%)';
    pickerEl.style.maxHeight = `${Math.min(idealMaxH, Math.max(180, Math.floor(vh * 0.45)))}px`;
  }

  function positionPromptPicker() {
    if (!promptPickerEl || !promptPickerOpen) {
      return;
    }
    positionFloatingPickerAboveEditor(promptPickerEl, promptPickerSavedEditor, 520, 320);
  }

  function openPromptPicker(editor, removeLeadingSpace, focusSearch = true) {
    ensurePromptsLoaded();
    ensurePromptUI();
    if (!promptPickerEl) {
      return;
    }
    promptPickerSavedEditor = editor || getEditor();
    if (removeLeadingSpace && promptPickerSavedEditor) {
      removeOnePrecedingSpace(promptPickerSavedEditor);
    }
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        promptPickerSavedRange = sel.getRangeAt(0).cloneRange();
      } else {
        promptPickerSavedRange = null;
      }
    } catch (_) {
      promptPickerSavedRange = null;
    }
    promptPickerQuery = '';
    promptPickerCategory = '全部';
    promptPickerActiveIdx = 0;
    promptPickerOpen = true;
    promptPickerEl.classList.add('open');
    renderPromptPicker(focusSearch);
    positionPromptPicker();
  }

  function closePromptPicker(refocusEditor) {
    if (!promptPickerOpen) {
      return;
    }
    promptPickerOpen = false;
    if (promptPickerEl) {
      promptPickerEl.classList.remove('open');
    }
    if (refocusEditor) {
      const ed = promptPickerSavedEditor || getEditor();
      if (ed) {
        try {
          ed.focus();
          if (promptPickerSavedRange && ed.contains(promptPickerSavedRange.startContainer)) {
            const sel = window.getSelection();
            if (sel) {
              sel.removeAllRanges();
              sel.addRange(promptPickerSavedRange);
            }
          }
        } catch (_) {
          // 忽略恢复焦点异常
        }
      }
    }
  }

  function renderPromptPicker(focusSearch) {
    if (!promptPickerEl || !promptPickerOpen) {
      return;
    }
    const filtered = getFilteredPrompts(promptPickerQuery, promptPickerCategory);
    if (promptPickerActiveIdx >= filtered.length) {
      promptPickerActiveIdx = Math.max(0, filtered.length - 1);
    }

    let searchInput = promptPickerEl.querySelector('.gaa-pp-search');
    if (!searchInput) {
      promptPickerEl.replaceChildren();
      const top = document.createElement('div');
      top.className = 'gaa-pp-top';

      const badge = document.createElement('span');
      badge.style.cssText = 'font-weight:600;color:#8ab4f8;white-space:nowrap;';
      badge.textContent = '⚡ 快捷提示词';

      searchInput = document.createElement('input');
      searchInput.type = 'text';
      searchInput.className = 'gaa-pp-search';
      searchInput.placeholder = '筛选提示词…（↑↓选择 / Enter填入 / Shift直发 / 1-9快选）';
      searchInput.addEventListener('input', () => {
        promptPickerQuery = searchInput.value;
        promptPickerActiveIdx = 0;
        renderPromptPickerListOnly();
      });
      searchInput.addEventListener('keydown', (e) => {
        e.stopPropagation();
        const items = getFilteredPrompts(promptPickerQuery, promptPickerCategory);
        if (e.key === 'Escape') {
          e.preventDefault();
          closePromptPicker(true);
          return;
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (items.length > 0) {
            promptPickerActiveIdx = (promptPickerActiveIdx + 1) % items.length;
            renderPromptPickerListOnly();
          }
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (items.length > 0) {
            promptPickerActiveIdx = (promptPickerActiveIdx - 1 + items.length) % items.length;
            renderPromptPickerListOnly();
          }
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          if (items.length > 0) {
            e.preventDefault();
            const chosen = items[promptPickerActiveIdx] || items[0];
            const forceSend = e.key === 'Enter' && e.shiftKey ? true : e.key === 'Tab' ? false : undefined;
            closePromptPicker(false);
            insertPromptIntoEditor(chosen, forceSend);
          }
          return;
        }
        if (!promptPickerQuery && /^[1-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const idx = Number(e.key) - 1;
          if (items[idx]) {
            e.preventDefault();
            closePromptPicker(false);
            insertPromptIntoEditor(items[idx], e.shiftKey ? true : undefined);
          }
        }
      });

      const mgrBtn = document.createElement('button');
      mgrBtn.type = 'button';
      mgrBtn.className = 'gaa-btn active';
      mgrBtn.textContent = '⚙️ 管理';
      mgrBtn.title = '打开自定义提示词管理面板';
      mgrBtn.addEventListener('click', () => {
        closePromptPicker(false);
        openPromptManager();
      });

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'gaa-icon-btn';
      closeBtn.textContent = '×';
      closeBtn.title = '关闭 (Esc)';
      closeBtn.addEventListener('click', () => closePromptPicker(true));

      top.append(badge, searchInput, mgrBtn, closeBtn);

      const catsEl = document.createElement('div');
      catsEl.className = 'gaa-pp-cats';

      const catTabsEl = document.createElement('div');
      catTabsEl.className = 'gaa-pp-cat-tabs';

      const mcpBox = document.createElement('div');
      mcpBox.className = 'gaa-pp-mcp-box';
      mcpBox.title = '自定义提示词中 {{mcp}} 占位符的 @MCP 提及名（实时保存，如 @Mac / @mac3 / @Win）';
      const mcpLbl = document.createElement('span');
      mcpLbl.textContent = 'MCP';
      const mcpInput = document.createElement('input');
      mcpInput.type = 'text';
      mcpInput.className = 'gaa-pp-mcp-input';
      mcpInput.value = getMcpMentionToken();
      mcpInput.placeholder = '@Mac';
      mcpInput.addEventListener('keydown', (e) => e.stopPropagation());
      const applyMcpInput = () => {
        settings.mcpMentionName = normalizeMcpName(mcpInput.value);
        saveSettings();
        renderPromptPickerListOnly();
      };
      mcpInput.addEventListener('input', applyMcpInput);
      mcpInput.addEventListener('blur', () => {
        mcpInput.value = getMcpMentionToken();
      });
      mcpBox.append(mcpLbl, mcpInput);
      catsEl.append(catTabsEl, mcpBox);

      const listEl = document.createElement('div');
      listEl.className = 'gaa-pp-list';

      const foot = document.createElement('div');
      foot.className = 'gaa-pp-foot';
      const footLeft = document.createElement('span');
      footLeft.textContent = '点击/Enter 填入 · Shift 直发 · {{mcp}} 自动替换 · // 查路径';
      const footRight = document.createElement('span');
      footRight.textContent = '滚动查看更多 · Esc 关闭';
      foot.append(footLeft, footRight);

      promptPickerEl.append(top, catsEl, listEl, foot);
    }

    searchInput.value = promptPickerQuery;
    const mcpInputEl = promptPickerEl.querySelector('.gaa-pp-mcp-input');
    if (mcpInputEl && document.activeElement !== mcpInputEl) {
      mcpInputEl.value = getMcpMentionToken();
    }
    renderPromptPickerCatsAndList();
    if (focusSearch) {
      window.setTimeout(() => {
        try {
          searchInput.focus();
        } catch (_) {
          // 忽略聚焦异常
        }
      }, 0);
    }
  }

  function renderPromptPickerCatsAndList() {
    if (!promptPickerEl) {
      return;
    }
    const catsEl = promptPickerEl.querySelector('.gaa-pp-cat-tabs') || promptPickerEl.querySelector('.gaa-pp-cats');
    if (catsEl) {
      catsEl.replaceChildren();
      for (const cat of getPromptCategories()) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `gaa-pp-cat ${cat === promptPickerCategory ? 'active' : ''}`;
        btn.textContent = cat;
        btn.addEventListener('click', () => {
          promptPickerCategory = cat;
          promptPickerActiveIdx = 0;
          renderPromptPickerCatsAndList();
        });
        catsEl.appendChild(btn);
      }
    }
    renderPromptPickerListOnly();
  }

  function renderPromptPickerListOnly() {
    if (!promptPickerEl) {
      return;
    }
    const listEl = promptPickerEl.querySelector('.gaa-pp-list');
    if (!listEl) {
      return;
    }
    listEl.replaceChildren();
    const items = getFilteredPrompts(promptPickerQuery, promptPickerCategory);
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'padding:18px 12px;text-align:center;color:#9aa0a6;';
      empty.textContent = '没有匹配的提示词，点击右上角「⚙️ 管理」新增自定义提示词。';
      listEl.appendChild(empty);
      return;
    }
    if (promptPickerActiveIdx >= items.length) {
      promptPickerActiveIdx = items.length - 1;
    }
    items.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = `gaa-pp-item ${idx === promptPickerActiveIdx ? 'active' : ''}`;
      row.addEventListener('mouseenter', () => {
        promptPickerActiveIdx = idx;
        [...listEl.children].forEach((c, ci) => c.classList.toggle('active', ci === idx));
      });
      row.addEventListener('click', (e) => {
        e.preventDefault();
        closePromptPicker(false);
        insertPromptIntoEditor(item, e.shiftKey ? true : undefined);
      });

      const main = document.createElement('div');
      main.className = 'gaa-pp-item-main';

      const head = document.createElement('div');
      head.className = 'gaa-pp-item-head';
      if (idx < 9) {
        const idxSpan = document.createElement('span');
        idxSpan.className = 'gaa-pp-idx';
        idxSpan.textContent = String(idx + 1);
        head.appendChild(idxSpan);
      }
      const titleSpan = document.createElement('span');
      titleSpan.className = 'gaa-pp-title';
      titleSpan.textContent = `${item.pinned ? '📌 ' : ''}${resolveMcpPlaceholders(item.title)}`;
      head.appendChild(titleSpan);

      if (item.category) {
        const catTag = document.createElement('span');
        catTag.className = 'gaa-pp-tag';
        catTag.textContent = item.category;
        head.appendChild(catTag);
      }
      if (item.shortcut) {
        const scTag = document.createElement('span');
        scTag.className = 'gaa-pp-tag';
        scTag.style.cssText = 'background:rgba(255,255,255,0.08);color:#bdc1c6;';
        scTag.textContent = `#${item.shortcut}`;
        head.appendChild(scTag);
      }
      if (item.autoSend) {
        const sendTag = document.createElement('span');
        sendTag.className = 'gaa-pp-tag send';
        sendTag.textContent = '⚡直发';
        head.appendChild(sendTag);
      }

      const preview = document.createElement('div');
      preview.className = 'gaa-pp-preview';
      const summaryText = buildPromptSummary(item);
      preview.textContent = summaryText;
      row.title = summaryText;

      main.append(head, preview);
      row.appendChild(main);
      listEl.appendChild(row);

      if (idx === promptPickerActiveIdx) {
        try {
          row.scrollIntoView({ block: 'nearest' });
        } catch (_) {
          // 忽略滚动异常
        }
      }
    });
  }

  function openPromptManager(editId) {
    ensurePromptsLoaded();
    ensurePromptUI();
    if (!promptManagerEl) {
      return;
    }
    promptManagerOpen = true;
    promptManagerEditingId = editId || null;
    promptManagerNotice = '';
    promptManagerEl.classList.add('open');
    renderPromptManager();
  }

  function closePromptManager() {
    promptManagerOpen = false;
    promptManagerEditingId = null;
    if (promptManagerEl) {
      promptManagerEl.classList.remove('open');
    }
    if (popoverOpen) {
      renderPopover();
    }
  }

  function exportCustomPromptsJson() {
    const payload = JSON.stringify(customPrompts, null, 2);
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    a.href = url;
    a.download = `gemini-custom-prompts-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function importCustomPromptsFromFile(file, onDone) {
    if (!file) {
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '[]'));
        if (parsed && !Array.isArray(parsed) && typeof parsed === 'object' && (parsed.prompts || parsed.projects || parsed.settings)) {
          const summary = applyImportedBundleObject(parsed);
          if (onDone) onDone(summary ? summary.promptsAdded : 0);
          alert(`已按全套配置包导入：设置 ${summary.settingsApplied} 项，提示词 +${summary.promptsAdded}，路径 +${summary.projectsAdded}`);
          return;
        }
        if (!Array.isArray(parsed)) {
          alert('导入失败：JSON 顶层必须是数组或全套配置对象格式。');
          return;
        }
        let added = 0;
        const existingKeys = new Set(customPrompts.map((p) => `${p.title}\u0000${p.content}`));
        for (const item of parsed) {
          if (!item || typeof item.content !== 'string' || !item.content.trim()) {
            continue;
          }
          const title = String(item.title || '导入提示词').trim();
          const key = `${title}\u0000${item.content}`;
          if (existingKeys.has(key)) {
            continue;
          }
          existingKeys.add(key);
          customPrompts.push({
            id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            title,
            category: String(item.category || '常用').trim() || '常用',
            shortcut: String(item.shortcut || '').trim(),
            summary: String(item.summary || '').trim(),
            content: String(item.content),
            pinned: Boolean(item.pinned),
            autoSend: Boolean(item.autoSend),
            useCount: Number(item.useCount) || 0,
            updatedAt: Date.now(),
          });
          added += 1;
        }
        saveCustomPrompts();
        if (onDone) onDone(added);
      } catch (err) {
        alert(`导入失败：${err?.message || 'JSON 解析错误'}`);
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  function renderPromptManager() {
    if (!promptManagerEl || !promptManagerOpen) {
      return;
    }
    promptManagerEl.replaceChildren();

    const card = document.createElement('div');
    card.className = 'gaa-pm-card';
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closePromptManager();
      }
    });

    // 顶栏
    const header = document.createElement('div');
    header.className = 'gaa-pm-header';
    const hTitle = document.createElement('div');
    hTitle.style.cssText = 'font-weight:700;font-size:14px;display:flex;align-items:center;gap:8px;';
    hTitle.textContent = `📝 自定义提示词管理（共 ${customPrompts.length} 条）`;

    const hOps = document.createElement('div');
    hOps.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;';

    const newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.className = 'gaa-btn active';
    newBtn.textContent = '+ 新建提示词';
    newBtn.addEventListener('click', () => {
      promptManagerEditingId = null;
      renderPromptManager();
    });

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'gaa-btn';
    exportBtn.textContent = '📤 导出 JSON';
    exportBtn.addEventListener('click', exportCustomPromptsJson);

    const importInput = document.createElement('input');
    importInput.type = 'file';
    importInput.accept = '.json,application/json';
    importInput.style.display = 'none';
    importInput.addEventListener('change', () => {
      const f = importInput.files && importInput.files[0];
      if (f) {
        importCustomPromptsFromFile(f, (added) => {
          renderPromptManager();
          alert(`导入完成：新增 ${added} 条提示词（重复项已自动跳过）。`);
        });
      }
      importInput.value = '';
    });

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'gaa-btn';
    importBtn.textContent = '📥 导入 JSON';
    importBtn.addEventListener('click', () => importInput.click());

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'gaa-btn warn danger';
    resetBtn.dataset.action = 'reset-default-prompts';
    resetBtn.textContent = '↺ 恢复默认';
    resetBtn.title = '恢复内置默认提示词列表（点击后会弹出二次确认）';
    resetBtn.addEventListener('click', () => {
      confirmAndResetDefaultPrompts();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'gaa-btn';
    closeBtn.textContent = '关闭';
    closeBtn.addEventListener('click', closePromptManager);

    hOps.append(newBtn, exportBtn, importBtn, resetBtn, importInput, closeBtn);
    header.append(hTitle, hOps);
    card.appendChild(header);

    if (promptManagerNotice) {
      const noticeBar = document.createElement('div');
      noticeBar.className = 'gaa-pm-notice';
      noticeBar.style.cssText =
        'margin:8px 14px 0;padding:6px 10px;border-radius:8px;background:rgba(129,201,149,0.14);border:1px solid rgba(129,201,149,0.4);color:#81c995;font-size:11.5px;display:flex;align-items:center;justify-content:space-between;';
      const noticeTxt = document.createElement('span');
      noticeTxt.textContent = promptManagerNotice;
      const dismissNoticeBtn = document.createElement('button');
      dismissNoticeBtn.type = 'button';
      dismissNoticeBtn.className = 'gaa-icon-btn';
      dismissNoticeBtn.textContent = '×';
      dismissNoticeBtn.addEventListener('click', () => {
        promptManagerNotice = '';
        noticeBar.remove();
      });
      noticeBar.append(noticeTxt, dismissNoticeBtn);
      card.appendChild(noticeBar);
    }

    // 主体双栏：左列表 + 右编辑表单
    const body = document.createElement('div');
    body.className = 'gaa-pm-body';

    // 左栏：搜索 + 列表
    const leftCol = document.createElement('div');
    leftCol.className = 'gaa-pm-col';

    const searchBox = document.createElement('input');
    searchBox.type = 'text';
    searchBox.className = 'gaa-pm-input';
    searchBox.placeholder = '搜索提示词标题、分类、关键词或正文...';
    searchBox.value = promptManagerSearch;
    searchBox.addEventListener('keydown', (e) => e.stopPropagation());

    const listEl = document.createElement('div');
    listEl.className = 'gaa-pm-list';

    const renderList = () => {
      listEl.replaceChildren();
      const items = getFilteredPrompts(promptManagerSearch, '全部');
      if (items.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = 'padding:24px 10px;text-align:center;color:#9aa0a6;';
        empty.textContent = '暂无匹配的提示词，可在右侧表单新建。';
        listEl.appendChild(empty);
        return;
      }
      for (const item of items) {
        const row = document.createElement('div');
        row.className = `gaa-pm-row ${promptManagerEditingId === item.id ? 'editing' : ''}`;

        const topLine = document.createElement('div');
        topLine.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;';
        const leftHead = document.createElement('div');
        leftHead.style.cssText = 'display:flex;align-items:center;gap:5px;min-width:0;flex-wrap:wrap;';
        const tSpan = document.createElement('span');
        tSpan.style.cssText = 'font-weight:600;color:#e8eaed;';
        tSpan.textContent = `${item.pinned ? '📌 ' : ''}${item.title}`;
        leftHead.appendChild(tSpan);
        if (item.category) {
          const cTag = document.createElement('span');
          cTag.className = 'gaa-pp-tag';
          cTag.textContent = item.category;
          leftHead.appendChild(cTag);
        }
        if (item.shortcut) {
          const sTag = document.createElement('span');
          sTag.className = 'gaa-pp-tag';
          sTag.style.cssText = 'background:rgba(255,255,255,0.08);color:#bdc1c6;';
          sTag.textContent = `#${item.shortcut}`;
          leftHead.appendChild(sTag);
        }
        if (item.autoSend) {
          const aTag = document.createElement('span');
          aTag.className = 'gaa-pp-tag send';
          aTag.textContent = '⚡直发';
          leftHead.appendChild(aTag);
        }

        const ops = document.createElement('div');
        ops.style.cssText = 'display:flex;align-items:center;gap:4px;flex-shrink:0;';

        const useBtn = document.createElement('button');
        useBtn.type = 'button';
        useBtn.className = 'gaa-icon-btn merged-on';
        useBtn.textContent = '填入';
        useBtn.title = '立即填入当前输入框';
        useBtn.addEventListener('click', () => {
          closePromptManager();
          insertPromptIntoEditor(item, false);
        });

        const pinBtn = document.createElement('button');
        pinBtn.type = 'button';
        pinBtn.className = `gaa-icon-btn ${item.pinned ? 'merged-on' : ''}`;
        pinBtn.textContent = '📌';
        pinBtn.title = item.pinned ? '取消置顶' : '置顶';
        pinBtn.addEventListener('click', () => {
          item.pinned = !item.pinned;
          item.updatedAt = Date.now();
          saveCustomPrompts();
          renderList();
        });

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'gaa-icon-btn';
        editBtn.textContent = '✎';
        editBtn.title = '编辑';
        editBtn.addEventListener('click', () => {
          promptManagerEditingId = item.id;
          renderPromptManager();
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'gaa-icon-btn';
        delBtn.textContent = '×';
        delBtn.title = '删除';
        delBtn.addEventListener('click', () => {
          const idx = customPrompts.findIndex((x) => x.id === item.id);
          if (idx >= 0) {
            customPrompts.splice(idx, 1);
            if (promptManagerEditingId === item.id) {
              promptManagerEditingId = null;
            }
            saveCustomPrompts();
            renderPromptManager();
          }
        });

        ops.append(useBtn, pinBtn, editBtn, delBtn);
        topLine.append(leftHead, ops);

        const preview = document.createElement('div');
        preview.style.cssText =
          'font-size:11px;color:#9aa0a6;white-space:pre-wrap;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;line-height:1.45;';
        preview.textContent = item.summary ? `${item.summary}\n${item.content}` : item.content;

        row.append(topLine, preview);
        listEl.appendChild(row);
      }
    };

    searchBox.addEventListener('input', () => {
      promptManagerSearch = searchBox.value;
      renderList();
    });
    renderList();
    leftCol.append(searchBox, listEl);

    // 右栏：新建 / 编辑表单
    const rightCol = document.createElement('div');
    rightCol.className = 'gaa-pm-col';

    const editingItem = promptManagerEditingId
      ? customPrompts.find((p) => p.id === promptManagerEditingId) || null
      : null;

    const form = document.createElement('div');
    form.className = 'gaa-pm-form';

    const formTitle = document.createElement('div');
    formTitle.style.cssText = 'font-weight:600;color:#8ab4f8;font-size:12px;';
    formTitle.textContent = editingItem ? `编辑提示词：${editingItem.title}` : '新建自定义提示词';

    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    titleInput.className = 'gaa-pm-input';
    titleInput.placeholder = '标题（例如：论文审稿 / 深度分析 / {{mcp}} 执行）';
    titleInput.value = editingItem ? editingItem.title : '';
    titleInput.addEventListener('keydown', (e) => e.stopPropagation());

    const summaryInput = document.createElement('input');
    summaryInput.type = 'text';
    summaryInput.className = 'gaa-pm-input';
    summaryInput.placeholder = '一句话简介（可选，选词列表优先显示这句摘要）';
    summaryInput.value = editingItem ? editingItem.summary || '' : '';
    summaryInput.addEventListener('keydown', (e) => e.stopPropagation());

    const metaRow = document.createElement('div');
    metaRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:6px;';

    const catInput = document.createElement('input');
    catInput.type = 'text';
    catInput.className = 'gaa-pm-input';
    catInput.placeholder = '分类（默认：常用）';
    catInput.value = editingItem ? editingItem.category : '常用';
    catInput.addEventListener('keydown', (e) => e.stopPropagation());

    const scInput = document.createElement('input');
    scInput.type = 'text';
    scInput.className = 'gaa-pm-input';
    scInput.placeholder = '快捷关键词（可选，如 mcp / rev）';
    scInput.value = editingItem ? editingItem.shortcut : '';
    scInput.addEventListener('keydown', (e) => e.stopPropagation());

    metaRow.append(catInput, scInput);

    const contentArea = document.createElement('textarea');
    contentArea.className = 'gaa-pm-textarea';
    contentArea.placeholder =
      '输入完整提示词内容（支持多行；可用 {{mcp}} 代表当前 MCP 名称，{{cursor}} 标记插入后光标位置）...';
    contentArea.value = editingItem ? editingItem.content : '';
    contentArea.addEventListener('keydown', (e) => e.stopPropagation());

    const checks = document.createElement('div');
    checks.className = 'gaa-pm-checks';

    const pinLbl = document.createElement('label');
    const pinChk = document.createElement('input');
    pinChk.type = 'checkbox';
    pinChk.checked = editingItem ? Boolean(editingItem.pinned) : false;
    pinLbl.append(pinChk, document.createTextNode('📌 置顶靠前显示'));

    const sendLbl = document.createElement('label');
    const sendChk = document.createElement('input');
    sendChk.type = 'checkbox';
    sendChk.checked = editingItem ? Boolean(editingItem.autoSend) : false;
    sendLbl.append(sendChk, document.createTextNode('⚡ 选中后自动发送'));

    checks.append(pinLbl, sendLbl);

    const formBtns = document.createElement('div');
    formBtns.style.cssText = 'display:flex;align-items:center;gap:8px;justify-content:flex-end;margin-top:4px;';

    const statusMsg = document.createElement('span');
    statusMsg.style.cssText = 'flex:1;font-size:11px;color:#81c995;';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'gaa-btn active';
    saveBtn.style.cssText = 'padding:5px 14px;font-weight:600;';
    saveBtn.textContent = editingItem ? '保存修改' : '添加到词库';
    saveBtn.addEventListener('click', () => {
      const title = titleInput.value.trim();
      const content = contentArea.value;
      if (!title || !content.trim()) {
        statusMsg.style.color = '#f28b82';
        statusMsg.textContent = '请填写标题和提示词正文';
        return;
      }
      if (editingItem) {
        editingItem.title = title;
        editingItem.category = catInput.value.trim() || '常用';
        editingItem.shortcut = scInput.value.trim();
        editingItem.summary = summaryInput.value.trim();
        editingItem.content = content;
        editingItem.pinned = pinChk.checked;
        editingItem.autoSend = sendChk.checked;
        editingItem.updatedAt = Date.now();
      } else {
        customPrompts.push({
          id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          title,
          category: catInput.value.trim() || '常用',
          shortcut: scInput.value.trim(),
          summary: summaryInput.value.trim(),
          content,
          pinned: pinChk.checked,
          autoSend: sendChk.checked,
          useCount: 0,
          updatedAt: Date.now(),
        });
      }
      saveCustomPrompts();
      promptManagerEditingId = null;
      renderPromptManager();
    });

    if (editingItem) {
      const cancelEditBtn = document.createElement('button');
      cancelEditBtn.type = 'button';
      cancelEditBtn.className = 'gaa-btn';
      cancelEditBtn.textContent = '取消编辑';
      cancelEditBtn.addEventListener('click', () => {
        promptManagerEditingId = null;
        renderPromptManager();
      });
      formBtns.append(statusMsg, cancelEditBtn, saveBtn);
    } else {
      formBtns.append(statusMsg, saveBtn);
    }

    const tip = document.createElement('div');
    tip.style.cssText = 'font-size:11px;color:#9aa0a6;line-height:1.5;margin-top:2px;';
    tip.textContent =
      '💡 使用技巧：空输入框点击自动弹出菜单，输入 // 可搜索常用项目路径；模板用 {{mcp}} 自动匹配当前 MCP 名称，建议定期导出 JSON 备份。';

    form.append(formTitle, titleInput, summaryInput, metaRow, contentArea, checks, formBtns, tip);
    rightCol.appendChild(form);

    body.append(leftCol, rightCol);
    card.appendChild(body);
    promptManagerEl.appendChild(card);
  }

  function setupPromptMenuListeners() {
    // 空白输入框点击时自动弹出提示词菜单（不抢输入焦点；开始打字立刻自动收起，零干扰中文输入法）
    document.addEventListener(
      'click',
      (e) => {
        if (!settings.promptMenuEnabled || promptManagerOpen || projectPickerOpen) {
          return;
        }
        const editor = resolveEditorFromEventTarget(e.target);
        if (!editor) {
          return;
        }
        if (getEditorRawText(editor).length === 0) {
          if (!promptPickerOpen) {
            openPromptPicker(editor, false, false);
          }
        } else if (promptPickerOpen) {
          closePromptPicker(false);
        }
      },
      true
    );

    // 用户在输入框开始输入文字或启用中文输入法时，立即自动收起提示词菜单
    const autoCloseOnTyping = (e) => {
      if (!promptPickerOpen) {
        return;
      }
      const editor = resolveEditorFromEventTarget(e.target) || getEditor();
      if (!editor) {
        return;
      }
      const target = e.target;
      if (target && (target === editor || editor.contains(target))) {
        if (e.type === 'compositionstart' || getEditorRawText(editor).length > 0) {
          closePromptPicker(false);
        }
      }
    };
    document.addEventListener('input', autoCloseOnTyping, true);
    document.addEventListener('compositionstart', autoCloseOnTyping, true);

    // Esc 关闭选词菜单
    document.addEventListener(
      'keydown',
      (e) => {
        if (promptPickerOpen) {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            closePromptPicker(true);
          }
        }
      },
      true
    );

    // 多标签页词库实时同步
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_PROMPTS_KEY) {
        loadCustomPrompts();
        if (promptPickerOpen) {
          renderPromptPicker(false);
        }
        if (promptManagerOpen) {
          renderPromptManager();
        }
      }
    });
  }

  // ==================== 模块 9：多账号 5小时/周度额度监控（右侧双圆环进度条） ====================
  function getUrlAccountIndex() {
    const m = (location.pathname || '').match(/\/u\/(\d+)/);
    if (m) return m[1];
    try {
      const authuser = new URLSearchParams(location.search || '').get('authuser');
      if (authuser && /^\d+$/.test(authuser.trim())) {
        return authuser.trim();
      }
    } catch (_) {}
    return '0';
  }

  function resolveQuotaAccountAuthuser(idx, acc) {
    if (acc && acc.authuser !== undefined && acc.authuser !== null && /^\d+$/.test(String(acc.authuser).trim())) {
      return String(acc.authuser).trim();
    }
    if (idx !== undefined && idx !== null && /^\d+$/.test(String(idx).trim())) {
      return String(idx).trim();
    }
    return null;
  }

  function buildQuotaAccountNewChatUrl(idx, acc) {
    const slot = resolveQuotaAccountAuthuser(idx, acc);
    if (slot !== null) {
      return `https://gemini.google.com/u/${slot}/app`;
    }
    const email = typeof acc?.email === 'string' ? acc.email.trim() : '';
    if (email && email.includes('@')) {
      return `https://gemini.google.com/app?authuser=${encodeURIComponent(email)}`;
    }
    return 'https://gemini.google.com/app';
  }

  function getQuotaTierMeta(tier) {
    const t = String(tier || '').trim().toUpperCase();
    if (
      t === 'TIER0' ||
      t === 'FREE' ||
      t === 'STANDARD' ||
      t === 'BASIC' ||
      t === 'NORMAL' ||
      t === 'HELIUM' ||
      t === 'TIER_HELIUM'
    ) {
      return {
        kind: 'free',
        label: '普通',
        badgeText: '普通',
        paid: false,
        title: '普通免费账号',
      };
    }
    if (t.includes('NEON') || t.includes('ULTRA')) {
      return {
        kind: 'ultra',
        label: 'ULTRA',
        badgeText: '✦ ULTRA',
        paid: true,
        title: 'Google AI Ultra 订阅账号',
      };
    }
    if (
      t === 'TIER1' ||
      t === 'TIER2' ||
      t === 'PRO' ||
      t === 'ADVANCED' ||
      t === 'STANDARD_PAID' ||
      t === 'PLUS' ||
      t.startsWith('TIER')
    ) {
      return {
        kind: 'pro',
        label: 'PRO',
        badgeText: '✦ PRO',
        paid: true,
        title: 'Google AI Pro 订阅账号',
      };
    }
    return {
      kind: 'free',
      label: '未知',
      badgeText: '未知',
      paid: false,
      title: '未识别订阅等级',
    };
  }

  function pickBestSwitchAccount(curIdx) {
    let best = null;
    for (const [idx, acc] of Object.entries(quotaAccountsData || {})) {
      if (idx === curIdx || !acc || !Array.isArray(acc.pools) || acc.pools.length === 0) {
        continue;
      }
      const { fiveH, weekly } = extractPoolsFromAccount(acc);
      const p5 = typeof fiveH?.displayPercent === 'number' ? fiveH.displayPercent : 0;
      const pw = typeof weekly?.displayPercent === 'number' ? weekly.displayPercent : 0;
      if (p5 >= 98 || pw >= 98) {
        continue;
      }
      const meta = getQuotaTierMeta(acc.tier);
      const tierRank = meta.kind === 'ultra' ? 3 : meta.kind === 'pro' ? 2 : 1;
      const maxUsed = Math.max(p5, pw);
      const candidate = { idx, acc, meta, tierRank, maxUsed, p5, pw };
      if (
        !best ||
        candidate.tierRank > best.tierRank ||
        (candidate.tierRank === best.tierRank && candidate.maxUsed < best.maxUsed)
      ) {
        best = candidate;
      }
    }
    return best;
  }

  function formatQuotaCountdown(resetTimeMs) {
    if (!resetTimeMs) {
      return '暂无重置时间';
    }
    const diff = resetTimeMs - Date.now();
    if (diff <= 0) {
      return '即将重置';
    }
    const totalMins = Math.floor(diff / 60000);
    const days = Math.floor(totalMins / (24 * 60));
    const hours = Math.floor((totalMins % (24 * 60)) / 60);
    const mins = totalMins % 60;
    if (days > 0) {
      return `${days}d ${hours}h 后重置`;
    }
    if (hours > 0) {
      return `${hours}h ${mins}m 后重置`;
    }
    return `${Math.max(1, mins)}m 后重置`;
  }

  function getQuotaColor(percent, isWeekly) {
    if (typeof percent !== 'number' || Number.isNaN(percent)) {
      return '#9aa0a6';
    }
    if (percent >= 85) return '#f87171';
    if (percent >= 60) return '#fbbf24';
    return isWeekly ? '#60a5fa' : '#34d399';
  }

  function createCircularRingSvg(percent, isWeekly) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', '32');
    svg.setAttribute('height', '32');
    svg.setAttribute('viewBox', '0 0 32 32');

    const r = 13.3;
    const c = 2 * Math.PI * r;
    const hasVal = typeof percent === 'number' && !Number.isNaN(percent);
    const clamped = hasVal ? Math.max(0, Math.min(100, Math.round(percent))) : 0;
    const color = getQuotaColor(hasVal ? clamped : null, isWeekly);

    const track = document.createElementNS(NS, 'circle');
    track.setAttribute('cx', '16');
    track.setAttribute('cy', '16');
    track.setAttribute('r', String(r));
    track.setAttribute('fill', 'none');
    track.setAttribute('stroke', 'rgba(255,255,255,0.14)');
    track.setAttribute('stroke-width', '2.6');
    svg.appendChild(track);

    if (hasVal) {
      const arc = document.createElementNS(NS, 'circle');
      arc.setAttribute('cx', '16');
      arc.setAttribute('cy', '16');
      arc.setAttribute('r', String(r));
      arc.setAttribute('fill', 'none');
      arc.setAttribute('stroke', color);
      arc.setAttribute('stroke-width', '2.6');
      arc.setAttribute('stroke-linecap', 'round');
      arc.setAttribute('stroke-dasharray', `${c.toFixed(2)} ${c.toFixed(2)}`);
      arc.setAttribute('stroke-dashoffset', (c * (1 - clamped / 100)).toFixed(2));
      arc.setAttribute('transform', 'rotate(-90 16 16)');
      svg.appendChild(arc);
    }

    const txt = document.createElementNS(NS, 'text');
    txt.setAttribute('x', '16');
    txt.setAttribute('y', '16.5');
    txt.setAttribute('text-anchor', 'middle');
    txt.setAttribute('dominant-baseline', 'central');
    txt.setAttribute('fill', hasVal ? '#f1f3f4' : '#9aa0a6');
    const fontSize = !hasVal ? '10.5' : clamped >= 100 ? '9.2' : clamped >= 10 ? '11.5' : '12.5';
    txt.setAttribute('font-size', fontSize);
    txt.setAttribute('font-weight', '700');
    txt.setAttribute('letter-spacing', '-0.3');
    txt.setAttribute('font-family', 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif');
    txt.textContent = hasVal ? String(clamped) : '--';
    svg.appendChild(txt);

    return svg;
  }

  function applyEdgeDockY(edgeDock) {
    if (!edgeDock) return;
    const pos = loadUiPositions().edgeDockY;
    if (pos && typeof pos.top === 'number') {
      const h = edgeDock.offsetHeight || 160;
      const clamped = Math.max(40, Math.min(window.innerHeight - h - 40, pos.top));
      edgeDock.style.top = `${Math.round(clamped)}px`;
      edgeDock.style.transform = 'none';
    }
  }

  function makeEdgeDockVerticallyDraggable(edgeDock) {
    let startY = 0;
    let origTop = 0;
    let dragging = false;
    let moved = false;
    let activePointerId = null;

    const onMove = (e) => {
      if (!dragging || (activePointerId !== null && e.pointerId !== activePointerId)) return;
      const dy = e.clientY - startY;
      if (!moved && Math.abs(dy) < 6) return;
      moved = true;
      const h = edgeDock.offsetHeight || 160;
      const top = Math.max(40, Math.min(window.innerHeight - h - 40, origTop + dy));
      edgeDock.style.top = `${Math.round(top)}px`;
      edgeDock.style.transform = 'none';
    };

    const finish = (e) => {
      if (!dragging || (activePointerId !== null && e.pointerId !== activePointerId)) return;
      dragging = false;
      activePointerId = null;
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      if (moved) {
        const r = edgeDock.getBoundingClientRect();
        saveUiPosition('edgeDockY', { top: Math.round(r.top) });
        // 防止真正拖动松手时误触按钮 click
        const blockClick = (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
        };
        edgeDock.addEventListener('click', blockClick, { capture: true, once: true });
        window.setTimeout(() => {
          edgeDock.removeEventListener('click', blockClick, { capture: true });
        }, 120);
      }
    };

    edgeDock.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const r = edgeDock.getBoundingClientRect();
      startY = e.clientY;
      origTop = r.top;
      dragging = true;
      moved = false;
      activePointerId = e.pointerId;
      // 注意：不要在 pointerdown 时对父容器调用 setPointerCapture，否则 Chromium 会把 click 重定向到父容器导致子按钮点不动
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', finish, true);
      window.addEventListener('pointercancel', finish, true);
    });

    applyEdgeDockY(edgeDock);
  }

  function extractPoolsFromAccount(acc) {
    const pools = Array.isArray(acc?.pools) ? acc.pools : [];
    const fiveHExplicit = pools.find((p) => /FIVE_HOUR/i.test(p.poolType || '')) || null;
    const weeklyExplicit = pools.find((p) => /WEEKLY/i.test(p.poolType || '')) || null;
    const fiveH =
      fiveHExplicit ||
      pools.find((p) => p && p !== weeklyExplicit && !/WEEKLY/i.test(p.poolType || '')) ||
      null;
    const weekly =
      weeklyExplicit ||
      pools.find((p) => p && p !== fiveH && !/FIVE_HOUR/i.test(p.poolType || '')) ||
      null;
    return { fiveH, weekly };
  }

  function findUsageInfoRecursive(node) {
    if (!node || typeof node !== 'object') {
      return null;
    }
    if (node.getUsageInfo && Array.isArray(node.getUsageInfo.pools)) {
      return node.getUsageInfo;
    }
    if (Array.isArray(node.pools) && node.pools.some((p) => p && typeof p.percentageUsed === 'number')) {
      return node;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = findUsageInfoRecursive(item);
        if (found) return found;
      }
      return null;
    }
    for (const k of Object.keys(node)) {
      const found = findUsageInfoRecursive(node[k]);
      if (found) return found;
    }
    return null;
  }

  function fetchUsagePageViaGmXhr(absoluteUrl) {
    return new Promise((resolve) => {
      if (typeof GM_xmlhttpRequest !== 'function') {
        resolve({ ok: false, error: 'gm_xhr_unavailable' });
        return;
      }
      try {
        GM_xmlhttpRequest({
          method: 'GET',
          url: absoluteUrl,
          anonymous: false,
          timeout: 15000,
          headers: {
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
          onload: (res) => {
            const status = Number(res?.status || 0);
            const finalUrl = String(res?.finalUrl || absoluteUrl);
            const html = typeof res?.responseText === 'string' ? res.responseText : '';
            if (status >= 200 && status < 300) {
              resolve({ ok: true, status, finalUrl, html });
            } else {
              resolve({ ok: false, status, finalUrl, html, error: `HTTP ${status || 'ERR'}` });
            }
          },
          onerror: (err) => {
            resolve({ ok: false, error: err?.error || err?.message || 'gm_xhr_error' });
          },
          ontimeout: () => {
            resolve({ ok: false, error: 'timeout' });
          },
        });
      } catch (err) {
        resolve({ ok: false, error: err?.message || 'gm_xhr_throw' });
      }
    });
  }

  async function fetchUsagePageHtml(targetUrl) {
    const absUrl = new URL(targetUrl, location.origin).href;
    // Tampermonkey 沙箱下的 fetch 没有扩展 host_permissions，遇到 accounts.google.com 跨源重定向会 CORS 失败，
    // 也可能被页面 Service Worker 拦截；优先同源 fetch，失败时自动回退 GM_xmlhttpRequest（后台带 Cookie 且绕过 CORS/SW）。
    let fetchErr = '';
    try {
      const res = await fetch(targetUrl, { credentials: 'include' });
      const finalUrl = res.url || absUrl;
      if (res.ok) {
        const html = await res.text();
        return { ok: true, status: res.status, finalUrl, html, via: 'fetch' };
      }
      fetchErr = `HTTP ${res.status}`;
    } catch (err) {
      fetchErr = err?.message || 'fetch failed';
    }
    if (typeof GM_xmlhttpRequest === 'function') {
      const gmRes = await fetchUsagePageViaGmXhr(absUrl);
      if (gmRes.ok || gmRes.finalUrl) {
        return { ...gmRes, via: 'gm_xhr' };
      }
      return { ok: false, error: gmRes.error || fetchErr || 'fetch failed', via: 'gm_xhr' };
    }
    return { ok: false, error: fetchErr || 'fetch failed', via: 'fetch' };
  }

  function parseUsageHtmlPayload(html, accountIndex) {
    let email = null;
    const wizMatch = html.match(/"oPEP7c"\s*:\s*"([^"]+@google[^"]*|[^"]+@gmail\.com|[^"]+@[^"]+)"/i);
    if (wizMatch && wizMatch[1]) {
      email = wizMatch[1];
    } else {
      const metaMatch =
        html.match(/og-profile-acct[^>]*content=["']([^"']+)["']/i) ||
        html.match(/content=["']([^"']+)["'][^>]*og-profile-acct/i);
      if (metaMatch && metaMatch[1]) {
        email = metaMatch[1];
      } else if (accountIndex === getUrlAccountIndex()) {
        email = document.querySelector('meta[name="og-profile-acct"]')?.content || `Account #${accountIndex}`;
      } else {
        email = `Account #${accountIndex}`;
      }
    }

    const scriptRegex = /<script[^>]*data-bg3-relay-preload[^>]*>([\s\S]*?)<\/script>/g;
    let m;
    const chunkMap = {};
    while ((m = scriptRegex.exec(html)) !== null) {
      try {
        const data = JSON.parse(m[1]);
        for (const evt of data.events || []) {
          if (evt.chunk) {
            chunkMap[evt.id] = (chunkMap[evt.id] || '') + evt.chunk;
          }
        }
      } catch (_) {}
    }
    let info = null;
    for (const ck of Object.values(chunkMap)) {
      try {
        info = findUsageInfoRecursive(JSON.parse(ck));
        if (info) break;
      } catch (_) {}
    }
    if (!info) {
      return { email, info: null };
    }
    const pools = (info.pools || []).map((p) => {
      const resetDate = p.gxu?.windowRefreshesAt ? new Date(p.gxu.windowRefreshesAt) : null;
      const raw = typeof p.percentageUsed === 'number' && Number.isFinite(p.percentageUsed) ? p.percentageUsed : 0;
      const displayPercent = raw > 1 && raw <= 100 ? Math.round(raw) : Math.round(raw * 100);
      return {
        poolType: p.poolType,
        rawPercent: raw,
        displayPercent,
        resetTime: resetDate ? resetDate.getTime() : null,
      };
    });
    const pickBool = (k) => {
      const bm = html.match(new RegExp(`\\\\?"${k}\\\\?":(true|false)`, 'i'));
      return bm ? bm[1].toLowerCase() === 'true' : null;
    };
    const isNeon = pickBool('isTierNeonConsumerAccount') === true || pickBool('canSeeTierNeonLogo') === true;
    const isTier2 = pickBool('isTier2ConsumerAccount') === true;
    const isTier1 = pickBool('isTier1ConsumerAccount') === true;
    const isHelium = pickBool('canSeeTierHeliumLogo') === true;
    const canUp1 = pickBool('canUpgradeToTier1Subscription');
    let effTier = info.subscriptionTier || 'Standard';
    if (isNeon) effTier = 'TIER_NEON';
    else if (isTier2) effTier = 'TIER2';
    else if (isTier1) effTier = 'TIER1';
    else if (isHelium) effTier = 'TIER_HELIUM';
    else if (
      (pickBool('isTier1ConsumerAccount') === false &&
        pickBool('isTier2ConsumerAccount') === false &&
        pickBool('isTierNeonConsumerAccount') === false) ||
      canUp1 === true
    ) {
      effTier = 'TIER0';
    }
    return {
      email,
      info,
      result: {
        authuser: String(accountIndex),
        email,
        tier: effTier,
        pools,
        lastUpdated: Date.now(),
      },
    };
  }

  async function fetchSingleAccountQuota(accountIndex) {
    const targetUrl = accountIndex === '0' ? '/usage' : `/u/${accountIndex}/usage`;
    try {
      let page = await fetchUsagePageHtml(targetUrl);
      const finalUrl = page.finalUrl || '';
      if (finalUrl.includes('accounts.google.com') || finalUrl.includes('/sorry')) {
        return { notLoggedIn: true };
      }
      if (!page.ok) {
        return { error: page.error || `HTTP ${page.status || 'ERR'}` };
      }
      if (accountIndex !== '0' && finalUrl) {
        const redirMatch = finalUrl.match(/\/u\/(\d+)/);
        const finalIdx = redirMatch ? redirMatch[1] : '0';
        if (finalIdx !== accountIndex) {
          return { notLoggedIn: true };
        }
      }
      let parsed = parseUsageHtmlPayload(page.html || '', accountIndex);
      // 若页面 fetch 返回了被 Service Worker/SPA 拦截的壳 HTML（不含 data-bg3-relay-preload），再用 GM_xmlhttpRequest 直连拉一次 SSR 源码
      if (!parsed.info && page.via === 'fetch' && typeof GM_xmlhttpRequest === 'function') {
        const absUrl = new URL(targetUrl, location.origin).href;
        const gmPage = await fetchUsagePageViaGmXhr(absUrl);
        const gmFinalUrl = gmPage.finalUrl || '';
        if (gmFinalUrl.includes('accounts.google.com') || gmFinalUrl.includes('/sorry')) {
          return { notLoggedIn: true };
        }
        if (gmPage.ok && gmPage.html) {
          if (accountIndex !== '0' && gmFinalUrl) {
            const redirMatch = gmFinalUrl.match(/\/u\/(\d+)/);
            const finalIdx = redirMatch ? redirMatch[1] : '0';
            if (finalIdx !== accountIndex) {
              return { notLoggedIn: true };
            }
          }
          parsed = parseUsageHtmlPayload(gmPage.html, accountIndex);
        }
      }
      if (!parsed.info) {
        return { email: parsed.email, error: '无额度数据' };
      }
      return parsed.result;
    } catch (err) {
      return { error: err?.message || 'fetch failed' };
    }
  }

  function saveQuotaCache() {
    try {
      for (const [idxKey, acc] of Object.entries(quotaAccountsData || {})) {
        if (acc && typeof acc === 'object' && acc.authuser === undefined && /^\d+$/.test(String(idxKey))) {
          acc.authuser = String(idxKey);
        }
      }
      localStorage.setItem(
        STORAGE_QUOTA_CACHE_KEY,
        JSON.stringify({ _timestamp: quotaLastFetchAt || Date.now(), data: quotaAccountsData })
      );
    } catch (_) {}
  }

  function loadQuotaCache() {
    try {
      const raw = localStorage.getItem(STORAGE_QUOTA_CACHE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.data && typeof parsed.data === 'object') {
        quotaAccountsData = parsed.data;
        quotaLastFetchAt = Number(parsed._timestamp) || 0;
        return true;
      }
    } catch (_) {}
    return false;
  }

  async function loadAllQuotaAccounts(force = false, currentOnly = true) {
    if (!settings.quotaMonitorEnabled || quotaFetchInFlight) {
      return;
    }
    const now = Date.now();
    const currentIdx = getUrlAccountIndex();
    loadQuotaCache();
    if (!force) {
      const curCachedAt = Number(quotaAccountsData[currentIdx]?.lastUpdated) || 0;
      if (currentOnly && curCachedAt > 0 && now - curCachedAt < QUOTA_CACHE_TTL_MS) {
        renderQuotaRings();
        if (quotaPopoverOpen) renderQuotaPopover();
        return;
      }
      if (!currentOnly && quotaLastFetchAt > 0 && now - quotaLastFetchAt < QUOTA_CACHE_TTL_MS && Object.keys(quotaAccountsData).length > 1) {
        renderQuotaRings();
        if (quotaPopoverOpen) renderQuotaPopover();
        return;
      }
    }

    quotaFetchInFlight = true;
    if (quotaPopoverOpen) renderQuotaPopover();

    try {
      if (currentOnly) {
        const curRes = await fetchSingleAccountQuota(currentIdx);
        if (!curRes.notLoggedIn && !curRes.error && curRes.pools) {
          quotaAccountsData[currentIdx] = curRes;
          quotaLastFetchAt = Date.now();
          quotaLastError = '';
        } else {
          quotaLastError = curRes.notLoggedIn ? '当前账号未登录' : curRes.error || '无额度数据';
          console.warn(`[Gemini Auto Allow] 额度查询失败 (u/${currentIdx}): ${quotaLastError}`);
        }
      } else {
        // 第一批并行拉取 /u/0 ~ /u/4（以及当前号），1-2秒即可完整出结果；若高编号仍在线再继续探测至 /u/9
        const firstBatchEnd = Math.max(5, Number(currentIdx) + 1);
        const firstIndices = [];
        for (let i = 0; i < Math.min(QUOTA_MAX_ACCOUNT_SCAN, firstBatchEnd); i++) {
          firstIndices.push(String(i));
        }
        const firstResults = await Promise.all(
          firstIndices.map(async (idxStr) => ({ idxStr, res: await fetchSingleAccountQuota(idxStr) }))
        );
        const seenEmails = new Set();
        let lastHitIdx = -1;
        const applyResult = (idxStr, res) => {
          if (!res.notLoggedIn && !res.error && res.pools) {
            const emailKey = res.email && !res.email.startsWith('Account #') ? res.email.toLowerCase() : '';
            if (emailKey && seenEmails.has(emailKey)) {
              delete quotaAccountsData[idxStr];
              return false;
            }
            if (emailKey) seenEmails.add(emailKey);
            quotaAccountsData[idxStr] = res;
            lastHitIdx = Math.max(lastHitIdx, Number(idxStr));
            return true;
          }
          if (res.notLoggedIn) {
            delete quotaAccountsData[idxStr];
          }
          return false;
        };
        for (const { idxStr, res } of firstResults) {
          applyResult(idxStr, res);
        }
        // 若第一批末尾仍有登录账号，继续顺延探测直到连续 2 个未登录
        if (lastHitIdx >= firstIndices.length - 1) {
          let misses = 0;
          for (let i = firstIndices.length; i < QUOTA_MAX_ACCOUNT_SCAN; i++) {
            const idxStr = String(i);
            const ok = applyResult(idxStr, await fetchSingleAccountQuota(idxStr));
            misses = ok ? 0 : misses + 1;
            if (misses >= 2) break;
          }
        }
        quotaLastFetchAt = Date.now();
        if (quotaAccountsData[currentIdx]) {
          quotaLastError = '';
        }
      }
      saveQuotaCache();
    } finally {
      quotaFetchInFlight = false;
      renderQuotaRings();
      if (quotaPopoverOpen) renderQuotaPopover();
    }
  }

  function schedulePostReplyQuotaRefresh() {
    if (!settings.quotaMonitorEnabled) return;
    if (quotaPostReplyTimer) clearTimeout(quotaPostReplyTimer);
    quotaPostReplyTimer = window.setTimeout(() => {
      quotaPostReplyTimer = null;
      if (!document.hidden) {
        // 严格遵守 3 分钟限频：仅在当前账号缓存超过 3 分钟时才刷新
        loadAllQuotaAccounts(false, true);
      }
    }, 12000);
  }

  function renderQuotaRings() {
    if (!quota5hRingBtn || !quotaWeekRingBtn) {
      return;
    }
    const divEl = document.getElementById('gemini-aa-edge-quota-div');
    const show = Boolean(settings.quotaMonitorEnabled);
    quota5hRingBtn.style.display = show ? 'inline-flex' : 'none';
    quotaWeekRingBtn.style.display = show ? 'inline-flex' : 'none';
    if (divEl) divEl.style.display = show ? 'block' : 'none';
    if (!show) return;

    const curIdx = getUrlAccountIndex();
    const curAcc = quotaAccountsData[curIdx] || null;
    const { fiveH, weekly } = extractPoolsFromAccount(curAcc);

    const pct5h = fiveH ? fiveH.displayPercent : null;
    const pctWeek = weekly ? weekly.displayPercent : null;

    quota5hRingBtn.replaceChildren(createCircularRingSvg(pct5h, false));
    quota5hRingBtn.title = curAcc
      ? `当前账号 (${curAcc.email}) 5小时额度：${pct5h ?? '--'}%｜${formatQuotaCountdown(fiveH?.resetTime)}（点击查看全部账号）`
      : '正在获取当前账号 5小时额度（点击查看多账号）';

    quotaWeekRingBtn.replaceChildren(createCircularRingSvg(pctWeek, true));
    quotaWeekRingBtn.title = curAcc
      ? `当前账号 (${curAcc.email}) 周度额度：${pctWeek ?? '--'}%｜${formatQuotaCountdown(weekly?.resetTime)}（点击查看全部账号）`
      : '正在获取当前账号 周度额度（点击查看多账号）';
  }

  function closeQuotaPopover() {
    quotaPopoverOpen = false;
    if (quotaPopoverEl) quotaPopoverEl.classList.remove('open');
    if (quota5hRingBtn) quota5hRingBtn.classList.remove('active');
    if (quotaWeekRingBtn) quotaWeekRingBtn.classList.remove('active');
  }

  function toggleQuotaPopover() {
    if (!quotaPopoverEl) return;
    if (popoverOpen && popoverEl) {
      popoverOpen = false;
      popoverEl.classList.remove('open');
      if (badgeBtn) badgeBtn.classList.remove('active');
    }
    quotaPopoverOpen = !quotaPopoverOpen;
    quotaPopoverEl.classList.toggle('open', quotaPopoverOpen);
    if (quota5hRingBtn) quota5hRingBtn.classList.toggle('active', quotaPopoverOpen);
    if (quotaWeekRingBtn) quotaWeekRingBtn.classList.toggle('active', quotaPopoverOpen);
    if (quotaPopoverOpen) {
      renderQuotaPopover();
      loadAllQuotaAccounts(false, true);
    }
  }

  function renderQuotaPopover() {
    if (!quotaPopoverEl || !quotaPopoverOpen) return;
    quotaPopoverEl.replaceChildren();

    const curIdx = getUrlAccountIndex();
    const keys = Object.keys(quotaAccountsData).sort((a, b) => {
      if (a === curIdx) return -1;
      if (b === curIdx) return 1;
      return Number(a) - Number(b);
    });
    const paidCount = keys.filter((idx) => getQuotaTierMeta(quotaAccountsData[idx]?.tier).paid).length;
    const bestSwitch = pickBestSwitchAccount(curIdx);
    const curQuotaExhausted = detectQuotaBanner().exhausted;

    const header = document.createElement('div');
    header.className = 'gaa-section-title';
    const hLeft = document.createElement('span');
    hLeft.style.cssText = 'display:inline-flex;align-items:center;gap:5px;color:#e8eaed;font-size:12px;';
    hLeft.append(
      createSvgIcon('sparkles', 13),
      document.createTextNode(
        keys.length > 0 ? `多账号额度（${paidCount}/${keys.length} Pro+）` : '多账号额度（共 0 个）'
      )
    );

    const hOps = document.createElement('span');
    hOps.style.cssText = 'display:inline-flex;align-items:center;gap:5px;';
    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'gaa-icon-btn';
    refreshBtn.textContent = quotaFetchInFlight ? '刷新中…' : '↻ 当前';
    refreshBtn.title = '仅刷新当前账号额度';
    refreshBtn.disabled = quotaFetchInFlight;
    refreshBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      loadAllQuotaAccounts(true, true);
    });
    const scanAllBtn = document.createElement('button');
    scanAllBtn.type = 'button';
    scanAllBtn.className = 'gaa-icon-btn';
    scanAllBtn.textContent = quotaFetchInFlight ? '…' : '查其他';
    scanAllBtn.title = '手动探测并刷新其他已登录账号（平时不自动请求）';
    scanAllBtn.disabled = quotaFetchInFlight;
    scanAllBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      loadAllQuotaAccounts(true, false);
    });
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'gaa-icon-btn';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', closeQuotaPopover);
    hOps.append(refreshBtn, scanAllBtn, closeBtn);
    header.append(hLeft, hOps);
    quotaPopoverEl.appendChild(header);

    if (curQuotaExhausted) {
      const limitBanner = document.createElement('div');
      limitBanner.className = 'gaa-q-limit-banner';
      const limitTxt = document.createElement('span');
      limitTxt.textContent = bestSwitch
        ? `当前账号已限额，建议切换至 u/${bestSwitch.idx}（余量足）`
        : '当前账号已限额，已熔断自动续跑';
      limitBanner.appendChild(limitTxt);

      const actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.className = 'gaa-btn active';
      actionBtn.style.cssText = 'white-space:nowrap;flex-shrink:0;';
      if (bestSwitch) {
        actionBtn.textContent = `切 u/${bestSwitch.idx} ↗`;
        actionBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          window.open(buildQuotaAccountNewChatUrl(bestSwitch.idx, bestSwitch.acc), '_blank', 'noopener,noreferrer');
          closeQuotaPopover();
        });
      } else {
        actionBtn.textContent = quotaFetchInFlight ? '探测中…' : '扫描其他号';
        actionBtn.disabled = quotaFetchInFlight;
        actionBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          loadAllQuotaAccounts(true, false);
        });
      }
      limitBanner.appendChild(actionBtn);
      quotaPopoverEl.appendChild(limitBanner);
    }

    if (keys.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'padding:18px 8px;text-align:center;color:#9aa0a6;font-size:11px;';
      empty.textContent = quotaFetchInFlight
        ? '正在获取当前账号额度…'
        : quotaLastError
          ? `暂未读取到当前账号额度（${quotaLastError}），请点击右上角「当前」刷新。`
          : '暂未读取到当前账号额度，请点击右上角「当前」刷新。';
      quotaPopoverEl.appendChild(empty);
      return;
    }

    for (const idx of keys) {
      const acc = quotaAccountsData[idx];
      const isCur = idx === curIdx;
      const isBest = Boolean(bestSwitch && bestSwitch.idx === idx);
      const tierMeta = getQuotaTierMeta(acc.tier);
      const { fiveH, weekly } = extractPoolsFromAccount(acc);
      const newChatUrl = buildQuotaAccountNewChatUrl(idx, acc);
      const accountLabel = acc.email || `Account #${idx}`;

      const card = document.createElement('div');
      card.className = `gaa-q-card ${isCur ? 'current' : ''} ${isBest ? 'recommended' : ''} ${tierMeta.paid ? '' : 'non-paid'}`.trim();
      card.title = `点击开启该账号新对话（${accountLabel} · ${tierMeta.title}）`;
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      const openAccountNewChat = () => {
        window.open(newChatUrl, '_blank', 'noopener,noreferrer');
        closeQuotaPopover();
      };
      card.addEventListener('click', (e) => {
        if (e.target && e.target.closest('a, button, input, textarea, select')) {
          return;
        }
        const sel = window.getSelection ? window.getSelection() : null;
        if (sel && String(sel).trim().length > 0) {
          return;
        }
        e.stopPropagation();
        openAccountNewChat();
      });
      card.addEventListener('keydown', (e) => {
        if (e.target !== card) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          openAccountNewChat();
        }
      });

      const head = document.createElement('div');
      head.className = 'gaa-q-card-head';
      const emailSpan = document.createElement('span');
      emailSpan.className = 'gaa-q-email';
      emailSpan.textContent = accountLabel;
      emailSpan.title = `${acc.email || ''} (/u/${idx}) · 点击开启该账号新对话`;

      const rightTags = document.createElement('span');
      rightTags.style.cssText = 'display:inline-flex;align-items:center;gap:4px;flex-shrink:0;';

      const tierTag = document.createElement('span');
      tierTag.className = `gaa-q-tier ${tierMeta.kind}`;
      tierTag.textContent = tierMeta.badgeText;
      tierTag.title = tierMeta.title;
      rightTags.appendChild(tierTag);

      if (isBest) {
        const recTag = document.createElement('span');
        recTag.className = 'gaa-pp-tag send';
        recTag.textContent = '✨推荐';
        rightTags.appendChild(recTag);
      }

      const idxTag = document.createElement('span');
      idxTag.className = 'gaa-pp-tag';
      idxTag.textContent = isCur ? `当前 · u/${idx}` : `u/${idx}`;
      rightTags.appendChild(idxTag);

      if (!isCur) {
        const openLink = document.createElement('a');
        openLink.href = newChatUrl;
        openLink.target = '_blank';
        openLink.rel = 'noopener noreferrer';
        openLink.className = 'gaa-icon-btn';
        openLink.style.cssText = 'text-decoration:none;';
        openLink.textContent = '↗';
        openLink.title = `在新标签页开启 ${acc.email || `u/${idx}`} 新对话`;
        openLink.addEventListener('click', (e) => {
          e.stopPropagation();
          closeQuotaPopover();
        });
        rightTags.appendChild(openLink);
      }

      head.append(emailSpan, rightTags);
      card.appendChild(head);

      const mkBar = (label, pool, isWeekly) => {
        const row = document.createElement('div');
        row.className = 'gaa-q-bar-row';
        const pct = pool ? pool.displayPercent : null;
        const color = getQuotaColor(pct, isWeekly);
        const meta = document.createElement('div');
        meta.className = 'gaa-q-bar-meta';
        const left = document.createElement('span');
        left.textContent = `${label}：${pct !== null ? `${pct}%` : '--'}`;
        left.style.color = color;
        left.style.fontWeight = '600';
        const right = document.createElement('span');
        right.textContent = formatQuotaCountdown(pool?.resetTime);
        right.style.color = '#9aa0a6';
        right.style.fontSize = '10px';
        meta.append(left, right);

        const track = document.createElement('div');
        track.className = 'gaa-q-bar-track';
        const fill = document.createElement('div');
        fill.className = 'gaa-q-bar-fill';
        fill.style.width = `${pct !== null ? Math.max(2, Math.min(100, pct)) : 0}%`;
        fill.style.background = color;
        track.appendChild(fill);

        row.append(meta, track);
        return row;
      };

      card.append(mkBar('5小时窗口', fiveH, false), mkBar('周度额度', weekly, true));
      quotaPopoverEl.appendChild(card);
    }

    if (keys.length <= 1) {
      const hintRow = document.createElement('div');
      hintRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;margin-top:4px;border-radius:8px;background:rgba(255,255,255,0.03);border:1px dashed rgba(255,255,255,0.1);font-size:10px;color:#9aa0a6;';
      const hintTxt = document.createElement('span');
      hintTxt.textContent = '防滥用：默认仅刷新当前账号';
      const hintBtn = document.createElement('button');
      hintBtn.type = 'button';
      hintBtn.className = 'gaa-icon-btn';
      hintBtn.textContent = quotaFetchInFlight ? '查询中…' : '查询其他账号';
      hintBtn.disabled = quotaFetchInFlight;
      hintBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        loadAllQuotaAccounts(true, false);
      });
      hintRow.append(hintTxt, hintBtn);
      quotaPopoverEl.appendChild(hintRow);
    }

    const foot = document.createElement('div');
    foot.style.cssText = 'font-size:10px;color:#9aa0a6;display:flex;justify-content:space-between;margin-top:4px;';
    const curUpdTs = Number(quotaAccountsData[curIdx]?.lastUpdated) || quotaLastFetchAt;
    const updTime = curUpdTs
      ? new Date(curUpdTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '--:--';
    const fLeft = document.createElement('span');
    fLeft.textContent = `上次更新 ${updTime}`;
    const fRight = document.createElement('span');
    fRight.textContent = '仅当前号 · 3分钟/次 · 跨标签共享';
    foot.append(fLeft, fRight);
    quotaPopoverEl.appendChild(foot);
  }

  function initQuotaMonitor() {
    loadQuotaCache();
    if (settings.quotaMonitorEnabled) {
      window.setTimeout(() => loadAllQuotaAccounts(false, true), 800);
    }
    window.setInterval(() => {
      if (settings.quotaMonitorEnabled && !document.hidden) {
        loadAllQuotaAccounts(false, true);
      }
    }, QUOTA_AUTO_REFRESH_MS);
    window.setInterval(() => {
      if (settings.quotaMonitorEnabled && !document.hidden) {
        renderQuotaRings();
        if (quotaPopoverOpen) renderQuotaPopover();
      }
    }, 60 * 1000);
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_QUOTA_CACHE_KEY && e.newValue) {
        loadQuotaCache();
        renderQuotaRings();
        if (quotaPopoverOpen) renderQuotaPopover();
      }
    });
  }

  // ==================== 模块 10：// 快捷提示词与项目路径选择器（高容错触发 + 双端本地存储） ====================
  let projectPickerComposingAt = 0;
  let projectPickerDismissedSig = '';
  let editorMutationCheckTimer = null;

  function extractProjectNameFromPath(rawPath) {
    const cleaned = String(rawPath || '')
      .trim()
      .replace(/[\\/]+$/, '');
    if (!cleaned) return '未命名路径';
    const parts = cleaned.split(/[\\/]+/).filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : cleaned;
  }

  function loadCustomProjects() {
    projectsLoadedOnce = true;
    try {
      const raw = readStoredJsonRaw(STORAGE_PROJECTS_KEY);
      if (raw) {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (Array.isArray(parsed)) {
          customProjects = parsed
            .filter((p) => p && typeof p.path === 'string' && p.path.trim())
            .map((p, i) => {
              const pathStr = String(p.path).trim();
              return {
                id: p.id || `pj_${Date.now()}_${i}`,
                name: String(p.name || '').trim() || extractProjectNameFromPath(pathStr),
                path: pathStr,
                tags: String(p.tags || '').trim(),
                useCount: Number(p.useCount) || 0,
                lastUsedAt: Number(p.lastUsedAt) || 0,
              };
            });
          writeStoredJsonRaw(STORAGE_PROJECTS_KEY, customProjects);
          return;
        }
      }
    } catch (_) {}
    customProjects = [];
  }

  function saveCustomProjects() {
    writeStoredJsonRaw(STORAGE_PROJECTS_KEY, customProjects);
  }

  function ensureProjectsLoaded() {
    if (!projectsLoadedOnce || !Array.isArray(customProjects)) {
      loadCustomProjects();
    }
  }

  function scoreProjectMatch(item, query) {
    if (!query) return 1;
    const q = query.toLowerCase();
    const name = (item.name || '').toLowerCase();
    const path = (item.path || '').toLowerCase();
    const tags = (item.tags || '').toLowerCase();
    if (name === q) return 100;
    if (name.startsWith(q)) return 80;
    if (name.includes(q)) return 60;
    if (tags.includes(q)) return 50;
    if (path.includes(q)) return 40;
    // 子序列模糊匹配（如输入 ga 匹配 gemini-agent）
    let qi = 0;
    const hay = `${name} ${path}`;
    for (let i = 0; i < hay.length && qi < q.length; i += 1) {
      if (hay[i] === q[qi]) qi += 1;
    }
    return qi === q.length ? 20 : 0;
  }

  function getFilteredProjects(query) {
    ensureProjectsLoaded();
    const q = String(query || '').trim();
    const scored = [];
    for (const item of customProjects) {
      const sc = scoreProjectMatch(item, q);
      if (sc > 0) {
        scored.push({ item, sc });
      }
    }
    scored.sort((a, b) => {
      if (q && b.sc !== a.sc) return b.sc - a.sc;
      if ((b.item.useCount || 0) !== (a.item.useCount || 0)) {
        return (b.item.useCount || 0) - (a.item.useCount || 0);
      }
      return (b.item.lastUsedAt || 0) - (a.item.lastUsedAt || 0);
    });
    return scored.map((s) => s.item);
  }

  function scorePromptSlashMatch(item, query) {
    if (!query) return 1;
    const q = query.toLowerCase();
    const shortcut = String(item.shortcut || '').toLowerCase();
    const title = resolveMcpPlaceholders(item.title || '').toLowerCase();
    const cat = String(item.category || '').toLowerCase();
    const summary = String(item.summary || '').toLowerCase();
    const content = resolveMcpPlaceholders(item.content || '').toLowerCase();
    if (shortcut && shortcut === q) return 95;
    if (shortcut && shortcut.startsWith(q)) return 82;
    if (title === q) return 90;
    if (title.startsWith(q)) return 75;
    if (title.includes(q)) return 58;
    if (shortcut && shortcut.includes(q)) return 52;
    if (cat.includes(q) || summary.includes(q)) return 42;
    if (content.includes(q)) return 32;
    let qi = 0;
    const hay = `${shortcut} ${title}`;
    for (let i = 0; i < hay.length && qi < q.length; i += 1) {
      if (hay[i] === q[qi]) qi += 1;
    }
    return qi === q.length ? 18 : 0;
  }

  function getCombinedSlashEntries(query) {
    ensureProjectsLoaded();
    ensurePromptsLoaded();
    const q = String(query || '').trim();
    const projEntries = [];
    for (const item of customProjects) {
      const sc = scoreProjectMatch(item, q);
      if (sc > 0) {
        projEntries.push({ kind: 'project', item, sc });
      }
    }
    projEntries.sort((a, b) => {
      if (q && b.sc !== a.sc) return b.sc - a.sc;
      if ((b.item.useCount || 0) !== (a.item.useCount || 0)) {
        return (b.item.useCount || 0) - (a.item.useCount || 0);
      }
      return (b.item.lastUsedAt || 0) - (a.item.lastUsedAt || 0);
    });

    const promptEntries = [];
    for (const item of getSortedPrompts()) {
      const sc = scorePromptSlashMatch(item, q);
      if (sc > 0) {
        promptEntries.push({ kind: 'prompt', item, sc });
      }
    }
    if (q) {
      promptEntries.sort((a, b) => {
        if (b.sc !== a.sc) return b.sc - a.sc;
        if (Boolean(a.item.pinned) !== Boolean(b.item.pinned)) return a.item.pinned ? -1 : 1;
        return (b.item.useCount || 0) - (a.item.useCount || 0);
      });
      // 有查询词时按相关度混合排序（同分项目路径优先），方便 //plan 直达提示词、//repo 直达路径
      const all = [...projEntries, ...promptEntries];
      all.sort((a, b) => {
        if (b.sc !== a.sc) return b.sc - a.sc;
        if (a.kind !== b.kind) return a.kind === 'project' ? -1 : 1;
        return 0;
      });
      return all;
    }
    return [...projEntries, ...promptEntries];
  }

  const RICH_BLOCK_TAGS = new Set([
    'P',
    'DIV',
    'LI',
    'UL',
    'OL',
    'BLOCKQUOTE',
    'PRE',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'TR',
    'SECTION',
    'ARTICLE',
  ]);

  function isInlineMentionChipEl(el) {
    if (!el || el.nodeType !== 1) return false;
    return (
      el.getAttribute('data-at-mention-chip') === 'true' ||
      el.classList?.contains('ql-mention') ||
      el.getAttribute('contenteditable') === 'false'
    );
  }

  function extractRichTextBeforePoint(editor, endContainer, endOffset) {
    const chunks = [];
    let stopped = false;

    const ensureTrailingNewline = () => {
      if (chunks.length === 0) return;
      const last = chunks[chunks.length - 1];
      if (last && !last.endsWith('\n')) {
        chunks.push('\n');
      }
    };

    const walk = (node) => {
      if (stopped || !node) return;
      if (node === endContainer && node.nodeType === Node.TEXT_NODE) {
        const raw = (node.textContent || '').slice(0, Math.max(0, endOffset));
        chunks.push(raw.replace(/[\u200B\uFEFF]/g, ''));
        stopped = true;
        return;
      }
      if (node.nodeType === Node.TEXT_NODE) {
        chunks.push((node.textContent || '').replace(/[\u200B\uFEFF]/g, ''));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) {
        if (node === endContainer) stopped = true;
        return;
      }

      const tag = node.tagName;
      if (tag === 'BR') {
        if (node === endContainer) {
          stopped = true;
          return;
        }
        chunks.push('\n');
        return;
      }

      const isBlock = node !== editor && RICH_BLOCK_TAGS.has(tag);
      if (isBlock && chunks.length > 0) {
        ensureTrailingNewline();
      }

      if (isInlineMentionChipEl(node) && node !== endContainer && !node.contains(endContainer)) {
        const chipTxt = (node.textContent || '').replace(/[\u200B\uFEFF]/g, '').trim();
        if (chipTxt) {
          chunks.push(`${chipTxt} `);
        }
        return;
      }

      const children = node.childNodes;
      const limit = node === endContainer ? Math.min(children.length, Math.max(0, endOffset)) : children.length;
      for (let i = 0; i < limit; i += 1) {
        walk(children[i]);
        if (stopped) break;
      }
      if (node === endContainer) {
        stopped = true;
        return;
      }
      if (isBlock && !stopped) {
        ensureTrailingNewline();
      }
    };

    walk(editor);
    return chunks.join('').replace(/\r\n/g, '\n');
  }

  function getTextBeforeCaretInEditor(editor) {
    if (!editor) return '';
    try {
      if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
        const val = String(editor.value || '').replace(/\r\n/g, '\n');
        const pos = typeof editor.selectionStart === 'number' ? editor.selectionStart : val.length;
        return val.slice(0, pos);
      }
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        if (range.startContainer === editor || editor.contains(range.startContainer)) {
          return extractRichTextBeforePoint(editor, range.startContainer, range.startOffset);
        }
      }
      // Selection 尚未同步或刚粘贴/聚焦时的兜底：若焦点就在该编辑器内，按全文末尾处理
      if (
        document.activeElement === editor ||
        (document.activeElement && editor.contains(document.activeElement))
      ) {
        return extractRichTextBeforePoint(editor, editor, editor.childNodes.length).replace(/\n+$/, '');
      }
      return '';
    } catch (_) {
      return '';
    }
  }

  function matchSlashTriggerBeforeCaret(beforeText) {
    if (!beforeText) return null;
    const normalized = String(beforeText).replace(/[\u200B\uFEFF]/g, '');
    const m = normalized.match(/(\/\/([^\s/]*))$/);
    if (!m) return null;
    const matchToken = m[1];
    const query = m[2] || '';
    const prefix = normalized.slice(0, normalized.length - matchToken.length);
    const tokenBefore = (prefix.match(/[^\s\u00A0\u3000]+$/) || [''])[0];
    // 排除三斜杠 ///、路径或网址内部的双斜杠（如 /foo/bar//）
    if (tokenBefore.includes('/')) {
      return null;
    }
    // 排除 URI 协议头（如 http:, https:, file:, ws:, chrome-extension: 等）
    if (/[A-Za-z][A-Za-z0-9+.-]*:$/.test(tokenBefore)) {
      return null;
    }
    return { matchToken, query };
  }

  function resolveCaretTextPosition(editor, baseRange) {
    if (!baseRange) return null;
    const { startContainer, startOffset } = baseRange;
    if (!startContainer || (startContainer !== editor && !editor.contains(startContainer))) {
      return null;
    }
    if (startContainer.nodeType === Node.TEXT_NODE) {
      return { node: startContainer, offset: startOffset };
    }
    if (startContainer.nodeType === Node.ELEMENT_NODE) {
      // 从 startOffset - 1 向前找最近的文本节点末尾
      let cur =
        startOffset > 0 && startContainer.childNodes[startOffset - 1]
          ? startContainer.childNodes[startOffset - 1]
          : null;
      while (cur) {
        if (cur.nodeType === Node.TEXT_NODE) {
          return { node: cur, offset: (cur.textContent || '').length };
        }
        if (cur.nodeType === Node.ELEMENT_NODE && cur.tagName === 'BR') {
          return null;
        }
        if (cur.lastChild) {
          cur = cur.lastChild;
        } else if (cur.previousSibling) {
          cur = cur.previousSibling;
        } else {
          break;
        }
      }
    }
    return null;
  }

  function previousTextNodeInSameBlock(editor, textNode) {
    let cur = textNode;
    while (cur && cur !== editor) {
      if (cur.previousSibling) {
        cur = cur.previousSibling;
        if (cur.nodeType === Node.ELEMENT_NODE) {
          if (cur.tagName === 'BR' || RICH_BLOCK_TAGS.has(cur.tagName) || isInlineMentionChipEl(cur)) {
            return null;
          }
          while (cur && cur.lastChild) {
            cur = cur.lastChild;
            if (cur.nodeType === Node.ELEMENT_NODE && (cur.tagName === 'BR' || RICH_BLOCK_TAGS.has(cur.tagName))) {
              return null;
            }
          }
        }
        if (cur && cur.nodeType === Node.TEXT_NODE) {
          return cur;
        }
      } else {
        cur = cur.parentNode;
        if (!cur || cur === editor || (cur.nodeType === Node.ELEMENT_NODE && RICH_BLOCK_TAGS.has(cur.tagName))) {
          return null;
        }
      }
    }
    return null;
  }

  function buildBackwardTriggerRange(editor, baseRange, triggerToken) {
    const tok = String(triggerToken || '');
    if (!tok || !baseRange) return null;
    const endPos = resolveCaretTextPosition(editor, baseRange);
    if (!endPos) return null;

    let remaining = tok.length;
    let matchedRev = '';
    let node = endPos.node;
    let idx = endPos.offset;
    let startNode = node;
    let startOffset = idx;

    while (node && remaining > 0) {
      const txt = node.textContent || '';
      while (idx > 0 && remaining > 0) {
        idx -= 1;
        const ch = txt[idx];
        if (ch === '\u200B' || ch === '\uFEFF') {
          startNode = node;
          startOffset = idx;
          continue;
        }
        matchedRev = ch + matchedRev;
        remaining -= 1;
        startNode = node;
        startOffset = idx;
      }
      if (remaining > 0) {
        node = previousTextNodeInSameBlock(editor, node);
        if (node) {
          idx = (node.textContent || '').length;
        }
      }
    }

    if (remaining !== 0 || matchedRev !== tok) {
      return null;
    }
    const r = document.createRange();
    r.setStart(startNode, startOffset);
    r.setEnd(baseRange.startContainer, baseRange.startOffset);
    return r;
  }

  function replaceProjectTriggerInEditor(editor, triggerToken, insertText, caretOffsetInInsert = null) {
    if (!editor) return false;
    const tok = String(triggerToken || '');
    const tokLen = tok.length;
    const finalText = String(insertText || '');
    const desiredCaretOffset =
      typeof caretOffsetInInsert === 'number' && caretOffsetInInsert >= 0
        ? Math.min(finalText.length, caretOffsetInInsert)
        : finalText.length;

    try {
      editor.focus();
      if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
        const pos = typeof editor.selectionStart === 'number' ? editor.selectionStart : editor.value.length;
        const val = editor.value;
        let start = pos;
        if (tokLen > 0) {
          if (val.slice(Math.max(0, pos - tokLen), pos) === tok) {
            start = pos - tokLen;
          } else {
            const lastIdx = val.lastIndexOf(tok, pos);
            if (lastIdx >= 0 && pos - lastIdx <= tokLen + 2) {
              start = lastIdx;
            }
          }
        }
        const end = tokLen > 0 && start < pos ? start + tokLen : pos;
        editor.value = val.slice(0, start) + finalText + val.slice(end);
        const caret = start + desiredCaretOffset;
        editor.setSelectionRange(caret, caret);
        editor.dispatchEvent(new Event('input', { bubbles: true }));
        editor.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }

      const sel = window.getSelection();
      let activeRange = null;
      if (sel && sel.rangeCount > 0) {
        const cur = sel.getRangeAt(0);
        if (cur.startContainer === editor || editor.contains(cur.startContainer)) {
          activeRange = cur.cloneRange();
        }
      }
      if (
        !activeRange &&
        projectPickerSavedRange &&
        (projectPickerSavedRange.startContainer === editor ||
          editor.contains(projectPickerSavedRange.startContainer))
      ) {
        activeRange = projectPickerSavedRange.cloneRange();
      }

      // 若整框原本只有触发词（例如空框直接打 //mcp 插入 @Mac 提示词），直接走 setEditorText 支持芯片注入与多行段落
      const rawTrimmed = getEditorRawText(editor);
      if (tokLen > 0 && rawTrimmed === tok) {
        setEditorText(editor, finalText);
        if (desiredCaretOffset === finalText.length) {
          placeCaretAtEnd(editor);
        }
        return true;
      }

      if (sel && activeRange) {
        const delRange = tokLen > 0 ? buildBackwardTriggerRange(editor, activeRange, tok) : activeRange;
        if (delRange) {
          sel.removeAllRanges();
          sel.addRange(delRange);
          const hasMultiline = finalText.includes('\n');
          const hasCustomCaret = desiredCaretOffset !== finalText.length;
          let execOk = false;
          if (!hasMultiline && !hasCustomCaret && typeof document.execCommand === 'function') {
            try {
              execOk = Boolean(document.execCommand('insertText', false, finalText));
            } catch (_) {
              execOk = false;
            }
          }
          if (!execOk) {
            delRange.deleteContents();
            if (!hasMultiline) {
              const tn = document.createTextNode(finalText);
              delRange.insertNode(tn);
              const after = document.createRange();
              after.setStart(tn, desiredCaretOffset);
              after.collapse(true);
              sel.removeAllRanges();
              sel.addRange(after);
            } else {
              const lines = finalText.split('\n');
              const frag = document.createDocumentFragment();
              let lastNode = null;
              lines.forEach((line, idx) => {
                if (idx > 0) {
                  const br = document.createElement('br');
                  frag.appendChild(br);
                  lastNode = br;
                }
                if (line.length > 0) {
                  const tn = document.createTextNode(line);
                  frag.appendChild(tn);
                  lastNode = tn;
                }
              });
              delRange.insertNode(frag);
              if (lastNode) {
                const after = document.createRange();
                if (lastNode.nodeType === Node.TEXT_NODE) {
                  after.setStart(lastNode, lastNode.textContent.length);
                } else {
                  after.setStartAfter(lastNode);
                }
                after.collapse(true);
                sel.removeAllRanges();
                sel.addRange(after);
              }
            }
            try {
              editor.dispatchEvent(
                new InputEvent('input', {
                  bubbles: true,
                  cancelable: true,
                  inputType: 'insertText',
                  data: finalText,
                })
              );
            } catch (_) {
              editor.dispatchEvent(new Event('input', { bubbles: true }));
            }
          }
          editor.classList.remove('ql-blank');
          return true;
        }
      }

      // 选区彻底丢失时的安全回退（精确定位最后一个触发词替换，不破坏多行上下文）
      const fullWithBreaks = extractRichTextBeforePoint(editor, editor, editor.childNodes.length).replace(/\n+$/, '');
      if (tokLen > 0) {
        const idx = fullWithBreaks.lastIndexOf(tok);
        if (idx >= 0) {
          const nextFull = fullWithBreaks.slice(0, idx) + finalText + fullWithBreaks.slice(idx + tokLen);
          setEditorText(editor, nextFull);
          placeCaretAtEnd(editor);
          return true;
        }
      }
      if (!fullWithBreaks.trim()) {
        setEditorText(editor, finalText);
      } else {
        const sep = fullWithBreaks.endsWith(' ') || fullWithBreaks.endsWith('\n') ? '' : ' ';
        setEditorText(editor, `${fullWithBreaks}${sep}${finalText}`);
      }
      placeCaretAtEnd(editor);
      return true;
    } catch (_) {
      return false;
    }
  }

  function ensureProjectUI() {
    ensureUI();
    if (!uiRoot) return;
    if (!projectPickerEl) {
      projectPickerEl = document.createElement('div');
      projectPickerEl.id = 'gemini-aa-project-picker';
    }
    if (!projectPickerEl.isConnected || projectPickerEl.parentElement !== uiRoot) {
      uiRoot.appendChild(projectPickerEl);
    }
    if (!projectManagerEl) {
      projectManagerEl = document.createElement('div');
      projectManagerEl.id = 'gemini-aa-project-modal';
      projectManagerEl.addEventListener('click', (e) => {
        if (e.target === projectManagerEl) {
          closeProjectManager();
        }
      });
    }
    if (!projectManagerEl.isConnected || projectManagerEl.parentElement !== uiRoot) {
      uiRoot.appendChild(projectManagerEl);
    }
  }

  function positionProjectPicker() {
    if (!projectPickerEl || !projectPickerOpen) return;
    positionFloatingPickerAboveEditor(projectPickerEl, projectPickerEditor, 540, 330);
  }

  function captureEditorSelectionRange(editor) {
    if (!editor) return null;
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const r = sel.getRangeAt(0);
        if (r.startContainer === editor || editor.contains(r.startContainer)) {
          return r.cloneRange();
        }
      }
    } catch (_) {}
    return null;
  }

  function openProjectPicker(editor, query = '', matchToken = '') {
    ensureProjectsLoaded();
    ensurePromptsLoaded();
    ensureProjectUI();
    if (!projectPickerEl) return;
    closePromptPicker(false);
    const targetEditor = editor || getEditor();
    const queryChanged = !projectPickerOpen || projectPickerQuery !== query;
    projectPickerEditor = targetEditor;
    const latestRange = captureEditorSelectionRange(targetEditor);
    if (latestRange) {
      projectPickerSavedRange = latestRange;
    }
    projectPickerQuery = query;
    projectPickerMatchToken = matchToken;
    if (queryChanged) {
      projectPickerActiveIdx = 0;
    }
    projectPickerOpen = true;
    if (document.documentElement?.dataset) {
      document.documentElement.dataset.gaProjectPickerOpen = '1';
    }
    projectPickerEl.classList.add('open');
    renderProjectPicker();
    positionProjectPicker();
  }

  function closeProjectPicker(refocusEditor) {
    if (!projectPickerOpen) return;
    projectPickerOpen = false;
    projectPickerMatchToken = '';
    projectPickerSavedRange = null;
    if (document.documentElement?.dataset) {
      delete document.documentElement.dataset.gaProjectPickerOpen;
    }
    if (projectPickerEl) {
      projectPickerEl.classList.remove('open');
    }
    if (refocusEditor && projectPickerEditor) {
      try {
        projectPickerEditor.focus();
      } catch (_) {}
    }
  }

  function selectProjectItem(item) {
    if (!item) return;
    const editor = projectPickerEditor || getEditor();
    const triggerTok = projectPickerMatchToken;
    const prefix = settings.projectInsertPrefix || '';
    const insertText = `${prefix}${item.path} `;
    item.useCount = (Number(item.useCount) || 0) + 1;
    item.lastUsedAt = Date.now();
    saveCustomProjects();
    projectPickerDismissedSig = '';
    if (editor) {
      replaceProjectTriggerInEditor(editor, triggerTok, insertText);
    }
    closeProjectPicker(false);
  }

  function selectSlashPromptItem(promptItem, forceSend) {
    if (!promptItem) return;
    const editor = projectPickerEditor || getEditor();
    const triggerTok = projectPickerMatchToken;
    const rawContent = resolveMcpPlaceholders(promptItem.content || '');
    const cursorIdx = rawContent.indexOf('{{cursor}}');
    const finalContent = rawContent.replace('{{cursor}}', '');
    promptItem.useCount = (Number(promptItem.useCount) || 0) + 1;
    promptItem.updatedAt = Date.now();
    saveCustomPrompts();
    projectPickerDismissedSig = '';
    if (editor) {
      replaceProjectTriggerInEditor(
        editor,
        triggerTok,
        finalContent,
        cursorIdx >= 0 ? cursorIdx : null
      );
      const mentionToken = extractMentionTokenPrefix(finalContent);
      if (mentionToken && editor.querySelector && !editor.querySelector('[data-at-mention-chip="true"]')) {
        tryClickMentionDropdownOption(editor, mentionToken, 650);
      }
    }
    closeProjectPicker(false);

    const shouldSend = typeof forceSend === 'boolean' ? forceSend : Boolean(promptItem.autoSend);
    if (shouldSend) {
      window.setTimeout(() => {
        const curEditor = getEditor();
        if (!curEditor) return;
        if (shouldInterceptForQueue(false)) {
          const hadChip = Boolean(curEditor.querySelector('[data-at-mention-chip="true"]'));
          const txt = getEditorRawText(curEditor);
          if (txt) {
            clearEditor(curEditor);
            enqueuePrompt(txt, undefined, { autoAttachAgent: !hadChip, agentChecked: hadChip });
          }
          return;
        }
        const sendBtn = getSendButton();
        if (sendBtn && isButtonEnabled(sendBtn)) {
          triggerClick(sendBtn);
        }
      }, 90);
    }
  }

  function selectSlashEntry(entry, forceSend) {
    if (!entry) return;
    if (entry.kind === 'prompt') {
      selectSlashPromptItem(entry.item, forceSend);
    } else {
      selectProjectItem(entry.item);
    }
  }

  function renderProjectPicker() {
    if (!projectPickerEl || !projectPickerOpen) return;
    projectPickerEl.replaceChildren();

    const top = document.createElement('div');
    top.className = 'gaa-pp-top';
    const title = document.createElement('span');
    title.style.cssText = 'font-weight:600;color:#81c995;white-space:nowrap;';
    title.textContent = projectPickerQuery ? `⚡ //${projectPickerQuery}` : '⚡ // 快捷路径与提示词';

    const countTag = document.createElement('span');
    countTag.className = 'gaa-pp-tag';
    countTag.textContent = `${customProjects.length} 路径 · ${customPrompts.length} 提示词`;

    const rightOps = document.createElement('span');
    rightOps.style.cssText = 'margin-left:auto;display:inline-flex;align-items:center;gap:5px;';
    const promptMgrBtn = document.createElement('button');
    promptMgrBtn.type = 'button';
    promptMgrBtn.className = 'gaa-btn';
    promptMgrBtn.textContent = '⚙️ 词库';
    promptMgrBtn.title = '管理自定义提示词 / 恢复默认提示词';
    promptMgrBtn.addEventListener('mousedown', (e) => e.preventDefault());
    promptMgrBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeProjectPicker(false);
      openPromptManager();
    });
    const mgrBtn = document.createElement('button');
    mgrBtn.type = 'button';
    mgrBtn.className = 'gaa-btn active';
    mgrBtn.textContent = '+ 路径';
    mgrBtn.title = '添加或管理常用项目路径';
    mgrBtn.addEventListener('mousedown', (e) => e.preventDefault());
    mgrBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeProjectPicker(false);
      openProjectManager();
    });
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'gaa-icon-btn';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('mousedown', (e) => e.preventDefault());
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (projectPickerEditor) {
        projectPickerDismissedSig = getTextBeforeCaretInEditor(projectPickerEditor);
      }
      closeProjectPicker(true);
    });
    rightOps.append(promptMgrBtn, mgrBtn, closeBtn);
    top.append(title, countTag, rightOps);

    const listEl = document.createElement('div');
    listEl.className = 'gaa-pp-list';
    const entries = getCombinedSlashEntries(projectPickerQuery);
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText =
        'padding:16px 12px;text-align:center;color:#9aa0a6;display:flex;flex-direction:column;gap:8px;align-items:center;';
      const msg = document.createElement('span');
      msg.textContent = projectPickerQuery
        ? `没有匹配「${projectPickerQuery}」的项目路径或提示词`
        : '暂无可用项目路径或提示词';
      const btnRow = document.createElement('div');
      btnRow.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;justify-content:center;';
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'gaa-btn active';
      addBtn.textContent = '+ 添加项目路径';
      addBtn.addEventListener('mousedown', (e) => e.preventDefault());
      addBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeProjectPicker(false);
        openProjectManager();
      });
      const addPromptBtn = document.createElement('button');
      addPromptBtn.type = 'button';
      addPromptBtn.className = 'gaa-btn';
      addPromptBtn.textContent = '⚙️ 管理提示词';
      addPromptBtn.addEventListener('mousedown', (e) => e.preventDefault());
      addPromptBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeProjectPicker(false);
        openPromptManager();
      });
      btnRow.append(addBtn, addPromptBtn);
      empty.append(msg, btnRow);
      listEl.appendChild(empty);
    } else {
      if (projectPickerActiveIdx >= entries.length) {
        projectPickerActiveIdx = Math.max(0, entries.length - 1);
      }
      entries.forEach((entry, idx) => {
        const item = entry.item;
        const isPrompt = entry.kind === 'prompt';
        const row = document.createElement('div');
        row.className = `gaa-pp-item ${idx === projectPickerActiveIdx ? 'active' : ''}`;
        row.dataset.entryKind = entry.kind;
        row.addEventListener('mouseenter', () => {
          projectPickerActiveIdx = idx;
          [...listEl.children].forEach((c, ci) => c.classList.toggle('active', ci === idx));
        });
        row.addEventListener('mousedown', (e) => e.preventDefault());
        row.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          selectSlashEntry(entry, e.shiftKey ? true : undefined);
        });

        const main = document.createElement('div');
        main.className = 'gaa-pp-item-main';
        const head = document.createElement('div');
        head.className = 'gaa-pp-item-head';
        if (idx < 9) {
          const idxSpan = document.createElement('span');
          idxSpan.className = 'gaa-pp-idx';
          idxSpan.textContent = String(idx + 1);
          head.appendChild(idxSpan);
        }

        if (isPrompt) {
          const nameSpan = document.createElement('span');
          nameSpan.className = 'gaa-pp-title';
          nameSpan.textContent = `⚡ ${item.pinned ? '📌 ' : ''}${resolveMcpPlaceholders(item.title)}`;
          head.appendChild(nameSpan);
          if (item.category) {
            const cTag = document.createElement('span');
            cTag.className = 'gaa-pp-tag';
            cTag.textContent = item.category;
            head.appendChild(cTag);
          }
          if (item.shortcut) {
            const scTag = document.createElement('span');
            scTag.className = 'gaa-pp-tag';
            scTag.style.cssText = 'background:rgba(255,255,255,0.08);color:#bdc1c6;';
            scTag.textContent = `#${item.shortcut}`;
            head.appendChild(scTag);
          }
          if (item.autoSend) {
            const sendTag = document.createElement('span');
            sendTag.className = 'gaa-pp-tag send';
            sendTag.textContent = '⚡直发';
            head.appendChild(sendTag);
          }
          const previewDiv = document.createElement('div');
          previewDiv.className = 'gaa-pp-preview';
          const summaryText = buildPromptSummary(item);
          previewDiv.textContent = summaryText;
          row.title = summaryText;
          main.append(head, previewDiv);
        } else {
          const nameSpan = document.createElement('span');
          nameSpan.className = 'gaa-pp-title';
          nameSpan.textContent = `📁 ${item.name}`;
          head.appendChild(nameSpan);
          if (item.tags) {
            const tTag = document.createElement('span');
            tTag.className = 'gaa-pp-tag';
            tTag.textContent = item.tags;
            head.appendChild(tTag);
          }
          if (item.useCount > 0) {
            const uTag = document.createElement('span');
            uTag.className = 'gaa-pp-tag send';
            uTag.textContent = `×${item.useCount}`;
            head.appendChild(uTag);
          }
          const pathDiv = document.createElement('div');
          pathDiv.className = 'gaa-pj-path';
          pathDiv.textContent = item.path;
          pathDiv.title = item.path;
          main.append(head, pathDiv);
        }

        row.appendChild(main);
        listEl.appendChild(row);
        if (idx === projectPickerActiveIdx) {
          try {
            row.scrollIntoView({ block: 'nearest' });
          } catch (_) {}
        }
      });
    }

    const foot = document.createElement('div');
    foot.className = 'gaa-pp-foot';
    const fLeft = document.createElement('span');
    fLeft.textContent = '↑↓ 选择 · Enter/Tab 替换插入 · Shift+Enter 直发提示词';
    const fRight = document.createElement('span');
    fRight.textContent = 'Esc 关闭';
    foot.append(fLeft, fRight);

    projectPickerEl.append(top, listEl, foot);
  }

  function openProjectManager(editId) {
    ensureProjectsLoaded();
    ensureProjectUI();
    if (!projectManagerEl) return;
    projectManagerOpen = true;
    projectManagerEditingId = editId || null;
    projectManagerEl.classList.add('open');
    renderProjectManager();
  }

  function closeProjectManager() {
    projectManagerOpen = false;
    projectManagerEditingId = null;
    if (projectManagerEl) {
      projectManagerEl.classList.remove('open');
    }
    if (popoverOpen) {
      renderPopover();
    }
  }

  function exportCustomProjectsJson() {
    const payload = JSON.stringify(customProjects, null, 2);
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    a.href = url;
    a.download = `gemini-projects-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function renderProjectManager() {
    if (!projectManagerEl || !projectManagerOpen) return;
    projectManagerEl.replaceChildren();

    const card = document.createElement('div');
    card.className = 'gaa-pm-card';
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeProjectManager();
      }
    });

    const header = document.createElement('div');
    header.className = 'gaa-pm-header';
    const hTitle = document.createElement('div');
    hTitle.style.cssText = 'font-weight:700;font-size:14px;display:flex;align-items:center;gap:8px;';
    hTitle.textContent = `📁 // 快捷项目路径库（共 ${customProjects.length} 个）`;

    const hOps = document.createElement('div');
    hOps.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;';

    const newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.className = 'gaa-btn active';
    newBtn.textContent = '+ 新建';
    newBtn.addEventListener('click', () => {
      projectManagerEditingId = null;
      renderProjectManager();
    });

    const batchBtn = document.createElement('button');
    batchBtn.type = 'button';
    batchBtn.className = 'gaa-btn';
    batchBtn.textContent = '📋 批量粘贴路径';
    batchBtn.title = '每行粘贴一个本地路径，自动提取末级文件夹名并去重导入';
    batchBtn.addEventListener('click', () => {
      const raw = window.prompt(
        '请粘贴多个项目路径（每行一条，支持 Mac/Linux/Windows 路径），自动取末级目录名：'
      );
      if (!raw) return;
      const lines = raw
        .split(/\r?\n/)
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
      const existing = new Set(customProjects.map((p) => p.path));
      let added = 0;
      for (const p of lines) {
        if (existing.has(p)) continue;
        existing.add(p);
        customProjects.push({
          id: `pj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: extractProjectNameFromPath(p),
          path: p,
          tags: '',
          useCount: 0,
          lastUsedAt: 0,
        });
        added += 1;
      }
      if (added > 0) {
        saveCustomProjects();
        renderProjectManager();
      }
      alert(`已新增 ${added} 个项目路径（重复路径已自动跳过）。`);
    });

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'gaa-btn';
    exportBtn.textContent = '📤 导出';
    exportBtn.addEventListener('click', exportCustomProjectsJson);

    const importInput = document.createElement('input');
    importInput.type = 'file';
    importInput.accept = '.json,application/json';
    importInput.style.display = 'none';
    importInput.addEventListener('change', () => {
      const f = importInput.files && importInput.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result || '[]'));
          if (parsed && !Array.isArray(parsed) && typeof parsed === 'object' && (parsed.prompts || parsed.projects || parsed.settings)) {
            const summary = applyImportedBundleObject(parsed);
            renderProjectManager();
            alert(`已按全套配置包导入：设置 ${summary.settingsApplied} 项，提示词 +${summary.promptsAdded}，路径 +${summary.projectsAdded}`);
            return;
          }
          if (!Array.isArray(parsed)) {
            alert('导入失败：JSON 顶层必须是数组或全套配置对象。');
            return;
          }
          const existing = new Set(customProjects.map((x) => x.path));
          let added = 0;
          for (const item of parsed) {
            if (!item || typeof item.path !== 'string' || !item.path.trim()) continue;
            const pStr = item.path.trim();
            if (existing.has(pStr)) continue;
            existing.add(pStr);
            customProjects.push({
              id: `pj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              name: String(item.name || '').trim() || extractProjectNameFromPath(pStr),
              path: pStr,
              tags: String(item.tags || '').trim(),
              useCount: Number(item.useCount) || 0,
              lastUsedAt: Number(item.lastUsedAt) || 0,
            });
            added += 1;
          }
          saveCustomProjects();
          renderProjectManager();
          alert(`导入完成：新增 ${added} 个路径。`);
        } catch (err) {
          alert(`导入失败：${err?.message || 'JSON 解析错误'}`);
        }
      };
      reader.readAsText(f, 'utf-8');
      importInput.value = '';
    });

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'gaa-btn';
    importBtn.textContent = '📥 导入';
    importBtn.addEventListener('click', () => importInput.click());

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'gaa-btn';
    closeBtn.textContent = '关闭';
    closeBtn.addEventListener('click', closeProjectManager);

    hOps.append(newBtn, batchBtn, exportBtn, importBtn, importInput, closeBtn);
    header.append(hTitle, hOps);
    card.appendChild(header);

    const body = document.createElement('div');
    body.className = 'gaa-pm-body';

    const leftCol = document.createElement('div');
    leftCol.className = 'gaa-pm-col';
    const searchBox = document.createElement('input');
    searchBox.type = 'text';
    searchBox.className = 'gaa-pm-input';
    searchBox.placeholder = '搜索项目名、路径或标签...';
    searchBox.value = projectManagerSearch;
    searchBox.addEventListener('keydown', (e) => e.stopPropagation());

    const listEl = document.createElement('div');
    listEl.className = 'gaa-pm-list';

    const renderList = () => {
      listEl.replaceChildren();
      const items = getFilteredProjects(projectManagerSearch);
      if (items.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = 'padding:24px 10px;text-align:center;color:#9aa0a6;';
        empty.textContent = '暂无项目路径，可在右侧新建或点上方「批量粘贴路径」。';
        listEl.appendChild(empty);
        return;
      }
      for (const item of items) {
        const row = document.createElement('div');
        row.className = `gaa-pm-row ${projectManagerEditingId === item.id ? 'editing' : ''}`;
        const topLine = document.createElement('div');
        topLine.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;';
        const leftHead = document.createElement('div');
        leftHead.style.cssText = 'display:flex;align-items:center;gap:5px;min-width:0;flex-wrap:wrap;';
        const nSpan = document.createElement('span');
        nSpan.style.cssText = 'font-weight:600;color:#e8eaed;';
        nSpan.textContent = item.name;
        leftHead.appendChild(nSpan);
        if (item.tags) {
          const tTag = document.createElement('span');
          tTag.className = 'gaa-pp-tag';
          tTag.textContent = item.tags;
          leftHead.appendChild(tTag);
        }

        const ops = document.createElement('div');
        ops.style.cssText = 'display:flex;align-items:center;gap:4px;flex-shrink:0;';

        const insBtn = document.createElement('button');
        insBtn.type = 'button';
        insBtn.className = 'gaa-icon-btn merged-on';
        insBtn.textContent = '插入';
        insBtn.addEventListener('click', () => {
          closeProjectManager();
          const ed = getEditor();
          if (ed) {
            item.useCount = (Number(item.useCount) || 0) + 1;
            item.lastUsedAt = Date.now();
            saveCustomProjects();
            replaceProjectTriggerInEditor(ed, '', `${settings.projectInsertPrefix || ''}${item.path} `);
          }
        });

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'gaa-icon-btn';
        editBtn.textContent = '✎';
        editBtn.addEventListener('click', () => {
          projectManagerEditingId = item.id;
          renderProjectManager();
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'gaa-icon-btn';
        delBtn.textContent = '×';
        delBtn.addEventListener('click', () => {
          const idx = customProjects.findIndex((x) => x.id === item.id);
          if (idx >= 0) {
            customProjects.splice(idx, 1);
            if (projectManagerEditingId === item.id) projectManagerEditingId = null;
            saveCustomProjects();
            renderProjectManager();
          }
        });

        ops.append(insBtn, editBtn, delBtn);
        topLine.append(leftHead, ops);

        const pDiv = document.createElement('div');
        pDiv.className = 'gaa-pj-path';
        pDiv.textContent = item.path;
        row.append(topLine, pDiv);
        listEl.appendChild(row);
      }
    };

    searchBox.addEventListener('input', () => {
      projectManagerSearch = searchBox.value;
      renderList();
    });
    renderList();
    leftCol.append(searchBox, listEl);

    const rightCol = document.createElement('div');
    rightCol.className = 'gaa-pm-col';
    const editingItem = projectManagerEditingId
      ? customProjects.find((p) => p.id === projectManagerEditingId) || null
      : null;

    const form = document.createElement('div');
    form.className = 'gaa-pm-form';

    const formTitle = document.createElement('div');
    formTitle.style.cssText = 'font-weight:600;color:#81c995;font-size:12px;';
    formTitle.textContent = editingItem ? `编辑路径：${editingItem.name}` : '新增项目路径';

    const pathInput = document.createElement('input');
    pathInput.type = 'text';
    pathInput.className = 'gaa-pm-input';
    pathInput.placeholder = '完整路径（如 ~/projects/my-app 或 D:\\work\\repo）';
    pathInput.value = editingItem ? editingItem.path : '';
    pathInput.addEventListener('keydown', (e) => e.stopPropagation());

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'gaa-pm-input';
    nameInput.placeholder = '简称（留空则自动取路径末级目录名）';
    nameInput.value = editingItem ? editingItem.name : '';
    nameInput.addEventListener('keydown', (e) => e.stopPropagation());

    const tagsInput = document.createElement('input');
    tagsInput.type = 'text';
    tagsInput.className = 'gaa-pm-input';
    tagsInput.placeholder = '标签/别名（可选，如 前端, 论文）';
    tagsInput.value = editingItem ? editingItem.tags || '' : '';
    tagsInput.addEventListener('keydown', (e) => e.stopPropagation());

    const prefixLbl = document.createElement('div');
    prefixLbl.style.cssText = 'font-size:11px;color:#9aa0a6;margin-top:4px;';
    prefixLbl.textContent = '插入前缀（默认「项目路径:」，清空则只插纯路径）：';
    const prefixInput = document.createElement('input');
    prefixInput.type = 'text';
    prefixInput.className = 'gaa-pm-input';
    prefixInput.placeholder = '例如：项目路径: 或留空';
    prefixInput.value = settings.projectInsertPrefix || '';
    prefixInput.addEventListener('keydown', (e) => e.stopPropagation());
    prefixInput.addEventListener('input', () => {
      settings.projectInsertPrefix = prefixInput.value;
      saveSettings();
    });

    const formBtns = document.createElement('div');
    formBtns.style.cssText = 'display:flex;align-items:center;gap:8px;justify-content:flex-end;margin-top:4px;';
    const statusMsg = document.createElement('span');
    statusMsg.style.cssText = 'flex:1;font-size:11px;color:#f28b82;';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'gaa-btn active';
    saveBtn.style.cssText = 'padding:5px 14px;font-weight:600;';
    saveBtn.textContent = editingItem ? '保存修改' : '添加路径';
    saveBtn.addEventListener('click', () => {
      const pathVal = pathInput.value.trim().replace(/^["']|["']$/g, '');
      if (!pathVal) {
        statusMsg.textContent = '请填写项目或目录路径';
        return;
      }
      const nameVal = nameInput.value.trim() || extractProjectNameFromPath(pathVal);
      if (editingItem) {
        editingItem.path = pathVal;
        editingItem.name = nameVal;
        editingItem.tags = tagsInput.value.trim();
      } else {
        customProjects.push({
          id: `pj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: nameVal,
          path: pathVal,
          tags: tagsInput.value.trim(),
          useCount: 0,
          lastUsedAt: 0,
        });
      }
      saveCustomProjects();
      projectManagerEditingId = null;
      renderProjectManager();
    });

    if (editingItem) {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'gaa-btn';
      cancelBtn.textContent = '取消';
      cancelBtn.addEventListener('click', () => {
        projectManagerEditingId = null;
        renderProjectManager();
      });
      formBtns.append(statusMsg, cancelBtn, saveBtn);
    } else {
      formBtns.append(statusMsg, saveBtn);
    }

    const tip = document.createElement('div');
    tip.style.cssText = 'font-size:11px;color:#9aa0a6;line-height:1.5;margin-top:4px;';
    tip.textContent =
      '💡 用法：在输入框任意行首、行中或空格后输入 // + 关键词（如 //paper 或 //plan）即可同时检索路径与快捷提示词并一键插入；输 https:// 网址不会误触发。';

    form.append(formTitle, pathInput, nameInput, tagsInput, prefixLbl, prefixInput, formBtns, tip);
    rightCol.appendChild(form);

    body.append(leftCol, rightCol);
    card.appendChild(body);
    projectManagerEl.appendChild(card);
  }

  function evaluateEditorSlashTrigger(editor, options = {}) {
    const isPassive = Boolean(options.passive);
    if (!settings.projectPickerEnabled || isScriptSubmitting) {
      if (projectPickerOpen) closeProjectPicker(false);
      return;
    }
    if (!editor || !editor.isConnected) {
      if (projectPickerOpen) closeProjectPicker(false);
      return;
    }
    // IME 组词自愈：超时 5s 或收到非组词编辑事件时自动解除卡死状态
    if (projectPickerComposing) {
      if (options.forceClearComposing || Date.now() - projectPickerComposingAt > 5000) {
        projectPickerComposing = false;
      } else if (!projectPickerOpen) {
        return;
      }
    }
    const before = getTextBeforeCaretInEditor(editor);
    if (!isPassive && projectPickerDismissedSig && before !== projectPickerDismissedSig) {
      projectPickerDismissedSig = '';
    }
    const hit = matchSlashTriggerBeforeCaret(before);
    if (!hit) {
      if (!projectPickerComposing && projectPickerOpen) {
        closeProjectPicker(false);
      }
      return;
    }
    if (isPassive && projectPickerDismissedSig && before === projectPickerDismissedSig) {
      return;
    }
    openProjectPicker(editor, hit.query, hit.matchToken);
  }

  function scheduleFocusedEditorSlashCheck(passive = true, delayMs = 24) {
    if (editorMutationCheckTimer) {
      clearTimeout(editorMutationCheckTimer);
    }
    editorMutationCheckTimer = window.setTimeout(() => {
      editorMutationCheckTimer = null;
      if (!settings.projectPickerEnabled || isScriptSubmitting) return;
      const ed =
        resolveActiveOrSelectedEditor() || (projectPickerOpen ? projectPickerEditor : null);
      if (ed && ed.isConnected) {
        evaluateEditorSlashTrigger(ed, { passive });
      }
    }, delayMs);
  }

  function setupProjectPickerListeners() {
    document.addEventListener(
      'compositionstart',
      (e) => {
        const editor = resolveEditorFromEventTarget(e.target);
        if (editor) {
          projectPickerComposing = true;
          projectPickerComposingAt = Date.now();
        }
      },
      true
    );

    const endComposition = (e) => {
      projectPickerComposing = false;
      const editor = resolveEditorFromEventTarget(e?.target) || getEditor();
      if (editor) {
        window.setTimeout(() => evaluateEditorSlashTrigger(editor, { forceClearComposing: true }), 0);
      }
    };
    document.addEventListener('compositionend', endComposition, true);
    document.addEventListener('compositioncancel', endComposition, true);

    // 失焦时重置组词锁，防止组词中途切窗口/失焦后永久卡死；若点击的是面板自身则不误关
    document.addEventListener(
      'focusout',
      (e) => {
        if (projectPickerComposing) {
          projectPickerComposing = false;
        }
        if (!projectPickerOpen) return;
        const rel = e.relatedTarget;
        if (rel && projectPickerEl && projectPickerEl.contains(rel)) {
          return;
        }
      },
      true
    );

    document.addEventListener(
      'focusin',
      (e) => {
        const editor = resolveEditorFromEventTarget(e.target);
        if (editor) {
          projectPickerComposing = false;
          scheduleFocusedEditorSlashCheck(true, 16);
        }
      },
      true
    );

    document.addEventListener(
      'input',
      (e) => {
        const editor = resolveEditorFromEventTarget(e.target);
        if (!editor) return;
        const nonComposingInput =
          e.isComposing === false &&
          (!e.inputType || !String(e.inputType).toLowerCase().includes('composition'));
        projectPickerDismissedSig = '';
        evaluateEditorSlashTrigger(editor, {
          passive: false,
          forceClearComposing: nonComposingInput,
        });
      },
      true
    );

    // 粘贴 / 剪切：兼容 Quill / ProseMirror 拦截 paste 后异步写入 Delta 的场景
    const onClipboardEdit = (e) => {
      const editor = resolveEditorFromEventTarget(e.target) || resolveActiveOrSelectedEditor();
      if (!editor) return;
      projectPickerComposing = false;
      projectPickerDismissedSig = '';
      for (const delay of [0, 45, 140]) {
        window.setTimeout(() => evaluateEditorSlashTrigger(editor, { passive: false }), delay);
      }
    };
    document.addEventListener('paste', onClipboardEdit, true);
    document.addEventListener('cut', onClipboardEdit, true);

    document.addEventListener(
      'keyup',
      (e) => {
        if (
          e.key === 'ArrowDown' ||
          e.key === 'ArrowUp' ||
          e.key === 'Enter' ||
          e.key === 'Tab' ||
          e.key === 'Escape' ||
          e.key === 'Shift' ||
          e.key === 'Control' ||
          e.key === 'Alt' ||
          e.key === 'Meta'
        ) {
          return;
        }
        const editor = resolveEditorFromEventTarget(e.target);
        if (!editor) return;
        const isNavKey =
          e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End';
        evaluateEditorSlashTrigger(editor, {
          passive: isNavKey,
          forceClearComposing: e.isComposing === false && e.keyCode !== 229,
        });
      },
      true
    );

    // 光标点击移动或回退到已有 //token 末尾时自动响应
    document.addEventListener('selectionchange', () => {
      if (!settings.projectPickerEnabled || isScriptSubmitting || projectPickerComposing) return;
      const activeEd = resolveActiveOrSelectedEditor();
      if (!activeEd) return;
      scheduleFocusedEditorSlashCheck(true, 28);
    });

    document.addEventListener(
      'keydown',
      (e) => {
        if (!projectPickerOpen) return;
        if (e.isComposing || e.keyCode === 229) return;
        const entries = getCombinedSlashEntries(projectPickerQuery);
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (projectPickerEditor) {
            projectPickerDismissedSig = getTextBeforeCaretInEditor(projectPickerEditor);
          }
          closeProjectPicker(true);
          return;
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          if (entries.length > 0) {
            projectPickerActiveIdx = (projectPickerActiveIdx + 1) % entries.length;
            renderProjectPicker();
          }
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          if (entries.length > 0) {
            projectPickerActiveIdx = (projectPickerActiveIdx - 1 + entries.length) % entries.length;
            renderProjectPicker();
          }
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          if (entries.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            if (typeof e.stopImmediatePropagation === 'function') {
              e.stopImmediatePropagation();
            }
            const chosen = entries[projectPickerActiveIdx] || entries[0];
            const forceSend = e.key === 'Enter' && e.shiftKey ? true : e.key === 'Tab' ? false : undefined;
            selectSlashEntry(chosen, forceSend);
          }
        }
      },
      true
    );

    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_PROJECTS_KEY) {
        loadCustomProjects();
        if (projectPickerOpen) renderProjectPicker();
        if (projectManagerOpen) renderProjectManager();
      }
      if (e.key === STORAGE_PROMPTS_KEY) {
        loadCustomPrompts();
        if (projectPickerOpen) renderProjectPicker();
      }
    });
  }

  let lastLowFreqScanAt = 0;

  function scan() {
    scanScheduled = false;
    const now = Date.now();
    const runLowFreq = now - lastLowFreqScanAt >= LOW_FREQ_SCAN_INTERVAL_MS;
    if (runLowFreq) {
      lastLowFreqScanAt = now;
    }
    onRouteChange();
    if (runLowFreq) {
      applyCompactTheme();
      ensureTaskModeOnNewChat();
      dismissAnnouncements();
      if (isGenerating()) {
        const activeCid = extractConversationIdFromPath(location.pathname);
        if (activeCid) {
          unmuteFlagConv(activeCid);
        }
      }
    }
    collectConfirmationContainers().forEach(handleCard);
    flushStuckApprovalInput();
    if (runLowFreq) {
      checkSidebarApprovalFlags();
    }
    checkQueueDispatch();
    checkAutoContinue();
    if (runLowFreq) {
      checkAutoCloseHandledTab();
    }
    renderQueueDock();
    updateBadge();
    updateTabTitle();
  }

  function scheduleScan() {
    if (scanScheduled || scanThrottleTimer) {
      return;
    }
    scanScheduled = true;
    scanThrottleTimer = window.setTimeout(() => {
      scanThrottleTimer = null;
      scan();
    }, SCAN_THROTTLE_MS);
  }

  function startBackgroundHeartbeat() {
    let fallbackTimer = null;
    const startFallback = () => {
      if (!fallbackTimer) {
        fallbackTimer = window.setInterval(() => {
          scan();
          broadcastTabState();
        }, FALLBACK_POLL_MS);
      }
    };
    try {
      const workerCode = `setInterval(() => postMessage('tick'), ${FALLBACK_POLL_MS});`;
      const blob = new Blob([workerCode], { type: 'application/javascript' });
      const worker = new Worker(URL.createObjectURL(blob));
      worker.onmessage = () => {
        scan();
        broadcastTabState();
      };
      worker.onerror = startFallback;
    } catch (_) {
      startFallback();
    }
  }

  // ==================== 启动入口 ====================
  initQuotaMonitor();
  loadCustomPrompts();
  loadCustomProjects();
  loadQueueForCurrentChat();
  installRouteWatcher();
  setupQueueInputInterception();
  setupPromptMenuListeners();
  setupProjectPickerListeners();
  initTabChannel();
  markInjected();

  // 记录用户主动输入时间，彻底隔离输入框打字过程（防打“继续”等词时误判乱跳）
  const markUserTyping = (e) => {
    if (isScriptSubmitting || (e && e.isTrusted === false)) {
      return;
    }
    const editor = resolveEditorFromEventTarget(e?.target) || getEditor();
    if (!editor) {
      return;
    }
    const t = e?.target;
    if (t && (t === editor || editor.contains(t))) {
      lastUserInputAt = Date.now();
      if (pendingContinueTimer) {
        clearTimeout(pendingContinueTimer);
        pendingContinueTimer = null;
      }
    }
  };
  document.addEventListener('input', markUserTyping, true);
  document.addEventListener('keydown', markUserTyping, true);
  document.addEventListener('compositionstart', markUserTyping, true);
  document.addEventListener('compositionend', markUserTyping, true);

  document.addEventListener('click', (e) => {
    const closeBtn = e.target?.closest?.('button[aria-label="Close sidebar"], button[aria-label*="收起侧边栏"]');
    if (closeBtn) {
      userClosedSidebar = true;
    }
    // 用户手动点击「对话」模式时，尊重用户选择，本次新对话不再自动切回「任务」
    const segBtn = e.target?.closest?.('button.gem-segmented-button-action');
    if (segBtn && e.isTrusted) {
      const segTxt = normalizeText(segBtn).toLowerCase();
      if (segTxt === '对话' || segTxt === 'chat') {
        taskModeAppliedForSession = true;
        cachedEditorEl = null;
      }
    }
    // 用户点击「发起新对话」按钮时，重置任务模式标记与编辑器缓存
    const newChatBtn = e.target?.closest?.(
      'a[aria-label*="新对话"], button[aria-label*="新对话"], a[aria-label*="New chat" i], button[aria-label*="New chat" i], [data-test-id="new-chat-button"]'
    );
    if (newChatBtn && e.isTrusted) {
      taskModeAppliedForSession = false;
      cachedEditorEl = null;
    }
    if (popoverOpen && popoverEl && badgeBtn && !popoverEl.contains(e.target) && !badgeBtn.contains(e.target)) {
      popoverOpen = false;
      popoverEl.classList.remove('open');
      badgeBtn.classList.remove('active');
    }
    if (
      quotaPopoverOpen &&
      quotaPopoverEl &&
      !quotaPopoverEl.contains(e.target) &&
      !(quota5hRingBtn && quota5hRingBtn.contains(e.target)) &&
      !(quotaWeekRingBtn && quotaWeekRingBtn.contains(e.target))
    ) {
      closeQuotaPopover();
    }
    const clickedInComposer = Boolean(
      resolveEditorFromEventTarget(e.target) ||
        (e.target?.closest?.(COMPOSER_ROOT_SELECTOR) && !e.target?.closest?.('button, a, [role="button"]'))
    );
    if (
      promptPickerOpen &&
      promptPickerEl &&
      !promptPickerEl.contains(e.target) &&
      !(popoverEl && popoverEl.contains(e.target)) &&
      !clickedInComposer
    ) {
      closePromptPicker(false);
    }
    if (
      projectPickerOpen &&
      projectPickerEl &&
      !projectPickerEl.contains(e.target) &&
      !(popoverEl && popoverEl.contains(e.target)) &&
      !clickedInComposer
    ) {
      closeProjectPicker(false);
    }
  });
  window.addEventListener('resize', () => {
    positionQueueDock();
    positionPromptPicker();
    positionProjectPicker();
    applyEdgeDockY(document.getElementById('gemini-aa-edge-dock'));
  });

  const observer = new MutationObserver((mutations) => {
    let hasExternalMutation = false;
    let hasEditorInternalMutation = false;
    for (const m of mutations) {
      const t = m.target;
      if (uiRoot && uiRoot.contains(t)) continue;
      const el = t && t.nodeType === 1 ? t : t?.parentElement;
      if (el && el.closest && el.closest('rich-textarea, .ql-editor, .ProseMirror')) {
        hasEditorInternalMutation = true;
        continue;
      }
      hasExternalMutation = true;
    }
    if (hasEditorInternalMutation && !isScriptSubmitting) {
      scheduleFocusedEditorSlashCheck(true, 30);
    }
    if (hasExternalMutation) {
      scheduleScan();
    }
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['disabled', 'aria-disabled', 'inert', 'class', 'aria-busy'],
  });

  startBackgroundHeartbeat();
  document.addEventListener('visibilitychange', scan);
  document.addEventListener('resume', scan);
  window.addEventListener('focus', scan);
  window.addEventListener('pageshow', scan);
  scan();

  console.info(`[Gemini Auto Allow] v${SCRIPT_VERSION} 已启动（自动审批 + 消息排队 + 多标签总览）`);
})();
