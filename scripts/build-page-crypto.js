/* Regenerate the private MAIN-world bundle without changing the upstream file. */
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const vendor = fs.readFileSync(path.join(root, "lib/crypto-js.js"), "utf8");
const prefix = `/* Private page-world CryptoJS bundle. Generated from lib/crypto-js.js; preserves the upstream license. */
(() => {
if (window.__JSON_RESPONSE_PRIVATE_CRYPTO__) return;
const module = { exports: {} };
let exports = module.exports;
`;
const suffix = `
window.__JSON_RESPONSE_PRIVATE_CRYPTO__ = module.exports;
})();
`;
fs.writeFileSync(path.join(root, "lib/page-crypto.js"), prefix + vendor + suffix);
