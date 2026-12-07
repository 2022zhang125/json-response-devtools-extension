const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

/** 隔离浏览器存储和界面，执行真实配置导入导出函数。 */
function fixture() {
  const values = new Map();
  const context = vm.createContext({
    localStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
    getSwaggerConfigs: () => [], getDecryptKeys: () => [],
    saveJSON: (key, value) => values.set(key, JSON.stringify(value)),
    renderSwaggerList() {}, renderDecryptKeyList() {}, showToast() {},
  });
  const source = fs.readFileSync(path.join(__dirname, "..", "options.js"), "utf8");
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "config.js"), "utf8"), context);
  vm.runInContext('const EXPORT_TYPE = "json-response-devtools-settings"; const EXPORT_VERSION = 1;', context);
  vm.runInContext(source.slice(source.indexOf("function buildExportPayload()"), source.indexOf("function exportSettings()")), context);
  vm.runInContext(source.slice(source.indexOf("function normalizeSwaggerConfig("), source.indexOf("// ── 点击跳转开关")), context);
  return { context, values };
}

test("JSON 导出包含 Keep Log，导入支持 true 和 false", () => {
  const { context, values } = fixture();
  assert.equal(context.buildExportPayload().settings.keepLog, false);
  for (const enabled of [true, false]) {
    assert.equal(context.importSettings({ type: "json-response-devtools-settings", settings: { keepLog: enabled } }), true);
    assert.equal(values.get("json-response-keep-log"), String(enabled));
    assert.equal(context.buildExportPayload().settings.keepLog, enabled);
  }
});

test("旧 JSON 或非布尔 Keep Log 不覆盖当前开关", () => {
  const { context, values } = fixture();
  values.set("json-response-keep-log", "true");
  for (const settings of [{}, { keepLog: "false" }, { keepLog: null }]) {
    context.importSettings({ type: "json-response-devtools-settings", settings });
    assert.equal(context.buildExportPayload().settings.keepLog, true);
  }
});
