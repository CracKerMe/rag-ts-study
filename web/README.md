# @rag-ts-study/web

RAG Agent Editor 的前端。React 19 + TanStack Router 文件路由 + TipTap + Tailwind v4 / shadcn。

| 路由 | 页面 | 说明 |
| --- | --- | --- |
| `/` | `features/playground` | RAG Playground：PDF 入库 + 流式问答 |
| `/projects` | `features/projects` | 项目列表，每个项目一套独立工作区与知识库 |
| `/editor/$projectId` | `features/editor` | Agent Editor：TipTap 正文 + Agent 提案审阅流 |

## 目录结构

```
src/
├── main.tsx              # 入口：只负责挂载
├── routeTree.gen.ts      # router-plugin 产物，勿手改
│
├── app/                  # 应用外壳
│   ├── router.tsx        #   路由实例 + 类型注册
│   └── styles/           #   globals.css（设计令牌）/ editor.css
│
├── routes/               # 路由声明。每个文件 3 行：绑定 URL -> feature 页面组件
│
├── features/             # 领域切片。跨切片只能经 @/components、@/hooks、@/lib、@/types
│   ├── agent/            #   api(SSE 流) · model · hooks · components
│   ├── editor/           #   extensions(TipTap) · lib · hooks · components
│   ├── sources/          #   知识库来源的增删查与预览
│   ├── memory/           #   Agent 长期偏好
│   ├── projects/         #   项目列表页
│   └── playground/       #   RAG Playground 页
│
├── components/           # 跨领域 UI
│   ├── ui/               #   shadcn 原语，由 CLI 托管，不要手改
│   ├── layout/           #   TopBar / StatusBar
│   ├── overlays/         #   ConfirmHost / ToastHost（命令式单例，替代原生 dialog）
│   └── common/           #   Dropdown 等组合件
│
├── hooks/                # 与领域无关的 hooks
├── lib/                  # 无框架依赖的工具：dom / markdown / sse / download / utils
└── types/                # agent.ts —— 与服务端一一对应的线上契约，只放类型
```

### 三条约定

1. **`routes/` 只做绑定**。页面逻辑一律住在 `features/*/components/`，换路由库时 `routes/` 是唯一要改的目录。
2. **依赖方向单向**：`routes → features → components/hooks/lib/types`。feature 之间不互相 import；真要共用就上提到 `components/` 或 `lib/`。
3. **一律用 `@/` 别名**，不写 `../../`，不带 `.js` 后缀。别名同时配在 `vite.config.ts` 与 `tsconfig.json`。

## 开发

```bash
pnpm --filter @rag-ts-study/web dev
```

前端跑在 `5173`，`vite.config.ts` 里 `API_PREFIXES` 列出的路径全部代理到 `3000` 的 Express 服务；
后端需要另开一个 `pnpm dev:server`（或在仓库根直接 `pnpm dev` 一起起）。

## 校验

```bash
pnpm --filter @rag-ts-study/web typecheck
```

`typecheck` 会分别校验应用代码（`tsconfig.json`）与构建配置（`tsconfig.node.json`）；
`build` 先跑 typecheck 再打包，类型不过就不会产出 `dist/`。

前端逻辑的单测在仓库根 `scripts/`（jsdom 里跑真实 TipTap Editor），用 `pnpm test` 执行。
