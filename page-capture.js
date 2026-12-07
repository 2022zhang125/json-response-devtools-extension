/* Runs entirely in the inspected page's MAIN world; no extension closures. */
async function pageCaptureCommand(command, input = {}) {
  const slot = "__JSON_RESPONSE_AES_CAPTURE_V1__";
  const captureVersion = 2;
  const maxBytes = 8 * 1024 * 1024;
  const maxItemBytes = 2 * 1024 * 1024;
  let state = window[slot];
  // 已发现的页面模块也可解密随机密钥兜底，避免依赖额外的全局 CryptoJS。
  const decoder = window.__JSON_RESPONSE_PRIVATE_CRYPTO__ || state?.decoder;

  if (command === "stop") {
    state?.stop();
    return { enabled: false };
  }
  if (command === "clear") {
    state?.records.clear();
    if (state) { state.bytes = 0; state.keys.length = 0; state.epoch += 1; }
    return { enabled: !!state?.enabled };
  }
  if (command === "read") {
    if (!state?.enabled) return null;
    const epoch = state.epoch;
    state.touch();
    let body;
    try { body = JSON.parse(input.requestBody); } catch { return null; }
    if (typeof body?.encryptKey !== "string") return null;
    let entry = state.records.get(body.encryptData);
    if (!entry && state.randomHook && typeof body.encryptData === "string" && body.encryptData.length * 2 <= maxItemBytes) {
      try {
        const ciphertext = decoder.enc.Base64.parse(body.encryptData);
        if (!ciphertext.sigBytes || ciphertext.sigBytes % 16) return null;
        for (const candidate of [...state.keys].reverse()) {
          if (!state.enabled || state.epoch !== epoch) return null;
          if (Date.now() - candidate.createdAt > 5 * 60 * 1000) continue;
          try {
            candidate.key ||= decoder.enc.Utf8.parse(candidate.text);
            const options = { mode: decoder.mode.ECB, padding: decoder.pad.NoPadding };
            const first = decoder.AES.decrypt(
              { ciphertext: decoder.lib.WordArray.create(ciphertext.words.slice(0, 4), 16) }, candidate.key, options,
            );
            const firstByte = first.words[0] >>> 24;
            if (firstByte !== 123 && firstByte !== 91) continue;
            const plain = ciphertext.sigBytes === 16 ? first : decoder.AES.decrypt({ ciphertext }, candidate.key, options);
            const byteAt = (i) => (plain.words[i >>> 2] >>> (24 - (i % 4) * 8)) & 255;
            const padding = byteAt(plain.sigBytes - 1);
            if (!padding || padding > 16) continue;
            let validPadding = true;
            for (let i = plain.sigBytes - padding; i < plain.sigBytes; i++) {
              if (byteAt(i) !== padding) validPadding = false;
            }
            if (!validPadding) continue;
            plain.sigBytes -= padding;
            plain.clamp();
            const plaintext = plain.toString(decoder.enc.Utf8);
            const parsed = JSON.parse(plaintext);
            if (!parsed || typeof parsed !== "object") continue;
            if (!state.enabled || state.epoch !== epoch) return null;
            entry = { plaintext, crypto: decoder, decrypt: decoder.AES.decrypt, key: candidate.key, createdAt: candidate.createdAt,
              bytes: (plaintext.length + body.encryptData.length) * 2 };
            state.put(body.encryptData, entry);
            break;
          } catch {
            /* Only valid UTF-8 JSON with correct PKCS7 padding is accepted. */
          }
        }
      } catch {
        /* Unsupported ciphertext remains available in the original network record. */
      }
    }
    if (!entry || Date.now() - entry.createdAt > 5 * 60 * 1000) return null;
    const result = { requestText: entry.plaintext };
    try {
      const response = JSON.parse(input.responseBody);
      if (response?.dataType === 10 && typeof response.data === "string") {
        // 分组长度和每个填充字节均需合法，避免损坏密文被误报为成功。
        const ciphertext = entry.crypto.enc.Base64.parse(response.data);
        if (!ciphertext.sigBytes || ciphertext.sigBytes % 16) return result;
        const words = entry.decrypt.call(entry.crypto.AES,
          { ciphertext },
          entry.key,
          { mode: entry.crypto.mode.ECB, padding: entry.crypto.pad.NoPadding },
        );
        const byteAt = (i) => (words.words[i >>> 2] >>> (24 - (i % 4) * 8)) & 255;
        const padding = byteAt(words.sigBytes - 1);
        if (!padding || padding > 16) return result;
        for (let i = words.sigBytes - padding; i < words.sigBytes; i++) {
          if (byteAt(i) !== padding) return result;
        }
        words.sigBytes -= padding;
        words.clamp();
        const plain = words.toString(entry.crypto.enc.Utf8);
        if (plain.length * 2 <= maxItemBytes) result.responseText = plain;
      }
    } catch {
      /* A malformed response must not prevent viewing the captured request. */
    }
    return state.enabled && state.epoch === epoch ? result : null;
  }
  if (command === "heartbeat") {
    if (state?.enabled) state.touch();
    return { enabled: !!state?.enabled };
  }
  if (command !== "start") return null;
  // 扩展重新加载不一定刷新业务页面，旧版会话必须先解除挂接再升级。
  if (state?.enabled && state.version !== captureVersion) state.stop();
  if (state?.enabled) {
    state.touch();
    return { enabled: true, modules: state.hooks.length, mode: state.randomHook ? (state.hooks.length ? "crypto-module+native-random" : "native-random") : "crypto-module" };
  }

  const candidates = new Set();
  if (window.CryptoJS?.AES) candidates.add(window.CryptoJS);
  const urls = [...new Set(performance.getEntriesByType("resource").map((item) => item.name))]
    .filter((value) => {
      try {
        const url = new URL(value, location.href);
        return url.origin === location.origin && /\/crypto-js(?:\.js)?$/.test(url.pathname);
      } catch { return false; }
    }).slice(-12);
  for (const url of urls) {
    try {
      const module = await import(url);
      if (module.default?.AES) candidates.add(module.default);
    } catch {
      /* Only already-loaded modules are considered; unsupported pages stay untouched. */
    }
  }
  const nativeAvailable = typeof crypto?.getRandomValues === "function";
  if (!candidates.size && !nativeAvailable) {
    return { enabled: false, error: "页面暂不支持自动捕获：未找到加密模块或安全随机数接口。" };
  }
  if (!candidates.size && !decoder?.AES) return { enabled: false, needsCrypto: true };

  state = {
    version: captureVersion, enabled: true, records: new Map(), hooks: [], keys: [], bytes: 0, timer: 0, epoch: 0,
    decoder: decoder || candidates.values().next().value,
    put(ciphertext, entry) {
      if (entry.bytes > maxItemBytes) return;
      const old = this.records.get(ciphertext);
      if (old) { this.bytes -= old.bytes; this.records.delete(ciphertext); }
      this.records.set(ciphertext, entry);
      this.bytes += entry.bytes;
      while (this.records.size > 300 || this.bytes > maxBytes) {
        const first = this.records.keys().next().value;
        this.bytes -= this.records.get(first).bytes;
        this.records.delete(first);
      }
    },
    touch() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.stop(), 90000);
    },
    stop() {
      this.enabled = false;
      this.epoch += 1;
      clearTimeout(this.timer);
      for (const hook of this.hooks) {
        if (hook.crypto.AES.encrypt === hook.wrapper) hook.crypto.AES.encrypt = hook.original;
      }
      if (this.randomHook && crypto.getRandomValues === this.randomHook.wrapper) {
        crypto.getRandomValues = this.randomHook.original;
      }
      this.keys.length = 0;
      this.records.clear();
      this.bytes = 0;
    },
  };
  window[slot] = state;
  for (const crypto of candidates) {
    const original = crypto.AES.encrypt;
    const decrypt = crypto.AES.decrypt;
    const wrapper = function (...args) {
      const result = Reflect.apply(original, this, args);
      if (!state.enabled) return result;
      try {
        const [value, key, options] = args;
        if (options?.mode !== crypto.mode.ECB || options?.padding !== crypto.pad.Pkcs7 || !key?.clone) return result;
        const plaintext = typeof value === "string" ? value : value.toString(crypto.enc.Utf8);
        const ciphertext = result.ciphertext.toString(crypto.enc.Base64);
        const bytes = (plaintext.length + ciphertext.length) * 2;
        state.put(ciphertext, { plaintext, key: key.clone(), crypto, decrypt, bytes, createdAt: Date.now() });
      } catch {
        /* Observation must never change the application's encryption result. */
      }
      return result;
    };
    crypto.AES.encrypt = wrapper;
    state.hooks.push({ crypto, original, wrapper });
  }
  // 页面可能存在多个版本或延迟加载的 CryptoJS，挂接已知模块后仍保留随机密钥捕获。
  if (nativeAvailable) {
    const original = crypto.getRandomValues;
    let words = [];
    let resetQueued = false;
    const wrapper = function (...args) {
      const result = Reflect.apply(original, this, args);
      if (!state.enabled) return result;
      try {
        if (Object.prototype.toString.call(result) !== "[object Uint32Array]" || result.length !== 1) return result;
        if (!resetQueued) {
          resetQueued = true;
          queueMicrotask(() => { words = []; resetQueued = false; });
        }
        words.push(result[0]);
        if (words.length > 4) words.shift();
        if (words.length === 4) {
          const bytes = words.flatMap((word) => [word >>> 24, (word >>> 16) & 255, (word >>> 8) & 255, word & 255]);
          state.keys.push({ text: btoa(String.fromCharCode(...bytes)), createdAt: Date.now() });
          if (state.keys.length > 300) state.keys.shift();
        }
      } catch {
        /* Keep the original random values and native API behavior unchanged. */
      }
      return result;
    };
    crypto.getRandomValues = wrapper;
    state.randomHook = { original, wrapper };
  }
  state.touch();
  return { enabled: true, modules: state.hooks.length, mode: state.randomHook ? (state.hooks.length ? "crypto-module+native-random" : "native-random") : "crypto-module" };
}

if (typeof module !== "undefined") module.exports = { pageCaptureCommand };
