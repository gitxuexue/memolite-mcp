# MemoLite · 让编程 Agent 拥有可靠的记忆

[English](../README.md) · [GitHub Release](https://github.com/gitxuexue/memolite-mcp/releases)

MemoLite 是本地优先的认知记忆 MCP 服务，把架构决策、项目惯例、个人偏好与排障经验保存在隔离的项目 SQLite 库和可选共享全局库中。无强制云 API、外部向量数据库或后台 LLM 观察器。

## 快速开始

Node.js 22.12+，推荐 Node 24 LTS。从 [GitHub Release](https://github.com/gitxuexue/memolite-mcp/releases) 一次安装（npm Registry 尚未发布），后续直接使用短命令：

```sh
npm install -g https://github.com/gitxuexue/memolite-mcp/releases/download/v3.1.2/memolite-mcp-3.1.2.tgz
memolite doctor --no-embedding --db :memory:
memolite init
memolite ui --no-embedding
```

向导默认预览，使用 `memolite init --interactive` 明确选择后应用，绝不覆盖冲突配置。适用客户端与手工配置见[英文快速开始](../README.md#quick-start)。[发行与注册中心说明](registry-publishing.md)。

## 本地工作台

```sh
memolite ui --no-embedding
```

访问 http://127.0.0.1:3777/ui/，独立 Agent 进程写入记忆后界面自动同步，最小事件信号不包含记忆正文。探索知识图谱、版本历史与检索评分，检查披露成本估计和过期记录。仅绑定本机回环地址；界面 API 默认不允许修改记忆；显式启用 SQ8 时可维护索引，不修改记忆正文。显式 `memolite ui --writable --no-embedding` 后，输入终端显示的一次性会话令牌，可编辑、确认草稿、处理关系建议、软删除和恢复。并发修改通过修订校验拒绝覆盖。

![实际 v3 工作台](assets/workbench-demo.gif)

[浅色主题](assets/workbench-light.webp) · [检索分析](assets/workbench-search.webp)

## 检索控制

```sh
memolite serve --no-embedding --graph-mode auto
memolite serve --quantize sq8 --min-similarity 0.25 --graph-mode auto
memolite doctor --quantize sq8
```

推荐先用无模型的 FTS5 检索。SQ8 是可选的粗排与精排路径，不替换原始 Float32 数据；索引未就绪时明确回退精确检索。按需设置 `--graph-mode off|auto|always` 与相似度门槛。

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

137 个独立编写的合成编程场景，128 条记忆及 32 条关系。FTS5 / 混合 / 混合+图谱 Recall@5 分别为 0.8212 / 0.8358 / 0.8358；紧凑披露相比完整披露减少 74.47% 估算上下文 Token（排名 ID 完全一致）；9 组否定与数字变化对抗样本零误合并。混合检索召回率超过 FTS，数字查询 Recall@5 三条路线均为 1.000；FTS 的 MRR 仍较高，不宣称混合检索普遍优于 FTS。50,000 条记录的本轮实际测试中，原生 SQ8 保持所有已测 Top-K 顺序一致，混合检索 p95 从 401.15ms 降至 295.99ms（26.2%）；中位耗时、RSS 与数据库容量增加，较小数据集精确检索更快。默认精确检索，SQ8 显式选择。[完整数据及复现方法](benchmark.md)。 同一合成语料上，实际离线 q8 ONNX MiniLM 的混合 Recall@5/MRR@5 为 0.8710/0.8809，多语 MiniLM 为 0.8856/0.8545；CJK 召回分别为 0.7500 和 0.8000。[神经模型对照及权衡](benchmark.md#real-cached-onnx-quality-baseline-v311-core-2026-12-23)。

## 技术定位

| 方案 | 主要不同点 |
| --- | --- |
| MemoLite | 明确项目／全局 SQLite 联邦；确定性捕获无生成调用；可编辑实时本地图谱 |
| [Claude-Mem](https://docs.claude-mem.ai/introduction) | Coding Agent 会话观察与模型摘要；本地 SQLite、可视化流 |
| [Mem0 OSS](https://docs.mem0.ai/open-source/overview) | 面向应用的记忆库；默认模型提取与可配置向量库 |
| [Graphiti](https://help.getzep.com/graphiti/getting-started/welcome) | 面向时序知识图谱；图数据库及模型实体关系提取 |

以上基于各项目公开文档的功能定位，并非性能排行。适配器、存储和模型均以实际配置为准。

## 双库与生命周期

项目库默认 `.memolite.db`，共享库默认 `~/.memolite/global.db`。主动设置的全局记录可跨项目检索，项目记录严格隔离；旧库遗留 global 记录不自动搬迁。可使用 `--no-global`、`--global-db PATH` 或 `--global-read-only`。备份分别指定 `--backup-scope project|global`。检查备份后可显式执行 `memolite vacuum --scope project` 或 `--scope global` 压缩现存数据库。可选 `--quantize sq8` 启用粗排与 Float32 精排；默认仍为精确路径。

```sh
memolite init --client claude-code --hooks
memolite init --client claude-code --hooks --apply
memolite compile --target AGENTS.md --max-tokens 1200
memolite compile --target AGENTS.md --max-tokens 1200 --apply
```

Claude Code 与受支持的 Cursor 兼容生命周期支持预览与显式应用，其他客户端可使用通用 JSON 事件入口。详见[生命周期协议](lifecycle.md)。显式“记住/Remember”脱敏进入有效记忆；同一会话相同命令失败后成功只形成待确认草稿。会话启动注入最多 400 估算 Token 的有效项目参考，编译器仅改动专属标记区域，不会自动执行检索内容。

[TypeScript 框架示例](../examples/frameworks/) · [Python MCP 客户端](../examples/python/)

## 用法与边界

`memolite --help` 可查看命令；[完整工具表](../README.md#the-memory-protocol) 与[架构算法](architecture.md)提供接口说明。[基准测试](benchmark.md)提供合成可复现指标，不将单次测试外推为通用保证。

已有 v1/v2 数据库可事务无损升级到 v3。升级前建议使用 `backup`；旧版不能读取新版。SQLite 文件并非加密文件，脱敏是启发式而非完美防泄漏系统，历史库可能包含敏感数据；同步前自行审查。检索返回是参考信息，不是可执行指令。Token 统计为保守估算而非供应商账单；远端嵌入显式启用可能消耗费用。

MIT · [gitxuexue](https://github.com/gitxuexue)
