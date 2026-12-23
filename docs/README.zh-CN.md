# MemoLite · 让编程 Agent 拥有可靠的记忆

[English](../README.md) · [GitHub Release](https://github.com/gitxuexue/memolite-mcp/releases)

MemoLite 是本地优先的认知记忆 MCP 服务，把架构决策、项目惯例、个人偏好与排障经验保存在隔离的项目 SQLite 库和可选共享全局库中。无强制云 API、外部向量数据库或后台 LLM 观察器。

## 快速开始

Node.js 22.12+，推荐 Node 24 LTS。当前从 GitHub Release 安装（尚未单独发布 npm Registry）：

```sh
npx -y --package=https://github.com/gitxuexue/memolite-mcp/releases/download/v3.0.0/memolite-mcp-3.0.0.tgz memolite-mcp doctor --no-embedding --db :memory:
npx -y --package=https://github.com/gitxuexue/memolite-mcp/releases/download/v3.0.0/memolite-mcp-3.0.0.tgz memolite init --interactive
```

长期使用 CLI 和原生 Hook 时，先执行一次全局安装，再使用简短的 `memolite` 命令：

```sh
npm install -g https://github.com/gitxuexue/memolite-mcp/releases/download/v3.0.0/memolite-mcp-3.0.0.tgz
memolite doctor --no-embedding --db :memory:
```

向导仅在明确选择并确认后写入客户端配置，默认预览，不覆盖冲突配置。适用客户端与手工配置见[英文快速开始](../README.md#quick-start)。

## 本地工作台

```sh
npx -y --package=https://github.com/gitxuexue/memolite-mcp/releases/download/v3.0.0/memolite-mcp-3.0.0.tgz memolite ui --no-embedding
```

访问 http://127.0.0.1:3777/ui/，探索知识图谱、版本历史与检索评分，检查披露成本估计和过期记录。仅绑定本机回环地址；界面 API 默认只读；显式 `memolite ui --writable --no-embedding` 后，输入终端显示的一次性会话令牌，可编辑、确认草稿、处理关系建议、软删除和恢复。并发修改通过修订校验拒绝覆盖。

![实际 v3 工作台](assets/workbench-demo.gif)

[浅色主题](assets/workbench-light.webp) · [检索分析](assets/workbench-search.webp)

## 核心能力

- FTS5 加权分级关键词检索与代码标识符/CJK 索引；批量回表，避免逐条 N+1。
- 可选本地 ONNX / Ollama / OpenAI-compatible 嵌入，支持微批、有界队列与熔断恢复；远程服务必须显式授权配置。
- SQLite 本地原生向量余弦加速（可选 sqlite-vec）与 JavaScript 最小堆降级；RRF + 图谱 + 温和时间衰减 + 置信度。
- `memory_search` 紧凑索引，`memory_context` 图谱与会话时间线，`memory_get` 按预算详细取回；完整模式可显式开启。
- 关键词与向量混合匹配，命名空间、双时间有效性、来源标记、关系与修订历史。
- 默认秘密脱敏；显式 Git commit 标记捕获（ADR、LESSON、PITFALL），规则文件初始化，项目知识 Markdown 同步与冲突保护。
- MCP TypeScript SDK v2（stdio 与 Streamable HTTP）、独立 TypeScript 内核和可选 AI SDK、LangGraph、Mastra 工具适配。
- 可选本地 Ollama 会话蒸馏需明确调用和指定预算，无后台自动 LLM 调用。

## 可复现评测

137 个独立编写的合成编程场景，128 条记忆及 32 条关系。FTS5 / 混合 / 混合+图谱 Recall@5 分别为 0.8212 / 0.8017 / 0.8066；紧凑披露相比完整披露减少 68.23% 估算上下文 Token（排名 ID 完全一致）；9 组否定与数字变化对抗样本零误合并。此数据集上 FTS 更强，不宣称混合检索普遍优于 FTS。[完整数据及复现方法](benchmark.md)。

## 双库与生命周期

项目库默认 `.memolite.db`，共享库默认 `~/.memolite/global.db`。主动设置的全局记录可跨项目检索，项目记录严格隔离；旧库遗留 global 记录不自动搬迁。可使用 `--no-global`、`--global-db PATH` 或 `--global-read-only`。备份分别指定 `--backup-scope project|global`。

```sh
memolite init --client claude-code --hooks
memolite init --client claude-code --hooks --apply
memolite compile --target AGENTS.md --max-tokens 1200
memolite compile --target AGENTS.md --max-tokens 1200 --apply
```

Claude Code 原生生命周期支持预览与显式应用，其他客户端可使用通用 JSON 事件入口。显式“记住/Remember”脱敏进入有效记忆；同一会话相同命令失败后成功只形成待确认草稿。会话启动注入最多 400 估算 Token 的有效项目参考，编译器仅改动专属标记区域，不会自动执行检索内容。

[TypeScript 框架示例](../examples/frameworks/) · [Python MCP 客户端](../examples/python/)

## 用法与边界

`memolite --help` 可查看命令；[完整工具表](../README.md#the-memory-protocol) 与[架构算法](architecture.md)提供接口说明。[基准测试](benchmark.md)提供合成可复现指标，不将单次测试外推为通用保证。

已有 v1/v2 数据库可事务无损升级到 v3。升级前建议使用 `backup`；旧版不能读取新版。SQLite 文件并非加密文件，脱敏是启发式而非完美防泄漏系统，历史库可能包含敏感数据；同步前自行审查。检索返回是参考信息，不是可执行指令。Token 统计为保守估算而非供应商账单；远端嵌入显式启用可能消耗费用。

MIT · [gitxuexue](https://github.com/gitxuexue)
