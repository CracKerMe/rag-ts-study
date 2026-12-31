# 参与贡献

感谢愿意改进这个项目。下面是保持协作顺畅的最少约定。

## 开发环境

- Node.js ≥ 20（CI 使用 20），包管理器统一用 pnpm 10（版本已写在 `package.json` 的 `packageManager`）。
- Docker（运行 Weaviate）；PDF / OCR 相关的外部工具见 [docs/platform-support.md](docs/platform-support.md)。

```bash
cp .env.example .env      # 填入 EMBEDDING_* / LLM_* 等，真实 Key 只放这里
pnpm install
pnpm check:tools          # 可选：检查 Poppler / Tesseract 是否可用（按 pnpm 约定不叫 pnpm doctor，那是 pnpm 内置命令）
pnpm dev:server           # 终端 1：API 服务
pnpm dev:client           # 终端 2：前端 http://localhost:5173
```

## 提交前必须通过

```bash
pnpm typecheck
pnpm test
```

改动涉及文件解析、OCR 或跨平台路径时，请额外说明你在哪个系统、哪些工具版本下验证过。

## 提交与 PR

- 提交信息用 `type(范围): 说明` 的形式，例如 `fix(eval): 移除含第三方原文摘录的基线数据集`；
  类型用 `feat / fix / docs / chore / refactor / test / perf`。
- 一个 PR 尽量只做一件事；描述里写清**改了什么、为什么、影响范围、跑了哪些验证命令**。
- 行为变更要同时更新对应的 `README.md` 或 `docs/`；修 Bug 优先补一条回归断言（可参考 `scripts/test-*.ts`）。

## 不要提交的内容

- `.env`、`data/`、`dist/`、`*.tsbuildinfo`、`node_modules/`。
- **含第三方版权原文的评测集、测试文档或向量库快照**：`eval/datasets/*.json` 与 `eval/edits/*.json` 已默认忽略。
  需要测试语料时，请用你自己撰写或确认可再分发的文本（例如 `examples/sample.md`）。
- 任何真实密钥、内网地址、客户资料或个人隐私信息。

## 行为约定

讨论对事不对人：欢迎直接指出问题，也请给出可复现的步骤或依据。人身攻击、骚扰和泄露他人隐私的内容会被移除。
