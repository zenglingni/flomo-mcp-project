/**
 * Flomo 笔记客户端
 *
 * 支持三种运行模式（构造时自动判定，也可用 options.mock 强制）：
 *
 *  1) webhook —— 官方「记录 API」(incoming webhook)
 *     地址形如：https://flomoapp.com/iwh/AppID/AppKey/
 *     用法：**直接 POST 到该地址本身**，body 为
 *           {"content":"...", "content_type":"markdown"}
 *     能力：仅支持「写入」。搜索/读取/删除会抛 FlomoUnsupportedError。
 *     ★ 之前 405 的原因就是误拼了 /memo 子路径。
 *
 *  2) webapi —— 网页端私有接口（非官方，路径/字段可能随版本变动）
 *     需要 FLOMO_TOKEN（Bearer），用于补齐搜索/读取/删除能力。
 *
 *  3) mock —— 内存 Map 模拟，用于无凭证时联调 MCP 全链路。
 */

export type FlomoMode = "mock" | "webhook" | "webapi";

export interface FlomoClientOptions {
  /** 官方记录 API 完整地址（含 AppID/AppKey） */
  apiUrl?: string;
  /** 网页端私有接口的 Bearer token（webapi 模式使用） */
  token?: string;
  /** 网页端接口 base，默认 https://flomoapp.com */
  webApiBase?: string;
  /** 单次请求超时（毫秒） */
  timeoutMs?: number;
  /** 强制 mock；不传则按环境变量 / 配置自动判定 */
  mock?: boolean;
}

export interface Note {
  id: number;
  content: string;
  created_at: string;
  tags: string[];
}

export interface WriteNoteResult {
  id: number;
  content: string;
  created_at: string;
  /** 原始响应，便于排查字段差异 */
  raw?: unknown;
}

export interface SearchNoteResult {
  total: number;
  keyword: string;
  data: Note[];
}

export interface DeleteNoteResult {
  message: string;
  id: number;
}

/** 当前模式不支持某项能力时抛出，便于服务端返回友好提示 */
export class FlomoUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FlomoUnsupportedError";
  }
}

export class FlomoClient {
  private readonly apiUrl: string;
  private readonly token: string;
  private readonly webApiBase: string;
  private readonly timeoutMs: number;
  private readonly mode: FlomoMode;

  /** mock 模式的内存存储 */
  private readonly store = new Map<number, Note>();
  private nextId = 1000;

  constructor(options: FlomoClientOptions = {}) {
    this.apiUrl = (options.apiUrl ?? process.env.FLOMO_API_URL ?? "").trim();
    this.token = (options.token ?? process.env.FLOMO_TOKEN ?? "").trim();
    this.webApiBase = (
      options.webApiBase ??
      process.env.FLOMO_WEB_API_BASE ??
      "https://flomoapp.com"
    ).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 15_000;

    const forceMock =
      options.mock ??
      (process.env.FLOMO_MOCK === "1" || process.env.FLOMO_MOCK === "true");

    // 模式判定：mock > webhook（含 /iwh/）> webapi
    if (forceMock || (this.apiUrl === "" && this.token === "")) {
      this.mode = "mock";
      this.seed(1001, "第一笔记录：MCP 全链路测试 #demo");
      this.seed(1002, "第二笔记录：flomo mcp 联调 #demo");
    } else if (this.apiUrl.includes("/iwh/")) {
      this.mode = "webhook";
    } else {
      this.mode = "webapi";
    }
  }

  /** 是否 mock 模式（服务端用于跳过 apiUrl 强校验） */
  get isMock(): boolean {
    return this.mode === "mock";
  }

  /** 当前模式名，用于日志 */
  get currentMode(): FlomoMode {
    return this.mode;
  }

  /**
   * 当前模式的能力矩阵。
   * 服务端据此「动态注册工具」，避免 AI 调到必然失败的工具。
   */
  get capabilities() {
    if (this.mode === "webhook") {
      return { write: true, search: false, read: false, delete: false };
    }
    // mock 与 webapi 暴露全套（webapi 为非官方实现，需自行验证路径）
    return { write: true, search: true, read: true, delete: true };
  }

  /* ============ 写入（webhook 唯一支持的能力） ============ */

  async writeNote(input: {
    content: string;
    tags?: string[];
    contentType?: "markdown" | "text";
  }): Promise<WriteNoteResult> {
    const content = input.content?.trim();
    if (!content) throw new Error("content 不能为空");

    if (this.mode === "mock") {
      const note = this.seed(this.nextId++, content);
      return { id: note.id, content: note.content, created_at: note.created_at };
    }

    if (this.mode === "webhook") {
      // ★ 关键修复：POST 到 apiUrl 本身，不拼任何子路径
      const url = this.apiUrl.replace(/\/+$/, "") + "/";
      const raw = await this.request<unknown>("POST", url, {
        content,
        content_type: input.contentType ?? "markdown",
      });
      return this.toWriteResult(raw, content);
    }

    // webapi 模式（非官方，路径需你抓包确认后再用）
    const raw = await this.request<unknown>("POST", `${this.webApiBase}/api/v1/memo`, {
      content,
      tags: input.tags,
    });
    return this.toWriteResult(raw, content);
  }

  /* ============ 搜索 / 读取 / 删除 ============ */

  async searchNote(input: { keyword: string; limit?: number }): Promise<SearchNoteResult> {
    const keyword = input.keyword?.trim();
    if (!keyword) throw new Error("keyword 不能为空");

    if (this.mode === "mock") {
      const data = [...this.store.values()]
        .filter((n) => n.content.includes(keyword) || n.tags.some((t) => t.includes(keyword)))
        .slice(0, input.limit ?? 20);
      return { total: data.length, keyword, data };
    }

    this.requireWebapi("search_note");
    const raw = await this.request<unknown>(
      "GET",
      `${this.webApiBase}/api/v1/memo/search?keyword=${encodeURIComponent(keyword)}`
    );
    return this.toSearchResult(raw, keyword);
  }

  async readNote(input: { id: number }): Promise<Note> {
    if (!Number.isFinite(input.id)) throw new Error("id 必须是合法数字");

    if (this.mode === "mock") {
      const note = this.store.get(input.id);
      if (!note) throw new Error(`笔记不存在: id=${input.id}`);
      return note;
    }

    this.requireWebapi("read_note");
    const raw = await this.request<unknown>("GET", `${this.webApiBase}/api/v1/memo/${input.id}`);
    const note = this.toNote(raw);
    if (!note) throw new Error(`笔记不存在: id=${input.id}`);
    return note;
  }

  async deleteNote(input: { id: number }): Promise<DeleteNoteResult> {
    if (!Number.isFinite(input.id)) throw new Error("id 必须是合法数字");

    if (this.mode === "mock") {
      if (!this.store.delete(input.id)) throw new Error(`笔记不存在: id=${input.id}`);
      return { message: `笔记已删除: id=${input.id}`, id: input.id };
    }

    this.requireWebapi("delete_note");
    await this.request<unknown>("DELETE", `${this.webApiBase}/api/v1/memo/${input.id}`);
    return { message: `笔记已删除: id=${input.id}`, id: input.id };
  }

  /* ============ 内部工具 ============ */

  /** webhook 模式下调用非写入能力的统一拦截 */
  private requireWebapi(tool: string): void {
    if (this.mode === "webhook") {
      throw new FlomoUnsupportedError(
        `官方记录 API（/iwh/）只支持写入，${tool} 不可用。` +
          `如需搜索/读取/删除，请配置 FLOMO_TOKEN 走 webapi 模式，` +
          `或改用 flomo 官方 MCP 服务。`
      );
    }
  }

  /** 向 mock 存储写入一条笔记，并解析 #标签 */
  private seed(id: number, content: string): Note {
    const tags = [...content.matchAll(/#([\w\u4e00-\u9fa5]+)/g)].map((m) => m[1]);
    const note: Note = { id, content, created_at: new Date().toISOString(), tags };
    this.store.set(id, note);
    return note;
  }

  /** webhook 返回结构不完全稳定，做容错提取 */
  private toWriteResult(raw: unknown, content: string): WriteNoteResult {
    const obj = (raw ?? {}) as Record<string, unknown>;
    const data = (obj.data ?? obj.memo ?? obj) as Record<string, unknown>;
    return {
      id: Number(data.id ?? obj.id ?? 0),
      content: (data.content as string) ?? content,
      created_at: (data.created_at as string) ?? new Date().toISOString(),
      raw,
    };
  }

  /** 把任意响应对象转成 Note；无法识别时返回 null */
  private toNote(raw: unknown): Note | null {
    const obj = (raw ?? {}) as Record<string, unknown>;
    const data = (obj.data ?? obj.memo ?? obj) as Record<string, unknown>;
    if (!data || data.id == null) return null;
    const content = (data.content as string) ?? "";
    return {
      id: Number(data.id),
      content,
      created_at: (data.created_at as string) ?? "",
      tags: [...content.matchAll(/#([\w\u4e00-\u9fa5]+)/g)].map((m) => m[1]),
    };
  }

  private toSearchResult(raw: unknown, keyword: string): SearchNoteResult {
    const obj = (raw ?? {}) as Record<string, unknown>;
    const list = (obj.data ?? obj.memos ?? obj.results ?? []) as unknown[];
    const data = list.map((item) => this.toNote(item)).filter((n): n is Note => n !== null);
    return { total: Number(obj.total ?? data.length), keyword, data };
  }

  /** 统一 HTTP 请求：超时控制 + 错误信息裁剪（含 Allow 头，便于定位 405） */
  private async request<T>(method: string, url: string, body?: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await fetch(url, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });

      const text = await res.text();
      if (!res.ok) {
        const allow = res.headers.get("allow");
        throw new Error(
          `Flomo API ${res.status} ${method} ${url}` +
            (allow ? ` (Allow: ${allow})` : "") +
            `: ${text.slice(0, 200).replace(/\s+/g, " ")}`
        );
      }

      // webhook 成功时可能返回 JSON，也可能返回空体/HTML，统一容错
      try {
        return (text ? JSON.parse(text) : {}) as T;
      } catch {
        return { raw_text: text.slice(0, 500) } as T;
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw new Error(`Flomo API 请求超时(${this.timeoutMs}ms): ${method} ${url}`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}