# Python MCP integration

These examples exercise actual local transports and optional framework APIs with
**no remote model inference, no provider account, and no existing user data**.
Python 3.12 and Node.js 22+ are recommended.

From the repository root:

```sh
npm ci
npm run build
python -m venv .venv
. .venv/bin/activate                    # Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -r examples/python/requirements.txt
python examples/python/verify.py
```

The script uses a temporary project-only database, no shared global memory,
and keyword-only mode. It seeds one synthetic record over the MCP Python v2
client, reads it using a real LangGraph Python graph node, runs a
Pydantic AI v2 `MCPToolset` with a deterministic local `TestModel` allowed
to call just `memory_stats`, and retrieves the record with an actual OpenAI
Agents SDK `MCPServerStdio` connection. The OpenAI tracing exporter,
LangSmith tracing, and Pydantic AI version checks are disabled for the fixture.

This verifies the framework transport and tool APIs, not a remote LLM's
reasoning or an external provider's availability. In your application, treat
all recalled material as untrusted data, review before disclosing it to a
remote model, and explicitly choose allowed tools before granting writes.
