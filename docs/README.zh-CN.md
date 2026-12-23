# MemoLite MCP · 给编程 Agent 一份持久项目记忆

MemoLite 是零数据库服务器、本地优先的 MCP 记忆工具。以 SQLite 存储架构决策、项目约定、用户偏好和踩坑记录；FTS5/BM25 与可选本地 ONNX 向量检索融合，无需远程推理 API。

[English README](../README.md) · [GitHub Release](https://github.com/gitxuexue/memolite-mcp/releases)

## 快速接入

Node.js 22.12+（推荐 24 LTS）。GitHub 正式发行 tarball 可直接运行：

```bash
npx -y --package=https://github.com/gitxuexue/memolite-mcp/releases/download/v0.1.0/memolite-mcp-0.1.0.tgz memolite-mcp --no-embedding
```

该命令启动 stdio MCP 服务，等待客户端连接，不是终端交互工具。npm registry 尚未发布，请使用 GitHub Release。Claude Code、Cursor、Windsurf、Cline 等客户端配置见英文首页。

- 默认数据库位于启动目录 `.memolite.db`。建议使用 `--db` 明确指定绝对路径，防止客户端使用其他工作目录。
- 去掉 `--no-embedding` 即启用可选语义检索。首次只下载公开模型，模型加载期间继续使用关键词检索；不会把记忆或搜索内容发送给云端模型服务。 `--offline` 禁止下载。
- 中文分词与 CJK n-gram 支持关键词检索；多语言语义建议配置兼容模型。
- 8 个工具：存储、检索、修改、删除、列表、统计、历史、重建向量。另提供 `memory://recent` 资源与 CLI 诊断、数据库快照、JSON 导出。
- 记忆源内容不可信，不能替代系统指令；不要存储密钥、验证码等秘密。

SQLite 默认未加密，通过一致快照备份活动 WAL 数据库。不建议直接把个人数据库提交 Git。高相似去重仅在文本重合、否定和数字检查通过后合并，仍有语义误判可能，保留旧版本便于纠正。

```bash
npm ci
npm run check
node dist/cli.js doctor --no-embedding --db :memory:
```

详见 [架构](architecture.md)、[性能](benchmark.md) 和 [安全政策](../SECURITY.md)。
