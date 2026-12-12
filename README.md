下面是可直接落盘的 README.md，涵盖了架构、配置、使用、测试与踩坑记录。

# Flomo MCP Server

把 [flomo](https://flomoapp.com) 笔记能力封装为 **MCP（Model Context Protocol）服务**，
让 Claude / Cursor 等 AI 客户端能够通过标准协议「帮你记笔记」。

- 传输方式：**stdio**（由 MCP 客户端以子进程方式拉起，无需端口与网络鉴权）
- 通信协议：JSON-RPC 2.0
- 运行模式：**mock / webhook / webapi** 三模式，无凭证也能跑通全链路
- 语言/运行时：TypeScript + Node.js ≥ 22（ESM）

---

## 目录

- [架构](#架构)
- [功能与能力矩阵](#功能与能力矩阵)
- [环境要求](#环境要求)
- [安装](#安装)
- [配置](#配置)
- [使用方式](#使用方式)
- [项目结构](#项目结构)
- [核心模块说明](#核心模块说明)
- [测试](#测试)
- [踩坑记录](#踩坑记录)
- [安全与运维](#安全与运维)
- [后续规划](#后续规划)

---

## 架构


AI 客户端（Claude / Cursor）或 demo.ts / repl.ts
        │  StdioClientTransport 拉起子进程
        ▼
flomo-mcp Server（src/server.ts，stdio + JSON-RPC）
        │  按 tool name 分发
        ▼
FlomoClient（src/flomo.ts，mock / webhook / webapi）
        │  fetch
        ▼
flomo 服务端

一次完整调用的时序：

1. 客户端 `connect()` → 完成 `initialize` 握手
2. 客户端 `tools/list` → 服务端按当前模式**动态返回**工具清单
3. 客户端 `tools/call` → 服务端分发到 `FlomoClient` 对应方法
4. 结果以 `{ content: [{ type: "text", text: "..." }], isError? }` 返回
5. 客户端 `close()` 回收子进程

> ️ **约定**：stdout 被 MCP 协议独占，所有日志必须走 `console.error`（stderr），
> 否则会污染协议流，导致客户端解析失败或连接卡死。

---

## 功能与能力矩阵

| 工具名 | 说明 | mock | webhook | webapi |
|---|---|:--:|:--:|:--:|
| `write_note` | 写入笔记 |  |  |  |
| `search_note` | 按关键词搜索 |  |  |  |
| `read_note` | 按 ID 读取单条 |  |  |  |
| `delete_note` | 按 ID 删除 |  |  |  |

**模式判定规则**（`FlomoClient` 构造时自动完成）：

| 条件 | 模式 |
|---|---|
| `FLOMO_MOCK=1`，或 apiUrl 与 token 均为空 | `mock`（内存 Map，进程退出即丢失） |
| apiUrl 含 `/iwh/` | `webhook`（官方记录 API，**仅支持写入**） |
| 其余情况（有 token / 非 iwh 地址） | `webapi`（网页端私有接口，非官方） |

服务端依据 `flomo.capabilities` **只注册当前模式可用的工具**，
从源头避免 AI 调用必然失败的工具。

---

## 环境要求

- Node.js **≥ 22**（用到内置 `fetch`、`--env-file`、`node --test` 的 glob 位置参数）
- npm ≥ 10
- 可选：flomo PRO 会员（使用真实记录 API 时需要）

bash
node -v   # v22.x
npm -v

---

## 安装

bash
git clone  flomo-mcp-project
cd flomo-mcp-project
npm install
npm run build          # tsc 编译到 dist/

---

## 配置

bash
cp .env.example .env

`.env` 内容：

bash
【官方记录 API】incoming webhook 形态，整段照抄，保留末尾斜杠。
★ 不要再拼 /memo、/api/v1，否则会 405 Method Not Allowed。
★ 该地址本身就是凭证，泄露后请到 flomo 设置里「重置 API」。
FLOMO_API_URL=https://flomoapp.com/iwh/AppID/AppKey/

【可选】网页端私有接口（非官方），仅当需要搜索/读取/删除时配置
FLOMO_TOKEN=从浏览器 DevTools 复制的 Bearer 值
FLOMO_WEB_API_BASE=https://flomoapp.com

设为 1 使用内存 mock，不请求任何真实接口
FLOMO_MOCK=0

> Node 不会自动读取 `.env`，需用 `node --env-file=.env ...`
> 或 `export $(grep -v '^#' .env | xargs)`。

---

## 使用方式

### 1. 离线跑通全链路（推荐先做）

bash
FLOMO_MOCK=1 node dist/demo.js

预期输出：


[flomo-mcp] 启动完成，mode=mock, apiUrl=(空)
[MCP Client] 已连接: flomo-mcp@0.1.0
① 可用工具: write_note, search_note, read_note, delete_note
② 写入结果: { id: 1003, content: '端到端测试笔记 #demo', ... }
③ 搜索结果: {"total":3,"keyword":"demo","data":[...]}
④ 读取结果: {"id":1001,...}
⑤ 删除结果: {"message":"笔记已删除: id=1002","id":1002}
⑥ 预期错误: Execution failed: 笔记不存在: id=999999
[MCP Client] 连接已关闭

### 2. 交互式手动测试

bash
FLOMO_MOCK=1 node dist/repl.js


flomo> list
flomo> write 今天学习了 MCP 协议 #学习
flomo> search 学习
flomo> read 1001
flomo> delete 1001
flomo> exit

### 3. 可视化调试（MCP Inspector）

bash
npm run inspect        # 打开 http://localhost:6274

依次点 **Connect → List Tools → Run Tool**，可手工验证每个工具与错误参数分支。

### 4. 接入真实 flomo

bash
先脱离 MCP 用 curl 验证接口（强烈建议）
curl -i -X POST "https://flomoapp.com/iwh/AppID/AppKey/" \
  -H "Content-Type: application/json" \
  -d '{"content":"curl 直连测试 #mcp","content_type":"markdown"}'

再跑端到端
node --env-file=.env dist/demo.js

webhook 模式预期只出现 `write_note`，其余步骤自动跳过。

### 5. 接入 Claude Desktop / Cursor

json
{
  "mcpServers": {
    "flomo": {
      "command": "node",
      "args": ["/absolute/path/to/flomo-mcp-project/dist/server.js"],
      "env": {
        "FLOMO_API_URL": "https://flomoapp.com/iwh/AppID/AppKey/",
        "FLOMO_MOCK": "0"
      }
    }
  }
}

重启客户端后对 AI 说「帮我在 flomo 记一条笔记：测试 MCP」，观察是否自动调用 `write_note`。

---

## 项目结构


flomo-mcp-project/
├── package.json
├── tsconfig.json
├── .env.example
├── .gitignore
└── src/
    ├── flomo.ts          # Flomo 客户端：webhook / webapi / mock 三模式
    ├── server.ts         # MCP 服务端：按能力动态注册工具
    ├── client.ts         # MCP 客户端：stdio 拉起子进程 + 类型安全的工具调用
    ├── demo.ts           # 端到端演示（自动跳过当前模式不支持的工具）
    ├── repl.ts           # 交互式命令行测试工具
    └── flomo.test.ts     # 单元测试（node:test，mock 模式，不依赖网络）

---

## 核心模块说明

### `src/flomo.ts`

- 三模式自动判定，对外暴露 `writeNote / searchNote / readNote / deleteNote`
- `capabilities` getter 提供能力矩阵，供服务端动态注册工具
- `FlomoUnsupportedError`：webhook 模式调用非写入能力时抛出，提示清晰
- `request()` 统一封装：超时控制（默认 15s）、错误信息裁剪、
  405 时输出 `Allow` 响应头，便于定位路径错误
- 响应解析全部做容错（`data` / `memo` / 顶层字段兼容），webhook 返回非 JSON 也不崩

### `src/server.ts`

- `ListToolsRequestSchema`：按 `flomo.capabilities` 返回工具清单与 JSON Schema
- `CallToolRequestSchema`：参数校验 + 分发 + 统一异常捕获，
  业务失败返回 `isError: true`，让 AI 能读到原因并自我修正
- 支持 `--flomo_api_url=` / `--flomo_token=` 命令行参数，优先级高于环境变量
- 日志一律 `console.error`

### `src/client.ts`

- 用 `StdioClientTransport` 拉起 `dist/server.js` 子进程，凭证走 `env` 而非命令行参数
- `connect / listTools / callTool / close` 生命周期封装
- 本地声明 `CallToolResultLike` 并显式断言，规避 SDK 版本对 `content` 推导为 `unknown` 的问题
- `tryParse()` 从「人类可读文本 + JSON」中尽力提取 JSON

---

## 测试

bash
npm test                 # 编译 + 运行单元测试
npm run test:watch       # 监听模式
FLOMO_MOCK=1 node dist/demo.js

当前用例（全部离线，mock 模式）：


 mock：写入后可搜索到
 mock：读取与删除
 参数校验：空内容 / 非法 id
 webhook 模式：只支持写入，其它能力抛 Unsupported
 模式判定：无 apiUrl 且无 token 时回落到 mock
 tests 5   pass 5   fail 0

> `node --test` 显式传路径时必须传**文件或 glob**（`"dist/**/*.test.js"`，带引号交给 Node 展开），
> 传目录会被当作单个模块加载并报 `Cannot find module .../dist`。

---

## 踩坑记录

### 1. `TS18046: 'raw.content' is of type 'unknown'`

**现象**：`client.ts` 报 3 个错误，后两个是 `Parameter 'c' implicitly has an 'any' type`。
**根因**：不同 `@modelcontextprotocol/sdk` 版本对 `tools/call` 结果的 `content` 推导会退化为 `unknown`，
后续 `filter` 回调参数无法推断，连带触发 `noImplicitAny`。
**解法**：本地声明最小结果结构 `CallToolResultLike` 并显式断言，用 `flatMap` 取代 `filter/map`。
**反例**：把 `tsconfig` 的 `strict` 关掉——会掩盖全项目类型问题。

### 2. `.env` 配置不生效

Node 不自动读取 `.env`。用 `node --env-file=.env dist/demo.js`
或 `export $(grep -v '^#' .env | xargs)`。

### 3. `Flomo API 405 POST /memo`（返回 Symfony HTML 页面）

**根因**：flomo 的记录 API 是 **incoming webhook** 形态，地址本身就是完整接口，
必须 **直接 POST 到 `.../iwh/AppID/AppKey/`**，拼任何子路径都会被 Web 应用拒绝。
**教训**：**先 curl 脱离框架验证接口，再写代码**；不要按「RESTful 直觉」猜路径。
另外该接口**只支持写入**，搜索/读取/删除需另找途径。

### 4. `npm test` 报 `Cannot find module .../dist`

见上一节，`node --test dist/` 应改为 `node --test "dist/**/*.test.js"`。

---

## 安全与运维

- `/iwh/AppID/AppKey/` **本身就是凭证**，拿到即可向你的 flomo 写入内容；
  已列入 `.gitignore`，一旦泄露请到 flomo 设置中「重置 API」。
- 记录 API 有**每日写入条数上限**，调试时避免循环写入，必要时加本地限流或幂等去重。
- 子进程必须在 `finally` 中 `close()`，否则脚本退出后进程残留
  （可用 `ps aux | grep server.js` 检查）。
- `webapi` 模式依赖非官方接口与会过期的 token，**不建议作为长期方案**。
- 敏感凭证通过 `env` 注入子进程，避免出现在 `ps` 输出的命令行参数中。

---

## 后续规划

- [ ] 按真实抓包补全 `webapi` 模式的搜索/读取/删除路径与字段
- [ ] 写入本地限流 + 幂等去重，规避每日额度耗尽
- [ ] GitHub Actions 跑 `npm test`（mock 模式，不依赖网络）
- [ ] Docker 化部署与 healthcheck
- [ ] 支持 `structuredContent` 输出，便于客户端做结构化渲染
- [ ] 评估直接接入 flomo 官方 MCP 服务以换取搜索/回顾能力

---

## 许可证

MIT


需要我再补一份 英文版 README 或 CHANGELOG.md 吗？也可以把「接入真实客户端」那节按你实际使用的客户端（Claude Desktop / Cursor / Cline）细化成图文步骤。
