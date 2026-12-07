const toastEl = document.getElementById("toast");

// ── Helpers ───────────────────────────────────────────────────────────────────

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.remove("hidden");
  window.setTimeout(() => toastEl.classList.add("hidden"), 1500);
}

function loadJSON(key, fallback) {
  const raw = localStorage.getItem(key);
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

function saveJSON(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

// ── Migration: old single-value format → new array format ────────────────────

function migrate() {
  if (!localStorage.getItem(CONFIG.STORAGE_KEYS.SWAGGER_CONFIGS)) {
    const base = localStorage.getItem(CONFIG.STORAGE_KEYS.SWAGGER_BASE);
    if (base) {
      const suffix =
        localStorage.getItem(CONFIG.STORAGE_KEYS.SWAGGER_SUFFIX) ||
        CONFIG.SWAGGER_URL_SUFFIX;
      const prefixes = loadJSON(
        CONFIG.STORAGE_KEYS.API_PREFIX_STRIP,
        CONFIG.API_PATH_PREFIX_STRIP,
      );
      saveJSON(CONFIG.STORAGE_KEYS.SWAGGER_CONFIGS, [
        { id: uid(), name: "默认", base, suffix, prefixes },
      ]);
    }
  }

  if (!localStorage.getItem(CONFIG.STORAGE_KEYS.DECRYPT_CONFIGS)) {
    const key = localStorage.getItem(CONFIG.STORAGE_KEYS.DECRYPT_KEY);
    if (key) {
      const algorithm =
        localStorage.getItem(CONFIG.STORAGE_KEYS.DECRYPT_ALGORITHM) || "SM4";
      saveJSON(CONFIG.STORAGE_KEYS.DECRYPT_CONFIGS, [
        { id: uid(), name: "默认", algorithm, key },
      ]);
    }
  }
}

migrate();

// ═══════════════════════════════════════════════════════════════════════════════
// Swagger configs
// ═══════════════════════════════════════════════════════════════════════════════

const swaggerConfigListEl = document.getElementById("swaggerConfigList");
const swaggerConfigFormEl = document.getElementById("swaggerConfigForm");
const addSwaggerConfigBtn = document.getElementById("addSwaggerConfigBtn");
const cancelSwaggerConfigBtn = document.getElementById("cancelSwaggerConfigBtn");
const saveSwaggerConfigBtn = document.getElementById("saveSwaggerConfigBtn");
const cfgNameEl = document.getElementById("cfgName");
const cfgBaseEl = document.getElementById("cfgBase");
const cfgSuffixEl = document.getElementById("cfgSuffix");
const cfgPrefixesEl = document.getElementById("cfgPrefixes");

let editingSwaggerId = null;

function getSwaggerConfigs() {
  return loadJSON(CONFIG.STORAGE_KEYS.SWAGGER_CONFIGS, []);
}

function renderSwaggerList() {
  const configs = getSwaggerConfigs();
  swaggerConfigListEl.replaceChildren();

  if (configs.length === 0) {
    const empty = document.createElement("p");
    empty.className = "config-empty";
    empty.textContent = "暂无配置，点击下方按钮添加";
    swaggerConfigListEl.appendChild(empty);
    return;
  }

  configs.forEach((cfg) => {
    const card = document.createElement("div");
    card.className = "config-card";

    const info = document.createElement("div");
    info.className = "config-card-info";

    const name = document.createElement("div");
    name.className = "config-card-name";
    name.textContent = cfg.name || "（无名称）";

    const url = document.createElement("div");
    url.className = "config-card-url";
    url.textContent = `${cfg.base}${cfg.suffix}`;

    const tags = document.createElement("div");
    tags.className = "config-card-tags";
    (cfg.prefixes || []).forEach((p) => {
      const tag = document.createElement("span");
      tag.className = "config-tag";
      tag.textContent = p;
      tags.appendChild(tag);
    });

    info.append(name, url, tags);

    const actions = document.createElement("div");
    actions.className = "config-card-actions";

    const editBtn = document.createElement("button");
    editBtn.className = "icon-button";
    editBtn.textContent = "编辑";
    editBtn.addEventListener("click", () => openSwaggerForm(cfg));

    const delBtn = document.createElement("button");
    delBtn.className = "icon-button icon-button--danger";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", () => deleteSwaggerConfig(cfg.id));

    actions.append(editBtn, delBtn);
    card.append(info, actions);
    swaggerConfigListEl.appendChild(card);
  });
}

function openSwaggerForm(cfg = null) {
  editingSwaggerId = cfg ? cfg.id : null;
  cfgNameEl.value = cfg?.name ?? "";
  cfgBaseEl.value = cfg?.base ?? "";
  cfgSuffixEl.value = cfg?.suffix ?? CONFIG.SWAGGER_URL_SUFFIX;
  cfgPrefixesEl.value = (cfg?.prefixes ?? CONFIG.API_PATH_PREFIX_STRIP).join("\n");
  swaggerConfigFormEl.classList.remove("hidden");
  cfgNameEl.focus();
}

function closeSwaggerForm() {
  swaggerConfigFormEl.classList.add("hidden");
  editingSwaggerId = null;
}

function saveSwaggerConfig() {
  const name = cfgNameEl.value.trim();
  const base = cfgBaseEl.value.trim();
  const suffix = cfgSuffixEl.value.trim();
  const prefixes = cfgPrefixesEl.value
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  if (!base) { showToast("请填写服务器地址"); cfgBaseEl.focus(); return; }
  if (!suffix) { showToast("请填写 Swagger 页面路径"); cfgSuffixEl.focus(); return; }

  const configs = getSwaggerConfigs();

  if (editingSwaggerId) {
    const idx = configs.findIndex((c) => c.id === editingSwaggerId);
    if (idx >= 0) configs[idx] = { id: editingSwaggerId, name, base, suffix, prefixes };
  } else {
    configs.push({ id: uid(), name, base, suffix, prefixes });
  }

  saveJSON(CONFIG.STORAGE_KEYS.SWAGGER_CONFIGS, configs);
  closeSwaggerForm();
  renderSwaggerList();
  markSettingsChanged();
  showToast("已保存");
}

function deleteSwaggerConfig(id) {
  const configs = getSwaggerConfigs().filter((c) => c.id !== id);
  saveJSON(CONFIG.STORAGE_KEYS.SWAGGER_CONFIGS, configs);
  renderSwaggerList();
  markSettingsChanged();
  showToast("已删除");
}

addSwaggerConfigBtn.addEventListener("click", () => openSwaggerForm());
cancelSwaggerConfigBtn.addEventListener("click", closeSwaggerForm);
saveSwaggerConfigBtn.addEventListener("click", saveSwaggerConfig);

renderSwaggerList();

// ═══════════════════════════════════════════════════════════════════════════════
// Decrypt settings
// ═══════════════════════════════════════════════════════════════════════════════

const decryptEnabledEl = document.getElementById("decryptEnabled");
const decryptOptionsEl = document.getElementById("decryptOptions");
const decryptFieldEl = document.getElementById("decryptField");
const saveDecryptFieldBtn = document.getElementById("saveDecryptField");
const decryptKeyListEl = document.getElementById("decryptKeyList");
const decryptKeyFormEl = document.getElementById("decryptKeyForm");
const addDecryptKeyBtn = document.getElementById("addDecryptKeyBtn");
const cancelDecryptKeyBtn = document.getElementById("cancelDecryptKeyBtn");
const saveDecryptKeyBtn = document.getElementById("saveDecryptKeyBtn");
const dkNameEl = document.getElementById("dkName");
const dkAlgorithmEl = document.getElementById("dkAlgorithm");
const dkValueEl = document.getElementById("dkValue");
const dkValueLabelEl = document.getElementById("dkValueLabel");
const dkValueHintEl = document.getElementById("dkValueHint");
const toggleDkVisibilityBtn = document.getElementById("toggleDkVisibility");

let editingKeyId = null;

// ── Enable toggle ─────────────────────────────────────────────────────────────

const decryptEnabled =
  localStorage.getItem(CONFIG.STORAGE_KEYS.DECRYPT_ENABLED) === "true";
decryptEnabledEl.checked = decryptEnabled;
decryptOptionsEl.classList.toggle("decrypt-options--hidden", !decryptEnabled);

decryptEnabledEl.addEventListener("change", () => {
  const enabled = decryptEnabledEl.checked;
  localStorage.setItem(CONFIG.STORAGE_KEYS.DECRYPT_ENABLED, String(enabled));
  decryptOptionsEl.classList.toggle("decrypt-options--hidden", !enabled);
  markSettingsChanged();
});

// ── Target field ──────────────────────────────────────────────────────────────

decryptFieldEl.value =
  localStorage.getItem(CONFIG.STORAGE_KEYS.DECRYPT_FIELD) || "data";

saveDecryptFieldBtn.addEventListener("click", () => {
  const value = decryptFieldEl.value.trim() || "data";
  localStorage.setItem(CONFIG.STORAGE_KEYS.DECRYPT_FIELD, value);
  markSettingsChanged();
  showToast("已保存");
});

decryptFieldEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); saveDecryptFieldBtn.click(); }
});

// ── Key list ──────────────────────────────────────────────────────────────────

function getDecryptKeys() {
  return loadJSON(CONFIG.STORAGE_KEYS.DECRYPT_CONFIGS, []);
}

function renderDecryptKeyList() {
  const keys = getDecryptKeys();
  decryptKeyListEl.replaceChildren();

  if (keys.length === 0) {
    const empty = document.createElement("p");
    empty.className = "config-empty";
    empty.textContent = "暂无密钥，点击右上方按钮添加";
    decryptKeyListEl.appendChild(empty);
    return;
  }

  keys.forEach((k) => {
    const card = document.createElement("div");
    card.className = "config-card";

    const info = document.createElement("div");
    info.className = "config-card-info";

    const name = document.createElement("div");
    name.className = "config-card-name";
    name.textContent = k.name || "（无名称）";

    const meta = document.createElement("div");
    meta.className = "config-card-url";
    meta.textContent = k.algorithm === "HYBRID_RSA_AES" && !k.key
      ? "RSA + AES · 无备用私钥"
      : `${k.algorithm} · ${"•".repeat(Math.min((k.key || "").length, 16))}`;

    info.append(name, meta);

    const actions = document.createElement("div");
    actions.className = "config-card-actions";

    const editBtn = document.createElement("button");
    editBtn.className = "icon-button";
    editBtn.textContent = "编辑";
    editBtn.addEventListener("click", () => openDecryptKeyForm(k));

    const delBtn = document.createElement("button");
    delBtn.className = "icon-button icon-button--danger";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", () => deleteDecryptKey(k.id));

    actions.append(editBtn, delBtn);
    card.append(info, actions);
    decryptKeyListEl.appendChild(card);
  });
}

function openDecryptKeyForm(k = null) {
  editingKeyId = k ? k.id : null;
  dkNameEl.value = k?.name ?? "";
  dkAlgorithmEl.value = k?.algorithm ?? "SM4";
  dkValueEl.value = k?.key ?? "";
  dkValueEl.type = "password";
  updateDecryptKeyInput();
  toggleEyeIcon(false);
  decryptKeyFormEl.classList.remove("hidden");
  dkNameEl.focus();
}

function updateDecryptKeyInput() {
  const isHybrid = dkAlgorithmEl.value === "HYBRID_RSA_AES";
  dkValueLabelEl.textContent = isHybrid ? "RSA 私钥（备用解密）" : "密钥（16 位）";
  dkValueHintEl.textContent = isHybrid
    ? "自动捕获默认开启，无需配置。此处仅用于补充私钥解密；私钥会保存到本地及导出的设置文件。"
    : "SM4 / AES 使用固定密钥。";
  dkValueEl.placeholder = isHybrid ? "粘贴 PEM 格式 RSA 私钥" : "输入 16 位密钥";
}

function closeDecryptKeyForm() {
  decryptKeyFormEl.classList.add("hidden");
  editingKeyId = null;
}

function saveDecryptKey() {
  const name = dkNameEl.value.trim();
  const algorithm = dkAlgorithmEl.value;
  const key = dkValueEl.value.trim();

  if (!key) { showToast("请输入备用解密密钥；自动捕获无需添加配置"); dkValueEl.focus(); return; }

  const keys = getDecryptKeys();

  if (editingKeyId) {
    const idx = keys.findIndex((k) => k.id === editingKeyId);
    if (idx >= 0) keys[idx] = { id: editingKeyId, name, algorithm, key };
  } else {
    keys.push({ id: uid(), name, algorithm, key });
  }

  saveJSON(CONFIG.STORAGE_KEYS.DECRYPT_CONFIGS, keys);
  closeDecryptKeyForm();
  renderDecryptKeyList();
  markSettingsChanged();
  showToast("已保存");
}

function deleteDecryptKey(id) {
  const keys = getDecryptKeys().filter((k) => k.id !== id);
  saveJSON(CONFIG.STORAGE_KEYS.DECRYPT_CONFIGS, keys);
  renderDecryptKeyList();
  markSettingsChanged();
  showToast("已删除");
}

// Eye toggle for password field
function toggleEyeIcon(visible) {
  toggleDkVisibilityBtn.querySelector(".eye-icon--on").classList.toggle("hidden", visible);
  toggleDkVisibilityBtn.querySelector(".eye-icon--off").classList.toggle("hidden", !visible);
}

toggleDkVisibilityBtn.addEventListener("click", () => {
  const isPassword = dkValueEl.type === "password";
  dkValueEl.type = isPassword ? "text" : "password";
  toggleEyeIcon(!isPassword);
  dkValueEl.focus();
});

addDecryptKeyBtn.addEventListener("click", () => openDecryptKeyForm());
cancelDecryptKeyBtn.addEventListener("click", closeDecryptKeyForm);
saveDecryptKeyBtn.addEventListener("click", saveDecryptKey);
dkAlgorithmEl.addEventListener("change", updateDecryptKeyInput);

renderDecryptKeyList();

// ═══════════════════════════════════════════════════════════════════════════════
// 手动解密（encryptData + encryptKey）
// ═══════════════════════════════════════════════════════════════════════════════

const manualEncryptDataEl = document.getElementById("manualEncryptData");
const manualEncryptKeyEl = document.getElementById("manualEncryptKey");
const manualPrivateKeyEl = document.getElementById("manualPrivateKey");
const manualDecryptBtn = document.getElementById("manualDecryptBtn");
const manualClearBtn = document.getElementById("manualClearBtn");
const manualDecryptResultEl = document.getElementById("manualDecryptResult");

// 解密依赖体积较大，只在第一次手动解密时加载
const DECRYPT_SCRIPT_FILES = ["lib/crypto-js.js", "lib/jsencrypt.js", "decrypt.js"];
let decryptScriptsPromise = null;

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener(
      "error",
      () => {
        script.remove();
        reject(new Error(`加载 ${src} 失败`));
      },
      { once: true },
    );
    document.head.appendChild(script);
  });
}

function ensureDecryptScriptsLoaded() {
  if (typeof DECRYPTOR !== "undefined") return Promise.resolve();
  if (!decryptScriptsPromise) {
    decryptScriptsPromise = DECRYPT_SCRIPT_FILES.reduce(
      (chain, file) => chain.then(() => loadScriptOnce(file)),
      Promise.resolve(),
    ).catch((error) => {
      // 加载失败后允许下次点击重试
      decryptScriptsPromise = null;
      throw error;
    });
  }
  return decryptScriptsPromise;
}

// 粘贴内容常带换行或缩进，Base64 解析前先去掉所有空白
function stripWhitespace(value) {
  return String(value ?? "").replace(/\s+/g, "");
}

// 手动输入的私钥优先，其次按顺序尝试已保存的 RSA + AES 私钥配置
function getManualPrivateKeys() {
  const keys = [];
  const typedKey = manualPrivateKeyEl.value.trim();
  if (typedKey) keys.push({ source: "手动输入的私钥", key: typedKey });

  for (const config of getDecryptKeys()) {
    if (config.algorithm !== "HYBRID_RSA_AES" || !config.key) continue;
    keys.push({
      source: config.name ? `已保存配置「${config.name}」` : "已保存配置",
      key: config.key,
    });
  }

  return keys;
}

function formatPlaintext(text) {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") {
      return JSON.stringify(parsed, null, 2);
    }
  } catch {}
  return text;
}

function appendResultBlock(label, text) {
  const labelEl = document.createElement("div");
  labelEl.className = "manual-decrypt-label";
  labelEl.textContent = label;

  const pre = document.createElement("pre");
  pre.className = "manual-decrypt-pre";
  pre.textContent = text;

  manualDecryptResultEl.append(labelEl, pre);
}

function renderManualResult({ aesKey, plaintext, source }) {
  manualDecryptResultEl.replaceChildren();
  manualDecryptResultEl.classList.remove("hidden", "is-error");

  const status = document.createElement("div");
  status.className = "manual-decrypt-status";
  status.textContent = `解密成功 · 私钥来源：${source}`;
  manualDecryptResultEl.appendChild(status);

  appendResultBlock("本次 AES 密钥", aesKey);
  appendResultBlock("解密明文", plaintext);

  const actions = document.createElement("div");
  actions.className = "manual-decrypt-actions";

  const copyBtn = document.createElement("button");
  copyBtn.className = "icon-button";
  copyBtn.textContent = "复制明文";
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(plaintext);
      showToast("已复制明文");
    } catch {
      showToast("复制失败");
    }
  });

  actions.appendChild(copyBtn);
  manualDecryptResultEl.appendChild(actions);
}

function showManualError(message) {
  manualDecryptResultEl.replaceChildren();
  manualDecryptResultEl.classList.remove("hidden");
  manualDecryptResultEl.classList.add("is-error");

  const status = document.createElement("div");
  status.className = "manual-decrypt-status";
  status.textContent = message;
  manualDecryptResultEl.appendChild(status);
}

async function handleManualDecrypt() {
  const encryptData = stripWhitespace(manualEncryptDataEl.value);
  const encryptKey = stripWhitespace(manualEncryptKeyEl.value);

  if (!encryptData) {
    showToast("请粘贴 encryptData");
    manualEncryptDataEl.focus();
    return;
  }
  if (!encryptKey) {
    showToast("请粘贴 encryptKey");
    manualEncryptKeyEl.focus();
    return;
  }

  const candidates = getManualPrivateKeys();
  if (candidates.length === 0) {
    showManualError(
      "没有可用的 RSA 私钥：请粘贴私钥，或在「备用密钥解密」里保存一条 RSA + AES 私钥配置。",
    );
    return;
  }

  manualDecryptBtn.disabled = true;
  try {
    await ensureDecryptScriptsLoaded();
  } catch {
    showManualError("解密依赖加载失败，请重新打开设置页后重试。");
    return;
  } finally {
    manualDecryptBtn.disabled = false;
  }

  for (const candidate of candidates) {
    const result = DECRYPTOR.decryptHybrid(encryptData, encryptKey, candidate.key);
    if (!result?.decrypted) continue;

    renderManualResult({
      aesKey: result.aesKey,
      plaintext: formatPlaintext(result.decrypted),
      source: candidate.source,
    });
    return;
  }

  showManualError(
    "解密失败：请确认 encryptData / encryptKey 粘贴完整，且私钥与 encryptKey 匹配。",
  );
}

function clearManualDecrypt() {
  manualEncryptDataEl.value = "";
  manualEncryptKeyEl.value = "";
  manualPrivateKeyEl.value = "";
  manualDecryptResultEl.replaceChildren();
  manualDecryptResultEl.classList.add("hidden");
  manualDecryptResultEl.classList.remove("is-error");
  manualEncryptDataEl.focus();
}

manualDecryptBtn.addEventListener("click", () => void handleManualDecrypt());
manualClearBtn.addEventListener("click", clearManualDecrypt);

// Ctrl / Cmd + Enter 直接解密，省去移动鼠标
[manualEncryptDataEl, manualEncryptKeyEl, manualPrivateKeyEl].forEach((el) => {
  el.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void handleManualDecrypt();
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// Export / Import settings
// ═══════════════════════════════════════════════════════════════════════════════

const EXPORT_TYPE = "json-response-devtools-settings";
const EXPORT_VERSION = 1;

const exportSettingsBtn = document.getElementById("exportSettingsBtn");
const importSettingsBtn = document.getElementById("importSettingsBtn");
const importSettingsInputEl = document.getElementById("importSettingsInput");

function buildExportPayload() {
  return {
    type: EXPORT_TYPE,
    version: EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    settings: {
      swaggerConfigs: getSwaggerConfigs(),
      jumpEnabled:
        localStorage.getItem(CONFIG.STORAGE_KEYS.JUMP_ENABLED) !== "false",
      keepLog:
        localStorage.getItem(CONFIG.STORAGE_KEYS.KEEP_LOG) === "true",
      decryptEnabled:
        localStorage.getItem(CONFIG.STORAGE_KEYS.DECRYPT_ENABLED) === "true",
      decryptField:
        localStorage.getItem(CONFIG.STORAGE_KEYS.DECRYPT_FIELD) || "data",
      decryptConfigs: getDecryptKeys(),
    },
  };
}

function exportSettings() {
  const payload = buildExportPayload();

  if (
    payload.settings.swaggerConfigs.length === 0 &&
    payload.settings.decryptConfigs.length === 0 &&
    localStorage.getItem(CONFIG.STORAGE_KEYS.KEEP_LOG) === null
  ) {
    showToast("暂无配置可导出");
    return;
  }

  const stamp = new Date()
    .toISOString()
    .slice(0, 19)
    .replace(/[-:]/g, "")
    .replace("T", "-");

  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = `json-response-settings-${stamp}.json`;
  link.click();

  // 延迟释放，避免下载尚未开始就被回收
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("已导出配置文件");
}

// 只保留已知字段，避免把导入文件里的任意结构写进 localStorage
function normalizeSwaggerConfig(raw) {
  if (!raw || typeof raw !== "object") return null;

  const base = String(raw.base ?? "").trim();
  if (!base) return null;

  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : uid(),
    name: String(raw.name ?? "").trim(),
    base,
    suffix: String(raw.suffix ?? CONFIG.SWAGGER_URL_SUFFIX).trim(),
    prefixes: Array.isArray(raw.prefixes)
      ? raw.prefixes.map((p) => String(p).trim()).filter(Boolean)
      : [],
  };
}

function normalizeDecryptKey(raw) {
  if (!raw || typeof raw !== "object") return null;

  const key = String(raw.key ?? "").trim();

  const algorithm = ["SM4", "AES", "HYBRID_RSA_AES"].includes(raw.algorithm)
    ? raw.algorithm
    : "SM4";
  if (!key && algorithm !== "HYBRID_RSA_AES") return null;

  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : uid(),
    name: String(raw.name ?? "").trim(),
    algorithm,
    key,
  };
}

// 先按 id 匹配，再按业务字段去重，避免同一份配置导入多次产生副本
function mergeById(existing, incoming, identity) {
  let added = 0;
  let updated = 0;

  for (const item of incoming) {
    const idx = existing.findIndex(
      (cur) => cur.id === item.id || identity(cur) === identity(item),
    );

    if (idx >= 0) {
      existing[idx] = { ...item, id: existing[idx].id };
      updated += 1;
    } else {
      existing.push(item);
      added += 1;
    }
  }

  return { added, updated };
}

// silent=true 用于设置文件的自动恢复：不弹 toast，只用返回值表示是否成功。
function importSettings(payload, { silent = false } = {}) {
  if (!payload || typeof payload !== "object" || !payload.settings) {
    if (!silent) showToast("文件格式不正确");
    return false;
  }

  if (payload.type !== EXPORT_TYPE) {
    if (!silent) showToast("这不是本扩展导出的配置文件");
    return false;
  }

  const settings = payload.settings;

  // 仅接受布尔值；旧文件缺少此字段时保留当前开关。
  if (typeof settings.keepLog === "boolean") {
    localStorage.setItem(CONFIG.STORAGE_KEYS.KEEP_LOG, String(settings.keepLog));
  }

  const swaggerIncoming = (
    Array.isArray(settings.swaggerConfigs) ? settings.swaggerConfigs : []
  )
    .map(normalizeSwaggerConfig)
    .filter(Boolean);

  const keysIncoming = (
    Array.isArray(settings.decryptConfigs) ? settings.decryptConfigs : []
  )
    .map(normalizeDecryptKey)
    .filter(Boolean);

  const swaggerConfigs = getSwaggerConfigs();
  const swaggerResult = mergeById(
    swaggerConfigs,
    swaggerIncoming,
    (c) => `${c.base}${c.suffix}`,
  );
  saveJSON(CONFIG.STORAGE_KEYS.SWAGGER_CONFIGS, swaggerConfigs);

  const decryptKeys = getDecryptKeys();
  const keyResult = mergeById(
    decryptKeys,
    keysIncoming,
    (k) => `${k.algorithm}:${k.key}`,
  );
  saveJSON(CONFIG.STORAGE_KEYS.DECRYPT_CONFIGS, decryptKeys);

  if (typeof settings.jumpEnabled === "boolean") {
    localStorage.setItem(
      CONFIG.STORAGE_KEYS.JUMP_ENABLED,
      String(settings.jumpEnabled),
    );
    jumpEnabledEl.checked = settings.jumpEnabled;
  }

  if (typeof settings.decryptEnabled === "boolean") {
    localStorage.setItem(
      CONFIG.STORAGE_KEYS.DECRYPT_ENABLED,
      String(settings.decryptEnabled),
    );
    decryptEnabledEl.checked = settings.decryptEnabled;
    decryptOptionsEl.classList.toggle(
      "decrypt-options--hidden",
      !settings.decryptEnabled,
    );
  }

  if (typeof settings.decryptField === "string" && settings.decryptField.trim()) {
    const field = settings.decryptField.trim();
    localStorage.setItem(CONFIG.STORAGE_KEYS.DECRYPT_FIELD, field);
    decryptFieldEl.value = field;
  }

  renderSwaggerList();
  renderDecryptKeyList();

  const added = swaggerResult.added + keyResult.added;
  const updated = swaggerResult.updated + keyResult.updated;

  if (!silent) {
    showToast(`导入完成：新增 ${added} 项，更新 ${updated} 项`);
  }

  return true;
}

// ── 点击跳转开关 ────────────────────────────────────────────────────────────

const jumpEnabledEl = document.getElementById("jumpEnabled");

// 默认开启：仅当显式存过 "false" 才算关闭
jumpEnabledEl.checked =
  localStorage.getItem(CONFIG.STORAGE_KEYS.JUMP_ENABLED) !== "false";

jumpEnabledEl.addEventListener("change", () => {
  localStorage.setItem(
    CONFIG.STORAGE_KEYS.JUMP_ENABLED,
    String(jumpEnabledEl.checked),
  );
  markSettingsChanged();
  showToast(jumpEnabledEl.checked ? "已开启点击跳转" : "已关闭点击跳转");
});

// 导出 / 导入用的就是「设置文件」本身：支持 File System Access 时顺手记住这个
// 文件句柄，之后配置变更自动写回；否则退回一次性的下载 / <input type=file>。
exportSettingsBtn.addEventListener("click", async () => {
  if (!SETTINGS_FILE.isSupported()) {
    exportSettings();
    return;
  }

  const payload = buildExportPayload();

  if (
    payload.settings.swaggerConfigs.length === 0 &&
    payload.settings.decryptConfigs.length === 0 &&
    localStorage.getItem(CONFIG.STORAGE_KEYS.KEEP_LOG) === null
  ) {
    showToast("暂无配置可导出");
    return;
  }

  try {
    const handle = await SETTINGS_FILE.pickNew();

    if (handle) {
      await bindSettingsFile(handle, { restoreFirst: false });
    }
  } catch (error) {
    if (!SETTINGS_FILE.isAbortError(error)) {
      showToast("导出失败");
    }
  }
});

importSettingsBtn.addEventListener("click", async () => {
  if (!SETTINGS_FILE.isSupported()) {
    importSettingsInputEl.value = "";
    importSettingsInputEl.click();
    return;
  }

  try {
    const handle = await SETTINGS_FILE.pickExisting();

    if (handle) {
      await bindSettingsFile(handle, { restoreFirst: true });
    }
  } catch (error) {
    if (!SETTINGS_FILE.isAbortError(error)) {
      showToast("导入失败");
    }
  }
});

importSettingsInputEl.addEventListener("change", async () => {
  const file = importSettingsInputEl.files?.[0];
  if (!file) return;

  try {
    const text = await file.text();

    if (importSettings(JSON.parse(text))) {
      markSettingsChanged();
    }
  } catch {
    showToast("文件解析失败，请确认是有效的 JSON");
  }
});

// ── 版本与更新 ──────────────────────────────────────────────────────────────

const currentVersionEl = document.getElementById("currentVersion");
const updateStatusEl = document.getElementById("updateStatus");
const checkUpdateBtn = document.getElementById("checkUpdateBtn");

currentVersionEl.textContent = `v${UPDATER.getCurrentVersion()}`;

checkUpdateBtn.addEventListener("click", () => {
  checkUpdateBtn.disabled = true;

  UPDATER.checkForUpdates({
    silent: false,
    onStatus: (state, detail) => {
      if (state === "checking") {
        updateStatusEl.textContent = "正在检查…";
        return;
      }

      if (state === "latest") {
        updateStatusEl.textContent = "已是最新版本";
        showToast("已是最新版本");
        return;
      }

      if (state === "update") {
        updateStatusEl.textContent = `发现新版本 v${detail.release.version}`;
        return;
      }

      if (state === "error") {
        updateStatusEl.textContent = "检查失败，请稍后重试或手动访问 GitHub Release";
        showToast("检查更新失败");
      }
    },
  }).finally(() => {
    checkUpdateBtn.disabled = false;
  });
});

// ── 设置文件 ────────────────────────────────────────────────────────────────
// 就是导出 / 导入的那份 JSON，只是多记住了文件句柄。扩展的 localStorage 绑定在
// 扩展 ID 上：只要从新目录加载（或先移除再加载），Chrome 就当成另一个扩展，配置
// 全部清空；记住文件后，配置变更自动写回，新装后导入同一个文件即可全部找回。

const settingsFileNameEl = document.getElementById("settingsFileName");
const settingsFileStatusEl = document.getElementById("settingsFileStatus");
const settingsFileAlertEl = document.getElementById("settingsFileAlert");
const reauthSettingsFileBtn = document.getElementById("reauthSettingsFileBtn");
const unbindSettingsFileBtn = document.getElementById("unbindSettingsFileBtn");

let settingsFileHandle = null;
let settingsFilePermission = "prompt";
let settingsFileSyncTimer = 0;

function hasAnySettings() {
  return getSwaggerConfigs().length > 0 || getDecryptKeys().length > 0 ||
    localStorage.getItem(CONFIG.STORAGE_KEYS.KEEP_LOG) !== null;
}

// 设置页打开且文件已授权时，将面板修改的开关同步到绑定 JSON。
window.addEventListener("storage", (event) => {
  if (event.key === CONFIG.STORAGE_KEYS.KEEP_LOG) markSettingsChanged();
});

// 任何配置写入后调用：把最新配置刷回绑定的文件（合并写，延迟防抖）
function markSettingsChanged() {
  renderSettingsFileState();

  if (!settingsFileHandle || settingsFilePermission !== "granted") {
    return;
  }

  window.clearTimeout(settingsFileSyncTimer);
  settingsFileSyncTimer = window.setTimeout(() => {
    void writeSettingsFile({ silent: true });
  }, 400);
}

async function writeSettingsFile({ silent = false } = {}) {
  if (!settingsFileHandle) {
    return false;
  }

  try {
    await SETTINGS_FILE.writeJson(settingsFileHandle, buildExportPayload());
    localStorage.setItem(
      CONFIG.STORAGE_KEYS.SETTINGS_FILE_LAST_SYNC,
      new Date().toISOString(),
    );

    renderSettingsFileState();

    if (!silent) {
      showToast("已写入设置文件");
    }

    return true;
  } catch {
    settingsFilePermission = "prompt";
    renderSettingsFileState("写入失败，可能是文件被移动或权限已过期，请重新选择设置文件。");

    if (!silent) {
      showToast("写入设置文件失败");
    }

    return false;
  }
}

async function restoreFromSettingsFile({ silent = false } = {}) {
  if (!settingsFileHandle) {
    return false;
  }

  let payload;

  try {
    payload = await SETTINGS_FILE.readJson(settingsFileHandle);
  } catch {
    renderSettingsFileState("读取失败，文件可能已被移动或删除，重新「一键导入 JSON」选择即可。");

    if (!silent) {
      showToast("读取设置文件失败");
    }

    return false;
  }

  const imported = importSettings(payload, { silent });

  if (imported) {
    localStorage.setItem(
      CONFIG.STORAGE_KEYS.SETTINGS_FILE_LAST_SYNC,
      new Date().toISOString(),
    );
  }

  renderSettingsFileState();
  return imported;
}

function renderSettingsFileState(overrideStatus) {
  const name = settingsFileHandle
    ? settingsFileHandle.name ||
      localStorage.getItem(CONFIG.STORAGE_KEYS.SETTINGS_FILE_NAME) ||
      "settings.json"
    : "";

  settingsFileNameEl.textContent = name || "未绑定";

  const needsReauth = Boolean(settingsFileHandle) && settingsFilePermission !== "granted";
  reauthSettingsFileBtn.classList.toggle("hidden", !needsReauth);
  unbindSettingsFileBtn.classList.toggle("hidden", !settingsFileHandle);

  const lastSync = localStorage.getItem(CONFIG.STORAGE_KEYS.SETTINGS_FILE_LAST_SYNC);
  const lastSyncText = lastSync
    ? `最近同步：${new Date(lastSync).toLocaleString()}`
    : "尚未同步";

  if (overrideStatus) {
    settingsFileStatusEl.textContent = overrideStatus;
  } else if (!SETTINGS_FILE.isSupported()) {
    settingsFileStatusEl.textContent =
      "当前浏览器不支持记住文件，「一键导出 / 导入 JSON」仍可正常使用，只是每次都要手动选择。";
  } else if (!settingsFileHandle) {
    settingsFileStatusEl.textContent =
      "尚未记住设置文件，配置只保存在当前扩展中，换目录加载或重装后会丢失；导出或导入一次即可记住。";
  } else if (settingsFilePermission === "granted") {
    settingsFileStatusEl.textContent = `配置变更会自动写入该文件 · ${lastSyncText}`;
  } else {
    settingsFileStatusEl.textContent =
      "浏览器需要你再次确认该文件的访问权限，点右侧按钮授权后即可继续自动同步。";
  }

  settingsFileAlertEl.classList.toggle(
    "hidden",
    hasAnySettings() || Boolean(settingsFileHandle),
  );
}

// 授权必须发生在用户手势里，所以所有需要权限的按钮都先走这一步。
async function ensureSettingsFileAccess() {
  if (!settingsFileHandle) {
    return false;
  }

  settingsFilePermission = await SETTINGS_FILE.ensurePermission(settingsFileHandle, {
    request: true,
  });

  renderSettingsFileState();

  if (settingsFilePermission !== "granted") {
    showToast("未获得文件访问权限");
    return false;
  }

  return true;
}

async function bindSettingsFile(handle, { restoreFirst }) {
  settingsFileHandle = handle;
  settingsFilePermission = await SETTINGS_FILE.ensurePermission(handle, {
    request: true,
  });

  if (settingsFilePermission !== "granted") {
    showToast("未获得文件访问权限");
    renderSettingsFileState();
    return;
  }

  await SETTINGS_FILE.saveHandle(handle);
  localStorage.setItem(CONFIG.STORAGE_KEYS.SETTINGS_FILE_NAME, handle.name || "");

  // 已有文件先合并回本地，再把合并后的结果写回去——两边都不会丢东西。
  if (restoreFirst) {
    await restoreFromSettingsFile({ silent: true });
  }

  await writeSettingsFile({ silent: true });

  renderSettingsFileState();
  showToast(
    restoreFirst
      ? `已导入并记住该文件：${handle.name || ""}`
      : `已导出并记住该文件：${handle.name || ""}`,
  );
}

// 权限过期后需要一次用户手势重新授权，之后按当前状态决定是恢复还是回写。
reauthSettingsFileBtn.addEventListener("click", async () => {
  if (!(await ensureSettingsFileAccess())) {
    return;
  }

  if (hasAnySettings()) {
    await writeSettingsFile();
  } else {
    await restoreFromSettingsFile();
  }
});

unbindSettingsFileBtn.addEventListener("click", async () => {
  await SETTINGS_FILE.clearHandle();
  localStorage.removeItem(CONFIG.STORAGE_KEYS.SETTINGS_FILE_NAME);
  localStorage.removeItem(CONFIG.STORAGE_KEYS.SETTINGS_FILE_LAST_SYNC);

  settingsFileHandle = null;
  settingsFilePermission = "prompt";

  renderSettingsFileState();
  showToast("已不再记住该文件");
});

async function initSettingsFile() {
  if (!SETTINGS_FILE.isSupported()) {
    renderSettingsFileState();
    return;
  }

  settingsFileHandle = await SETTINGS_FILE.getHandle();

  if (!settingsFileHandle) {
    renderSettingsFileState();
    return;
  }

  settingsFilePermission = await SETTINGS_FILE.ensurePermission(settingsFileHandle);

  if (settingsFilePermission === "granted") {
    // 配置为空说明这是刚更新/重装后的全新安装，直接恢复；否则只把本地配置
    // 刷回文件，避免把用户刚删掉的配置从旧文件里合并回来。
    if (hasAnySettings()) {
      await writeSettingsFile({ silent: true });
    } else {
      const restored = await restoreFromSettingsFile({ silent: true });

      if (restored) {
        showToast(`已从 ${settingsFileHandle.name || "设置文件"} 恢复配置`);
      }
    }
  }

  renderSettingsFileState();
}

void initSettingsFile();
