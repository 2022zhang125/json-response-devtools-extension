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
