const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

/** 加载真实解密库和面板入口，配置与捕获结果使用隔离内存。 */
function fixture() {
  const values = new Map();
  const context = vm.createContext({
    crypto: globalThis.crypto,
    navigator: { appName: "Netscape" },
    setTimeout, clearTimeout,
    localStorage: { getItem: (key) => values.get(key) ?? null },
  });
  context.window = context;
  context.self = context;
  for (const file of ["lib/crypto-js.js", "lib/sm4.js", "lib/jsencrypt.js", "config.js", "decrypt.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context);
  }
  const panel = fs.readFileSync(path.join(__dirname, "..", "panel.js"), "utf8");
  const settings = panel.slice(panel.indexOf("function isDecryptWanted()"), panel.indexOf("// ── Update check"));
  const helpers = panel.slice(panel.indexOf("function tryDecryptFields("), panel.indexOf("// ── Search toggle buttons"));
  const searchHelpers = panel.slice(panel.indexOf("function stringifySearchValue("), panel.indexOf("function refreshSearchContentMatches("));
  const cacheHelpers = panel.slice(panel.indexOf("function getProcessedRequestData("), panel.indexOf("function stringifySearchValue("));
  vm.runInContext(`let activePagePlaintext = null; let activeRequest = { id: "request-1" }; const processedRequestCache = new Map(); const MAX_PROCESSED_CACHE_BYTES = 64 * 1024 * 1024; let processedCacheBytes = 0; ${settings}\n${helpers}\n${cacheHelpers}\n${searchHelpers}`, context);
  const evaluate = (expression) => vm.runInContext(expression, context);
  const config = evaluate("CONFIG");
  values.set(config.STORAGE_KEYS.DECRYPT_ENABLED, "true");
  const key = "sm4-test-key1234";
  const aesKey = "aes-test-key1234";
  const keyConfigs = [{ algorithm: "AES", key: aesKey }, { algorithm: "SM4", key }];
  const configure = (keys = keyConfigs) => values.set(config.STORAGE_KEYS.DECRYPT_CONFIGS, JSON.stringify(keys));
  configure();
  const trace = [];
  const decryptor = evaluate("DECRYPTOR");
  const decrypt = decryptor.decrypt.bind(decryptor);
  decryptor.decrypt = (...args) => { trace.push(args[1]); return decrypt(...args); };
  const hybrid = decryptor.decryptHybrid.bind(decryptor);
  decryptor.decryptHybrid = (...args) => { trace.push("HYBRID_RSA_AES"); return hybrid(...args); };
  const sm4 = (value) => context.CryptoJS.enc.Base64.stringify(context.CryptoJS.enc.Utf8.parse(
    context.sm4.encrypt(JSON.stringify(value), Buffer.from(key).toString("hex")),
  ));
  const aes = (value, secret = aesKey) => context.CryptoJS.AES.encrypt(
    JSON.stringify(value), context.CryptoJS.enc.Utf8.parse(secret),
    { mode: context.CryptoJS.mode.ECB, padding: context.CryptoJS.pad.Pkcs7 },
  ).ciphertext.toString(context.CryptoJS.enc.Base64);
  return { context, evaluate, values, config, configure, keyConfigs, trace, sm4, aes };
}

/** 将跨 VM 对象转换成普通 JSON，断言实际展示的数据。 */
function plain(value) { return JSON.parse(JSON.stringify(value)); }

test("导航后捕获未连接时，仍展示 Keep Log 中已经缓存的 RSA + AES 明文", () => {
  const f = fixture();
  const source = fs.readFileSync(path.join(__dirname, "..", "panel.js"), "utf8");
  let receive;
  f.context.port = { onMessage: { addListener(fn) { receive = fn; } } };
  f.context.renderRequestViewer = () => {};
  f.context.renderResponseBody = (record, content) => {
    f.context.rendered = f.context.tryDecryptFields(JSON.parse(content), record);
  };
  f.evaluate("let pageCaptureEnabled = false; const requests = [activeRequest];");
  f.evaluate(source.slice(source.indexOf("port?.onMessage.addListener("), source.indexOf("// Sliding indicator bar")));
  receive({ type: "request-content", id: "request-1", ok: true,
    content: '{"dataType":10,"data":"cipher"}',
    plaintext: { requestText: '{"id":1}', responseText: '{"oldPage":true}' },
  });
  assert.deepEqual(plain(f.context.rendered.data), { oldPage: true });
  assert.deepEqual(plain(f.context.tryDecryptPayload({ encryptData: "cipher", encryptKey: "rsa" }).data), { id: 1 });
});

test("请求与响应先采用 SM4 明文，不被自动捕获覆盖", () => {
  const f = fixture();
  f.evaluate('activePagePlaintext = { id: "request-1", requestText: "{\\"source\\":\\"capture\\"}", responseText: "{\\"source\\":\\"capture\\"}" }');
  const ciphertext = f.sm4({ source: "sm4", count: 0, enabled: false });
  const response = f.context.tryDecryptFields({ dataType: 10, data: ciphertext }, { id: "request-1" });
  const request = f.context.tryDecryptPayload({ encryptData: ciphertext });
  assert.deepEqual(plain(response.__dec__data), { source: "sm4", count: 0, enabled: false });
  assert.deepEqual(plain(request.__dec__encryptData), { source: "sm4", count: 0, enabled: false });
  assert.deepEqual(f.trace, ["SM4", "SM4"]);
});

test("SM4 失败后请求与响应使用捕获的 RSA + AES 明文", () => {
  const f = fixture();
  f.evaluate('activePagePlaintext = { id: "request-1", requestText: "{\\"source\\":\\"capture\\"}", responseText: "{\\"source\\":\\"capture\\"}" }');
  const data = f.aes({ source: "hybrid" });
  const response = f.context.tryDecryptFields({ dataType: 10, data }, { id: "request-1" });
  const request = f.context.tryDecryptPayload({ encryptData: data, encryptKey: "rsa-key" });
  assert.deepEqual(plain(response.data), { source: "capture" });
  assert.deepEqual(plain(request.data), { source: "capture" });
  assert.equal("encryptKey" in request, false);
  assert.ok(f.trace.length >= 2);
  assert.ok(f.trace.every((algorithm) => algorithm === "SM4"));
});

test("SM4 失败后用同一请求的 RSA 私钥解密请求及响应", () => {
  const f = fixture();
  const server = new f.context.JSEncrypt({ default_key_size: 512 });
  const privateKey = server.getPrivateKey();
  f.configure([{ algorithm: "HYBRID_RSA_AES", key: privateKey }, ...f.keyConfigs]);
  const secret = f.context.CryptoJS.enc.Base64.stringify(f.context.CryptoJS.lib.WordArray.random(16));
  const body = { encryptData: f.aes({ reqBody: { id: 1 } }, secret), encryptKey: server.encrypt(secret) };
  const response = f.context.tryDecryptFields({ dataType: 10, data: f.aes({ count: 2 }, secret) }, { requestBody: JSON.stringify(body) });
  assert.deepEqual(plain(response.data), { count: 2 });
  assert.deepEqual(f.trace, ["SM4", "HYBRID_RSA_AES"]);
  f.trace.length = 0;
  assert.deepEqual(plain(f.context.tryDecryptPayload(body).data), { reqBody: { id: 1 } });
  assert.equal(f.trace[0], "SM4");
  assert.equal(f.trace.at(-1), "HYBRID_RSA_AES");
});

test("保留固定 AES 备用解密及嵌套字段配置", () => {
  const f = fixture();
  const data = { data: f.aes({ count: 0 }), untouched: f.sm4({ keep: true }) };
  const result = plain(f.context.tryDecryptFields([data], {}));
  assert.deepEqual(result[0].__dec__data, { count: 0 });
  assert.equal(result[0].untouched, data.untouched);
  assert.deepEqual(f.trace, ["SM4", "AES"]);
});

test("多组 SM4 密钥逐一尝试，混合字段不重复解密已还原的明文", () => {
  const f = fixture();
  f.configure([{ algorithm: "SM4", key: "wrong-key-1234567" }, ...f.keyConfigs]);
  const encryptedInsidePlaintext = f.aes({ untouched: true });
  const payload = {
    first: f.sm4({ text: encryptedInsidePlaintext }),
    nested: [{ second: f.aes({ count: 0 }) }],
  };
  const result = plain(f.context.tryDecryptPayload(payload));
  assert.deepEqual(result.__dec__first, { text: encryptedInsidePlaintext });
  assert.deepEqual(result.nested[0].__dec__second, { count: 0 });
  assert.equal(payload.first, f.sm4({ text: encryptedInsidePlaintext }));
  assert.deepEqual(f.trace, ["SM4", "SM4", "SM4", "SM4", "AES"]);
});

test("关闭备用解密仍允许自动捕获；所有方式失败保留密文", () => {
  const f = fixture();
  f.values.set(f.config.STORAGE_KEYS.DECRYPT_ENABLED, "false");
  f.evaluate('activePagePlaintext = { id: "request-1", responseText: "{\\"ok\\":true}" }');
  assert.deepEqual(plain(f.context.tryDecryptFields({ dataType: 10, data: "cipher" }, { id: "request-1" }).data), { ok: true });
  assert.deepEqual(f.trace, []);
  f.values.set(f.config.STORAGE_KEYS.DECRYPT_ENABLED, "true");
  f.evaluate("activePagePlaintext = null");
  const original = { dataType: 10, data: "not-ciphertext", encryptData: "original" };
  assert.deepEqual(plain(f.context.tryDecryptFields(original, {})), original);
  const request = { encryptData: "not-ciphertext", encryptKey: "rsa-key" };
  assert.deepEqual(plain(f.context.tryDecryptPayload(request)), request);
});

test("全文搜索使用每个接口自己的捕获明文，不借用当前选中请求", () => {
  const f = fixture();
  f.values.set(f.config.STORAGE_KEYS.DECRYPT_ENABLED, "false");
  f.evaluate('activePagePlaintext = { id: "request-1", requestText: "{\\"wrong\\":true}", responseText: "{\\"wrong\\":true}" }');
  const record = { id: "request-2", requestBody: '{"encryptData":"cipher"}' };
  const text = f.context.buildRequestSearchText(record, '{"dataType":10,"data":"cipher"}', {
    requestText: '{"query":"未选中请求的参数"}', responseText: '{"result":"未选中接口的响应"}',
  });
  assert.ok(text.includes("未选中请求的参数"));
  assert.ok(text.includes("未选中接口的响应"));
  assert.equal(text.includes("wrong"), false);
  assert.equal(f.evaluate("activeRequest.id"), "request-1");
  assert.equal(f.evaluate("activePagePlaintext.id"), "request-1");
});

test("全文搜索复用 SM4 解密并保留字段名称、0、false 与 null", () => {
  const f = fixture();
  const record = { id: "request-2", requestBody: JSON.stringify({ encryptData: f.sm4({ keyword: "请求明文" }) }) };
  const text = f.context.buildRequestSearchText(record, JSON.stringify({ data: f.sm4({ label: "响应明文", count: 0, enabled: false, value: null }) }), null);
  assert.ok(text.includes("请求明文"));
  assert.ok(text.includes("响应明文"));
  assert.ok(text.includes('"data":'));
  assert.equal(text.includes("__dec__"), false);
  assert.ok(text.includes('"count":0'));
  assert.ok(text.includes('"enabled":false'));
  assert.ok(text.includes('"value":null'));
});

test("全文搜索保留非 JSON 响应，以及 JSON 根节点的 0 与 false", () => {
  const f = fixture();
  assert.equal(f.context.buildRequestSearchText({ id: "request-2" }, "原始内容", null), "原始内容");
  assert.equal(f.context.buildRequestSearchText({ id: "request-2" }, "0", null), "0");
  assert.equal(f.context.buildRequestSearchText({ id: "request-2" }, "false", null), "false");
});

test("同一条请求的参数、响应和搜索复用解密缓存，同 URL 的下一次请求独立处理", () => {
  const f = fixture();
  const record = { id: "first", url: "https://example.test/api", requestBody: JSON.stringify({ encryptData: f.sm4({ keyword: "参数" }) }) };
  const body = JSON.stringify({ data: f.sm4({ keyword: "响应" }) });
  const payload = f.context.getProcessedRequestData(record, null);
  const response = f.context.getProcessedResponseData(record, body, null);
  const decryptions = f.trace.length;
  assert.ok(decryptions > 0);
  assert.equal(f.context.getProcessedRequestData(record, null), payload);
  assert.equal(f.context.getProcessedResponseData(record, body, null), response);
  f.context.buildRequestSearchText(record, body, null);
  assert.equal(f.trace.length, decryptions);
  const next = { ...record, id: "second" };
  f.context.getProcessedResponseData(next, body, null);
  assert.ok(f.trace.length > decryptions);
});

test("补齐一条请求的明文只更新该条缓存，不影响其他请求或已缓存的参数", () => {
  const f = fixture();
  f.values.set(f.config.STORAGE_KEYS.DECRYPT_ENABLED, "false");
  const first = { id: "first", requestBody: '{"encryptData":"cipher"}' };
  const second = { ...first, id: "second" };
  const body = '{"dataType":10,"data":"cipher"}';
  const requestCapture = { id: "first", requestText: '{"keyword":"已捕获参数"}' };
  const payload = f.context.getProcessedRequestData(first, requestCapture);
  const other = f.context.getProcessedResponseData(second, body, null);
  f.context.getProcessedResponseData(first, body, requestCapture);
  const response = f.context.getProcessedResponseData(first, body, { ...requestCapture, responseText: '{"keyword":"迟到的响应明文"}' });
  assert.equal(plain(response).data.keyword, "迟到的响应明文");
  assert.equal(f.context.getProcessedRequestData(first, null), payload);
  assert.equal(f.context.getProcessedResponseData(second, body, null), other);
  assert.equal(plain(other).data, "cipher");
});

test("解密缓存按记录删除，清空后再次查看才重新解密", () => {
  const f = fixture();
  const record = { id: "first" };
  const body = JSON.stringify({ data: f.sm4({ count: 0, enabled: false }) });
  f.context.getProcessedResponseData(record, body, null);
  const decryptions = f.trace.length;
  f.context.clearProcessedRequestCache("first");
  assert.equal(f.evaluate("processedRequestCache.size"), 0);
  f.context.getProcessedResponseData(record, body, null);
  assert.ok(f.trace.length > decryptions);
  f.context.clearProcessedRequestCache();
  assert.equal(f.evaluate("processedRequestCache.size"), 0);
  assert.equal(f.evaluate("processedCacheBytes"), 0);
});
