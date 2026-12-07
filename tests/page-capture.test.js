const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function fixture() {
  const timers = new Map();
  const context = vm.createContext({
    crypto: { getRandomValues: (array) => globalThis.crypto.getRandomValues(array), subtle: globalThis.crypto.subtle },
    atob, btoa, TextEncoder, TextDecoder, queueMicrotask,
    URL, location: { origin: "http://localhost", href: "http://localhost/" },
    performance: { getEntriesByType: () => [] },
    setTimeout(fn) { const id = Symbol(); timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  context.window = context;
  for (const file of ["lib/crypto-js.js", "page-capture.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context);
  }
  const crypto = context.CryptoJS;
  const encrypt = (value, key) => crypto.AES.encrypt(crypto.enc.Utf8.parse(JSON.stringify(value)), key,
    { mode: crypto.mode.ECB, padding: crypto.pad.Pkcs7 }).ciphertext.toString(crypto.enc.Base64);
  const key = () => crypto.enc.Utf8.parse(crypto.enc.Base64.stringify(crypto.lib.WordArray.random(16)));
  return { context, crypto, encrypt, key, timers, call: context.pageCaptureCommand };
}

test("captures concurrent hybrid requests and decrypts each response with its own key", async () => {
  const f = fixture();
  assert.equal((await f.call("start")).enabled, true);
  const firstKey = f.key();
  const secondKey = f.key();
  const first = f.encrypt({ reqBody: { id: 1 } }, firstKey);
  const second = f.encrypt({ reqBody: { id: 2 } }, secondKey);
  for (const [ciphertext, key, id] of [[second, secondKey, 2], [first, firstKey, 1]]) {
    const result = await f.call("read", {
      requestBody: JSON.stringify({ encryptData: ciphertext, encryptKey: "rsa-key" }),
      responseBody: JSON.stringify({ dataType: 10, data: f.encrypt({ id, ok: true }, key) }),
    });
    assert.deepEqual(JSON.parse(result.requestText), { reqBody: { id } });
    assert.deepEqual(JSON.parse(result.responseText), { id, ok: true });
    assert.deepEqual(Object.keys(result).sort(), ["requestText", "responseText"]);
  }
});

test("keeps AES output unchanged, avoids double hooks, and restores the original on stop", async () => {
  const f = fixture();
  const key = f.key();
  const original = f.crypto.AES.encrypt;
  const before = f.encrypt({ count: 0 }, key);
  await f.call("start");
  const wrapper = f.crypto.AES.encrypt;
  await f.call("start");
  assert.equal(f.crypto.AES.encrypt, wrapper);
  assert.equal(f.encrypt({ count: 0 }, key), before);
  await f.call("stop");
  assert.equal(f.crypto.AES.encrypt, original);
  assert.equal(f.timers.size, 0);
  assert.equal(await f.call("read", { requestBody: JSON.stringify({ encryptData: before, encryptKey: "rsa" }) }), null);
});

test("clear and expired extension heartbeat discard captured data", async () => {
  const f = fixture();
  await f.call("start");
  const cipher = f.encrypt({ foo: 1 }, f.key());
  await f.call("clear");
  assert.equal(await f.call("read", { requestBody: JSON.stringify({ encryptData: cipher, encryptKey: "rsa" }) }), null);
  for (const fn of [...f.timers.values()]) fn();
  assert.equal((await f.call("heartbeat")).enabled, false);
});

test("does not invent plaintext for requests sent before capture or unencrypted responses", async () => {
  const f = fixture();
  const prior = f.encrypt({ old: true }, f.key());
  await f.call("start");
  assert.equal(await f.call("read", { requestBody: JSON.stringify({ encryptData: prior, encryptKey: "rsa" }) }), null);
  const cipher = f.encrypt({ current: true }, f.key());
  const result = await f.call("read", {
    requestBody: JSON.stringify({ encryptData: cipher, encryptKey: "rsa" }),
    responseBody: JSON.stringify({ code: 0, data: { plain: true } }),
  });
  assert.equal(result.responseText, undefined);
  assert.deepEqual(JSON.parse(result.requestText), { current: true });
});

test("reports unsupported pages without installing hooks", async () => {
  const f = fixture();
  f.context.CryptoJS = undefined;
  f.context.crypto.getRandomValues = undefined;
  assert.equal((await f.call("start")).enabled, false);
});

test("混合响应的无效填充不能当成解密成功，仍保留请求明文", async () => {
  const f = fixture();
  await f.call("start");
  const key = f.key();
  const cipher = f.encrypt({ id: 1 }, key);
  // 构造完整 AES 分组但无合法 PKCS7 填充，避免依赖随机损坏恰好触发异常。
  const invalid = f.crypto.AES.encrypt(f.crypto.lib.WordArray.create([0, 0, 0, 0], 16), key,
    { mode: f.crypto.mode.ECB, padding: f.crypto.pad.NoPadding }).ciphertext.toString(f.crypto.enc.Base64);
  const result = await f.call("read", {
    requestBody: JSON.stringify({ encryptData: cipher, encryptKey: "rsa" }),
    responseBody: JSON.stringify({ dataType: 10, data: invalid }),
  });
  assert.equal(result.requestText, '{"id":1}');
  assert.equal(result.responseText, undefined);
});

test("原生随机数捕获按各自密钥还原乱序请求，覆盖中文、空值和多分组响应", async () => {
  const f = fixture();
  f.context.CryptoJS = undefined;
  f.context.__JSON_RESPONSE_PRIVATE_CRYPTO__ = f.crypto;
  await f.call("start");
  const records = Array.from({ length: 32 }, (_, id) => {
    const key = f.key();
    const request = { id, text: "中文😀".repeat(id) };
    const response = { id, count: 0, enabled: false, value: null, text: "响应".repeat(id * 17) };
    return { request, response, ciphertext: f.encrypt(request, key), encryptedResponse: f.encrypt(response, key) };
  });
  for (const record of records.reverse()) {
    const result = await f.call("read", {
      requestBody: JSON.stringify({ encryptData: record.ciphertext, encryptKey: "rsa" }),
      responseBody: JSON.stringify({ dataType: 10, data: record.encryptedResponse }),
    });
    assert.deepEqual(JSON.parse(result.requestText), record.request);
    assert.deepEqual(JSON.parse(result.responseText), record.response);
  }
});

test("production fallback captures native random keys and decrypts CryptoJS AES payloads", async () => {
  const f = fixture();
  f.context.CryptoJS = undefined;
  f.context.__JSON_RESPONSE_PRIVATE_CRYPTO__ = f.crypto;
  const originalRandom = f.context.crypto.getRandomValues;
  const start = await f.call("start");
  assert.equal(start.mode, "native-random");
  try {
    const key1 = f.key();
    const cipher1 = f.encrypt({ reqBody: { id: 1, text: "线上测试" }, ts: 123 }, key1);
    const key2 = f.key();
    const cipher2 = f.encrypt({ reqBody: { id: 2 } }, key2);
    for (const [cipher, key, id] of [[cipher2, key2, 2], [cipher1, key1, 1]]) {
      const result = await f.call("read", {
        requestBody: JSON.stringify({ encryptData: cipher, encryptKey: "rsa" }),
        responseBody: JSON.stringify({ dataType: 10, data: f.encrypt({ id, count: 0, ok: false }, key) }),
      });
      assert.equal(JSON.parse(result.requestText).reqBody.id, id);
      assert.deepEqual(JSON.parse(result.responseText), { id, count: 0, ok: false });
      assert.deepEqual(Object.keys(result).sort(), ["requestText", "responseText"]);
    }
    await f.call("clear");
    assert.equal(await f.call("read", { requestBody: JSON.stringify({ encryptData: cipher1, encryptKey: "rsa" }) }), null);
  } finally {
    await f.call("stop");
  }
  assert.equal(f.context.crypto.getRandomValues, originalRandom);
});

test("native fallback handles one-block payloads and keeps unknown ciphertext encrypted", async () => {
  const f = fixture();
  f.context.CryptoJS = undefined;
  f.context.__JSON_RESPONSE_PRIVATE_CRYPTO__ = f.crypto;
  const unknown = f.encrypt({ old: true }, f.key());
  await f.call("start");
  try {
    const cipher = f.encrypt({}, f.key());
    const result = await f.call("read", { requestBody: JSON.stringify({ encryptData: cipher, encryptKey: "rsa" }) });
    assert.equal(result.requestText, "{}");
    assert.equal(await f.call("read", { requestBody: JSON.stringify({ encryptData: unknown, encryptKey: "rsa" }) }), null);
  } finally {
    await f.call("stop");
  }
});

test("private decoder bundle does not replace page CryptoJS and supports fallback without WebCrypto AES", async () => {
  const f = fixture();
  const original = f.context.CryptoJS;
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "lib/page-crypto.js"), "utf8"), f.context);
  assert.equal(f.context.CryptoJS, original);
  assert.notEqual(f.context.__JSON_RESPONSE_PRIVATE_CRYPTO__, original);
  f.context.CryptoJS = undefined;
  f.context.crypto.subtle = undefined;
  await f.call("start");
  try {
    const cipher = f.encrypt({ reqBody: { page: 1 } }, f.key());
    const result = await f.call("read", { requestBody: JSON.stringify({ encryptData: cipher, encryptKey: "rsa" }) });
    assert.deepEqual(JSON.parse(result.requestText), { reqBody: { page: 1 } });
  } finally {
    await f.call("stop");
  }
});

test("已连接一个 CryptoJS 实例时，仍捕获另一个实例生成的混合密钥", async () => {
  const f = fixture();
  await f.call("start");
  try {
    // 模拟页面同时加载带版本参数和不带参数的模块，后者并未被 AES hook 挂接。
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "lib/crypto-js.js"), "utf8"), f.context);
    const other = f.context.CryptoJS;
    assert.notEqual(other, f.crypto);
    const key = other.enc.Utf8.parse(other.enc.Base64.stringify(other.lib.WordArray.random(16)));
    const ciphertext = other.AES.encrypt('{"reqBody":{"source":"second-instance"}}', key,
      { mode: other.mode.ECB, padding: other.pad.Pkcs7 }).ciphertext.toString(other.enc.Base64);
    const response = other.AES.encrypt('{"ok":true}', key,
      { mode: other.mode.ECB, padding: other.pad.Pkcs7 }).ciphertext.toString(other.enc.Base64);
    const result = await f.call("read", {
      requestBody: JSON.stringify({ encryptData: ciphertext, encryptKey: "rsa" }),
      responseBody: JSON.stringify({ dataType: 10, data: response }),
    });
    assert.equal(result?.requestText, '{"reqBody":{"source":"second-instance"}}');
    assert.equal(result?.responseText, '{"ok":true}');
  } finally {
    await f.call("stop");
  }
});

test("扩展升级后替换页面残留的旧捕获会话，不只复用已连接标记", async () => {
  const f = fixture();
  await f.call("start");
  const oldState = f.context.__JSON_RESPONSE_AES_CAPTURE_V1__;
  // 旧版会话没有能力版本，重新加载扩展时其页面对象可能仍然存活。
  delete oldState.version;
  await f.call("start");
  try {
    assert.notEqual(f.context.__JSON_RESPONSE_AES_CAPTURE_V1__, oldState);
    assert.equal(oldState.enabled, false);
    const ciphertext = f.encrypt({ upgraded: true }, f.key());
    const result = await f.call("read", {
      requestBody: JSON.stringify({ encryptData: ciphertext, encryptKey: "rsa" }),
    });
    assert.equal(result?.requestText, '{"upgraded":true}');
  } finally {
    await f.call("stop");
  }
});
