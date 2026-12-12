/**
 * 单元测试：全部走 mock 模式，不依赖网络与真实凭证
 * 运行：npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { FlomoClient, FlomoUnsupportedError } from "./flomo.js";

test("mock：写入后可搜索到", async () => {
  const client = new FlomoClient({ mock: true });
  const written = await client.writeNote({ content: "单元测试笔记 #unit" });

  assert.ok(written.id > 0);
  assert.equal(written.content, "单元测试笔记 #unit");

  const searched = await client.searchNote({ keyword: "unit" });
  assert.ok(searched.total >= 1);
  assert.ok(searched.data.some((n) => n.id === written.id));
});

test("mock：读取与删除", async () => {
  const client = new FlomoClient({ mock: true });
  const note = await client.readNote({ id: 1001 });
  assert.equal(note.id, 1001);

  const result = await client.deleteNote({ id: 1001 });
  assert.match(result.message, /已删除/);

  await assert.rejects(() => client.readNote({ id: 1001 }), /不存在/);
});

test("参数校验：空内容 / 非法 id", async () => {
  const client = new FlomoClient({ mock: true });
  await assert.rejects(() => client.writeNote({ content: "   " }), /不能为空/);
  await assert.rejects(() => client.readNote({ id: NaN }), /合法数字/);
});

test("webhook 模式：只支持写入，其它能力抛 Unsupported", async () => {
  const client = new FlomoClient({
    apiUrl: "https://flomoapp.com/iwh/AppID/AppKey/",
    mock: false,
  });
  assert.equal(client.currentMode, "webhook");
  assert.deepEqual(client.capabilities, {
    write: true,
    search: false,
    read: false,
    delete: false,
  });

  await assert.rejects(
    () => client.searchNote({ keyword: "x" }),
    (err) => err instanceof FlomoUnsupportedError
  );
});

test("模式判定：无 apiUrl 且无 token 时回落到 mock", () => {
  const client = new FlomoClient({ apiUrl: "", token: "", mock: false });
  assert.equal(client.currentMode, "mock");
});