import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const cli = await realpath(process.env.SVELTE_MCP_TEST_BIN ?? fileURLToPath(new URL("../src/index.js", import.meta.url)));

test("the language server fallback resolves to the shipped Svelte compiler", () => {
  const fromCli = createRequire(cli);
  const fromLsp = createRequire(fromCli.resolve("svelte-language-server/bin/server.js"));
  assert.equal(fromLsp.resolve("svelte/package.json"), fromCli.resolve("svelte/package.json"));
});

test("an empty directory and inline source support all Svelte tools", { timeout: 90_000 }, async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "standalone-client-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const client = new Client({ name: "standalone-test", version: "1" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [cli],
    cwd,
  }));

  const source = [
    '<script lang="ts">',
    '  import { tick } from "svelte";',
    '  type Entry = { count: number };',
    '  let entry: Entry = $state({ count: 2 });',
    '  function twice(n: number) { return n * 2; }',
    '  let total = $derived(twice(entry.count));',
    '</script>',
    '<button onclick={() => tick()}>{total}</button>',
  ].join("\n");
  const pos = (line, word, offset = 0) => {
    const index = source.split("\n")[line].indexOf(word);
    assert.notEqual(index, -1);
    return { position: { line, character: index + offset } };
  };
  const call = (name, args) => client.callTool({ name: "svelte_" + name, arguments: args });
  async function result(name, args) {
    const response = await call(name, { source, ...args });
    assert.ok(!response.isError, JSON.stringify(response.content));
    return response.structuredContent.result;
  }

  const [valid, invalid] = await Promise.all([
    result("diagnostics"), result("diagnostics", { source: source.replace("count: 2", 'count: "bad"') }),
  ]);
  assert.deepEqual(valid.filter(d => d.severity === 1), []);
  assert.ok(invalid.some(d => Number(d.code) === 2322), JSON.stringify(invalid));
  assert.match(JSON.stringify(await result("hover", pos(5, "twice", 1))), /twice/);
  assert.match(JSON.stringify(await result("definition", pos(7, "tick", 1))), /node_modules\/svelte\//);
  assert.match(JSON.stringify(await result("type_definition", pos(5, "entry", 1))), /Component\.svelte/);
  assert.match(JSON.stringify(await result("document_symbols")), /total/);
  assert.ok((await result("references", pos(5, "entry", 1))).length >= 2);
  assert.match(JSON.stringify(await result("signature_help", pos(5, "entry"))), /number/);
  assert.ok((await result("completions", pos(5, "count"))).items.some(i => i.label === "count"));
  assert.match(JSON.stringify(await result("rename", { ...pos(5, "twice", 1), newName: "double" })), /"newText":"double"/);
  assert.ok((await result("format")).some(edit => edit.newText));
  assert.deepEqual(await result("diagnostics", { source: "" }), []);
  assert.equal((await call("diagnostics", {})).isError, true);
  assert.equal((await call("diagnostics", { source, file: "App.svelte" })).isError, true);
  assert.deepEqual(await readdir(cwd), []);
});
