const requests = [];
const panelPorts = new Set();
// 仅向正在查看该请求的面板补发明文，不把全部响应推送给未选中的面板。
const contentPorts = new Map();
// 只有首次使用全文搜索的面板接收内容索引，普通打开面板仍只传元数据。
const searchPorts = new Set();

// HAR entry objects, keyed by record id. These carry getContent() so they can't
// be cloned across the port — they stay here. Kept trimmed in lockstep with
// `requests`.
const harEntries = new Map();

// DevTools can reclaim a HAR body long before the row is selected, which used to
// leave older entries stuck on "响应体已被 DevTools 回收". Bodies are therefore
// read once when the request finishes and kept here, so selecting any row in the
// list can always render and decrypt it.
const bodyCache = new Map();
const MAX_BODY_CACHE_BYTES = 64 * 1024 * 1024;
let bodyCacheBytes = 0;

// Metadata records are held in memory for the lifetime of the DevTools session.
// Without a cap a long-lived session grows unbounded and drags the whole
// DevTools window down. panel.js applies the same cap to its own copy.
const MAX_REQUESTS = 300;

// Response bodies larger than this are never fetched — a single multi-megabyte
// payload would freeze the JSON tree renderer anyway.
const MAX_CONTENT_BYTES = 5 * 1024 * 1024;

// getContent() is not guaranteed to call back — DevTools drops the callback for
// some entries, a navigation clearing the network log mid-flight being the usual
// one. A deadline ensures a selected row does not sit on "正在加载响应体…"
// forever.
const CONTENT_FETCH_TIMEOUT_MS = 10000;

/** Drop one cached body and keep the running byte total in sync. */
function dropCachedBody(id, notifySearch = true) {
  const entry = bodyCache.get(id);
  if (!entry) return;
  bodyCacheBytes -= entry.bytes;
  bodyCache.delete(id);
  // 缓存淘汰后同步移除面板中的响应全文，避免命中无法再查看的旧副本。
  if (notifySearch) {
    for (const port of searchPorts) {
      postToPort(port, { type: "request-search-content", id, reason: "unavailable" });
    }
  }
}

/** Cache one body; refresh existing ids and evict the oldest once over budget. */
function storeCachedBody(id, entry) {
  dropCachedBody(id, false);
  bodyCache.set(id, entry);
  bodyCacheBytes += entry.bytes;

  while (bodyCacheBytes > MAX_BODY_CACHE_BYTES) {
    const oldestId = bodyCache.keys().next().value;
    if (oldestId === undefined) break;
    dropCachedBody(oldestId);
  }
  // 捕获或补齐明文后，仅把该请求的变化同步给已订阅的面板。
  if (bodyCache.has(id)) {
    for (const port of searchPorts) sendSearchContent(port, id);
  }
}

/**
 * 为仍保留的响应补齐捕获明文，不用迟到的部分结果覆盖已经取得的响应明文。
 * @param {string} id 单次请求的唯一标识
 * @param {object|null} plaintext 页面捕获返回的请求或响应明文
 * @returns {object|null} 合并后的明文；缓存已释放时原样返回
 */
function storeCapturedPlaintext(id, plaintext) {
  // 清空历史或淘汰缓存后，异步解密结果不能重新恢复已释放的正文。
  const cached = bodyCache.get(id);
  if (!plaintext || !cached || !harEntries.has(id)) return plaintext;

  // 不同读取可能只取得请求明文，合并时保留已有的响应明文。
  const merged = { ...cached.plaintext, ...plaintext };
  storeCachedBody(id, {
    ...cached,
    plaintext: merged,
    bytes: (cached.content.length + JSON.stringify(merged).length) * 2,
  });
  return merged;
}

/** 提供一条已有缓存或明确的不可用原因，不为搜索重新读取全部 HAR。 */
function sendSearchContent(port, id) {
  // 原始内容与捕获明文属于同一个业务请求，面板据此复用展示时的解密规则。
  const record = requests.find((item) => item.id === id);
  if (!record) return;
  const cached = bodyCache.get(id);
  postToPort(port, {
    type: "request-search-content",
    id,
    ...(cached ? { content: cached.content, plaintext: cached.plaintext }
      : { reason: record.canceled ? "canceled" : record.oversized ? "oversized" : "unavailable" }),
  });
}

// URL path prefixes to capture — empty means capture all JSON requests.
// Synced from panel via "sync-config" message.
let urlPrefixes = [];
let pageCaptureEnabled = false;
let captureHeartbeat = 0;
let autoCaptureWanted = true;
let captureRetry = 0;
let captureRevision = 0;
let captureConnecting = false;

async function callPageCapture(command, input) {
  const target = { tabId: chrome.devtools.inspectedWindow.tabId };
  const options = {
    target,
    world: "MAIN",
    func: pageCaptureCommand,
    args: [command, input || {}],
  };
  let results = await chrome.scripting.executeScript(options);
  if (command === "start" && results[0]?.result?.needsCrypto) {
    await chrome.scripting.executeScript({ target, world: "MAIN", files: ["lib/page-crypto.js"] });
    results = await chrome.scripting.executeScript(options);
  }
  return results[0]?.result;
}

async function connectPageCapture() {
  if (!autoCaptureWanted || captureConnecting) return;
  captureConnecting = true;
  const revision = captureRevision;
  try {
    const result = await callPageCapture("start");
    if (revision !== captureRevision) {
      if (!autoCaptureWanted) await callPageCapture("stop");
      return;
    }
    pageCaptureEnabled = !!result?.enabled;
    clearInterval(captureHeartbeat);
    if (pageCaptureEnabled) {
      captureHeartbeat = setInterval(() => {
        callPageCapture("heartbeat").then((status) => {
          if (!status?.enabled) resetPageCapture();
        }).catch(() => resetPageCapture());
      }, 30000);
    }
    notifyPanels({ type: "page-capture-status", enabled: pageCaptureEnabled, waiting: !pageCaptureEnabled, error: result?.error });
  } catch (error) {
    if (revision === captureRevision) {
      pageCaptureEnabled = false;
      notifyPanels({ type: "page-capture-status", enabled: false, waiting: true, error: error.message });
    }
  } finally {
    captureConnecting = false;
    if (autoCaptureWanted && !pageCaptureEnabled) {
      clearTimeout(captureRetry);
      captureRetry = setTimeout(connectPageCapture, 2000);
    }
  }
}

function resetPageCapture() {
  captureRevision += 1;
  clearTimeout(captureRetry);
  clearInterval(captureHeartbeat);
  pageCaptureEnabled = false;
  notifyPanels({ type: "page-capture-status", enabled: false, waiting: autoCaptureWanted });
  if (autoCaptureWanted) captureRetry = setTimeout(connectPageCapture, 100);
}

// 从本地配置恢复日志保留开关，未配置时随导航清空。
let keepLog = localStorage.getItem(CONFIG.STORAGE_KEYS.KEEP_LOG) === "true";

/** 页面导航时按开关清理历史，并重新连接新页面的捕获模块。 */
function handleNavigation() {
  if (!keepLog) clearRequestHistory();
  resetPageCapture();
}

/** 清理请求及响应缓存，并通知面板同步清空列表和详情。 */
function clearRequestHistory() {
  requests.length = 0;
  harEntries.clear();
  bodyCache.clear();
  bodyCacheBytes = 0;
  contentPorts.clear();
  notifyPanels({ type: "requests-cleared" });
}

chrome.devtools.network.onNavigated?.addListener(handleNavigation);

if (typeof window !== "undefined") {
  // 导入 JSON 或其他 DevTools 窗口修改配置后，同步当前会话和面板。
  window.addEventListener("storage", (event) => {
    if (event.key === CONFIG.STORAGE_KEYS.KEEP_LOG || event.key === null) {
      keepLog = localStorage.getItem(CONFIG.STORAGE_KEYS.KEEP_LOG) === "true";
      notifyPanels({ type: "keep-log-changed", enabled: keepLog });
    }
  });
  window.addEventListener("pagehide", () => {
    autoCaptureWanted = false;
    resetPageCapture();
    void callPageCapture("stop").catch(() => {});
  });
  void connectPageCapture();
}

chrome.devtools.network.onRequestFinished.addListener((request) => {
  if (!isFetchRequest(request)) {
    return;
  }

  // If prefixes are configured, capture any request matching them regardless of Content-Type.
  // If no prefixes are configured, fall back to Content-Type / URL heuristic.
  const prefixMatched = urlPrefixes.length > 0 && isMatchingPrefix(request.request.url);
  const canceled = isCanceledRequest(request);

  if (!prefixMatched && !isJsonRequest(request) && !canceled) {
    return;
  }

  if (urlPrefixes.length > 0 && !prefixMatched) {
    return;
  }

  // The HAR entry already knows the body size, so an oversized response can be
  // flagged up front and never fetched at all.
  const contentSize = Number(request.response.content?.size ?? 0);

  const record = {
    id: createRequestId(request),
    url: request.request.url,
    method: request.request.method,
    status: request.response.status,
    statusText: request.response.statusText,
    canceled,
    error: request.response._error || "",
    oversized: contentSize > MAX_CONTENT_BYTES,
    resourceType: request._resourceType || "",
    createdAt: Date.now(),
    requestHeaders: request.request.headers || [],
    requestBody: request.request.postData?.text || "",
  };

  record.relativeTimeText = getRelativeTimeText(record.createdAt);

  requests.push(record);
  harEntries.set(record.id, request);

  // Drop the oldest records once we're over the cap so memory stays flat.
  if (requests.length > MAX_REQUESTS) {
    const dropped = requests.splice(0, requests.length - MAX_REQUESTS);

    for (const item of dropped) {
      harEntries.delete(item.id);
      dropCachedBody(item.id);
    }
  }

  notifyPanels({
    type: "request-added",
    request: record,
  });
  // 先发送元数据，再开始可能同步完成的缓存读取，确保索引消息能找到对应行。
  cacheResponseBody(record, request);
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "json-response-panel") {
    return;
  }

  panelPorts.add(port);

  port.postMessage({
    type: "init-requests",
    requests,
    pageCaptureEnabled,
    keepLog,
  });

  port.onMessage.addListener((message) => {
    if (message.type === "clear-requests") {
      clearRequestHistory();
      if (pageCaptureEnabled) callPageCapture("clear").catch(() => {});
    }

    if (message.type === "set-keep-log") {
      keepLog = message.enabled === true;
      localStorage.setItem(CONFIG.STORAGE_KEYS.KEEP_LOG, String(keepLog));
      notifyPanels({ type: "keep-log-changed", enabled: keepLog });
    }

    if (message.type === "sync-config") {
      urlPrefixes = Array.isArray(message.prefixes) ? message.prefixes : [];
    }

    if (message.type === "request-content") {
      contentPorts.set(port, message.id);
      if (pageCaptureEnabled) void sendRequestPlaintext(port, message.id);
      sendContent(port, message.id);
    }

    if (message.type === "subscribe-search-content") {
      // 快照之后持续推送新增响应；用户输入变化直接使用面板索引，无需重复传输。
      searchPorts.add(port);
      for (const record of requests) sendSearchContent(port, record.id);
      postToPort(port, { type: "search-content-ready" });
    }
  });

  port.onDisconnect.addListener(() => {
    panelPorts.delete(port);
    contentPorts.delete(port);
    searchPorts.delete(port);
  });
});

function notifyPanels(message) {
  for (const port of [...panelPorts]) {
    postToPort(port, message);
  }
}

function postToPort(port, message) {
  try {
    port.postMessage(message);
  } catch {
    panelPorts.delete(port);
    contentPorts.delete(port);
    searchPorts.delete(port);
  }
}

/**
 * 将 HAR 的 Base64 响应还原为 UTF-8 文本，供捕获模块和面板共同使用。
 * @param {string} content HAR 响应内容
 * @param {string} encoding HAR 编码标记
 * @returns {string} 解码后的响应文本；非法编码抛出异常
 */
function decodeResponseContent(content, encoding) {
  if (encoding !== "base64") return content;
  const bytes = Uint8Array.from(atob(content), (value) => value.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/**
 * 请求结束后先缓存响应正文，再异步补齐页面明文，避免解密等待期间刷新丢失正文。
 * @param {object} record 请求列表中的元数据
 * @param {object} entry 提供 getContent 的 HAR 条目
 * @returns {void}
 */
function cacheResponseBody(record, entry) {
  if (record.oversized || record.canceled) {
    // 没有正文的记录仍同步索引原因，使其请求参数可参与全文搜索。
    for (const port of searchPorts) sendSearchContent(port, record.id);
    return;
  }

  let settled = false;
  const timeoutId = setTimeout(() => {
    settled = true;
  }, CONTENT_FETCH_TIMEOUT_MS);

  try {
    entry.getContent(async (content, encoding) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);

      if (content == null || content.length > MAX_CONTENT_BYTES) return;

      // HAR 编码是传输格式，不是业务密文；先还原再交给页面解密。
      try {
        content = decodeResponseContent(content, encoding);
      } catch {
        return;
      }

      // 正文一经取得即保存；页面解密可能跨过导航，不能成为缓存正文的前提。
      if (!harEntries.has(record.id)) return;
      // 点击读取可能先完成，迟到的预取不能把完整明文重置为空。
      if (!bodyCache.has(record.id)) {
        storeCachedBody(record.id, {
          content,
          encoding: "",
          plaintext: null,
          bytes: content.length * 2,
        });
      }

      // 仅混合加密请求需要查询页面明文，普通 JSON 无需额外注入脚本。
      if (pageCaptureEnabled && record.requestBody.includes('"encryptKey"')) {
        try {
          const plaintext = await callPageCapture("read", {
            requestBody: record.requestBody,
            responseBody: content,
          });
          storeCapturedPlaintext(record.id, plaintext);
          // 预取可能比点击查询更晚成功，仅刷新仍在查看此请求的面板。
          const cached = bodyCache.get(record.id);
          if (typeof cached?.plaintext?.responseText === "string") {
            for (const [port, selectedId] of contentPorts) {
              if (selectedId === record.id) void sendCachedContent(port, record.id, record, cached);
            }
          }
        } catch {
          // 页面已刷新或捕获失败时保留原始正文，配置密钥仍可在面板解密。
        }
      }
    });
  } catch {
    clearTimeout(timeoutId);
    settled = true;
  }
}

/**
 * 先发送已有正文，再按需补齐页面明文，避免页面脚本挂起时阻塞响应展示。
 * @param {object} port 当前面板的通信端口
 * @param {string} id 单次请求的唯一标识
 * @param {object} record 请求元数据
 * @param {object} cached 已保存的正文与明文
 * @returns {Promise<void>}
 */
async function sendCachedContent(port, id, record, cached) {
  let plaintext = cached.plaintext;

  // 已经保存的响应立即可看，后续解密失败也不影响正文展示。
  postToPort(port, {
    type: "request-content",
    id,
    ok: true,
    content: cached.content,
    encoding: cached.encoding,
    plaintext: plaintext || null,
  });

  // 只有尚缺响应明文的混合加密请求才读取页面捕获缓存。
  if (
    typeof plaintext?.responseText !== "string" &&
    pageCaptureEnabled &&
    !cached.encoding &&
    record?.requestBody?.includes('"encryptKey"')
  ) {
    try {
      const latest = await callPageCapture("read", {
        requestBody: record.requestBody,
        responseBody: cached.content,
      });
      // 仅有请求明文时允许补齐响应；读取失败仍保留已捕获的部分。
      if (latest) {
        plaintext = storeCapturedPlaintext(id, { ...plaintext, ...latest });
        // 面板按请求 ID 接收补齐结果；已切换或清空的请求不会覆盖当前详情。
        postToPort(port, {
          type: "request-content",
          id,
          ok: true,
          content: cached.content,
          encoding: cached.encoding,
          plaintext,
        });
      }
    } catch {
      // 页面已导航时继续保留首次发送的正文，配置密钥仍可在面板解密。
    }
  }
}

// Prefer the body cached at completion; fall back to a live HAR read for bodies
// that finished before this DevTools session started caching.
function sendContent(port, id) {
  const record = requests.find((item) => item.id === id);

  // 已取消的请求没有完整响应，立即反馈而非等待 getContent 回调超时。
  if (record?.canceled) {
    postToPort(port, { type: "request-content", id, ok: false, reason: "canceled" });
    return;
  }

  if (record?.oversized) {
    postToPort(port, {
      type: "request-content",
      id,
      ok: false,
      reason: "oversized",
    });
    return;
  }

  const cached = bodyCache.get(id);

  if (cached) {
    void sendCachedContent(port, id, record, cached);
    return;
  }

  const entry = harEntries.get(id);

  if (!entry) {
    postToPort(port, {
      type: "request-content",
      id,
      ok: false,
      reason: "gone",
    });
    return;
  }

  let settled = false;
  let timeoutId = 0;

  const settle = (result) => {
    if (settled) {
      return;
    }

    settled = true;
    clearTimeout(timeoutId);
    postToPort(port, { type: "request-content", id, ...result });
  };

  timeoutId = setTimeout(
    () => settle({ ok: false, reason: "timeout" }),
    CONTENT_FETCH_TIMEOUT_MS,
  );

  try {
    entry.getContent((content, encoding) => {
      // 正文读取已超时后不再发送第二个结果，保持本次读取的完成语义。
      if (settled) return;
      if (content == null) {
        settle({ ok: false, reason: "gone" });
        return;
      }

      if (content.length > MAX_CONTENT_BYTES) {
        settle({ ok: false, reason: "oversized" });
        return;
      }

      try {
        content = decodeResponseContent(content, encoding);
      } catch {
        settle({ ok: false, reason: "invalid-encoding" });
        return;
      }

      // 点击重试取得正文后也立即缓存，后续查看和跨刷新保留不再依赖 HAR 重读。
      const cached = bodyCache.get(id) || {
        content,
        encoding: "",
        plaintext: null,
        bytes: content.length * 2,
      };
      if (harEntries.has(id) && !bodyCache.has(id)) storeCachedBody(id, cached);

      // 正文已经读完，结束读取超时；页面解密异步补齐，不阻塞首次显示。
      settled = true;
      clearTimeout(timeoutId);
      void sendCachedContent(port, id, record, cached);
    });
  } catch {
    settle({ ok: false, reason: "gone" });
  }
}

async function sendRequestPlaintext(port, id) {
  const record = requests.find((item) => item.id === id);
  if (!record) return;
  try {
    const plaintext = await callPageCapture("read", { requestBody: record.requestBody });
    if (pageCaptureEnabled && plaintext) {
      postToPort(port, { type: "request-plaintext", id, plaintext });
    }
  } catch {
    /* Response retrieval and configured key decryption continue independently. */
  }
}

/** Chrome HAR 将失败原因放在 response._error，取消不等同于所有状态 0。 */
function isCanceledRequest(request) {
  // 只识别明确的取消信号，不把 CORS、断网或 HTTP 错误标成取消。
  return request.response._error === "net::ERR_ABORTED" ||
    /^\(?cancel(?:ed|led)?\)?$/i.test(request.response.statusText || "");
}

function isFetchRequest(request) {
  return request._resourceType === "fetch" || request._resourceType === "xhr";
}

function isMatchingPrefix(url) {
  // No prefixes configured → capture everything
  if (urlPrefixes.length === 0) {
    return true;
  }

  let pathname;
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = url;
  }

  return urlPrefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function isJsonRequest(request) {
  const contentTypeHeader = request.response.headers.find(
    (item) => item.name.toLowerCase() === "content-type",
  );

  const contentType = contentTypeHeader?.value || "";
  const url = request.request.url;

  return (
    contentType.toLowerCase().includes("json") ||
    url.toLowerCase().includes("json")
  );
}

function createRequestId(request) {
  return [
    request.startedDateTime || Date.now(),
    request.request.method,
    request.request.url,
    Math.random().toString(16).slice(2),
  ].join("-");
}

function getRelativeTimeText(createdAt) {
  if (!createdAt) {
    return "";
  }

  const diffSeconds = Math.max(0, Math.floor((Date.now() - createdAt) / 1000));

  if (diffSeconds < 5) {
    return "刚刚";
  }

  if (diffSeconds < 60) {
    return `${diffSeconds}秒前`;
  }

  const diffMinutes = Math.floor(diffSeconds / 60);

  if (diffMinutes < 60) {
    return `${diffMinutes}分钟前`;
  }

  const diffHours = Math.floor(diffMinutes / 60);

  if (diffHours < 24) {
    return `${diffHours}小时前`;
  }

  const diffDays = Math.floor(diffHours / 24);

  return `${diffDays}天前`;
}

chrome.devtools.panels.create(
  "JSON Response",
  "icons/icon-32.png",
  "panel.html",
  function () {},
);
