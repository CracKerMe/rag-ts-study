# 评测数据集（默认不随仓库分发）

本目录只保留这份说明。`eval/datasets/*.json` 与 `eval/edits/*.json` 已被 `.gitignore` 忽略，原因有两个：

- **版权**：检索评测集的 `gold` 存的是从语料里摘出的原文分块，`notes` 也常带回原文句子。如果语料是第三方书籍、
  论文或教程，把这些摘录再分发可能超出合理引用范围。
- **保密**：编辑基线（`eval/edits/*.json`）来自真实使用记录，可能夹带内部文本、客户资料或个人信息。

本仓库开发初期提交过的 `common.json`（42 条用例，摘录自三本第三方 PDF）已按此原则移除；它仍留在旧提交历史里，
首次公开推送前请重写历史或改用全新的公开仓库。

## 生成你自己的基线

评测集跟着目标项目的真实语料走：从已入库的分块反向出题，出题所依据的那一块即为 gold，不依赖任何内置测试文档。

```bash
# 1. 入库你合法持有、且允许用于评测的文档
pnpm ingest ./my-docs --project my-docs
# 2. 生成评测集（落在 eval/datasets/my-docs.json）
pnpm eval:gen -- --project my-docs --per-source 5
# 3. 人工过一遍：删掉指代不清或答案不唯一的题，再跑评测
pnpm eval:retrieval -- --project my-docs
```

评测指标、gold 存活性检查与调参注意事项见 [docs/evaluation.md](../../docs/evaluation.md)。

只有确认语料版权允许、且已脱敏时，才用 `git add -f eval/datasets/<projectId>.json` 主动纳入版本管理。
