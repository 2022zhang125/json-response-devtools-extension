const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadDecryptor() {
  const context = {
    console,
    crypto: globalThis.crypto,
    navigator: { appName: "Netscape" },
    setTimeout,
    clearTimeout,
  };
  context.window = context;
  context.self = context;
  context.globalThis = context;
  vm.createContext(context);

  for (const file of ["crypto-js.js", "jsencrypt.js"]) {
    vm.runInContext(
      fs.readFileSync(path.join(__dirname, "..", "lib", file), "utf8"),
      context,
    );
  }
  vm.runInContext(
    `${fs.readFileSync(path.join(__dirname, "..", "decrypt.js"), "utf8")}\nglobalThis.__decryptor = DECRYPTOR;`,
    context,
  );

  return { ...context, DECRYPTOR: context.__decryptor };
}

function encryptAes(context, value, key) {
  const encrypted = context.CryptoJS.AES.encrypt(
    context.CryptoJS.enc.Utf8.parse(value),
    context.CryptoJS.enc.Utf8.parse(key),
    {
      mode: context.CryptoJS.mode.ECB,
      padding: context.CryptoJS.pad.Pkcs7,
    },
  );
  return context.CryptoJS.enc.Base64.stringify(encrypted.ciphertext);
}

test("decrypts the per-request AES payload used by the hybrid encryptor", () => {
  const context = loadDecryptor();
  const server = new context.JSEncrypt({ default_key_size: 512 });
  const privateKey = server.getPrivateKey();
  const publicKey = server.getPublicKey();
  const aesKey = context.CryptoJS.enc.Base64.stringify(
    context.CryptoJS.lib.WordArray.random(16),
  );
  const payload = JSON.stringify({ pageNum: 1, pageSize: 20 });
  const encryptData = encryptAes(context, payload, aesKey);

  const client = new context.JSEncrypt();
  client.setPublicKey(publicKey);
  const encryptKey = client.encrypt(aesKey);

  const result = context.DECRYPTOR.decryptHybrid(
    encryptData,
    encryptKey,
    privateKey,
  );

  assert.equal(result?.aesKey, aesKey);
  assert.equal(result?.decrypted, payload);
});

test("does not decrypt a hybrid payload with an unrelated private key", () => {
  const context = loadDecryptor();
  const server = new context.JSEncrypt({ default_key_size: 512 });
  const otherServer = new context.JSEncrypt({ default_key_size: 512 });
  const aesKey = context.CryptoJS.enc.Base64.stringify(
    context.CryptoJS.lib.WordArray.random(16),
  );
  const encryptData = encryptAes(context, "response", aesKey);

  const client = new context.JSEncrypt();
  client.setPublicKey(server.getPublicKey());
  const encryptKey = client.encrypt(aesKey);

  assert.equal(
    context.DECRYPTOR.decryptHybrid(encryptData, encryptKey, otherServer.getPrivateKey()),
    null,
  );
});
