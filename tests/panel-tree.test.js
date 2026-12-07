const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

/** 提供树节点依赖的最小 DOM，验证真实折叠处理器生成的可见括号。 */
function fixture() {
  // 元素仅模拟本段代码使用的文本、样式、类名与点击事件。
  const element = () => {
    const node = {
      children: [], style: {}, className: "", textContent: "", attributes: {},
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.children.push(child); },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, callback) { this[name] = callback; },
    };
    node.classList = {
      toggle(name, force) {
        // 保留其他类，仅同步目标类的显隐状态。
        const classes = new Set(node.className.split(" ").filter(Boolean));
        if (force) classes.add(name);
        else classes.delete(name);
        node.className = [...classes].join(" ");
      },
    };
    return node;
  };
  const span = (className, text) => Object.assign(element(), { className, textContent: text });
  const context = vm.createContext({
    document: { createElement: element },
    createKeyElement: () => null,
    createSpan: span,
    createHighlightedSpan: span,
    createJsonNode: element,
    markCopyable() {},
    setHighlightedText: (node, text) => { node.textContent = text; },
  });
  const source = fs.readFileSync(path.join(__dirname, "..", "panel.js"), "utf8");
  // 执行实际节点构建函数，不加载扩展通信和解密模块。
  vm.runInContext(source.slice(source.indexOf("function createObjectLikeNode("),
    source.indexOf("function createPrimitiveNode(")), context);
  return context.createObjectLikeNode;
}

/** 读取可见头行，排除折叠按钮和通过 hidden 隐藏的结构片段。 */
function headerText(line) {
  // 第一个子元素是按钮，其余为键名、标点与摘要。
  return line.children.slice(1)
    .filter((node) => !node.className.split(" ").includes("hidden"))
    .map((node) => node.textContent).join("");
}

for (const [label, value, open, close, summary] of [
  ["数组", [1, 2, 3], "[", "]", "3 items"],
  ["对象", { enabled: false, count: 0 }, "{", "}", "2 keys"],
  ["空数组", [], "[", "]", "0 items"],
  ["空对象", {}, "{", "}", "0 keys"],
]) {
  test(`${label}折叠时括号成对，重新展开后恢复独立闭合行`, () => {
    const createNode = fixture();
    const [line, children, closeLine] = createNode(value, undefined, open, close, summary).children;
    const toggle = line.children[0];
    assert.equal(headerText(line), `${open}${summary}`);

    // 折叠后只能有一对括号，闭合行隐藏且语义状态同步。
    toggle.click();
    assert.equal(headerText(line), `${open} … ${close}${summary}`);
    assert.equal(children.style.display, "none");
    assert.equal(closeLine.style.display, "none");
    assert.equal(toggle.attributes["aria-expanded"], "false");

    // 展开后移除行内闭合符，由下方闭合行负责配对。
    toggle.click();
    assert.equal(headerText(line), `${open}${summary}`);
    assert.equal(closeLine.style.display, "");
    assert.equal(closeLine.children[1].textContent, close);
    assert.equal(toggle.attributes["aria-expanded"], "true");
  });
}
