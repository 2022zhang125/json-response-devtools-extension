const layoutEl = document.getElementById("layout");
const requestListEl = document.getElementById("requestList");
const resizeHandleEl = document.getElementById("resizeHandle");
const collapseSidebarBtn = document.getElementById("collapseSidebarBtn");
const expandSidebarBtn = document.getElementById("expandSidebarBtn");
const clearRequestsBtn = document.getElementById("clearRequestsBtn");
// 导航时是否保留日志，由 DevTools 会话维护实际状态。
const keepLogCheckbox = document.getElementById("keepLogCheckbox");
const jsonViewerEl = document.getElementById("jsonViewer");
const requestViewerEl = document.getElementById("requestViewer");
const tabResponseBtn = document.getElementById("tabResponse");
const tabRequestBtn = document.getElementById("tabRequest");
const searchInputEl = document.getElementById("searchInput");
const searchCountEl = document.getElementById("searchCount");
const requestFilterCountEl = document.getElementById("requestFilterCount");
const searchScopeStatusEl = document.getElementById("searchScopeStatus");
// 请求计数、空状态与当前接口摘要随列表和选中项同步。
const requestTotalCountEl = document.getElementById("requestTotalCount");
const requestFooterCountEl = document.getElementById("requestFooterCount");
const requestListPlaceholderEl = document.getElementById("requestListPlaceholder");
const activeRequestMethodEl = document.getElementById("activeRequestMethod");
const activeRequestPathEl = document.getElementById("activeRequestPath");
const activeRequestStatusEl = document.getElementById("activeRequestStatus");
const viewerWelcomeTemplate = jsonViewerEl.querySelector(".viewer-welcome").cloneNode(true);
const prevBtn = document.getElementById("prevBtn");
const nextBtn = document.getElementById("nextBtn");
const toastEl = document.getElementById("toast");
const contextBannerEl = document.getElementById("contextBanner");
const pageCaptureStatusEl = document.getElementById("pageCaptureStatus");
let pageCaptureEnabled = false;
let activePagePlaintext = null;

const searchCaseSensitiveBtn = document.getElementById(
  "searchCaseSensitiveBtn",
);
const searchWholeWordBtn = document.getElementById("searchWholeWordBtn");
const searchRegexBtn = document.getElementById("searchRegexBtn");

let activeTab = "response"; // "response" | "request"

const requests = [];

// Must match MAX_REQUESTS in devtools.js — both sides trim independently so the
// list and the capture buffer stay in step without extra messages.
const MAX_REQUESTS = 300;

let activeRequest = null;
let activeJsonText = "";
let activeProcessedData = null;

// 点击接口名跳转 Swagger 的开关，默认开启
let isJumpEnabled =
  localStorage.getItem(CONFIG.STORAGE_KEYS.JUMP_ENABLED) !== "false";

let searchText = "";
let searchMatches = [];
let currentMatchIndex = -1;
let searchCaseSensitive = false;
let searchWholeWord = false;
let searchUseRegex = false;

// 首次搜索才建立全文索引；只缓存可搜索文本，不生成其他接口的 JSON 树。
const requestSearchIndex = new Map();
const MAX_SEARCH_INDEX_BYTES = 64 * 1024 * 1024;
let searchIndexBytes = 0;
let searchIndexRequested = false;
let isSearchIndexLoading = false;
let isSearchFilterScheduled = false;

// 缓存以单次请求的业务 ID 为键；相同 URL 的不同请求互不复用解密结果。
const processedRequestCache = new Map();
const MAX_PROCESSED_CACHE_BYTES = 64 * 1024 * 1024;
let processedCacheBytes = 0;

// Set once the extension context this panel runs in is torn down (reload /
// update) — see the context-loss section below. Declared here rather than next
// to that section because the setup calls below run at module top level and
// would hit the temporal dead zone of a `let` declared later in the file.
let isContextLost = false;
let updateCheckIntervalId = 0;

// Declared up here, not next to the sidebar functions further down: the
// applySidebarState() call below runs at module top level and would hit the
// temporal dead zone of a const declared later in the file.
const SIDEBAR_MAX_WIDTH = 720;

// The panel tracks the cursor all the way down to zero while dragging, with no
// snapping en route. The decision happens on mouse-up: released below this mark
// it animates shut into the same collapsed state the ‹ button produces, released
// anywhere above it it simply stays where it was let go. Doubles as the floor for
// a stored width, so a deliberately narrow panel survives a reload.
const SIDEBAR_COLLAPSE_AT = 120;

let sidebarWidth =
  Number(localStorage.getItem(CONFIG.STORAGE_KEYS.SIDEBAR_WIDTH)) || 320;
let isSidebarCollapsed =
  localStorage.getItem(CONFIG.STORAGE_KEYS.SIDEBAR_COLLAPSED) === "true";

applySidebarState();
setupSidebarResize();
setupSidebarCollapse();
updateSearchButtons();
setupClearRequests();
setupSearchToggleButtons();
setupTabs();
setupCopyDelegation();
setupUpdateCheck();

// Re-sync prefix config to devtools.js whenever settings are saved in options page
window.addEventListener("storage", (event) => {
  // 解密配置变化才清除派生结果；路径与 Swagger 配置不影响已有明文。
  const decryptChanged = [CONFIG.STORAGE_KEYS.DECRYPT_ENABLED, CONFIG.STORAGE_KEYS.DECRYPT_CONFIGS,
    CONFIG.STORAGE_KEYS.DECRYPT_FIELD, CONFIG.STORAGE_KEYS.DECRYPT_KEY,
    CONFIG.STORAGE_KEYS.DECRYPT_ALGORITHM].includes(event.key);
  if (decryptChanged) clearProcessedRequestCache();
  if (
    event.key === CONFIG.STORAGE_KEYS.SWAGGER_CONFIGS ||
    event.key === CONFIG.STORAGE_KEYS.API_PREFIX_STRIP ||
    event.key === CONFIG.STORAGE_KEYS.DECRYPT_ENABLED ||
    event.key === CONFIG.STORAGE_KEYS.DECRYPT_CONFIGS ||
    event.key === CONFIG.STORAGE_KEYS.DECRYPT_FIELD ||
    event.key === CONFIG.STORAGE_KEYS.DECRYPT_KEY ||
    event.key === CONFIG.STORAGE_KEYS.DECRYPT_ALGORITHM
  ) {
    syncConfigToDevtools();
    refreshRequestSearchIndex();
    if (decryptChanged && activeRequest) loadRequestContent(activeRequest);
  }

  if (event.key === CONFIG.STORAGE_KEYS.JUMP_ENABLED) {
    isJumpEnabled = event.newValue !== "false";
    applyJumpStateToList();
  }
});

// ── Extension context loss ────────────────────────────────────────────────────
// Reloading or updating the extension tears down the context this panel runs in
// while the DevTools window stays open. Every chrome.* call then throws
// "Extension context invalidated" and the port to devtools.js is already dead,
// so nothing the panel does can bring it back — only reopening DevTools can.
// Left unguarded, each call site threw that straight into the DevTools console
// with no hint of what it meant. Now the first failure flips the panel into a
// clearly labelled dead state and every later call is a no-op.

function isContextAlive() {
  try {
    return Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

function markContextLost() {
  if (isContextLost) {
    return;
  }

  isContextLost = true;
  keepLogCheckbox.disabled = true;
  contextBannerEl.classList.remove("hidden");
  window.clearInterval(updateCheckIntervalId);
}

// Both of these mean the same thing here: the plumbing this panel was built on
// is gone for good. Anything else is a real bug and must keep propagating.
function isDeadContextError(error) {
  const text = String(error?.message || error);

  return (
    text.includes("Extension context invalidated") ||
    text.includes("disconnected port")
  );
}

// Sole entry point for chrome.* calls from the panel. Returns undefined once the
// context is gone, so callers fall through to their own "nothing happened" path.
function withContext(action) {
  if (isContextLost) {
    return undefined;
  }

  if (!isContextAlive()) {
    markContextLost();
    return undefined;
  }

  try {
    return action();
  } catch (error) {
    if (isDeadContextError(error)) {
      markContextLost();
      return undefined;
    }

    throw error;
  }
}

const port =
  withContext(() =>
    chrome.runtime.connect({
      name: "json-response-panel",
    }),
  ) || null;

// The port only ever drops when the extension context or the DevTools page goes
// away — either way this panel is finished, and the banner says so.
port?.onDisconnect.addListener(() => {
  withContext(() => void chrome.runtime.lastError);
  markContextLost();
});

// Send current prefix config to devtools.js so it can filter captured requests
function syncConfigToDevtools() {
  postToDevtools({
    type: "sync-config",
    prefixes: getAllPrefixList(),
  });
}

function postToDevtools(message) {
  withContext(() => port?.postMessage(message));
}

// 只切换后续导航的清理行为，不立即删除现有记录。
keepLogCheckbox.addEventListener("change", () => {
  postToDevtools({ type: "set-keep-log", enabled: keepLogCheckbox.checked });
});

function updatePageCaptureStatus(enabled, error, waiting = false) {
  const changed = pageCaptureEnabled !== enabled;
  pageCaptureEnabled = enabled;
  pageCaptureStatusEl.textContent =
    error ||
    (enabled
      ? "RSA + AES 自动捕获已连接，无需配置密钥。"
      : waiting
        ? "正在等待开发页面的加密模块，加载后将自动连接。"
        : "");
  if (!enabled) {
    activePagePlaintext = null;
  }
  if (changed && activeRequest) loadRequestContent(activeRequest);
}

port?.onMessage.addListener((message) => {
  if (message.type === "init-requests") {
    keepLogCheckbox.checked = !!message.keepLog;
    updatePageCaptureStatus(!!message.pageCaptureEnabled);
    requests.length = 0;
    requests.push(...message.requests.slice(-MAX_REQUESTS));
    syncConfigToDevtools();
    renderRequestList();

    return;
  }

  if (message.type === "keep-log-changed") {
    keepLogCheckbox.checked = message.enabled;
    return;
  }

  if (message.type === "page-capture-status") {
    updatePageCaptureStatus(!!message.enabled, message.error, message.waiting);
    return;
  }

  if (message.type === "request-added") {
    addRequest(message.request);
    return;
  }

  if (message.type === "request-search-content") {
    updateRequestSearchIndex(message);
    return;
  }

  if (message.type === "search-content-ready") {
    isSearchIndexLoading = false;
    applyRequestFilter();
    return;
  }

  if (message.type === "request-plaintext") {
    if (
      pageCaptureEnabled &&
      activeRequest?.id === message.id &&
      message.plaintext
    ) {
      activePagePlaintext = {
        ...(activePagePlaintext?.id === message.id ? activePagePlaintext : {}),
        ...message.plaintext,
        id: message.id,
      };
      renderRequestViewer(activeRequest);
      refreshSearchMatches(false);
    }
    return;
  }

  // Reply to an on-demand body fetch. Only the active row consumes the result;
  // response text is not retained on the request record.
  if (message.type === "request-content") {
    const record = requests.find((item) => item.id === message.id);

    if (!record || activeRequest !== record) {
      return;
    }

    if (message.ok) {
      // 历史明文属于该请求，不依赖新页面当前是否已连接捕获。
      if (message.plaintext) {
        activePagePlaintext = { id: record.id, ...message.plaintext };
      }
      renderRequestViewer(record);
      renderResponseBody(record, message.content);
      if (pageCaptureEnabled) {
        pageCaptureStatusEl.textContent = typeof activePagePlaintext?.responseText === "string"
          ? "已匹配本次请求的页面明文。"
          : typeof activePagePlaintext?.requestText === "string"
            ? "已捕获请求明文，响应尚未成功解密：请检查响应格式，稍后重新选择该请求可重试。"
          : "本次请求未捕获明文：连接前或超出缓存限制的记录仍显示原始内容，可重新发起请求。";
      }
    } else if (message.reason === "oversized") {
      showViewerMessage("响应体过大，已跳过捕获（> 5 MB）。");
    } else {
      showViewerMessage(getContentErrorText(message.reason));
    }

    return;
  }

  if (message.type === "requests-cleared") {
    clearRequestsLocal();
  }
});

// Sliding indicator bar
const indicatorEl = document.createElement("div");
indicatorEl.className = "request-list-indicator hidden";
indicatorEl.style.opacity = "0";
requestListEl.appendChild(indicatorEl);
setupRequestListResize();

/** 侧栏缩放会改变行高，列表重新布局后同步更新选中条的位置。 */
function setupRequestListResize() {
  // 监听列表容器尺寸，不在每次鼠标移动或滚动时遍历请求行。
  const observer = new ResizeObserver(() => {
    moveIndicatorTo(findRequestItemEl(activeRequest));
  });
  observer.observe(requestListEl);
}

function moveIndicatorTo(itemEl) {
  // 透明的绝对定位元素仍会扩大滚动范围；没有选中项时必须退出布局。
  indicatorEl.classList.toggle("hidden", !itemEl);
  if (!itemEl) {
    indicatorEl.style.opacity = "0";
    return;
  }
  indicatorEl.style.opacity = "1";
  indicatorEl.style.top = `${itemEl.offsetTop}px`;
  indicatorEl.style.height = `${itemEl.offsetHeight}px`;
}

// ── Request list filtering ────────────────────────────────────────────────────
// 搜索同时检查所有接口的元数据、参数和响应全文；详情区继续高亮当前内容。
// 两处共用 Aa / 全词 / .* 规则，未选中接口也参与匹配。

const filterEmptyEl = document.createElement("div");
filterEmptyEl.className = "request-list-empty hidden";
filterEmptyEl.textContent = "未找到匹配内容的接口";
requestListEl.appendChild(filterEmptyEl);

// Last pattern that actually compiled. In .* mode a half-typed regex — an
// unclosed "(", a trailing "\" — makes buildSearchRegex() return null; treating
// that as "not filtering" dumps every row back into the list mid-keystroke, so
// the previous good pattern holds until the new one parses.
let lastValidFilterRegex = null;

/** 首次搜索订阅已有内容，之后由 DevTools 推送新增或更新的缓存。 */
function ensureRequestSearchIndex() {
  // 订阅只发送一次，输入变化使用本地索引，不重复读取或传输响应体。
  if (searchIndexRequested || isContextLost || !port) return;
  searchIndexRequested = true;
  isSearchIndexLoading = true;
  postToDevtools({ type: "subscribe-search-content" });
}

/** 解密配置变化后重建索引，使搜索内容与当前展示规则保持一致。 */
function refreshRequestSearchIndex() {
  // 清除旧文本后按需重新订阅快照，不修改当前接口身份。
  requestSearchIndex.clear();
  searchIndexBytes = 0;
  searchIndexRequested = false;
  isSearchIndexLoading = false;
  applyRequestFilter(true);
}

/** 获取本次请求的参数明文，重复查看、搜索与复制均复用同一份结果。 */
function getProcessedRequestData(request, plaintext = activePagePlaintext) {
  // 参数源属于当前业务 ID，原文或该条捕获明文变化时才重新计算。
  const entry = getProcessedRequestEntry(request, plaintext);
  const source = request.requestBody || "";
  if (entry.payloadReady && entry.payloadSource === source) return entry.payload;
  entry.payload = tryDecryptPayload(JSON.parse(source), request, entry.plaintext);
  entry.payloadSource = source;
  entry.payloadReady = true;
  retainProcessedRequestEntry(entry);
  return entry.payload;
}

/** 获取本次请求的响应明文，不因选择其他请求或切换标签再次解密。 */
function getProcessedResponseData(request, text, plaintext = activePagePlaintext) {
  // 比较正文用于识别缓存内容本身，并非判断异步响应的新旧顺序。
  const entry = getProcessedRequestEntry(request, plaintext);
  if (entry.responseReady && entry.responseSource === text) return entry.response;
  entry.response = tryDecryptFields(JSON.parse(text), request, entry.plaintext);
  entry.responseSource = text;
  entry.responseReady = true;
  retainProcessedRequestEntry(entry);
  return entry.response;
}

/** 读取一条记录的缓存，仅补齐该条请求新到达的捕获明文。 */
function getProcessedRequestEntry(request, plaintext) {
  // 1. 每个业务 ID 持有独立的请求与响应缓存，访问时移动到最近使用位置。
  let entry = processedRequestCache.get(request.id);
  if (!entry) entry = { bytes: 0, plaintext: { id: request.id }, payloadReady: false, responseReady: false };
  processedRequestCache.delete(request.id);
  processedRequestCache.set(request.id, entry);

  // 2. 缺少新明文时保留本次已捕获结果，导航后的历史记录仍可复用。
  if (plaintext?.id !== request.id) return entry;
  if (typeof plaintext.requestText === "string" && plaintext.requestText !== entry.plaintext.requestText) {
    entry.plaintext.requestText = plaintext.requestText;
    entry.payloadReady = false;
  }

  // 3. 响应明文变化只失效响应部分，不清除其他请求或已完成的参数缓存。
  if (typeof plaintext.responseText === "string" && plaintext.responseText !== entry.plaintext.responseText) {
    entry.plaintext.responseText = plaintext.responseText;
    entry.responseReady = false;
  }
  return entry;
}

/** 限制解密缓存大小，避免长期调试时保留无限增长的派生对象。 */
function retainProcessedRequestEntry(entry) {
  // 字符串长度用于保守估算正文和 JSON 结果的内存；淘汰仅影响对应记录。
  processedCacheBytes -= entry.bytes;
  entry.bytes = ((entry.payloadSource?.length || 0) + (entry.responseSource?.length || 0)
    + (entry.payloadReady ? JSON.stringify(entry.payload).length : 0)
    + (entry.responseReady ? JSON.stringify(entry.response).length : 0)
    + (entry.plaintext.requestText?.length || 0) + (entry.plaintext.responseText?.length || 0)) * 2;
  processedCacheBytes += entry.bytes;
  for (const key of processedRequestCache.keys()) {
    if (processedCacheBytes <= MAX_PROCESSED_CACHE_BYTES) break;
    clearProcessedRequestCache(key);
  }
}

/** 按记录释放缓存；未指定 ID 时用于清空列表或切换解密配置。 */
function clearProcessedRequestCache(id) {
  if (id === undefined) {
    processedRequestCache.clear();
    processedCacheBytes = 0;
    return;
  }
  // 删除不存在的记录无需改变总量。
  const entry = processedRequestCache.get(id);
  if (!entry) return;
  processedCacheBytes -= entry.bytes;
  processedRequestCache.delete(id);
}

/** 序列化展示数据时还原解密字段名，支持按用户看到的字段进行全词搜索。 */
function stringifySearchValue(value) {
  // 仅重命名展示用的 __dec__ 前缀，原值和数组顺序保持不变。
  return JSON.stringify(value, (key, item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).map(([name, field]) => [
      name.startsWith("__dec__") ? name.slice(7) : name, field,
    ]));
  });
}

/** 为单个接口提取解密后的参数与响应，不依赖当前选中接口的明文。 */
function buildRequestSearchText(request, content, plaintext) {
  // 1. 明文与消息中的业务 ID 绑定，避免跨接口使用捕获结果。
  const capture = plaintext ? { ...plaintext, id: request.id } : null;
  const parts = [];

  // 2. 请求参数复用详情页的解密优先级，非 JSON 参数保留原始文本。
  if (request.requestBody) {
    try {
      parts.push(stringifySearchValue(getProcessedRequestData(request, capture)));
    } catch {
      parts.push(request.requestBody);
    }
  } else if (typeof plaintext?.requestText === "string") {
    parts.push(plaintext.requestText);
  }

  // 3. 响应保持 JSON 根节点的 0、false、null；无法解析时仍可搜索原始文本。
  if (typeof content === "string") {
    try {
      parts.push(stringifySearchValue(getProcessedResponseData(request, content, capture)));
    } catch {
      parts.push(content);
    }
  } else if (typeof plaintext?.responseText === "string") {
    parts.push(plaintext.responseText);
  }
  return parts.join("\n");
}

/** 输入或匹配模式变化时，统一重新计算已有全文的命中结果。 */
function refreshSearchContentMatches(regex) {
  // 每份大文本仅在关键词改变时扫描一次，行切换和新响应不会重复扫描全部正文。
  for (const entry of requestSearchIndex.values()) {
    entry.matched = !!regex && testFilterRegex(regex, entry.text);
  }
}

/** 接收一个接口的可搜索内容，并以有限内存保留最近的索引。 */
function updateRequestSearchIndex(message) {
  // 1. 清空或淘汰后的业务 ID 不再入索引，不恢复已删除的记录。
  const request = requests.find((item) => item.id === message.id);
  if (!request) return;
  if (message.reason) clearProcessedRequestCache(message.id);
  const previous = requestSearchIndex.get(message.id);
  if (previous) searchIndexBytes -= previous.bytes;
  requestSearchIndex.delete(message.id);

  // 2. 仅处理本条新增正文，元数据仍可在正文不可用时参与匹配。
  const text = buildRequestSearchText(request, message.content, message.plaintext);
  const entry = {
    text, bytes: text.length * 2, reason: message.reason || "",
    matched: !!searchText.trim() && testFilterRegex(lastValidFilterRegex, text),
  };
  requestSearchIndex.set(message.id, entry);
  searchIndexBytes += entry.bytes;

  // 3. 索引与响应缓存一样受大小限制；被淘汰的正文明确标记为不可搜索。
  for (const indexed of requestSearchIndex.values()) {
    if (searchIndexBytes <= MAX_SEARCH_INDEX_BYTES) break;
    searchIndexBytes -= indexed.bytes;
    indexed.text = "";
    indexed.bytes = 0;
    indexed.matched = false;
    indexed.reason = "index-limit";
  }

  // 同一批缓存消息合并为一次列表更新，避免每条正文都遍历全部 DOM。
  if (!isSearchFilterScheduled) {
    isSearchFilterScheduled = true;
    window.setTimeout(() => {
      isSearchFilterScheduled = false;
      applyRequestFilter();
    }, 0);
  }
}

/** 搜索范围与不完整响应明确展示，避免把无法读取误认为没有匹配。 */
function updateSearchScopeStatus(isFiltering, visible) {
  searchScopeStatusEl.classList.toggle("hidden", !isFiltering);
  if (!isFiltering) return;
  const unavailable = requests.filter((request) => {
    const entry = requestSearchIndex.get(request.id);
    return !request.canceled && (!entry || !!entry.reason);
  }).length;
  searchScopeStatusEl.textContent = isSearchIndexLoading ? "正在搜索全部接口…"
    : `命中 ${visible} 个接口${unavailable ? ` · ${unavailable} 条响应暂不可搜索` : ""}`;
  searchScopeStatusEl.title = unavailable
    ? "已搜索接口路径、请求参数和可用响应；超大、尚未缓存或已淘汰的响应无法全文搜索。"
    : "已搜索全部接口的路径、请求参数和响应内容。";
}

/** 按元数据和全文命中过滤列表；切换请求时复用已有全文匹配结果。 */
function applyRequestFilter(refreshContent = false) {
  const query = searchText.trim();
  const isFiltering = Boolean(query);

  if (!isFiltering) {
    lastValidFilterRegex = null;
  } else {
    lastValidFilterRegex = buildSearchRegex(query) || lastValidFilterRegex;
  }

  const regex = isFiltering ? lastValidFilterRegex : null;
  if (refreshContent) refreshSearchContentMatches(regex);
  if (isFiltering && regex) ensureRequestSearchIndex();

  let visible = 0;
  let total = 0;

  for (const el of requestListEl.children) {
    if (!el.__request) {
      continue;
    }

    total++;

    const matched = !isFiltering || matchesRequestFilter(el, regex);

    // The selected row is never hidden — searching for a value that only exists
    // in the response body must not yank away the row being read. It is dimmed
    // and labelled instead, so it can't be read as a filter hit, and it doesn't
    // count towards the visible tally.
    const pinned = !matched && el.__request === activeRequest;

    el.classList.toggle("request-item--filtered", !matched && !pinned);
    el.classList.toggle("request-item--pinned", pinned);

    if (matched) {
      visible++;
    }
  }

  updateRequestFilterCount(isFiltering, visible, total);
  updateSearchScopeStatus(isFiltering, visible);
  filterEmptyEl.classList.toggle("hidden", !isFiltering || visible > 0 || isSearchIndexLoading);

  // Hidden rows change every offsetTop below them.
  moveIndicatorTo(findRequestItemEl(activeRequest));
}

// 元数据不依赖响应缓存；全文命中由索引提供，因此无需先点击该接口。
function matchesRequestFilter(el, regex) {
  if (!regex) {
    return true;
  }

  return (
    testFilterRegex(regex, el.__apiPath) || testFilterRegex(regex, el.__rawPath) ||
    testFilterRegex(regex, el.__request.url) || testFilterRegex(regex, el.__request.requestBody) ||
    testFilterRegex(regex, getRequestStatusText(el.__request)) ||
    (el.__request.requestHeaders || []).some(({ name, value }) =>
      testFilterRegex(regex, name) || testFilterRegex(regex, value)) ||
    !!requestSearchIndex.get(el.__request.id)?.matched
  );
}

function testFilterRegex(regex, text) {
  if (!regex || !text) {
    return false;
  }

  // buildSearchRegex() returns a /g/ regex, whose test() is stateful.
  regex.lastIndex = 0;

  return regex.test(text);
}

function updateRequestFilterCount(isFiltering, visible, total) {
  // 过滤计数与总数分别展示，空列表占位仅在没有任何请求时出现。
  requestFilterCountEl.classList.toggle("hidden", !isFiltering);
  requestFilterCountEl.textContent = isFiltering ? `${visible} / ${total}` : "";
  requestTotalCountEl.textContent = total;
  requestFooterCountEl.textContent = isFiltering
    ? `${visible} / ${total} 个请求`
    : `${total} 个请求`;
  requestListPlaceholderEl.classList.toggle("hidden", total > 0);
}

function findRequestItemEl(request) {
  if (!request) {
    return null;
  }

  for (const el of requestListEl.children) {
    if (el.__request === request) {
      return el;
    }
  }

  return null;
}

// Full rebuild — only used when the panel first receives the backlog.
function renderRequestList() {
  for (const el of [...requestListEl.children]) {
    if (el.__request) {
      el.remove();
    }
  }

  const fragment = document.createDocumentFragment();

  requests.forEach((request, index) => {
    const item = buildRequestItem(request);
    item.style.animationDelay = `${Math.min(index * 18, 120)}ms`;
    item.classList.add("request-item--enter");
    item.classList.toggle("is-active", request === activeRequest);
    fragment.appendChild(item);
  });

  requestListEl.appendChild(fragment);

  // Re-applies any active filter and syncs the indicator to the active item
  // (handles init & restore).
  applyRequestFilter();
}

// Incremental append — a new request only ever adds one row, so there is no
// reason to walk and rebuild the whole list.
function addRequest(request) {
  requests.push(request);

  const item = buildRequestItem(request);
  item.classList.add("request-item--enter");
  requestListEl.appendChild(item);

  // Keep the DOM and the backing array trimmed together.
  while (requests.length > MAX_REQUESTS) {
    const dropped = requests.shift();
    findRequestItemEl(dropped)?.remove();
    const indexed = requestSearchIndex.get(dropped.id);
    if (indexed) searchIndexBytes -= indexed.bytes;
    requestSearchIndex.delete(dropped.id);
    clearProcessedRequestCache(dropped.id);

    if (activeRequest === dropped) {
      activeRequest = null;
      moveIndicatorTo(null);
    }
  }

  // Only worth a pass when a filter is actually narrowing the list.
  if (searchText.trim()) {
    applyRequestFilter();
  } else {
    updateRequestFilterCount(false, requests.length, requests.length);
  }
}

function buildRequestItem(request) {
  const item = document.createElement("div");
  item.className = "request-item";
  item.classList.toggle("request-item--canceled", !!request.canceled);
  item.__request = request;
  // 整行可由键盘激活，接口名的 Swagger 点击行为仍由原处理器负责。
  item.tabIndex = 0;
  item.setAttribute("role", "button");
  item.setAttribute("aria-label", `${request.method || ""} ${getRequestName(request.url)}，状态 ${getRequestStatusText(request)}`);
  item.addEventListener("keydown", (event) => {
    // Enter 和空格复用选中逻辑，阻止空格滚动列表。
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      item.click();
    }
  });

  const main = document.createElement("div");
  main.className = "request-item-main";

  const requestApiPath = getRequestName(request.url);

  // Cached so filtering doesn't re-parse the URL of every row on each keystroke.
  item.__apiPath = requestApiPath;
  item.__rawPath = getRequestPathname(request.url);

  const name = document.createElement("div");
  name.className = "request-name";

  // 只有文字本身可点，避免点到列内空白区域误触跳转
  const nameText = document.createElement("span");
  nameText.className = "request-name-text";
  nameText.textContent = requestApiPath;
  applyJumpStateToNameText(nameText, requestApiPath);

  nameText.addEventListener("click", (event) => {
    if (!isJumpEnabled) return;
    event.preventDefault();
    event.stopPropagation();
    openSwaggerAndSearch(requestApiPath, request.url);
  });

  name.appendChild(nameText);

  const time = document.createElement("span");
  time.className = "request-time";
  time.textContent = request.relativeTimeText || "";
  time.title = request.createdAt
    ? new Date(request.createdAt).toLocaleString()
    : "";

  const status = document.createElement("span");
  status.className = `request-status ${getRequestStatusClass(request)}`;
  status.textContent = getRequestStatusText(request);
  status.title = request.canceled ? (request.error || "请求已取消") : `${request.status || "-"} ${request.statusText || ""}`;

  const url = document.createElement("div");
  url.className = "request-url";
  url.textContent = request.url;
  url.title = request.url;

  main.append(name, time, status);
  item.append(main, url);

  item.addEventListener("click", () => {
    if (activeRequest === request) return;
    activeRequest = request;
    for (const el of requestListEl.children) {
      if (el === indicatorEl) continue;
      el.classList.toggle("is-active", el.__request === request);
      if (el.__request) el.setAttribute("aria-current", String(el.__request === request));
    }
    // Re-runs the filter: the previously selected row was pinned visible only
    // because it was selected, so it may drop out now.
    applyRequestFilter();
    loadRequestContent(request);
  });

  return item;
}

/** 同步当前接口身份；清空时恢复提示，不展示过期的方法或状态。 */
function renderRequestSummary(request) {
  // 摘要只消费已有元数据，不增加网络请求或响应缓存。
  activeRequestMethodEl.classList.toggle("hidden", !request?.method);
  activeRequestMethodEl.textContent = request?.method || "";
  activeRequestPathEl.textContent = request ? getRequestName(request.url) : "尚未选择请求";
  activeRequestPathEl.title = request?.url || "";
  activeRequestStatusEl.className = `request-status ${request ? getRequestStatusClass(request) : "hidden"}`;
  activeRequestStatusEl.textContent = request ? getRequestStatusText(request) : "—";
  activeRequestStatusEl.title = request?.canceled ? (request.error || "请求已取消")
    : request ? `${request.status || "—"} ${request.statusText || ""}` : "";
}

// Records contain metadata only. Each selection asks DevTools for the body;
// DevTools serves it from the bounded cache it filled when the request finished,
// so a reclaimed HAR body still renders long after the fact.
function loadRequestContent(request) {
  activePagePlaintext = null;
  renderRequestSummary(request);
  renderRequestViewer(request);
  if (request.canceled) {
    showViewerMessage("请求已取消，未获取响应体。");
    return;
  }
  if (request.oversized) {
    showViewerMessage("响应体过大，已跳过捕获（> 5 MB）。");
    return;
  }

  showViewerMessage("正在加载响应体…");

  postToDevtools({
    type: "request-content",
    id: request.id,
  });
}

// Every failure path has to say something. Rendering nothing is indistinguishable
// from a broken viewer — the panel goes blank right after the loading placeholder
// and there is no way to tell it apart from a crash.
function getContentErrorText(reason) {
  if (reason === "canceled") return "请求已取消，未获取响应体。";
  if (reason === "gone") {
    return "响应体已被 DevTools 回收，重新发起该请求后可再次查看。";
  }

  if (reason === "timeout") {
    return "响应体读取超时，重新发起该请求后可再次查看。";
  }

  return `响应体获取失败（${reason}）。`;
}

function showViewerMessage(text) {
  activeJsonText = "";
  activeProcessedData = null;

  jsonViewerEl.replaceChildren();

  if (text) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = text;
    jsonViewerEl.appendChild(empty);
  }

  refreshSearchMatches(false);
}

function renderResponseBody(request, text) {
  activeJsonText = text;

  let processed;

  try {
    processed = getProcessedResponseData(request, activeJsonText);
  } catch (error) {
    activeProcessedData = null;
    jsonViewerEl.replaceChildren();

    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = `JSON parse failed: ${error.message}`;

    jsonViewerEl.appendChild(empty);

    refreshSearchMatches(false);
    return;
  }

  activeProcessedData = processed;
  renderJson(activeProcessedData);
  refreshSearchMatches(false);
}

function renderJson(data) {
  jsonViewerEl.replaceChildren();

  const root = document.createElement("div");
  root.className = "json-tree-root";
  root.appendChild(createJsonNode(data));

  jsonViewerEl.appendChild(root);
}

function createJsonNode(value, key) {
  if (Array.isArray(value)) {
    return createObjectLikeNode(value, key, "[", "]", `${value.length} items`);
  }

  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value);
    return createObjectLikeNode(value, key, "{", "}", `${keys.length} keys`);
  }

  return createPrimitiveNode(value, key);
}

function createObjectLikeNode(value, key, openToken, closeToken, summary) {
  const node = document.createElement("div");
  node.className = "json-tree-node";

  const line = document.createElement("div");
  line.className = "json-tree-line";

  const toggle = document.createElement("button");
  toggle.className = "json-tree-toggle";
  toggle.textContent = "▾";
  // 树节点折叠状态同时提供给辅助技术。
  toggle.setAttribute("aria-label", key === undefined ? "展开或收起 JSON 节点" : `展开或收起 ${key}`);
  toggle.setAttribute("aria-expanded", "true");

  const keyElement = createKeyElement(key);
  const open = createSpan("json-punctuation", openToken);
  // 开括号常驻；折叠时只补省略号与右括号，避免重复生成一对括号。
  const collapsedEnd = createSpan("json-punctuation hidden", ` … ${closeToken}`);
  const summaryElement = createHighlightedSpan("json-summary", summary);
  summaryElement.title = "Double-click to copy this object or array";

  // Stringified lazily on copy — doing it per node up front would be O(size²).
  markCopyable(summaryElement, { json: value, message: "JSON copied" });

  line.appendChild(toggle);

  if (keyElement) {
    line.appendChild(keyElement);
    line.appendChild(createSpan("json-punctuation", ": "));
  }

  line.append(open, collapsedEnd, summaryElement);

  const children = document.createElement("div");
  children.className = "json-tree-children";

  const entries = Array.isArray(value)
    ? value.map((item, index) => [String(index), item])
    : Object.entries(value);

  for (const [childKey, childValue] of entries) {
    const childNode = createJsonNode(
      childValue,
      Array.isArray(value) ? undefined : childKey,
    );
    children.appendChild(childNode);
  }

  const closeLine = document.createElement("div");
  closeLine.className = "json-tree-line json-tree-close-line";
  closeLine.appendChild(createSpan("json-tree-toggle-placeholder", ""));
  closeLine.appendChild(createSpan("json-punctuation", closeToken));

  toggle.addEventListener("click", () => {
    const collapsed = children.style.display !== "none";
    children.style.display = collapsed ? "none" : "";
    closeLine.style.display = collapsed ? "none" : "";
    toggle.textContent = collapsed ? "▸" : "▾";
    toggle.setAttribute("aria-expanded", String(!collapsed));

    // 展开时右括号位于独立闭合行，折叠后移至当前头行。
    collapsedEnd.classList.toggle("hidden", !collapsed);
  });

  node.append(line, children, closeLine);
  return node;
}

function createPrimitiveNode(value, key) {
  const line = document.createElement("div");
  line.className = "json-tree-line";

  line.appendChild(createSpan("json-tree-toggle-placeholder", ""));

  const keyElement = createKeyElement(key);

  if (keyElement) {
    line.appendChild(keyElement);
    line.appendChild(createSpan("json-punctuation", ": "));
  }

  line.appendChild(createPrimitiveValue(value));

  return line;
}

function createKeyElement(key) {
  if (key === undefined) {
    return null;
  }

  const isDecrypted = key.startsWith("__dec__");
  const displayKey = isDecrypted ? key.slice(7) : key;

  const keyElement = createHighlightedSpan(
    isDecrypted ? "json-key json-key--decrypted" : "json-key",
    `"${displayKey}"`,
  );
  keyElement.title = isDecrypted
    ? "已解密 — Double-click to copy key"
    : "Double-click to copy key";

  if (isDecrypted) {
    const badge = document.createElement("span");
    badge.className = "json-decrypt-badge";
    badge.textContent = "已解密";
    badge.title = "此字段已自动解密";
    keyElement.appendChild(badge);
  }

  markCopyable(keyElement, { text: displayKey, message: "Key copied" });

  return keyElement;
}

function createPrimitiveValue(value) {
  if (typeof value === "string") {
    const displayValue = JSON.stringify(value);

    if (/^https?:\/\//.test(value)) {
      const link = document.createElement("a");
      link.className = "json-string json-url";
      link.href = value;
      link.target = "_blank";
      link.rel = "noopener noreferrer";

      appendHighlightedText(link, displayValue);

      return markCopyable(link, { text: value });
    }

    return markCopyable(createHighlightedSpan("json-string", displayValue), {
      text: value,
    });
  }

  if (typeof value === "number") {
    return markCopyable(createHighlightedSpan("json-number", String(value)), {
      text: String(value),
    });
  }

  if (typeof value === "boolean") {
    return markCopyable(createHighlightedSpan("json-boolean", String(value)), {
      text: String(value),
    });
  }

  if (value === null) {
    return markCopyable(createHighlightedSpan("json-null", "null"), {
      text: "null",
    });
  }

  return createHighlightedSpan("", String(value));
}

// ── Copy-on-double-click via delegation ───────────────────────────────────────
// A large response can produce tens of thousands of nodes. Attaching a listener
// to each one is what used to make rendering big payloads stall, so copy targets
// are tagged with a property instead and one listener per viewer resolves them.

function markCopyable(element, { text, json, message = "Value copied" } = {}) {
  if (json !== undefined) {
    element.__copyJson = json;
  } else {
    element.__copyText = text;
  }

  element.__copyMessage = message;

  if (!element.title) {
    element.title = "Double-click to copy";
  }

  return element;
}

function setupCopyDelegation() {
  for (const root of [jsonViewerEl, requestViewerEl]) {
    root.addEventListener("dblclick", (event) => {
      for (let el = event.target; el && el !== root; el = el.parentElement) {
        const hasJson = el.__copyJson !== undefined;

        if (!hasJson && el.__copyText === undefined) {
          continue;
        }

        event.preventDefault();
        event.stopPropagation();

        copyText(
          hasJson ? JSON.stringify(el.__copyJson, null, 2) : el.__copyText,
          el.__copyMessage || "Copied",
        );
        return;
      }
    });
  }
}

function createSpan(className, text) {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = text;
  return span;
}

function createHighlightedSpan(className, text) {
  const span = document.createElement("span");
  span.className = className;
  appendHighlightedText(span, text);
  return span;
}

function appendHighlightedText(element, text) {
  const query = searchText.trim();

  if (!query) {
    element.textContent = text;
    return;
  }

  const regex = buildSearchRegex(query);

  if (!regex) {
    element.textContent = text;
    return;
  }

  const matches = [...text.matchAll(regex)];

  if (matches.length === 0) {
    element.textContent = text;
    return;
  }

  let lastIndex = 0;

  for (const match of matches) {
    const start = match.index;
    const end = start + match[0].length;

    if (start > lastIndex) {
      element.appendChild(
        document.createTextNode(text.slice(lastIndex, start)),
      );
    }

    const mark = document.createElement("mark");
    mark.className = "json-search-mark";
    mark.textContent = text.slice(start, end);
    element.appendChild(mark);

    lastIndex = end;
  }

  if (lastIndex < text.length) {
    element.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

function buildSearchRegex(query) {
  try {
    let pattern = searchUseRegex
      ? query
      : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    if (searchWholeWord) {
      pattern = `\\b${pattern}\\b`;
    }

    const flags = "g" + (searchCaseSensitive ? "" : "i");
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

function setHighlightedText(element, text) {
  element.replaceChildren();
  appendHighlightedText(element, text);
}

function updateSearchCount() {
  const query = searchText.trim();

  if (!query) {
    searchCountEl.textContent = "";
    searchCountEl.classList.remove("search-count--error");
    return;
  }

  if (searchUseRegex && !buildSearchRegex(query)) {
    searchCountEl.textContent = "无效正则";
    searchCountEl.classList.add("search-count--error");
    return;
  }

  searchCountEl.classList.remove("search-count--error");

  if (searchMatches.length === 0) {
    searchCountEl.textContent = "0 / 0";
    return;
  }

  searchCountEl.textContent = `${currentMatchIndex + 1} / ${searchMatches.length}`;
}

function normalizeCurrentMatchIndex() {
  if (!searchText.trim() || searchMatches.length === 0) {
    currentMatchIndex = -1;
    return;
  }

  if (currentMatchIndex < 0) {
    currentMatchIndex = 0;
  }

  if (currentMatchIndex >= searchMatches.length) {
    currentMatchIndex = searchMatches.length - 1;
  }
}

function goToSearchMatch(direction) {
  if (searchMatches.length === 0) {
    return;
  }

  if (currentMatchIndex === -1) {
    currentMatchIndex = 0;
  } else {
    currentMatchIndex =
      (currentMatchIndex + direction + searchMatches.length) %
      searchMatches.length;
  }

  updateCurrentMatch(true);
  updateSearchCount();
  updateSearchButtons();
}

function updateCurrentMatch(shouldScroll) {
  for (const matchElement of searchMatches) {
    matchElement.classList.remove("is-current");
  }

  if (currentMatchIndex < 0 || currentMatchIndex >= searchMatches.length) {
    return;
  }

  const currentElement = searchMatches[currentMatchIndex];
  currentElement.classList.add("is-current");

  if (shouldScroll) {
    currentElement.scrollIntoView({
      block: "center",
      inline: "nearest",
    });
  }
}

function updateSearchButtons() {
  const disabled = searchMatches.length === 0;
  prevBtn.disabled = disabled;
  nextBtn.disabled = disabled;
}

function getActiveViewerEl() {
  return activeTab === "response" ? jsonViewerEl : requestViewerEl;
}

// 匹配项按 DOM 顺序从当前激活的面板重新收集，Response / Request 各自独立
function refreshSearchMatches(shouldScroll) {
  searchMatches = [
    ...getActiveViewerEl().querySelectorAll("mark.json-search-mark"),
  ];

  normalizeCurrentMatchIndex();
  updateCurrentMatch(shouldScroll);
  updateSearchCount();
  updateSearchButtons();
}

function rerenderActiveView() {
  if (activeTab === "response") {
    if (activeProcessedData) {
      renderJson(activeProcessedData);
    }
  } else if (activeRequest) {
    renderRequestViewer(activeRequest);
  }

  refreshSearchMatches(false);
}

// Each keystroke re-highlights by rebuilding the whole tree, so coalesce bursts
// of typing into a single render.
const SEARCH_DEBOUNCE_MS = 140;
let searchDebounceId = 0;

function applySearchText(value) {
  searchText = value;
  currentMatchIndex = 0;
  applyRequestFilter(true);
  rerenderActiveView();
}

function scheduleSearchRender() {
  window.clearTimeout(searchDebounceId);

  const value = searchInputEl.value;
  searchDebounceId = window.setTimeout(
    () => applySearchText(value),
    SEARCH_DEBOUNCE_MS,
  );
}

function flushPendingSearchRender() {
  if (!searchDebounceId) {
    return;
  }

  window.clearTimeout(searchDebounceId);
  searchDebounceId = 0;

  if (searchText !== searchInputEl.value) {
    applySearchText(searchInputEl.value);
  }
}

searchInputEl.addEventListener("input", scheduleSearchRender);

searchInputEl.addEventListener("keydown", (event) => {
  event.stopPropagation();

  if (event.key === "Enter") {
    event.preventDefault();
    // Don't jump against a stale match list if the debounce hasn't fired yet.
    flushPendingSearchRender();
    goToSearchMatch(event.shiftKey ? -1 : 1);
    return;
  }

  if (event.key === "Escape") {
    event.preventDefault();

    if (searchText || searchInputEl.value) {
      window.clearTimeout(searchDebounceId);
      searchDebounceId = 0;

      searchText = "";
      searchInputEl.value = "";
      currentMatchIndex = -1;

      applyRequestFilter();
      rerenderActiveView();
    } else {
      searchInputEl.blur();
    }
  }
});

prevBtn.addEventListener("click", () => {
  flushPendingSearchRender();
  goToSearchMatch(-1);
});

nextBtn.addEventListener("click", () => {
  flushPendingSearchRender();
  goToSearchMatch(1);
});

document.addEventListener(
  "keydown",
  (event) => {
    const key = event.key.toLowerCase();
    const isModifierPressed = event.ctrlKey || event.metaKey;

    if (!isModifierPressed) {
      return;
    }

    const isSearchFocused = document.activeElement === searchInputEl;

    if (key === "f") {
      event.preventDefault();
      event.stopPropagation();
      searchInputEl.focus();
      searchInputEl.select();
      return;
    }

    // Ctrl+A copies whatever the active tab is showing: the response body on
    // the Response tab, the request payload on the Request tab.
    if (key === "a" && !isSearchFocused) {
      event.preventDefault();
      event.stopPropagation();

      if (activeTab === "request") {
        copyText(getPrettyRequestText(), "Request copied", { flash: true });
      } else {
        copyText(getPrettyJsonText(), "Response copied", { flash: true });
      }
    }
  },
  true,
);

// Mirrors what the Request tab renders: the decrypted payload when decryption
// is on, otherwise the raw body. GET requests carry no body, so their query
// string is used instead — that's the request payload as far as the user is
// concerned.
function getPrettyRequestText() {
  if (!activeRequest) {
    return "";
  }

  const body = activeRequest.requestBody || "";

  if (body) {
    try {
      return JSON.stringify(getProcessedRequestData(activeRequest), null, 2);
    } catch {
      return body;
    }
  }

  return getQueryText(activeRequest.url);
}

function getQueryText(url) {
  let params;

  try {
    params = new URL(url).searchParams;
  } catch {
    return "";
  }

  const entries = [...params.entries()];

  if (entries.length === 0) {
    return "";
  }

  return JSON.stringify(Object.fromEntries(entries), null, 2);
}

function getPrettyJsonText() {
  if (activeProcessedData) {
    return JSON.stringify(activeProcessedData, null, 2);
  }

  if (!activeJsonText) {
    return "";
  }

  try {
    return JSON.stringify(JSON.parse(activeJsonText), null, 2);
  } catch {
    return activeJsonText;
  }
}

function copyText(text, message, options = {}) {
  if (!text) {
    showToast("Nothing to copy");
    return;
  }

  navigator.clipboard
    .writeText(text)
    .then(() => {
      if (options.flash) {
        flashCopyArea();
      }

      showToast(message);
    })
    .catch(() => {
      showToast("Copy failed");
    });
}

function flashCopyArea() {
  const appEl = document.querySelector(".app");

  if (!appEl) {
    return;
  }

  appEl.classList.remove("is-copy-flash");

  requestAnimationFrame(() => {
    appEl.classList.add("is-copy-flash");

    window.setTimeout(() => {
      appEl.classList.remove("is-copy-flash");
    }, 420);
  });
}

function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.remove("hidden");

  window.setTimeout(() => {
    toastEl.classList.add("hidden");
  }, 1200);
}

function getRequestName(url) {
  return normalizeApiPath(getRequestPathname(url));
}

// The path as it actually is, before any configured prefix is stripped off.
function getRequestPathname(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function normalizeApiPath(pathname) {
  if (!pathname) {
    return "";
  }

  const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const prefixList = getAllPrefixList();

  for (const prefix of prefixList) {
    if (normalizedPath === prefix) {
      return "/";
    }

    if (normalizedPath.startsWith(`${prefix}/`)) {
      return normalizedPath.slice(prefix.length);
    }
  }

  return normalizedPath;
}

/** 列表、摘要与请求详情使用同一份状态文案。 */
function getRequestStatusText(request) {
  // 取消保留原始状态码，仅改变界面显示的标签。
  return request.canceled ? "cancel" : String(request.status || "-");
}

/** 取消状态使用危险色，其他 HTTP 状态沿用原分类。 */
function getRequestStatusClass(request) {
  return request.canceled ? "is-error" : getStatusClass(request.status);
}

function getStatusClass(status) {
  const statusCode = Number(status);

  if (statusCode >= 200 && statusCode < 300) {
    return "is-success";
  }

  if (statusCode >= 300 && statusCode < 400) {
    return "is-redirect";
  }

  if (statusCode >= 400 && statusCode < 500) {
    return "is-warning";
  }

  if (statusCode >= 500) {
    return "is-error";
  }

  return "is-default";
}

function applySidebarState() {
  sidebarWidth = Math.min(
    Math.max(sidebarWidth, SIDEBAR_COLLAPSE_AT),
    SIDEBAR_MAX_WIDTH,
  );
  layoutEl.style.setProperty("--request-panel-width", `${sidebarWidth}px`);

  layoutEl.classList.toggle("is-sidebar-collapsed", isSidebarCollapsed);
  expandSidebarBtn.classList.toggle("hidden", !isSidebarCollapsed);
}

function setupSidebarCollapse() {
  collapseSidebarBtn.addEventListener("click", () => {
    if (!activeRequest) {
      showToast("Please select a request first");
      return;
    }

    isSidebarCollapsed = true;
    localStorage.setItem(CONFIG.STORAGE_KEYS.SIDEBAR_COLLAPSED, "true");
    applySidebarState();
  });

  expandSidebarBtn.addEventListener("click", () => {
    isSidebarCollapsed = false;
    localStorage.setItem(CONFIG.STORAGE_KEYS.SIDEBAR_COLLAPSED, "false");
    applySidebarState();
  });
}

function setupSidebarResize() {
  let startX = 0;
  let startWidth = 0;
  let dragWidth = 0;
  let isDragging = false;

  resizeHandleEl.addEventListener("mousedown", (event) => {
    if (isSidebarCollapsed || event.button !== 0) {
      return;
    }

    startX = event.clientX;
    startWidth = sidebarWidth;
    // A mousedown with no movement must still land on a sane value at mouseup.
    dragWidth = sidebarWidth;
    isDragging = true;

    document.body.classList.add("is-resizing");
    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);

    // The panel is an iframe inside the DevTools window. Drag left past its edge
    // and the cursor is outside that document: no more mousemove, and the mouseup
    // lands in the DevTools chrome where this listener never sees it — the drag
    // stays armed and the next pointer move over the panel resizes it with no
    // button held. Leaving the document therefore ends the drag at the crossing
    // point, and window blur catches a release that happened out there.
    document.addEventListener("mouseleave", handleMouseLeave);
    window.addEventListener("blur", handleWindowBlur);

    event.preventDefault();
  });

  // Floored at 0 and nothing else: no snapping, no minimum. The panel sits
  // exactly under the cursor for the whole drag. A clientX outside the document
  // is negative, which is what makes "dragged out the left edge" land on 0 —
  // i.e. the exit point is the release point, as intended. sidebarWidth is left
  // alone until the drag ends so a drag ending in a collapse doesn't overwrite
  // the width the ‹ / › pair restores to.
  function trackCursor(clientX) {
    dragWidth = Math.min(
      Math.max(startWidth + (clientX - startX), 0),
      SIDEBAR_MAX_WIDTH,
    );

    layoutEl.style.setProperty("--request-panel-width", `${dragWidth}px`);
  }

  function handleMouseMove(event) {
    // Belt and braces: the button was released somewhere this document couldn't
    // observe, and the cursor has now come back. Don't keep resizing.
    if (event.buttons === 0) {
      endDrag();
      return;
    }

    trackCursor(event.clientX);
  }

  function handleMouseUp(event) {
    trackCursor(event.clientX);
    endDrag();
  }

  function handleMouseLeave(event) {
    trackCursor(event.clientX);
    endDrag();
  }

  function handleWindowBlur() {
    // No coordinates on this one — settle on wherever the last move left it.
    endDrag();
  }

  function endDrag() {
    if (!isDragging) {
      return;
    }

    isDragging = false;

    document.body.classList.remove("is-resizing");
    document.removeEventListener("mousemove", handleMouseMove);
    document.removeEventListener("mouseup", handleMouseUp);
    document.removeEventListener("mouseleave", handleMouseLeave);
    window.removeEventListener("blur", handleWindowBlur);

    if (dragWidth < SIDEBAR_COLLAPSE_AT) {
      snapSidebarShut(dragWidth);
      return;
    }

    // Released above the mark: it stays exactly where it was let go.
    sidebarWidth = dragWidth;
    localStorage.setItem(
      CONFIG.STORAGE_KEYS.SIDEBAR_WIDTH,
      String(sidebarWidth),
    );

    applySidebarState();
  }
}

// Runs the rest of the way to the left edge as an animation rather than a jump —
// released at 90px the panel would otherwise blink out with nothing to show the
// 90px were what triggered it. sidebarWidth deliberately keeps its last real
// value so the › button restores a usable panel.
function snapSidebarShut(fromWidth) {
  // Declared before finish(): the early-return path below calls it before the
  // timer is ever armed.
  let fallbackId = 0;

  const finish = () => {
    layoutEl.removeEventListener("transitionend", onTransitionEnd);
    clearTimeout(fallbackId);
    layoutEl.classList.remove("is-sidebar-snapping");

    isSidebarCollapsed = true;
    localStorage.setItem(CONFIG.STORAGE_KEYS.SIDEBAR_COLLAPSED, "true");
    applySidebarState();
  };

  const onTransitionEnd = (event) => {
    if (event.propertyName === "--request-panel-width") {
      finish();
    }
  };

  // Nothing to animate — the drag already ended flush against the edge.
  if (fromWidth <= 0) {
    finish();
    return;
  }

  layoutEl.addEventListener("transitionend", onTransitionEnd);

  // transitionend on a registered custom property is the normal path; this is
  // only here so a missed event can't strand the panel mid-animation.
  fallbackId = setTimeout(finish, 500);

  layoutEl.classList.add("is-sidebar-snapping");
  layoutEl.style.setProperty("--request-panel-width", "0px");
}

function setupClearRequests() {
  clearRequestsBtn.addEventListener("click", () => {
    clearRequests();
  });
}

// 开关在设置页，这里同步已渲染列表项的可点样式与提示
function applyJumpStateToList() {
  for (const el of requestListEl.querySelectorAll(".request-name-text")) {
    applyJumpStateToNameText(el, el.textContent);
  }
}

function applyJumpStateToNameText(el, apiPath) {
  el.classList.toggle("is-jump-disabled", !isJumpEnabled);
  el.title = isJumpEnabled
    ? `Open Swagger and search ${apiPath}`
    : "点击跳转已关闭，可在左上角开关开启";
}

function clearRequests() {
  // The list is cleared by devtools.js echoing "requests-cleared" back, so with
  // the port gone the button would simply do nothing at all.
  if (isContextLost) {
    showToast("扩展已失效，请重新打开 DevTools");
    return;
  }

  postToDevtools({
    type: "clear-requests",
  });
}

function clearRequestsLocal() {
  requests.length = 0;
  // 导航或手动清空同步释放全文索引，后续响应继续按订阅进入索引。
  requestSearchIndex.clear();
  searchIndexBytes = 0;
  isSearchIndexLoading = false;
  clearProcessedRequestCache();

  activeRequest = null;
  activeJsonText = "";
  activeProcessedData = null;

  searchText = "";
  searchMatches = [];
  currentMatchIndex = -1;
  searchInputEl.value = "";

  // Remove only request items, keep indicatorEl / filterEmptyEl
  for (const el of [...requestListEl.children]) {
    if (el.__request) el.remove();
  }
  moveIndicatorTo(null);
  applyRequestFilter();

  // 清空后恢复与首次打开一致的引导，并清除当前接口摘要。
  jsonViewerEl.replaceChildren(viewerWelcomeTemplate.cloneNode(true));
  requestViewerEl.replaceChildren();
  const empty = document.createElement("div");
  empty.className = "empty";
  empty.textContent = "从左侧选择一个请求，查看请求详情。";
  requestViewerEl.appendChild(empty);
  renderRequestSummary(null);

  updateSearchCount();
  updateSearchButtons();

  showToast("已清空请求");
}

function openSwaggerAndSearch(displayPath, originalUrl) {
  const configs = getSwaggerConfigs();

  if (configs.length === 0) {
    showToast("请先在设置页面配置 Swagger 地址");
    return;
  }

  let originalPathname = displayPath;
  try {
    originalPathname = new URL(originalUrl).pathname;
  } catch {}

  const cfg = findMatchingSwaggerConfig(originalPathname, configs);
  const swaggerUrl = buildSwaggerUrl(cfg.base, cfg.suffix);

  if (isContextLost) {
    showToast("扩展已失效，请重新打开 DevTools");
    return;
  }

  navigator.clipboard
    .writeText(displayPath)
    .catch(() => {})
    .finally(() => {
      const opened = withContext(() => {
        chrome.tabs.create({ url: swaggerUrl }, (tab) => {
          if (tab?.id !== undefined) {
            injectSwaggerHelperOnLoad(tab.id, displayPath);
          }
        });

        return true;
      });

      showToast(
        opened
          ? `Opening Swagger: ${displayPath}`
          : "扩展已失效，请重新打开 DevTools",
      );
    });
}

// The Swagger auto-search helper used to be a content script matching every
// http(s) page, which cost a script fetch + parse on every navigation in the
// browser. It is now injected only into the tab we just opened, once it loads.
function injectSwaggerHelperOnLoad(tabId, apiPath) {
  const INJECT_TIMEOUT_MS = 30000;

  const cleanup = () => {
    withContext(() => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
    });

    window.clearTimeout(timeoutId);
  };

  const timeoutId = window.setTimeout(cleanup, INJECT_TIMEOUT_MS);

  function onRemoved(removedTabId) {
    if (removedTabId === tabId) {
      cleanup();
    }
  }

  function onUpdated(updatedTabId, changeInfo) {
    if (updatedTabId !== tabId || changeInfo.status !== "complete") {
      return;
    }

    cleanup();

    // The API path used to ride along in the URL as ?jsonResponseSearch=…,
    // which left the Swagger address bar stuck on
    // doc.html#/home?jsonResponseSearch=%2Fxxx even after the menu was opened.
    // It is now handed over as an isolated-world global, so the address bar only
    // ever shows knife4j's own route (…#/业务接口/商家后台-商家套餐/catalog).
    withContext(() =>
      chrome.scripting.executeScript(
        {
          target: { tabId },
          func: (path) => {
            globalThis.__JSON_RESPONSE_SEARCH__ = path;
          },
          args: [apiPath || ""],
        },
        () => {
          // Swallow "cannot access contents of the page" etc. — nothing to do.
          withContext(() => void chrome.runtime.lastError);

          withContext(() =>
            chrome.scripting.executeScript(
              {
                target: { tabId },
                files: ["swagger-content.js"],
              },
              () => {
                withContext(() => void chrome.runtime.lastError);
              },
            ),
          );
        },
      ),
    );
  }

  withContext(() => {
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
  });
}

function buildSwaggerUrl(base, suffix) {
  const normalizedBase = base.replace(/\/+$/, "");
  return `${normalizedBase}${suffix}`;
}

function getSwaggerConfigs() {
  const stored = localStorage.getItem(CONFIG.STORAGE_KEYS.SWAGGER_CONFIGS);
  if (stored) {
    try {
      return JSON.parse(stored);
    } catch {}
  }
  // Legacy fallback
  const base = localStorage.getItem(CONFIG.STORAGE_KEYS.SWAGGER_BASE) || "";
  if (!base) return [];
  const suffix =
    localStorage.getItem(CONFIG.STORAGE_KEYS.SWAGGER_SUFFIX) ||
    CONFIG.SWAGGER_URL_SUFFIX;
  const prefixesRaw = localStorage.getItem(
    CONFIG.STORAGE_KEYS.API_PREFIX_STRIP,
  );
  let prefixes = CONFIG.API_PATH_PREFIX_STRIP;
  if (prefixesRaw) {
    try {
      prefixes = JSON.parse(prefixesRaw);
    } catch {}
  }
  return [{ id: "legacy", name: "", base, suffix, prefixes }];
}

function findMatchingSwaggerConfig(pathname, configs) {
  let best = configs[0];
  let bestLen = -1;
  for (const cfg of configs) {
    for (const prefix of cfg.prefixes || []) {
      if (prefix && pathname.startsWith(prefix) && prefix.length > bestLen) {
        best = cfg;
        bestLen = prefix.length;
      }
    }
  }
  return best;
}

function getAllPrefixList() {
  const configs = getSwaggerConfigs();
  const seen = new Set();
  const list = [];
  for (const cfg of configs) {
    for (const p of cfg.prefixes || []) {
      if (p && !seen.has(p)) {
        seen.add(p);
        list.push(p);
      }
    }
  }
  // Longest prefix first for correct stripping
  list.sort((a, b) => b.length - a.length);
  // Fall back to CONFIG defaults if nothing configured
  if (list.length === 0) return CONFIG.API_PATH_PREFIX_STRIP;
  return list;
}

// True when the user has decryption turned on AND has at least one key set up.
function isDecryptWanted() {
  return (
    localStorage.getItem(CONFIG.STORAGE_KEYS.DECRYPT_ENABLED) === "true" &&
    getDecryptKeys().length > 0
  );
}

// ── Update check ──────────────────────────────────────────────────────────────
// Silent, throttled by UPDATE_CHECK_INTERVAL_MS inside UPDATER. Deferred to idle
// so a network round trip never lands in DevTools startup, and repeated on an
// interval because a DevTools panel can stay open for days.

function setupUpdateCheck() {
  // A panel left open across an extension reload would otherwise keep polling
  // GitHub every interval from a context that can no longer act on the answer.
  const check = () => {
    if (isContextLost) {
      return;
    }

    UPDATER.checkForUpdates({ silent: true });
  };

  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(check, { timeout: 10000 });
  } else {
    window.setTimeout(check, 5000);
  }

  updateCheckIntervalId = window.setInterval(
    check,
    CONFIG.UPDATE_CHECK_INTERVAL_MS,
  );
}

// ── Decrypt helpers ───────────────────────────────────────────────────────────

/** 响应先尝试配置的 SM4，失败后使用混合解密，最后保留固定 AES 兼容。 */
function tryDecryptFields(data, request, plaintext = activePagePlaintext) {
  if (!data || typeof data !== "object") return data;

  // 1. 固定密钥沿用设置开关，响应仅处理用户配置的目标字段。
  const keys = isDecryptWanted() ? getDecryptKeys() : [];
  const fieldRaw =
    localStorage.getItem(CONFIG.STORAGE_KEYS.DECRYPT_FIELD) || "data";
  const fields = fieldRaw
    .split(",")
    .map((f) => f.trim())
    .filter(Boolean);

  const sm4State = { decrypted: false };
  const sm4Result = decryptObjectFields(
    data,
    fields,
    keys.filter((item) => item.algorithm === "SM4"),
    sm4State,
  );
  const aesKeys = keys.filter((item) => item.algorithm === "AES");
  if (sm4State.decrypted)
    return decryptObjectFields(sm4Result, fields, aesKeys);

  // 2. 自动捕获无需配置密钥；未捕获时再用私钥恢复本次请求的 AES 密钥。
  if (
    plaintext &&
    plaintext.id === request?.id &&
    typeof plaintext.responseText === "string"
  ) {
    return withDecryptedData(data, plaintext.responseText);
  }
  const hybridResponse = decryptHybridResponse(
    data,
    request?.requestBody,
    keys,
  );
  if (hybridResponse) return hybridResponse;

  // 3. 兼容原有固定 AES 配置，全部失败时保留密文。
  return decryptObjectFields(data, fields, aesKeys);
}

/**
 * Reproduce @zs/admin-request's dataType:10 response handling using the
 * encryptKey captured from the same request. A public key cannot recover the
 * per-request AES key, so only configured RSA private keys are attempted.
 */
function decryptHybridResponse(response, requestBody, keys) {
  if (response?.dataType !== 10 || typeof response.data !== "string")
    return null;

  const request = parseJsonObject(requestBody);
  if (!request?.encryptKey) return null;

  for (const keyConfig of keys) {
    if (keyConfig.algorithm !== "HYBRID_RSA_AES") continue;
    const result = DECRYPTOR.decryptHybrid(
      response.data,
      request.encryptKey,
      keyConfig.key,
    );
    if (!result) continue;

    return withDecryptedData(response, result.decrypted);
  }

  return null;
}

/** 递归解密目标字段；fields 为 null 时处理所有字符串，成功状态由调用方收集。 */
function decryptObjectFields(obj, fields, keys, state) {
  if (!keys.length) return obj;
  if (Array.isArray(obj)) {
    return obj.map((item) => decryptObjectFields(item, fields, keys, state));
  }

  if (obj !== null && typeof obj === "object") {
    const result = {};
    for (const [k, v] of Object.entries(obj)) {
      // 已解密的值是展示明文，后续算法不能再次处理其中的内容。
      if (k.startsWith("__dec__")) {
        result[k] = v;
        continue;
      }
      if (
        (!fields || fields.includes(k)) &&
        typeof v === "string" &&
        v.length > 0
      ) {
        // 同类算法存在多组密钥时逐一尝试，失败后保留原字段。
        let decrypted = null;
        for (const keyConfig of keys) {
          decrypted = DECRYPTOR.decrypt(v, keyConfig.algorithm, keyConfig.key);
          if (decrypted) break;
        }
        if (decrypted) {
          if (state) state.decrypted = true;
          try {
            result[`__dec__${k}`] = JSON.parse(decrypted);
          } catch {
            result[`__dec__${k}`] = decrypted;
          }
        } else {
          result[k] = v;
        }
      } else {
        result[k] = decryptObjectFields(v, fields, keys, state);
      }
    }
    return result;
  }

  return obj;
}

function getDecryptKeys() {
  const stored = localStorage.getItem(CONFIG.STORAGE_KEYS.DECRYPT_CONFIGS);
  if (stored) {
    try {
      return JSON.parse(stored).filter(
        (k) => k.algorithm && (k.key || k.algorithm === "HYBRID_RSA_AES"),
      );
    } catch {}
  }
  // Legacy fallback
  const key = localStorage.getItem(CONFIG.STORAGE_KEYS.DECRYPT_KEY) || "";
  const algorithm =
    localStorage.getItem(CONFIG.STORAGE_KEYS.DECRYPT_ALGORITHM) || "SM4";
  if (key) return [{ algorithm, key }];
  return [];
}

/** 请求载荷与响应保持同一优先级，SM4 可匹配任意字符串字段。 */
function tryDecryptPayload(data, request = activeRequest, plaintext = activePagePlaintext) {
  if (!data || typeof data !== "object") return data;

  // 1. 先尝试所有已启用的 SM4 密钥，与配置列表的排列顺序无关。
  const keys = isDecryptWanted() ? getDecryptKeys() : [];
  const sm4State = { decrypted: false };
  const sm4Result = decryptAllStringFields(
    data,
    keys.filter((item) => item.algorithm === "SM4"),
    sm4State,
  );
  const aesKeys = keys.filter((item) => item.algorithm === "AES");
  if (sm4State.decrypted) return decryptAllStringFields(sm4Result, aesKeys);

  // 2. SM4 未成功时，再读取该请求的捕获明文或执行 RSA 私钥解密。
  if (
    plaintext &&
    plaintext.id === request?.id &&
    typeof plaintext.requestText === "string"
  ) {
    return withDecryptedData(data, plaintext.requestText, true);
  }

  const hybridPayload = decryptHybridPayload(data, keys);
  if (hybridPayload) return hybridPayload;

  // 3. 固定 AES 是最后的兼容方式；失败不修改原始字段。
  return decryptAllStringFields(data, aesKeys);
}

function decryptHybridPayload(payload, keys) {
  if (
    typeof payload.encryptData !== "string" ||
    typeof payload.encryptKey !== "string"
  ) {
    return null;
  }

  for (const keyConfig of keys) {
    if (keyConfig.algorithm !== "HYBRID_RSA_AES") continue;
    const result = DECRYPTOR.decryptHybrid(
      payload.encryptData,
      payload.encryptKey,
      keyConfig.key,
    );
    if (!result) continue;

    return withDecryptedData(payload, result.decrypted, true);
  }

  return null;
}

function withDecryptedData(envelope, plaintext, isRequest = false) {
  const result = { ...envelope, data: parseDecryptedValue(plaintext) };
  delete result.encryptData;
  if (isRequest) delete result.encryptKey;
  return result;
}

function parseJsonObject(value) {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function parseDecryptedValue(value) {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** 请求不限定字段名，复用响应的递归解密和成功判断。 */
function decryptAllStringFields(obj, keys, state) {
  return decryptObjectFields(obj, null, keys, state);
}

// ── Search toggle buttons ─────────────────────────────────────────────────────

function setupSearchToggleButtons() {
  function applyToggle(btn, getter, setter) {
    btn.classList.toggle("is-active", getter());
    btn.setAttribute("aria-pressed", String(getter()));
    btn.addEventListener("click", () => {
      setter(!getter());
      btn.classList.toggle("is-active", getter());
      btn.setAttribute("aria-pressed", String(getter()));
      triggerSearchRerender();
    });
  }

  applyToggle(
    searchCaseSensitiveBtn,
    () => searchCaseSensitive,
    (v) => {
      searchCaseSensitive = v;
    },
  );

  applyToggle(
    searchWholeWordBtn,
    () => searchWholeWord,
    (v) => {
      searchWholeWord = v;
    },
  );

  applyToggle(
    searchRegexBtn,
    () => searchUseRegex,
    (v) => {
      searchUseRegex = v;
    },
  );

  // Alt+C / Alt+W / Alt+R shortcuts (matches VSCode)
  document.addEventListener(
    "keydown",
    (event) => {
      if (!event.altKey) return;
      const key = event.key.toLowerCase();

      if (key === "c") {
        event.preventDefault();
        searchCaseSensitiveBtn.click();
      } else if (key === "w") {
        event.preventDefault();
        searchWholeWordBtn.click();
      } else if (key === "r") {
        event.preventDefault();
        searchRegexBtn.click();
      }
    },
    true,
  );
}

function triggerSearchRerender() {
  currentMatchIndex = 0;
  applyRequestFilter(true);
  rerenderActiveView();
}

// ── Tabs ──────────────────────────────────────────────────────────────────────

function setupTabs() {
  tabResponseBtn.addEventListener("click", () => switchTab("response"));
  tabRequestBtn.addEventListener("click", () => switchTab("request"));
  // 标签通过方向键、Home 与 End 切换，保持焦点与当前面板一致。
  document.querySelector(".viewer-tab-list").addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const nextTab = event.key === "Home" ? "response"
      : event.key === "End" ? "request"
        : activeTab === "response" ? "request" : "response";
    switchTab(nextTab);
    (nextTab === "response" ? tabResponseBtn : tabRequestBtn).focus();
  });
}

function switchTab(tab) {
  activeTab = tab;
  tabResponseBtn.classList.toggle("is-active", tab === "response");
  tabRequestBtn.classList.toggle("is-active", tab === "request");
  // 激活标签进入 Tab 顺序，未激活标签由方向键访问。
  tabResponseBtn.setAttribute("aria-selected", String(tab === "response"));
  tabRequestBtn.setAttribute("aria-selected", String(tab === "request"));
  tabResponseBtn.tabIndex = tab === "response" ? 0 : -1;
  tabRequestBtn.tabIndex = tab === "request" ? 0 : -1;
  jsonViewerEl.classList.toggle("hidden", tab !== "response");
  requestViewerEl.classList.toggle("hidden", tab !== "request");

  // 搜索在两个 Tab 都可用，切换后用当前关键词重绘新面板并重新定位匹配项
  currentMatchIndex = 0;
  rerenderActiveView();
}

// ── Request viewer ────────────────────────────────────────────────────────────

function renderRequestViewer(request) {
  requestViewerEl.replaceChildren();

  if (!request) return;

  // ── General info ──────────────────────────────────────────────────────────
  const section = (title) => {
    const el = document.createElement("div");
    el.className = "req-section";
    const h = document.createElement("div");
    h.className = "req-section-title";
    h.textContent = title;
    el.appendChild(h);
    return el;
  };

  // Payload (first)
  const body = request.requestBody || "";
  if (body) {
    const payloadSection = section("Payload");
    let processed;
    let isJson = false;
    try {
      processed = getProcessedRequestData(request);
      isJson = true;
    } catch {}

    if (isJson) {
      const treeWrap = document.createElement("div");
      treeWrap.className = "req-payload-tree";

      const root = document.createElement("div");
      root.className = "json-tree-root";
      root.appendChild(createJsonNode(processed));
      treeWrap.appendChild(root);

      payloadSection.appendChild(treeWrap);
    } else {
      // Raw body (form-encoded or plain text)
      const raw = document.createElement("div");
      raw.className = "req-raw-body";
      try {
        const params = new URLSearchParams(body);
        const hasKeys = [...params.keys()].length > 0;
        if (hasKeys) {
          params.forEach((v, k) => payloadSection.appendChild(makeKVRow(k, v)));
        } else {
          setHighlightedText(raw, body);
          payloadSection.appendChild(raw);
        }
      } catch {
        setHighlightedText(raw, body);
        payloadSection.appendChild(raw);
      }
    }
    requestViewerEl.appendChild(payloadSection);
  }

  // General
  const general = section("General");
  const generalRows = [
    ["Request URL", request.url],
    ["Request Method", request.method],
    ["Status Code", request.canceled ? `cancel ${request.error || ""}` : `${request.status} ${request.statusText}`],
  ];
  generalRows.forEach(([k, v]) => general.appendChild(makeKVRow(k, v)));
  requestViewerEl.appendChild(general);

  // Request Headers
  if (request.requestHeaders && request.requestHeaders.length > 0) {
    const headersSection = section("Request Headers");
    request.requestHeaders.forEach(({ name, value }) => {
      headersSection.appendChild(makeKVRow(name, value));
    });
    requestViewerEl.appendChild(headersSection);
  }
}

function makeKVRow(key, value) {
  const row = document.createElement("div");
  row.className = "req-kv-row";

  const k = createHighlightedSpan("req-kv-key", String(key ?? ""));

  const v = markCopyable(
    createHighlightedSpan("req-kv-value", String(value ?? "")),
    { text: String(value ?? ""), message: "Copied" },
  );

  row.append(k, v);
  return row;
}
