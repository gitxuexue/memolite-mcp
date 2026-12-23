"""Real MCP v2 stdio smoke with three optional Python frameworks.

No model inference, external API, or existing database. A temporary project DB
is seeded with one synthetic memory; --no-global prevents access to user memory.
"""
import asyncio
import json
import os
import shutil
import tempfile
import typing
from pathlib import Path

os.environ["PYDANTIC_AI_NO_BANNER"] = "1"
os.environ["PYDANTIC_AI_NO_VERSION_CHECK"] = "1"
os.environ["LANGSMITH_TRACING"] = "false"
os.environ["LANGCHAIN_TRACING_V2"] = "false"

import mcp
from agents.tracing import set_trace_provider
from agents.tracing.provider import DefaultTraceProvider
from agents.mcp import MCPServerStdio
from fastmcp.client.transports import StdioTransport
from langgraph.graph import END, START, StateGraph
from pydantic_ai import Agent
from pydantic_ai.mcp import MCPToolset
from pydantic_ai.models.test import TestModel

CLI = Path(__file__).resolve().parents[2] / "dist" / "cli.js"
NODE = shutil.which("node")


def payload(result):
    if result.is_error:
        raise RuntimeError("MemoLite tool returned an error")
    return json.loads(next(part.text for part in result.content if part.type == "text"))


class State(typing.TypedDict):
    answer: str


async def main():
    if not NODE or not CLI.is_file():
        raise SystemExit("Build MemoLite first: npm ci && npm run build")
    trace_provider = DefaultTraceProvider()
    trace_provider.set_disabled(True)
    set_trace_provider(trace_provider)  # no exporter or network client
    with tempfile.TemporaryDirectory(prefix="memolite-python-") as folder:
        args = [str(CLI), "serve", "--db", str(Path(folder) / "project.db"),
                "--no-global", "--no-embedding"]
        params = mcp.StdioServerParameters(command=NODE, args=args)
        async with mcp.Client(params) as client:
            names = {tool.name for tool in (await client.list_tools()).tools}
            assert {"memory_store", "memory_search", "memory_get", "memory_context"} <= names
            stored = payload(await client.call_tool("memory_store", {
                "content": "Use SQLite WAL for concurrent project reads.",
                "title": "SQLite WAL convention",
                "namespace": "python-example",
                "scope": "project",
            }))
            record_id = stored["id"]

            # Real LangGraph Python graph node, using the MCP client as a tool boundary.
            async def recall(_state: State) -> State:
                found = payload(await client.call_tool("memory_search", {
                    "query": "SQLite WAL", "namespace": "python-example", "scope": "project",
                    "detail": "compact", "touch": False,
                }))
                assert any(item["id"] == record_id for item in found["results"])
                full = payload(await client.call_tool("memory_get", {"ids": [record_id]}))
                return {"answer": full["items"][0]["content"]}

            graph = StateGraph(State).add_node("recall", recall).add_edge(
                START, "recall"
            ).add_edge("recall", END).compile()
            response = await graph.ainvoke({"answer": ""})
            assert "concurrent project reads" in response["answer"]

        # Real Pydantic AI v2 MCP toolset with a deterministic local TestModel.
        # Limit the fake model to memory_stats (never all tools).
        transport = StdioTransport(command=NODE, args=args, keep_alive=False)
        toolset = MCPToolset(transport, id="memolite-local", prefer_tasks=False)
        agent = Agent(TestModel(call_tools=["memory_stats"], custom_output_text="fixture passed"),
                      toolsets=[toolset])
        result = await agent.run("Check the local database counts.")
        assert result.output == "fixture passed"
        assert "memory_stats" in str(result.all_messages())

        # Real OpenAI Agents SDK MCP transport; no Runner or API request.
        async with MCPServerStdio(name="MemoLite local", params={"command": NODE, "args": args},
                                  cache_tools_list=True, client_session_timeout_seconds=20) as server:
            assert "memory_get" in {tool.name for tool in await server.list_tools()}
            full = payload(await server.call_tool("memory_get", {"ids": [record_id]}))
            assert full["items"][0]["title"] == "SQLite WAL convention"

        print(json.dumps({"ok": True, "protocol": "local MCP stdio",
                          "pydantic_ai": True, "langgraph_python": True,
                          "openai_agents_sdk": True, "remote_model_calls": 0}))


if __name__ == "__main__":
    asyncio.run(main())
