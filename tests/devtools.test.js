const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadDevtools({ captureResult = { enabled: true }, needsCrypto = false } = {}) {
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
          ? { requestText: '{"reqBody":{"id":1}}', ...(options.args[1].responseBody ? { responseText: '{"ok":true}' } : {}) }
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
      if (key === "json-response-decrypt-enabled") return "false";
      if (key === "json-response-decrypt-configs") return "[]";
      return null;
    } },
    window: { addEventListener(name, fn) { pageEvents[name] = fn; } },
    clearTimeout(id) { timeouts.delete(id); },
    setTimeout(fn) { const id = Symbol(); timeouts.set(id, fn); return id; },
    clearInterval() {},
    setInterval() { return 1; },
    URL,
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

test("does not read a response body until the panel requests it", () => {
  const { onConnect, onRequestFinished } = loadDevtools();
  const panel = connectPanel(onConnect);
  let reads = 0;

  onRequestFinished(
    createJsonRequest(0, (callback) => {
      reads += 1;
      callback('{"ok":true}', "");
    }),
  );

  assert.equal(reads, 0);

  const added = panel.messages.find((message) => message.type === "request-added");
  panel.send({ type: "request-content", id: added.request.id });

  assert.equal(reads, 1);
});

test("reads the response body again on every panel request", () => {
  const { onConnect, onRequestFinished } = loadDevtools();
  const panel = connectPanel(onConnect);
  let reads = 0;

  onRequestFinished(
    createJsonRequest(0, (callback) => {
      reads += 1;
      callback(`{"read":${reads}}`, "");
    }),
  );

  const added = panel.messages.find((message) => message.type === "request-added");
  const request = { type: "request-content", id: added.request.id };

  panel.send(request);
  panel.send(request);

  assert.equal(reads, 2);
  assert.deepEqual(
    panel.messages
      .filter((message) => message.type === "request-content")
      .map((message) => message.content),
    ['{"read":1}', '{"read":2}'],
  );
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

test("supplies captured plaintext for the same HAR entry without persisting response bodies", async () => {
  const f = loadDevtools();
  const panel = connectPanel(f.onConnect);
  await new Promise(setImmediate);
  const request = createJsonRequest(7, (callback) => callback('{"dataType":10,"data":"cipher-response"}', ""));
  request.request.postData = { text: '{"encryptData":"cipher-request","encryptKey":"rsa"}' };
  f.onRequestFinished(request);
  const added = panel.messages.find((message) => message.type === "request-added");
  panel.send({ type: "request-content", id: added.request.id });
  await new Promise(setImmediate);
  const read = f.calls.find((item) => item.args[0] === "read");
  assert.equal(read.args[1].requestBody, request.request.postData.text);
  const response = panel.messages.find((message) => message.type === "request-content");
  assert.equal(response.plaintext.responseText, '{"ok":true}');
  assert.equal(added.request.plaintext, undefined);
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
