# Custom JSON Response Viewer

> 面向后端接口调试的 Chrome / Edge DevTools 扩展。以树形结构展示 JSON 响应与请求载荷，支持多项目 Swagger 跳转、响应/请求双向解密、双 Tab 高级搜索与配置一键导入导出。

---

## 功能特性

### JSON 树形查看器
- 自动拦截页面所有 XHR / Fetch 请求，过滤并展示 JSON 响应（含 404、500 等错误响应）
- 可折叠树形结构，闭合括号 `}` / `]` 与对应开始行对齐，层次清晰
- 双击任意 **Key**、**Value** 或 **对象/数组摘要** 直接复制内容
- URL 类型字符串渲染为可点击链接
- `Ctrl/Cmd + A` 一键复制当前面板内容（格式化 JSON，含解密内容）：Response 页复制响应体，Request 页复制请求体

### 请求详情（Tab 切换）
右侧支持 **Response** 和 **Request** 双 Tab：
- **Response** — JSON 响应树
- **Request** — 显示顺序：Payload（请求载荷）→ General（URL/Method/Status）→ Request Headers
  - Payload 自动 JSON 解析并以树形展示
  - 表单编码自动解析为键值对
  - 加密的 Payload 字段自动解密（如 `encryptData`）

### 请求列表
- 实时捕获并展示接口路径、HTTP 状态码、相对时间
- 切换请求时导航条平滑上下滑动，视觉反馈清晰
- 拖拽调整面板宽度，可折叠/展开以获得更大浏览区域；向左拖到 120px 以内（或直接拖出面板左边缘）松手即动画收起，其余位置松手就停在原地
- 一键清空全部请求记录
- 顶部搜索框的关键词会实时过滤列表（按接口路径匹配），标题旁显示命中数 / 总数
- 配置 API 路径前缀后，自动过滤无关第三方请求，只捕获匹配的接口

### 双 Tab 搜索 + 请求过滤
- 顶部搜索框同时做两件事：**高亮当前面板内容** + **按接口路径过滤左侧请求列表**
  - 输入 `/xxx/aaa/ccc` 即可从上百个请求中筛出目标接口，标题旁显示「命中数 / 总数」
  - 过滤同时匹配「剥掉前缀后的接口路径」与「原始请求路径」，所以关键词落在被剥掉的前缀里也能搜到
  - 同样遵循 `Aa` / 全词 / `.*` 三个开关；`.*` 模式下正则敲到一半无法编译时，沿用上一个有效模式，不会把整个列表放回来
  - **当前选中的请求始终保留**，所以搜索响应体里的值时不会把正在查看的请求筛掉；不匹配时它会置灰并标注「当前查看 · 不匹配筛选」，且不计入命中数
  - 无命中时列表给出提示，`Esc` 或清空关键词即可恢复完整列表
- 搜索作用于**当前激活的标签页**：Response 与 Request 各自独立，切换 Tab 后用当前关键词重绘目标面板
- Request 页可搜范围涵盖 General、Request Headers、JSON Payload 树、表单编码与纯文本 Payload
- 实时高亮匹配关键词，`↑` / `↓` 在匹配项间跳转
- 支持三种搜索模式（与 VSCode 一致）：
  - `Aa` 区分大小写（`Alt+C`）
  - 全词匹配（`Alt+W`）
  - `.*` 正则表达式（`Alt+R`）
- `Ctrl/Cmd + F` 快速聚焦搜索框，`Esc` 清除搜索

### 多项目 Swagger 联动
- 点击接口名称自动按**最长前缀匹配**选择对应项目的 Swagger 地址并跳转
- 支持配置多条 Swagger 地址，无需手动切换项目
- 跳转同时将接口路径复制到剪贴板，方便 Swagger 内二次搜索
- 接口名的点击热区仅覆盖文字本身，选中请求时不会误触跳转
- 提供**点击跳转开关**，可一键关闭跳转行为；关闭后接口名恢复为普通文本
- 跳转后地址栏直接落在 knife4j 自身的接口路由（如 `doc.html#/业务接口/商家后台-商家套餐/catalog`），
  接口路径通过注入脚本传递，不再拼接 `?jsonResponseSearch=` 污染 URL

### GitHub Release 更新提醒
- DevTools 面板打开时静默检查 GitHub Release（每 6 小时最多一次），发现新版本立即弹窗
- 弹窗展示当前版本 → 最新版本与 Release 更新说明，可「立即更新」下载 `release.zip`，或「忽略此版本」
- 设置页「版本与更新」区块可查看当前版本并手动检查更新

### 配置一键导入 / 导出（导出即绑定，更新后自动恢复）
扩展的配置存在扩展 ID 名下，**从新目录加载或先移除再加载，Chrome 会视为另一个扩展，配置随之清空**。所以导出的这份 JSON 同时就是「设置文件」：

- 设置页顶部按钮将全部配置（Swagger、点击跳转开关、解密开关、目标字段、密钥列表）导出为 JSON 文件
- 导出或导入之后会**记住这个文件**，此后 Swagger 配置、解密密钥、各开关的每次变更都自动写回它
- 打开设置页时：本地已有配置 → 刷新文件；本地为空（刚更新 / 新装）→ 自动从文件恢复，不用再手动导入
- 导入为**合并**模式：相同配置按业务身份去重更新，不重复添加；非本扩展导出的文件会被拒绝
- 文件句柄存在 IndexedDB 中，浏览器重启后仍有效；权限过期时设置页会出现「重新授权并同步」按钮
- 不支持 File System Access 的浏览器自动退回一次性的下载 / 选择文件，功能不受影响
- 更新最省事的方式仍是**覆盖原来的扩展目录后点「重新加载」**，此时扩展 ID 不变，配置原样保留
- ⚠️ 该文件包含**解密密钥明文**，请通过可信渠道传输，勿公开分享

### 响应与请求解密
- 支持 SM4（国密）、AES-128 ECB 和 RSA + AES 混合加密
- **响应**：解密目标字段名匹配的值（默认 `data`，可配置多个），避免误解密
- **请求 Payload**：自动尝试解密所有字符串值（如 `encryptData` 等任意字段名）
- 支持配置多个密钥，解密时依次尝试，方便多项目一次配置随意切换
- 解密字段以 🔓 标识；搜索、`Ctrl+A` 复制均作用于解密后内容

混合加密与 `@zs/admin-request` 一致：请求体包含 `{ encryptData, encryptKey }`，其中
`encryptKey` 是经 RSA 加密的本次随机 AES 密钥。有两种查看明文的方式：

1. **页面默认自动解密（零配置）**：打开 DevTools 即自动连接页面，刷新页面后自动重连。
   无需启用开关、选择算法、添加配置或填写公钥/私钥，也不依赖业务项目中的 Console 日志或桥接代码。
   Request 和 Response 同步显示明文；请求明文单独读取，不依赖响应体加载成功。
2. **RSA 私钥解密（可选）**：填写匹配的 RSA 私钥后，可解开请求里的 `encryptKey`，
   在页面模块不可访问时仍能解密网络记录。RSA 公钥不能代替私钥。

自动捕获优先接入页面暴露的 `window.CryptoJS` 或 Vite 开发页面的同源 `crypto-js.js` 模块。
对于当前 SCRM 生产构建中封装在 bundle 内的 CryptoJS，自动改为观察 `crypto.getRandomValues`：
根据 CryptoJS 生成 16 字节随机数的调用方式恢复候选密钥，并通过请求明文的 JSON 格式和 PKCS7 填充校验匹配当次密钥。
随机数原样返回，不改变页面的加密结果。插件按需加载独立的 `lib/page-crypto.js` 解密，
不会覆盖页面的 `window.CryptoJS`，也不依赖 Chrome 不支持的原生 192 位 AES。
该模式适配 `@zs/admin-request` 的「16 字节随机数 → Base64 字符串 → UTF-8 AES 密钥」及 AES-ECB/Pkcs7 协议，
不保证适用于其他密钥生成方式。通过请求的 `encryptData` 匹配密钥，再解密对应的 `dataType: 10` 响应。
首次连接前已发出的请求需要重新发起；清空记录也会清空捕获缓存。
缓存仅保存在被检查页面的内存中，最多 300 条 / 约 8 MB，另保留最多 300 组随机密钥候选，单条约 2 MB，有效读取期 5 分钟；
关闭 DevTools 后停止，异常断开最多 90 秒后自动清理。临时 AES 密钥不发送到扩展面板、不写入设置或导出文件。
解密成功后，Response 和 Request 的展示、搜索及复制内容都移除 `encryptData`，Request 还会移除 `encryptKey`，明文显示在 `data` 下。
解密失败时保留原始内容；原始网络记录不变。

---

## 安装

1. 前往 `chrome://extensions`（Edge 为 `edge://extensions`）
2. 开启右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择本项目目录
4. 安装成功后，打开 DevTools（`F12`）即可看到 **JSON Response** 标签页

---

## 配置

点击浏览器工具栏中的扩展图标打开设置页面。设置页顶部标题右侧提供**点击跳转开关**与**一键导出 / 导入 JSON**按钮。

### 点击跳转开关

控制在面板中点击接口名是否跳转到 Swagger，**默认开启**。关闭后接口名恢复为普通文本（置灰、不可点），彻底避免误触。该偏好保存在本地，并纳入配置导入 / 导出。

### 配置导入 / 导出

- **导出**：将 Swagger 配置、点击跳转开关、解密开关、目标字段、密钥列表打包为 JSON 文件下载。
- **导入**：选择导出的 JSON 文件，以**合并**模式写入——按配置 id 与业务身份（Swagger 按 `服务器地址 + 页面路径`，密钥按 `算法 + 密钥`）去重，命中则更新、未命中才追加，重复导入不会产生副本。
- 导入时对字段做白名单收敛与类型校验，服务器地址为空、固定密钥为空的条目会被丢弃；兼容旧版空密钥的混合加密配置。

> ⚠️ 导出文件包含解密密钥明文，请勿公开分享。

### Swagger 配置

支持添加多条配置，每条包含：

| 字段 | 说明 | 示例 |
|------|------|------|
| 名称 | 便于识别的项目名 | `项目A` |
| 服务器地址 | Swagger 所在服务的根地址 | `http://192.168.1.9:8080` |
| Swagger 页面路径 | 拼接在服务器地址后的路由 | `/loancrm-admin/doc.html#/home` |
| API 路径前缀 | 用于匹配请求归属项目，同时作为请求捕获过滤条件（每行一个） | `/loancrm-admin` |

配置了 API 路径前缀后，DevTools 面板只会捕获路径匹配的请求，自动过滤掉第三方 CDN、统计、地图等无关请求。未配置时捕获全部 JSON 请求。

### 备用密钥解密

| 字段 | 说明 |
|------|------|
| 启用解密 | 控制配置密钥的备用解密；不影响默认自动捕获 |
| 目标字段名 | 响应需要解密的字段名，多个用英文逗号分隔，默认 `data` |
| 备用解密配置 | 默认自动捕获无需配置。只有需要固定密钥或私钥补充解密时才填写 |

> 配置保存后立即生效，DevTools 面板无需刷新。
>
> ⚠️ RSA 私钥与固定解密密钥都会明文保存在扩展本地配置及导出的设置文件中；仅应在可信的开发环境中使用，且勿公开分享。

---

## 使用流程

1. 打开 DevTools（`F12`），切换到 **JSON Response** 面板
2. 刷新页面或正常操作，左侧列表自动收集匹配的 JSON 请求
3. 点击任意请求，右侧默认展示 **Response** 树形 JSON（加密字段自动解密）
4. 切换到 **Request** Tab 查看 Payload、URL、Method、Headers
5. 在顶部搜索框输入关键词，实时高亮定位；搜索作用于当前 Tab，可切换大小写、全词、正则模式
6. 点击接口名称（蓝色），自动跳转到对应项目的 Swagger 文档（可在设置页关闭该跳转）

---

## 默认值修改

编辑根目录 `config.js` 可更改出厂默认值：

```js
const CONFIG = {
  // Swagger 页面路径默认值（用户未配置时的回退）
  SWAGGER_URL_SUFFIX: "/your-app/doc.html#/home",

  // API 路径前缀默认值（用户未配置时的回退）
  API_PATH_PREFIX_STRIP: ["/your-app"],
};
```

---

## 键盘快捷键

| 快捷键 | 功能 |
|--------|------|
| `Ctrl/Cmd + F` | 聚焦搜索框（高亮面板内容 + 按路径过滤请求列表） |
| `Enter` | 跳转到下一个匹配项 |
| `Shift + Enter` | 跳转到上一个匹配项 |
| `Esc` | 清除搜索内容 / 取消聚焦 |
| `Ctrl/Cmd + A` | 复制当前面板内容：Response 页复制响应体，Request 页复制请求体（无请求体时复制 URL 查询参数） |
| `Alt + C` | 切换区分大小写 |
| `Alt + W` | 切换全词匹配 |
| `Alt + R` | 切换正则表达式模式 |

---

## 打包发布

使用 PowerShell 调用 .NET API 打包，保留 `lib/` 与 `icons/` 子目录结构：

```powershell
Add-Type -Assembly System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open('release.zip', 'Create')
# 根目录文件 + lib/、icons/ 子目录文件依次添加
$zip.Dispose()
```

> 不要使用 `Compress-Archive`——它会把子目录文件打平到根目录，导致 `lib/crypto-js.js` 无法加载（解密功能失效）、`icons/` 下的图标全部丢失。

---

## 文件结构

```
├── manifest.json          # 扩展描述与权限声明
├── config.js              # 默认值与 Storage Key 定义
├── background.js          # Service Worker，处理图标点击（打开设置页）
├── devtools.html          # DevTools 入口页
├── devtools.js            # 注册面板，捕获并过滤网络请求（含 Headers/Payload）
├── panel.html             # JSON 查看器面板页面（含 Response/Request Tab）
├── panel.js               # 面板逻辑（树形渲染、搜索、Swagger 跳转、解密）
├── panel.css              # 面板样式
├── decrypt.js             # SM4 / AES / RSA+AES 混合解密封装
├── page-capture.js        # 页面内 AES 捕获；打开 DevTools 后默认自动接入
├── scripts/build-page-crypto.js # 从现有 CryptoJS 生成独立的页面解密 bundle
├── options.html           # 设置页面
├── options.js             # 设置页逻辑（Swagger 多配置、解密多密钥管理）
├── options.css            # 设置页样式
├── swagger-content.js     # Swagger 自动定位接口脚本（按需注入，不是常驻内容脚本）
├── updater.js             # GitHub Release 更新检查与更新弹窗（面板 / 设置页共用）
├── settings-file.js       # 设置文件绑定（File System Access + IndexedDB 句柄持久化）
├── icons/                 # 各尺寸图标（16/32/48/128；512 为源图，仅用于重新生成）
└── lib/
    ├── crypto-js.js       # CryptoJS（AES 加解密）
    ├── page-crypto.js     # 生产页面捕获的独立 CryptoJS，仅按需注入
    ├── sm4.js             # sm-crypto SM4（国密加解密）
    └── jsencrypt.js       # JSEncrypt（RSA 私钥解密）
```

## 性能说明

为了避免拖慢浏览器与 DevTools，扩展做了以下约束，修改代码时请勿破坏：

- **`swagger-content.js` 不是常驻内容脚本。** 它只在面板打开 Swagger 标签页后，由
  `panel.js` 通过 `chrome.scripting.executeScript` 注入到那一个标签页。若把它重新写回
  `manifest.json` 的 `content_scripts`，每次页面导航都会多一次脚本拉取与解析。
- **解密依赖由 `panel.html` 直接加载。** 这是为了在选中混合加密请求时，立即用 RSA 私钥解开
  `encryptKey` 并还原本次请求的 AES 密钥；私钥会保存到扩展本地配置和导出的设置文件，务必妥善保管。
- **图标必须使用 `icons/` 下对应尺寸的文件。** 早期版本在 16/48/128 三个位置都填了同一张
  1024×1024（1.3 MB）大图，浏览器启动时要反复解码。
- **请求历史有上限**：`devtools.js` 与 `panel.js` 各自的 `MAX_REQUESTS`（300）必须保持一致，
  超过 5 MB 的响应体会被跳过（`MAX_CONTENT_BYTES`）。响应正文不在扩展内缓存，只在用户选中
  请求时从 DevTools 读取并展示；重新选中会重新读取。
- **JSON 树的复制用事件委托**（`markCopyable()` + `setupCopyDelegation()`）。不要给每个节点
  单独 `addEventListener("dblclick")`——一个 160 KB 的响应会产生两万多个节点。
