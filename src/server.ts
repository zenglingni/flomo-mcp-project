#!/usr/bin/env node

/**
 * Flomo MCP 服务端
 * 传输方式：stdio（由 MCP 客户端以子进程方式拉起）
 * 通信协议：JSON-RPC 2.0
 *
 * ★ 重要约定：stdout 被 MCP 协议独占，任何日志都必须走 console.error（stderr），
 *   否则会污染协议流导致客户端解析失败 / 连接卡死。
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { FlomoClient } from "./flomo.js";

/** 解析命令行参数：--key=value（value 允许包含 = 号） */
function parseArgs(): Record<string, string> {
  const args: Record<string, string> = {};
  process.argv.slice(2).forEach((arg) => {
    if (arg.startsWith("--")) {
      const [key, ...rest] = arg.slice(2).split("=");
      args[key] = rest.join("=");
    }
  });
  return args;
}

const args = parseArgs();
// 优先级：命令行参数 > 环境变量
const apiUrl = args.flomo_api_url || process.env.FLOMO_API_URL || "";
const token = args.flomo_token || process.env.FLOMO_TOKEN || "";
const forceMock = process.env.FLOMO_MOCK === "1" || process.env.FLOMO_MOCK === "true";

/** 日志统一走 stderr */
const log = (...msg: unknown[]) => console.error("[flomo-mcp]", ...msg);

// FlomoClient 自行判定模式（mock / webhook / webapi）
const flomo = new FlomoClient({ apiUrl, token, mock: forceMock });
log(
  `启动完成，mode=${flomo.currentMode}, apiUrl=${
    apiUrl ? apiUrl.slice(0, 40) + "…" : "(空)"
  }`
);

const server = new Server(
  { name: "flomo-mcp", version: "0.1.0" },
  { capabilities: { tools: {} } } // 声明本服务提供「工具」能力
);

/**
 * 工具清单（tools/list）
 * ★ 按 flomo.capabilities 动态注册：
 *   webhook 模式只暴露 write_note，避免 AI 调到必然失败的搜索/删除。
 */
server.setRequestHandler(ListToolsRequestSchema, async () => {
  const caps = flomo.capabilities;
  const tools: Array<{ name: string; description: string; inputSchema: object }> = [];

  if (caps.write) {
    tools.push({
      name: "write_note",
      description: "Write a note to flomo",
      inputSchema: {
        type: "object",
        properties: {
          content: { type: "string", description: "Text content of the note" },
        },
        required: ["content"],
      },
    });
  }
  if (caps.search) {
    tools.push({
      name: "search_note",
      description: "Search notes in flomo by keyword",
      inputSchema: {
        type: "object",
        properties: { keyword: { type: "string", description: "Keyword to search" } },
        required: ["keyword"],
      },
    });
  }
  if (caps.read) {
    tools.push({
      name: "read_note",
      description: "Read a specific note from flomo by its ID",
      inputSchema: {
        type: "object",
        properties: { id: { type: "number", description: "The unique ID of the note" } },
        required: ["id"],
      },
    });
  }
  if (caps.delete) {
    tools.push({
      name: "delete_note",
      description: "Delete a note in flomo by its ID",
      inputSchema: {
        type: "object",
        properties: { id: { type: "number", description: "The unique ID of the note" } },
        required: ["id"],
      },
    });
  }

  return { tools };
});

/**
 * 工具调用分发（tools/call）
 * 错误策略：业务异常统一捕获，返回 isError:true，让 AI 能读到原因并自我修正。
 */
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: toolArgs } = request.params;

  try {
    switch (name) {
      case "write_note": {
        const content = toolArgs?.content;
        if (typeof content !== "string" || !content.trim()) {
          throw new Error("Content is required");
        }
        const result = await flomo.writeNote({ content });
        return {
          content: [{ type: "text", text: `Write success: ${JSON.stringify(result)}` }],
        };
      }

      case "search_note": {
        const keyword = toolArgs?.keyword;
        if (typeof keyword !== "string" || !keyword.trim()) {
          throw new Error("Keyword is required");
        }
        const result = await flomo.searchNote({ keyword });
        return {
          content: [
            {
              type: "text",
              text: `Found ${result.total} notes for "${result.keyword}":\n${JSON.stringify(
                result.data,
                null,
                2
              )}`,
            },
          ],
        };
      }

      case "read_note": {
        const id = Number(toolArgs?.id);
        if (!Number.isFinite(id)) throw new Error("ID must be a valid number");

        const note = await flomo.readNote({ id });
        return {
          content: [{ type: "text", text: `Note Details:\n${JSON.stringify(note, null, 2)}` }],
        };
      }

      case "delete_note": {
        const id = Number(toolArgs?.id);
        if (!Number.isFinite(id)) throw new Error("ID must be a valid number");

        const result = await flomo.deleteNote({ id });
        return { content: [{ type: "text", text: result.message }] };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log("工具执行失败:", name, message);
    return {
      content: [{ type: "text", text: `Execution failed: ${message}` }],
      isError: true,
    };
  }
});

/** 启动：连接 stdio 传输层 */
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log("已连接到 stdio 传输层，等待客户端请求…");
}

main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});