/**
 * 端到端演示：连接 → 工具发现 → 按可用工具依次调用
 * 由于 webhook 模式只提供 write_note，这里先探测再调用，避免误报失败。
 */

import { fileURLToPath } from "node:url";
import { FlomoMcpClient } from "./client.js";

/** 服务端编译产物的绝对路径 */
const serverPath = fileURLToPath(new URL("./server.js", import.meta.url));

async function main() {
  const client = new FlomoMcpClient({
    serverPath,
    flomoApiUrl: process.env.FLOMO_API_URL,
    flomoToken: process.env.FLOMO_TOKEN,
    mock: process.env.FLOMO_MOCK === "1",
    verbose: true, // 打印服务端 stderr，便于排查
  });

  try {
    await client.connect();

    // ① 工具发现
    const { tools } = await client.listTools();
    const names = new Set(tools.map((t) => t.name));
    console.log("① 可用工具:", [...names].join(", ") || "(无)");

    // ② 写入
    if (names.has("write_note")) {
      const written = await client.writeNote("端到端测试笔记 #demo");
      console.log("② 写入结果:", written);
    } else {
      console.log("② 跳过：当前模式未提供 write_note");
    }

    // ③ 搜索
    console.log(
      names.has("search_note")
        ? "③ 搜索结果:" + JSON.stringify(await client.searchNote("demo"))
        : "③ 跳过：当前模式未提供 search_note"
    );

    // ④ 读取（mock 模式下 1001 一定存在）
    console.log(
      names.has("read_note")
        ? "④ 读取结果:" + JSON.stringify(await client.readNote(1001))
        : "④ 跳过：当前模式未提供 read_note"
    );

    // ⑤ 删除
    console.log(
      names.has("delete_note")
        ? "⑤ 删除结果:" + JSON.stringify(await client.deleteNote(1002))
        : "⑤ 跳过：当前模式未提供 delete_note"
    );

    // ⑥ 错误路径：仅在支持读取时验证「不存在的笔记」
    if (names.has("read_note")) {
      try {
        await client.readNote(999999);
      } catch (err) {
        console.log("⑥ 预期错误:", (err as Error).message);
      }
    }
  } catch (err) {
    console.error("演示失败:", (err as Error).message);
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});