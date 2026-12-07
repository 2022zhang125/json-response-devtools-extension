const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("清空选中项后指示条退出布局，避免旧绝对定位撑出空白滚动区域", () => {
  // 使用旧列表末尾的指示条位置，执行面板真实的隐藏与恢复逻辑。
  const indicatorEl = {
    style: { top: "3800px", height: "65px", opacity: "1" },
    classList: {
      isHidden: false,
      toggle(name, value) { this.isHidden = value; },
    },
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "panel.js"), "utf8");
  const context = vm.createContext({ indicatorEl });
  vm.runInContext(source.slice(source.indexOf("function moveIndicatorTo("),
    source.indexOf("// ── Request list filtering")), context);

  context.moveIndicatorTo(null);
  assert.equal(indicatorEl.classList.isHidden, true);

  // 新选中项恢复指示条，并以当前行的位置更新尺寸。
  context.moveIndicatorTo({ offsetTop: 65, offsetHeight: 65 });
  assert.equal(indicatorEl.classList.isHidden, false);
  assert.equal(indicatorEl.style.top, "65px");
  assert.equal(indicatorEl.style.height, "65px");
});

test("列表宽度改变导致行高变化时，选中条重新读取当前行的位置与高度", () => {
  let resized;
  let observed;
  const selected = { offsetTop: 100, offsetHeight: 61 };
  const requestListEl = {};
  const indicatorEl = { style: {}, classList: { toggle() {} } };
  const source = fs.readFileSync(path.join(__dirname, "..", "panel.js"), "utf8");
  const context = vm.createContext({
    requestListEl, indicatorEl, activeRequest: { id: "selected" },
    findRequestItemEl: () => selected,
    ResizeObserver: class {
      constructor(callback) { resized = callback; }
      observe(target) { observed = target; }
    },
  });
  // 运行真实的尺寸监听和定位函数，模拟宽侧栏恢复默认行高。
  vm.runInContext(source.slice(source.indexOf("function setupRequestListResize("),
    source.indexOf("// ── Request list filtering")), context);
  context.setupRequestListResize();
  assert.equal(observed, requestListEl);
  selected.offsetTop = 148;
  selected.offsetHeight = 65;
  resized();
  assert.equal(indicatorEl.style.top, "148px");
  assert.equal(indicatorEl.style.height, "65px");
});
