const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadDevtools({ captureResult = { enabled: true }, needsCrypto = false, values = new Map(), readResult } = {}) {
  let onRequestFinished;
  let onConnect;
  let onNavigated;
  const calls = [];
  const timeouts = new Map();
  const pageEvents = {};
  let cryptoLoaded = false;

  const chrome = {
    devtools: {
      network: {
        onNavigated: { addListener(listener) { onNavigated = listener; } },
        onRequestFinished: {
          addListener(listener) {
            onRequestFinished = listener;
          },
        },
      },
      panels: {
        create() {},
      },
      inspectedWindow: { tabId: 123 },
    },
    scripting: {
      async executeScript(options) {
        calls.push(options);
        if (options.files) { cryptoLoaded = true; return [{ result: null }]; }
        if (needsCrypto && !cryptoLoaded && options.args[0] === "start") return [{ result: { enabled: false, needsCrypto: true } }];
        return [{ result: options.args[0] === "read"
          ? (readResult ? await readResult(options.args[1]) : { requestText: '{"reqBody":{"id":1}}', ...(options.args[1].responseBody ? { responseText: '{"ok":true}' } : {}) })
          : captureResult }];
      },
    },
    runtime: {
      onConnect: {
        addListener(listener) {
          onConnect = listener;
        },
      },
    },
  };

  const source = fs.readFileSync(
    path.join(__dirname, "..", "devtools.js"),
    "utf8",
  );

  const config = fs.readFileSync(path.join(__dirname, "..", "config.js"), "utf8");
  vm.runInNewContext(config + "\n" + source, {
    chrome,
    pageCaptureCommand() {},
    localStorage: { getItem(key) {
      if (values.has(key)) return values.get(key);
      if (key === "json-response-decrypt-enabled") return "false";
      if (key === "json-response-decrypt-configs") return "[]";
      return null;
    }, setItem(key, value) { values.set(key, value); } },
    window: { addEventListener(name, fn) { pageEvents[name] = fn; } },
    clearTimeout(id) { timeouts.delete(id); },
    setTimeout(fn) { const id = Symbol(); timeouts.set(id, fn); return id; },
    clearInterval() {},
    setInterval() { return 1; },
    URL,
    atob, TextDecoder, Uint8Array,
  });

  return { onConnect, onRequestFinished, onNavigated, calls, timeouts, pageEvents };
}

function connectPanel(onConnect) {
  let onMessage;
  const messages = [];
  const port = {
    name: "json-response-panel",
    postMessage(message) {
      messages.push(message);
    },
    onMessage: {
      addListener(listener) {
        onMessage = listener;
      },
    },
    onDisconnect: {
      addListener() {},
    },
  };

  onConnect(port);

  return {
    messages,
    send(message) {
      onMessage(message);
    },
  };
}

function createJsonRequest(index, getContent) {
  return {
    _resourceType: "fetch",
    startedDateTime: String(index),
    request: {
      url: `https://example.test/api/${index}`,
      method: "GET",
      headers: [],
    },
    response: {
      status: 200,
      statusText: "OK",
      headers: [{ name: "content-type", value: "application/json" }],
      content: { size: 2 },
    },
    getContent,
  };
}

test("默认在导航时清空记录和响应缓存", () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  f.onRequestFinished(createJsonRequest(1, (callback) => callback('{"ok":true}', "")));
  const id = panel.messages.find((item) => item.type === "request-added").request.id;
  f.onNavigated();
  assert.ok(panel.messages.some((item) => item.type === "requests-cleared"));
  panel.send({ type: "request-content", id });
  assert.equal(panel.messages.at(-1).reason, "gone");
  assert.equal(connectPanel(f.onConnect).messages[0].requests.length, 0);
});

test("Keep Log 保存后新会话恢复，导入配置的存储事件同步当前会话", () => {
  const values = new Map();
  const first = loadDevtools({ values });
  connectPanel(first.onConnect).send({ type: "set-keep-log", enabled: true });
  const second = loadDevtools({ values });
  const panel = connectPanel(second.onConnect);
  assert.equal(panel.messages[0].keepLog, true);
  values.set("json-response-keep-log", "false");
  second.pageEvents.storage({ key: "json-response-keep-log", newValue: "false" });
  assert.equal(panel.messages.at(-1).type, "keep-log-changed");
  assert.equal(panel.messages.at(-1).enabled, false);
});

test("Keep Log 跨导航保留记录和响应，重连后保持开关，关闭后下次导航清空", () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  panel.send({ type: "set-keep-log", enabled: true });
  f.onRequestFinished(createJsonRequest(2, (callback) => callback('{"saved":true}', "")));
  const id = panel.messages.find((item) => item.type === "request-added").request.id;
  f.onNavigated();
  panel.send({ type: "request-content", id });
  assert.equal(panel.messages.at(-1).content, '{"saved":true}');
  const restored = connectPanel(f.onConnect).messages[0];
  assert.equal(restored.keepLog, true);
  assert.equal(restored.requests.length, 1);
  panel.send({ type: "set-keep-log", enabled: false });
  assert.equal(connectPanel(f.onConnect).messages[0].requests.length, 1);
  f.onNavigated();
  assert.equal(connectPanel(f.onConnect).messages[0].requests.length, 0);
});

test("开启 Keep Log 仍可手动清空，迟到的响应不会恢复已清空记录", () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  panel.send({ type: "set-keep-log", enabled: true });
  let finish;
  f.onRequestFinished(createJsonRequest(3, (callback) => { finish = callback; }));
  const id = panel.messages.find((item) => item.type === "request-added").request.id;
  panel.send({ type: "clear-requests" });
  finish('{"late":true}', "");
  panel.send({ type: "request-content", id });
  assert.equal(panel.messages.at(-1).reason, "gone");
  const restored = connectPanel(f.onConnect).messages[0];
  assert.equal(restored.requests.length, 0);
  assert.equal(restored.keepLog, true);
});

test("reads and caches a response body as soon as the request finishes", () => {
  const { onConnect, onRequestFinished } = loadDevtools();
  const panel = connectPanel(onConnect);
  let reads = 0;

  onRequestFinished(
    createJsonRequest(0, (callback) => {
      reads += 1;
      callback('{"ok":true}', "");
    }),
  );

  assert.equal(reads, 1);

  const added = panel.messages.find((message) => message.type === "request-added");
  panel.send({ type: "request-content", id: added.request.id });

  assert.equal(reads, 1);
  assert.equal(
    panel.messages.find((message) => message.type === "request-content").content,
    '{"ok":true}',
  );
});

test("keeps serving the cached body after DevTools reclaims the HAR entry", () => {
  const { onConnect, onRequestFinished } = loadDevtools();
  const panel = connectPanel(onConnect);
  let reads = 0;

  onRequestFinished(
    createJsonRequest(0, (callback) => {
      reads += 1;
      // The first read runs at completion; later HAR reads are reclaimed.
      callback(reads === 1 ? '{"ok":true}' : null, "");
    }),
  );

  const added = panel.messages.find((message) => message.type === "request-added");
  const request = { type: "request-content", id: added.request.id };

  panel.send(request);
  panel.send(request);

  assert.equal(reads, 1);
  assert.deepEqual(
    panel.messages
      .filter((message) => message.type === "request-content")
      .map((message) => message.content),
    ['{"ok":true}', '{"ok":true}'],
  );
});

test("页面解密尚未完成时刷新，仍能查看已经读取的历史响应正文", async () => {
  // 页面脚本执行跨过导航；HAR 正文在导航后不可再读。
  let finishPlaintext;
  const pendingPlaintext = new Promise((resolve) => { finishPlaintext = resolve; });
  const f = loadDevtools({ readResult: () => pendingPlaintext });
  const panel = connectPanel(f.onConnect);
  panel.send({ type: "set-keep-log", enabled: true });
  await new Promise(setImmediate);
  let reads = 0;
  const request = createJsonRequest(50, (callback) => {
    reads += 1;
    callback(reads === 1 ? '{"dataType":10,"data":"saved-cipher"}' : null, "");
  });
  request.request.postData = { text: '{"encryptKey":"rsa","encryptData":"request"}' };
  f.onRequestFinished(request);
  const id = panel.messages.find((item) => item.type === "request-added").request.id;

  // 用户在解密等待期间刷新，并选中 Keep Log 中保留的同一条请求。
  f.onNavigated();
  panel.send({ type: "request-content", id });
  const response = panel.messages.find((item) => item.type === "request-content");
  finishPlaintext(null);
  await new Promise(setImmediate);
  assert.equal(response?.ok, true);
  assert.equal(response.content, '{"dataType":10,"data":"saved-cipher"}');
  assert.equal(reads, 1);
});

test("首次预取失败但点击重试成功后，跨刷新查看复用重试得到的正文", async () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  panel.send({ type: "set-keep-log", enabled: true });
  await new Promise(setImmediate);
  let reads = 0;
  f.onRequestFinished(createJsonRequest(51, (callback) => {
    reads += 1;
    callback(reads === 2 ? '{"recovered":true}' : null, "");
  }));
  const id = panel.messages.find((item) => item.type === "request-added").request.id;
  panel.send({ type: "request-content", id });
  await new Promise(setImmediate);
  assert.equal(panel.messages.filter((item) => item.type === "request-content").at(-1).content, '{"recovered":true}');

  // 再次导航后 HAR 已不可读，之前成功读取的内容仍应可用。
  f.onNavigated();
  panel.send({ type: "request-content", id });
  await new Promise(setImmediate);
  const response = panel.messages.filter((item) => item.type === "request-content").at(-1);
  assert.equal(response.ok, true);
  assert.equal(response.content, '{"recovered":true}');
  assert.equal(reads, 2);
});

test("页面明文读取挂起时先显示缓存正文，读取完成后补齐解密结果", async () => {
  // 正文已成功读取，页面注入暂未返回时也不能让详情一直停在加载状态。
  let finishPlaintext;
  const pendingPlaintext = new Promise((resolve) => { finishPlaintext = resolve; });
  const f = loadDevtools({ readResult: (input) => input.responseBody ? pendingPlaintext : null });
  const panel = connectPanel(f.onConnect);
  await new Promise(setImmediate);
  const request = createJsonRequest(52, (callback) => callback('{"dataType":10,"data":"saved-cipher"}', ""));
  request.request.postData = { text: '{"encryptKey":"rsa","encryptData":"request"}' };
  f.onRequestFinished(request);
  const id = panel.messages.find((item) => item.type === "request-added").request.id;
  panel.send({ type: "request-content", id });
  const immediate = panel.messages.find((item) => item.type === "request-content");

  finishPlaintext({ requestText: '{"id":1}', responseText: '{"decoded":true}' });
  await new Promise(setImmediate);
  assert.equal(immediate?.content, '{"dataType":10,"data":"saved-cipher"}');
  const complete = panel.messages.filter((item) => item.type === "request-content").at(-1);
  assert.equal(complete.plaintext.responseText, '{"decoded":true}');
});

test("迟到的预取仅取得请求明文时，不覆盖点击读取已取得的响应明文", async () => {
  let finishPrefetch;
  const pendingPrefetch = new Promise((resolve) => { finishPrefetch = resolve; });
  let responseReads = 0;
  const f = loadDevtools({ readResult(input) {
    if (!input.responseBody) return { requestText: '{"id":1}' };
    responseReads += 1;
    return responseReads === 1 ? pendingPrefetch : { requestText: '{"id":1}', responseText: '{"decoded":true}' };
  } });
  const panel = connectPanel(f.onConnect);
  await new Promise(setImmediate);
  const request = createJsonRequest(53, (callback) => callback('{"dataType":10,"data":"saved-cipher"}', ""));
  request.request.postData = { text: '{"encryptKey":"rsa","encryptData":"request"}' };
  f.onRequestFinished(request);
  const id = panel.messages.find((item) => item.type === "request-added").request.id;
  panel.send({ type: "request-content", id });
  await new Promise(setImmediate);

  // 先成功取得响应明文，随后才收到预取的部分结果；再次查看仍应直接使用完整缓存。
  finishPrefetch({ requestText: '{"id":1}' });
  await new Promise(setImmediate);
  panel.send({ type: "request-content", id });
  await new Promise(setImmediate);
  const response = panel.messages.filter((item) => item.type === "request-content").at(-1);
  assert.equal(response.plaintext.responseText, '{"decoded":true}');
  assert.equal(responseReads, 2);
});

test("迟到的 HAR 预取不能清除点击重试已缓存的响应明文", async () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  panel.send({ type: "set-keep-log", enabled: true });
  await new Promise(setImmediate);
  let finishPrefetch;
  let reads = 0;
  const body = '{"dataType":10,"data":"saved-cipher"}';
  const request = createJsonRequest(54, (callback) => {
    reads += 1;
    if (reads === 1) finishPrefetch = callback;
    else callback(body, "");
  });
  request.request.postData = { text: '{"encryptKey":"rsa","encryptData":"request"}' };
  f.onRequestFinished(request);
  const id = panel.messages.find((item) => item.type === "request-added").request.id;
  panel.send({ type: "request-content", id });
  await new Promise(setImmediate);

  // 重试先成功；导航后原始预取才回调，此时不能再从页面重新获取明文。
  f.onNavigated();
  finishPrefetch(body, "");
  panel.send({ type: "request-content", id });
  const response = panel.messages.filter((item) => item.type === "request-content").at(-1);
  assert.equal(response.plaintext?.responseText, '{"ok":true}');
  assert.equal(reads, 2);
});

test("点击重试取得正文后，即使页面解密挂起也立即展示正文", async () => {
  let finishPlaintext;
  const pendingPlaintext = new Promise((resolve) => { finishPlaintext = resolve; });
  const f = loadDevtools({ readResult: (input) => input.responseBody ? pendingPlaintext : null });
  const panel = connectPanel(f.onConnect);
  await new Promise(setImmediate);
  let reads = 0;
  const body = '{"dataType":10,"data":"recovered-cipher"}';
  const request = createJsonRequest(55, (callback) => {
    reads += 1;
    callback(reads === 1 ? null : body, "");
  });
  request.request.postData = { text: '{"encryptKey":"rsa","encryptData":"request"}' };
  f.onRequestFinished(request);
  const id = panel.messages.find((item) => item.type === "request-added").request.id;
  panel.send({ type: "request-content", id });
  const immediate = panel.messages.find((item) => item.type === "request-content");

  finishPlaintext({ responseText: '{"decoded":true}' });
  await new Promise(setImmediate);
  assert.equal(immediate?.content, body);
  assert.equal(panel.messages.filter((item) => item.type === "request-content").at(-1).plaintext.responseText, '{"decoded":true}');
});

test("选中请求后预取稍晚解密成功，当前详情自动补齐明文且不推送给其他面板", async () => {
  let finishPrefetch;
  const pendingPrefetch = new Promise((resolve) => { finishPrefetch = resolve; });
  let responseReads = 0;
  const f = loadDevtools({ readResult(input) {
    if (!input.responseBody) return null;
    responseReads += 1;
    return responseReads === 1 ? pendingPrefetch : null;
  } });
  const selected = connectPanel(f.onConnect);
  const other = connectPanel(f.onConnect);
  await new Promise(setImmediate);
  const request = createJsonRequest(56, (callback) => callback('{"dataType":10,"data":"saved-cipher"}', ""));
  request.request.postData = { text: '{"encryptKey":"rsa","encryptData":"request"}' };
  f.onRequestFinished(request);
  const id = selected.messages.find((item) => item.type === "request-added").request.id;
  selected.send({ type: "request-content", id });
  await new Promise(setImmediate);
  assert.equal(selected.messages.filter((item) => item.type === "request-content").at(-1).plaintext, null);

  // 点击查询没有取得明文，但较早开始的预取随后成功；无须用户再点击一次。
  finishPrefetch({ requestText: '{"id":1}', responseText: '{"decoded":true}' });
  await new Promise(setImmediate);
  assert.equal(selected.messages.filter((item) => item.type === "request-content").at(-1).plaintext?.responseText, '{"decoded":true}');
  assert.equal(other.messages.some((item) => item.type === "request-content"), false);
});

test("automatically connects without settings or keys and stops when DevTools closes", async () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  await new Promise(setImmediate);
  assert.equal(f.calls[0].args[0], "start");
  assert.equal(f.calls[0].target.tabId, 123);
  assert.equal(f.calls[0].world, "MAIN");
  assert.equal(panel.messages.find((item) => item.type === "page-capture-status").enabled, true);
  f.pageEvents.pagehide();
  await new Promise(setImmediate);
  assert.equal(f.calls.at(-1).args[0], "stop");
  assert.equal(f.timeouts.size, 0);
});

test("automatically reconnects after page navigation", async () => {
  const f = loadDevtools();
  await new Promise(setImmediate);
  f.onNavigated();
  for (const fn of [...f.timeouts.values()]) fn();
  await new Promise(setImmediate);
  assert.equal(f.calls.filter((item) => item.args[0] === "start").length, 2);
});

test("caches captured plaintext together with the response body", async () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  await new Promise(setImmediate);
  const request = createJsonRequest(7, (callback) => callback('{"dataType":10,"data":"cipher-response"}', ""));
  request.request.postData = { text: '{"encryptData":"cipher-request","encryptKey":"rsa"}' };
  f.onRequestFinished(request);
  await new Promise(setImmediate);
  const added = panel.messages.find((message) => message.type === "request-added");
  assert.equal(added.request.plaintext, undefined);

  panel.send({ type: "request-content", id: added.request.id });
  await new Promise(setImmediate);

  const reads = f.calls.filter((item) => item.args[0] === "read");
  // One read fills the cache at completion; the other resolves request plaintext.
  assert.equal(reads.length, 2);
  assert.equal(reads[0].args[1].requestBody, request.request.postData.text);
  assert.equal(
    reads[0].args[1].responseBody,
    '{"dataType":10,"data":"cipher-response"}',
  );

  const response = panel.messages.find((message) => message.type === "request-content");
  assert.equal(response.content, '{"dataType":10,"data":"cipher-response"}');
  assert.equal(response.plaintext.responseText, '{"ok":true}');
});

test("renders captured request plaintext even when the response body is unavailable", async () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  await new Promise(setImmediate);
  const request = createJsonRequest(8, () => {});
  request.request.postData = { text: '{"encryptData":"pending-request","encryptKey":"rsa"}' };
  f.onRequestFinished(request);
  const added = panel.messages.find((message) => message.type === "request-added");
  panel.send({ type: "request-content", id: added.request.id });
  await new Promise(setImmediate);
  const plaintext = panel.messages.find((message) => message.type === "request-plaintext");
  assert.equal(plaintext.id, added.request.id);
  assert.equal(plaintext.plaintext.requestText, '{"reqBody":{"id":1}}');
  assert.equal(plaintext.plaintext.responseText, undefined);
  assert.equal(panel.messages.some((message) => message.type === "request-content"), false);
});

test("loads the packaged private decoder only when production fallback requests it", async () => {
  const f = loadDevtools({ needsCrypto: true });
  await new Promise(setImmediate);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[0].args[0], "start");
  assert.equal(f.calls[1].files[0], "lib/page-crypto.js");
  assert.equal(f.calls[1].world, "MAIN");
  assert.equal(f.calls[2].args[0], "start");
});

test("缓存只有请求明文时，后续查看仍补齐响应明文", async () => {
  let responseReads = 0;
  const f = loadDevtools({ readResult(input) {
    if (input.responseBody) responseReads += 1;
    return { requestText: '{"id":1}', ...(responseReads > 1 && input.responseBody ? { responseText: '{"ok":true}' } : {}) };
  } });
  const panel = connectPanel(f.onConnect);
  await new Promise(setImmediate);
  const request = createJsonRequest(10, (callback) => callback('{"dataType":10,"data":"cipher"}', ""));
  request.request.postData = { text: '{"encryptKey":"rsa","encryptData":"request"}' };
  f.onRequestFinished(request);
  await new Promise(setImmediate);
  const id = panel.messages.find((item) => item.type === "request-added").request.id;
  panel.send({ type: "request-content", id });
  await new Promise(setImmediate);
  // 先收到已有正文，再收到补齐明文后的同一条响应。
  assert.equal(panel.messages.filter((item) => item.type === "request-content").at(-1).plaintext.responseText, '{"ok":true}');
});

test("Base64 HAR 响应先按 UTF-8 解码，再捕获混合明文并提供 JSON 内容", async () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  await new Promise(setImmediate);
  const body = '{"dataType":10,"data":"cipher","message":"中文😀"}';
  const request = createJsonRequest(11, (callback) => callback(Buffer.from(body).toString("base64"), "base64"));
  request.request.postData = { text: '{"encryptKey":"rsa","encryptData":"request"}' };
  f.onRequestFinished(request);
  await new Promise(setImmediate);
  const id = panel.messages.find((item) => item.type === "request-added").request.id;
  panel.send({ type: "request-content", id });
  await new Promise(setImmediate);
  const response = panel.messages.find((item) => item.type === "request-content");
  assert.equal(response.content, body);
  assert.equal(response.encoding, "");
  assert.equal(response.plaintext.responseText, '{"ok":true}');
  assert.ok(f.calls.some((item) => item.args?.[0] === "read" && item.args[1].responseBody === body));
});

test("全文搜索订阅提供未选中接口的缓存响应，且不重新读取 HAR", () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  let reads = 0;
  f.onRequestFinished(createJsonRequest(30, (callback) => { reads += 1; callback('{"name":"未选中的响应"}', ""); }));
  f.onRequestFinished(createJsonRequest(31, (callback) => { reads += 1; callback('{"count":0}', ""); }));
  panel.send({ type: "subscribe-search-content" });
  const indexed = panel.messages.filter((item) => item.type === "request-search-content");
  assert.equal(indexed.length, 2);
  assert.equal(indexed[0].content, '{"name":"未选中的响应"}');
  assert.equal(indexed[1].content, '{"count":0}');
  assert.equal(panel.messages.at(-1).type, "search-content-ready");
  assert.equal(reads, 2);
});

test("全文搜索订阅后新增和迟到的响应自动进入索引，清空后不会恢复", () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  panel.send({ type: "subscribe-search-content" });
  let finish;
  f.onRequestFinished(createJsonRequest(32, (callback) => { finish = callback; }));
  const added = panel.messages.find((item) => item.type === "request-added");
  finish('{"enabled":false}', "");
  const indexed = panel.messages.find((item) => item.type === "request-search-content");
  assert.equal(indexed?.id, added.request.id);
  assert.equal(indexed?.content, '{"enabled":false}');
  assert.ok(panel.messages.indexOf(added) < panel.messages.indexOf(indexed));
  let late;
  f.onRequestFinished(createJsonRequest(33, (callback) => { late = callback; }));
  panel.send({ type: "clear-requests" });
  const count = panel.messages.filter((item) => item.type === "request-search-content").length;
  late('{"late":true}', "");
  assert.equal(panel.messages.filter((item) => item.type === "request-search-content").length, count);
});

test("全文搜索对超大或未就绪的响应返回原因，不谎报已搜索完整内容", () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  const oversized = createJsonRequest(34, () => assert.fail("超大响应不应读取"));
  oversized.response.content.size = 6 * 1024 * 1024;
  f.onRequestFinished(oversized);
  f.onRequestFinished(createJsonRequest(35, () => {}));
  panel.send({ type: "subscribe-search-content" });
  assert.deepEqual(panel.messages.filter((item) => item.type === "request-search-content").map((item) => item.reason), ["oversized", "unavailable"]);
});

test("全文搜索索引保留同一请求的 RSA + AES 捕获明文", async () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  await new Promise(setImmediate);
  const request = createJsonRequest(36, (callback) => callback('{"dataType":10,"data":"cipher"}', ""));
  request.request.postData = { text: '{"encryptKey":"rsa","encryptData":"cipher"}' };
  f.onRequestFinished(request);
  await new Promise(setImmediate);
  panel.send({ type: "subscribe-search-content" });
  const indexed = panel.messages.find((item) => item.type === "request-search-content");
  assert.equal(indexed?.plaintext.responseText, '{"ok":true}');
  assert.equal(indexed?.plaintext.requestText, '{"reqBody":{"id":1}}');
});

test("取消的 XHR 即使没有 JSON 响应头也记录 cancel，且不等待响应体", () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  const request = createJsonRequest(40, () => assert.fail("取消请求不应读取响应体"));
  request.response = { status: 0, statusText: "", _error: "net::ERR_ABORTED", headers: [], content: { size: 0 } };
  f.onRequestFinished(request);
  const record = panel.messages.find((item) => item.type === "request-added")?.request;
  assert.ok(record);
  assert.equal(record.canceled, true);
  assert.equal(record.status, 0);
  panel.send({ type: "request-content", id: record.id });
  assert.equal(panel.messages.find((item) => item.type === "request-content").reason, "canceled");
});

test("其他网络失败和普通 HTTP 状态不能被误标为 cancel", () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  for (const [index, status, error] of [[41, 0, "net::ERR_FAILED"], [42, 200, ""], [43, 500, ""]]) {
    const request = createJsonRequest(index, (callback) => callback("{}", ""));
    request.response.status = status;
    request.response._error = error;
    f.onRequestFinished(request);
  }
  assert.ok(panel.messages.filter((item) => item.type === "request-added").every((item) => item.request.canceled === false));
});
