# RAG TS Study 前端

前端基于 React、Vite 与 TanStack Router 的文件路由实现。

- `/`：RAG Playground（PDF 入库与流式问答）
- `/editor`：Agent Editor（TipTap、Agent 提案与审阅流）

路由文件在 `src/routes/`，`routeTree.gen.ts` 由 TanStack Router Vite 插件自动生成。

## 开发

```sh
# 仓库根目录
pnpm install
pnpm dev:server
pnpm dev:client
```

前端开发服务器在 `5173` 端口，并将 API 请求代理到 `3000` 端口的 Express 服务。

## 构建

```sh
# 仓库根目录，同时构建服务端与前端
pnpm build
```
