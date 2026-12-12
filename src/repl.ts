/**
 * 交互式 REPL：在终端手动调用 MCP 工具，便于逐个验证
 * 用法：FLOMO_MOCK=1 node dist/repl.js
 */

import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { FlomoMcpClient } from "./client.js";

const serverPath = fileURLToPath(new URL("./server.js", import.meta.url));

const HELP = `
可用命令：
  list                 列出服务端工具
  write <内容>         写入笔记
  search <关键词>      搜索笔记
  read <id>            读取笔记
  delete <id>          删除笔记
  help                 显示帮助
  exit / quit          退出
示例：
  write 今天学习了 MCP 协议 #学习
  search 学习
  read 1001
`;

async function main() {
  const client = new FlomoMcpClient({
    serverPath,
    flomoApiUrl: process.env.FLOMO_API_URL,
    flomoToken: process.env.FLOMO_TOKEN,
    mock: process.env.FLOMO_MOCK === "1",
    verbose: false,
  });

  await client.connect();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log("Flomo MCP REPL 已启动。输入 help 查看命令。");

  try {
    while (true) {
      const line = (await rl.question("flomo> ")).trim();
      if (!line) continue;

      const [cmd, ...rest] = line.split(/\s+/);
      const arg = rest.join(" ");

      try {
        switch (cmd) {
          case "list": {
            const { tools } = await client.listTools();
            console.table(tools.map((t) => ({ name: t.name, description: t.description })));
            break;
          }
          case "write":
            if (!arg) throw new Error("请提供笔记内容");
            console.log(await client.writeNote(arg));
            break;
          case "search":
            if (!arg) throw new Error("请提供关键词");
            console.log(await client.searchNote(arg));
            break;
          case "read":
            if (!arg) throw new Error("请提供 id");
            console.log(await client.readNote(Number(arg)));
            break;
          case "delete":
            if (!arg) throw new Error("请提供 id");
            console.log(await client.deleteNote(Number(arg)));
            break;
          case "help":
            console.log(HELP);
            break;
          case "exit":
          case "quit":
            return;
          default:
            console.log(`未知命令: ${cmd}，输入 help 查看帮助`);
        }
      } catch (err) {
        console.error("✗ 执行失败:", (err as Error).message);
      }
    }
  } finally {
    rl.close();
    await client.close();
    console.log("已退出。");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});