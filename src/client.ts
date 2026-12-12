/**
 * Flomo MCP 客户端
 * 职责：拉起服务端子进程 → initialize 握手 → tools/list → tools/call → 关闭
 *
 * 类型说明：不同 SDK 版本对 tools/call 结果的 content 推导可能退化为 unknown，
 * 因此这里本地声明最小结构并显式断言，避免编译期 TS18046 / 隐式 any。
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/** tools/call 的最小结果结构（与 MCP 规范一致） */
type TextContentBlock = { type?: string; text?: string };
type CallToolResultLike = {
  content?: TextContentBlock[];
  isError?: boolean;
  structuredContent?: unknown;
};

export interface FlomoMcpClientOptions {
  /** 启动命令，默认 node */
  command?: string;
  /** 服务端脚本绝对路径（编译后的 .js） */
  serverPath: string;
  /** Flomo API 地址，通过环境变量注入子进程 */
  flomoApiUrl?: string;
  /** Flomo Token，通过环境变量注入子进程 */
  flomoToken?: string;
  /** 是否启用 mock 模式 */
  mock?: boolean;
  /** 额外传给服务端的命令行参数 */
  serverArgs?: string[];
  /** 是否透传子进程 stderr（调试用） */
  verbose?: boolean;
}

export class FlomoMcpClient {
  private readonly client: Client;
  private readonly transport: StdioClientTransport;
  private connected = false;

  constructor(private readonly options: FlomoMcpClientOptions) {
    this.transport = new StdioClientTransport({
      command: options.command ?? "node",
      args: [options.serverPath, ...(options.serverArgs ?? [])],
      // 敏感信息走 env 而非命令行参数（避免出现在 ps 输出里）
      env: {
        ...process.env,
        ...(options.flomoApiUrl ? { FLOMO_API_URL: options.flomoApiUrl } : {}),
        ...(options.flomoToken ? { FLOMO_TOKEN: options.flomoToken } : {}),
        ...(options.mock ? { FLOMO_MOCK: "1" } : {}),
      },
      stderr: options.verbose ? "pipe" : "ignore",
    });

    this.client = new Client(
      { name: "flomo-mcp-client", version: "1.0.0" },
      { capabilities: {} } // 本客户端不提供 sampling / elicitation 等反向能力
    );

    this.client.onerror = (err) => console.error("[MCP Client] 连接错误:", err);
    this.client.onclose = () => {
      this.connected = false;
      console.error("[MCP Client] 连接已关闭");
    };
  }

  /** 建立连接并完成 initialize 握手（调用任何工具前必须先执行） */
  async connect(): Promise<void> {
    if (this.connected) return;
    await this.client.connect(this.transport);
    this.connected = true;
    const info = this.client.getServerVersion();
    console.error(`[MCP Client] 已连接: ${info?.name}@${info?.version}`);
  }

  /** 列出服务端工具（对应 ListToolsRequestSchema） */
  async listTools() {
    this.ensureConnected();
    return this.client.listTools(undefined, { timeout: 10_000 });
  }

  /** 通用工具调用（对应 CallToolRequestSchema） */
  async callTool<T = unknown>(
    name: string,
    args: Record<string, unknown> = {},
    timeoutMs = 30_000
  ): Promise<T> {
    this.ensureConnected();

    const raw = (await this.client.callTool(
      { name, arguments: args },
      undefined,
      { timeout: timeoutMs }
    )) as unknown as CallToolResultLike;

    // 只提取文本块；忽略 image/resource 等非文本块
    const texts = (raw.content ?? []).flatMap((c) =>
      c?.type === "text" && typeof c.text === "string" ? [c.text] : []
    );

    // 服务端 isError:true 时统一抛异常，方便上层 try/catch
    if (raw.isError) {
      throw new Error(texts.join("\n") || `工具 ${name} 执行失败`);
    }

    return FlomoMcpClient.tryParse(texts.join("\n")) as T;
  }

  /* ===== 业务封装 ===== */
  writeNote(content: string) {
    return this.callTool("write_note", { content });
  }
  searchNote(keyword: string) {
    return this.callTool("search_note", { keyword });
  }
  readNote(id: number) {
    return this.callTool("read_note", { id });
  }
  deleteNote(id: number) {
    return this.callTool("delete_note", { id });
  }

  /** 关闭连接并回收子进程（务必在 finally 中调用） */
  async close(): Promise<void> {
    if (!this.connected) return;
    await this.client.close();
    this.connected = false;
  }

  private ensureConnected() {
    if (!this.connected) throw new Error("尚未连接，请先调用 connect()");
  }

  /** 服务端返回「人类可读文本 + JSON」，尽量提取 JSON；失败则原样返回文本 */
  private static tryParse(text: string): unknown {
    try {
      return JSON.parse(text);
    } catch {
      /* ignore */
    }
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        /* ignore */
      }
    }
    return text;
  }
}