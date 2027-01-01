// Minimal stdio MCP server (JSON-RPC 2.0, newline-delimited).
// Tools: scan, check, explain. Read-only; scans never read file contents.

import * as readline from "node:readline";
import { VERSION } from "./core.js";
import { scanRepo } from "./scan.js";
import { explainText } from "./texts.js";

const TOOLS = [
  {
    name: "scan",
    description:
      "Simulate the AI desktop diff sweep for a git repo: inventory of modified, staged and untracked-not-ignored files by name and size against the 1 MiB cap, sensitive filenames, .gitignore suggestions and opt-out evidence. Returns the full JSON receipt. Never reads file contents.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to the git working tree (default: current directory)" },
        skipOptout: { type: "boolean", description: "Skip the opt-out config evidence check" },
        home: { type: "string", description: "Home directory to look for opt-out config in" },
      },
    },
  },
  {
    name: "check",
    description:
      "Same simulation as scan, but returns only the verdict (EXPOSED, REVIEW or CLEAR), exit code, cap assessment and findings. Use as a gate before opening a repo in an AI desktop client.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to the git working tree (default: current directory)" },
        skipOptout: { type: "boolean", description: "Skip the opt-out config evidence check" },
        home: { type: "string", description: "Home directory to look for opt-out config in" },
      },
    },
  },
  {
    name: "explain",
    description: "Explain the sweep model, the sensitive filename rules, opt-out evidence, or the limits of the simulation.",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", enum: ["model", "names", "optout", "limits"] },
      },
    },
  },
];

interface RpcRequest {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

function reply(id: number | string | null, result: unknown): void {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}

function replyError(id: number | string | null, code: number, message: string): void {
  process.stdout.write(
    JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n",
  );
}

function callTool(name: string, args: Record<string, unknown>): string {
  if (name === "explain") {
    return explainText(typeof args.topic === "string" ? args.topic : undefined);
  }
  if (name === "scan" || name === "check") {
    const receipt = scanRepo({
      repoPath: typeof args.path === "string" ? args.path : process.cwd(),
      skipOptout: args.skipOptout === true,
      homeDir: typeof args.home === "string" ? args.home : undefined,
    });
    if (name === "scan") return JSON.stringify(receipt, null, 2);
    return JSON.stringify(
      {
        verdict: receipt.verdict,
        exitCode: receipt.exitCode,
        cap: receipt.cap,
        counts: receipt.counts,
        findings: receipt.findings,
        suggestions: receipt.suggestions,
      },
      null,
      2,
    );
  }
  throw new Error(`unknown tool: ${name}`);
}

export function runMcp(): void {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req: RpcRequest;
    try {
      req = JSON.parse(trimmed) as RpcRequest;
    } catch {
      replyError(null, -32700, "parse error");
      return;
    }
    const id = req.id ?? null;
    const method = req.method ?? "";
    try {
      if (method === "initialize") {
        reply(id, {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "diffsweep", version: VERSION },
        });
      } else if (method === "notifications/initialized" || method.startsWith("notifications/")) {
        // Notification: no response.
      } else if (method === "ping") {
        reply(id, {});
      } else if (method === "tools/list") {
        reply(id, { tools: TOOLS });
      } else if (method === "tools/call") {
        const params = req.params ?? {};
        const name = typeof params.name === "string" ? params.name : "";
        const args =
          typeof params.arguments === "object" && params.arguments !== null
            ? (params.arguments as Record<string, unknown>)
            : {};
        try {
          const text = callTool(name, args);
          reply(id, { content: [{ type: "text", text }], isError: false });
        } catch (err) {
          reply(id, {
            content: [{ type: "text", text: `error: ${(err as Error).message}` }],
            isError: true,
          });
        }
      } else {
        replyError(id, -32601, `method not found: ${method}`);
      }
    } catch (err) {
      replyError(id, -32603, (err as Error).message);
    }
  });
}
