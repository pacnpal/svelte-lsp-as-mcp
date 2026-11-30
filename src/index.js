#!/usr/bin/env node
import { realpath, stat } from "node:fs/promises";
import { parseArgs } from "node:util";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createServer } from "./tools.js";
import pkg from "../package.json" with { type: "json" };

async function main() {
  const { values } = parseArgs({
    options: {
      workspace: { type: "string", short: "w", default: process.cwd() },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.help || values.version) {
    console.log(values.version ? pkg.version :
      "Usage: svelte-lsp-as-mcp [--workspace <directory>]\n\nAnalyze Svelte component source over MCP stdio. Use --workspace for saved files and project imports.");
    return;
  }
  const root = await realpath(values.workspace);
  if (!(await stat(root)).isDirectory()) throw new Error("Workspace must be a directory.");
  const handle = serveStdio(() => createServer(root, { name: pkg.name, version: pkg.version }));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void handle.close());
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
