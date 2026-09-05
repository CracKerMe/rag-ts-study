// 单测：正文并发写保护
// 覆盖两端的契约：
//   服务端 isStaleDocumentWrite —— 什么情况算「客户端手上那份已经过时」；
//   客户端 saveDocument —— 409 要变成 DocumentConflictError（带着服务端那一份），
//   而不是被当成普通传输错误扔进退避重试里空转。
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "doc-conflict-test-"));
process.env.SQLITE_PATH = join(dir, "app.db");

const { initDb, createProject, saveDocumentContent, getDocumentContent, isStaleDocumentWrite } =
  await import("../src/services/db.js");
const { saveDocument, DocumentConflictError } = await import(
  "../web/src/features/editor/api/document.js"
);

let failures = 0;
function assert(cond: any, msg: string): void {
  if (!cond) {
    console.error("❌", msg);
    failures++;
  } else {
    console.log("✓", msg);
  }
}
function section(title: string): void {
  console.log(`\n── ${title} ──`);
}

initDb();
const projectId = createProject("conflict-test", "冲突测试").id;

section("服务端：什么算过时的写入");
{
  assert(!isStaleDocumentWrite(projectId, 1), "文档还不存在时，任何 base 都不算过时");
  assert(!isStaleDocumentWrite(projectId, null), "不带版本号时不做检查（老客户端 / 首次写入）");

  const first = saveDocumentContent(projectId, { html: "<p>A</p>" });
  assert(!isStaleDocumentWrite(projectId, first.updatedAt), "拿着当前版本号写：放行");
  assert(!isStaleDocumentWrite(projectId, first.updatedAt + 1), "版本号比服务端新：放行（不该反过来卡住自己）");
  assert(isStaleDocumentWrite(projectId, first.updatedAt - 1), "拿着旧版本号写：拦下");
  assert(!isStaleDocumentWrite(projectId, null), "即使已有文档，不带版本号仍然放行");

  // 模拟「另一个标签页存了一次」。updatedAt 是毫秒时间戳，两次写挤在同一毫秒
  // 就分不出先后，所以这里等一下，让断言每次都真的跑到。
  await new Promise((r) => setTimeout(r, 3));
  const second = saveDocumentContent(projectId, { html: "<p>B</p>" });
  assert(second.updatedAt > first.updatedAt, "再存一次，updatedAt 前进了");
  assert(isStaleDocumentWrite(projectId, first.updatedAt), "别处写过之后，原来那份 base 变成过时");
  assert(getDocumentContent(projectId)?.html === "<p>B</p>", "库里存的是最后写进去的那份");
}

section("客户端：409 映射成 DocumentConflictError");
{
  const remote = { html: "<p>服务端的</p>", source: "s", format: "md", chunks: 3, updatedAt: 999 };
  let sentBody: any = null;
  (globalThis as any).fetch = async (_url: string, init: any) => {
    sentBody = JSON.parse(init.body);
    return {
      ok: false,
      status: 409,
      json: async () => ({ error: "文档已在别处被修改", document: remote }),
    };
  };

  let caught: unknown = null;
  try {
    await saveDocument("p1", { html: "<p>我的</p>", baseUpdatedAt: 100 });
  } catch (err) {
    caught = err;
  }
  assert(caught instanceof DocumentConflictError, "409 抛出的是 DocumentConflictError，不是普通 Error");
  assert((caught as InstanceType<typeof DocumentConflictError>).remote.updatedAt === 999, "错误里带着服务端那一份，调用方能直接拿来加载");
  assert(sentBody?.baseUpdatedAt === 100, "请求体确实带上了 baseUpdatedAt");
}

section("客户端：普通失败仍然是普通 Error（会被重试）");
{
  (globalThis as any).fetch = async () => ({
    ok: false,
    status: 500,
    json: async () => ({ error: "boom" }),
  });
  let caught: unknown = null;
  try {
    await saveDocument("p1", { html: "<p>x</p>", baseUpdatedAt: 1 });
  } catch (err) {
    caught = err;
  }
  assert(caught instanceof Error && !(caught instanceof DocumentConflictError), "500 不会被误判成冲突");
}

section("客户端：成功时返回服务端那份（含新的 updatedAt）");
{
  (globalThis as any).fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, document: { html: "<p>x</p>", source: null, format: null, chunks: 0, updatedAt: 1234 } }),
  });
  const saved = await saveDocument("p1", { html: "<p>x</p>", baseUpdatedAt: 1 });
  assert(saved.updatedAt === 1234, "拿回新的 updatedAt，用来当下一次写的 base");
}

if (failures > 0) {
  console.error(`\n${failures} 个断言失败 ❌`);
  process.exit(1);
}
console.log("\n所有断言通过 ✓");
