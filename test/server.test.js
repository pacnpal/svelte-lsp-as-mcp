import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

test("a stdio client queries a saved Svelte project", { timeout: 90_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "svelte-mcp-"));
  const workspace = join(root, "App.svelte");
  const component = [
    '<script lang="ts">',
    '  import { twice, type Entry } from "./values";',
    '  let count: number = "bad";',
    '  let entry: Entry = { label: "ok" };',
    '  let total = twice(count);',
    '</script>',
    '<p>{entry.label} {total}</p>',
  ].join("\n");
  const position = (line, token, offset = 1) => {
    const start = component.split("\n")[line].indexOf(token);
    assert.notEqual(start, -1);
    return { line, character: start + offset };
  };
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(fileURLToPath(new URL("../node_modules", import.meta.url)), join(root, "node_modules"), "junction");
  await writeFile(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler", strict: true },
    include: ["*.ts", "*.svelte"],
  }));
  await writeFile(join(root, "values.ts"), 'export type Entry = { label: string };\nexport const twice = (n: number) => n * 2;\n');
  await writeFile(workspace, component);
  const client = new Client({ name: "integration-test", version: "1.0.0" });
  t.after(() => client.close());
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../src/index.js", import.meta.url)), "--workspace", root],
  });
  await client.connect(transport);
  assert.match(client.getInstructions(), /source/);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 10);
  const call = (name, args = {}) => client.callTool({
    name: "svelte_" + name, arguments: { file: "App.svelte", ...args },
  });
  async function result(name, args) {
    const response = await call(name, args);
    assert.ok(!response.isError, JSON.stringify(response.content));
    return response.structuredContent.result;
  }

  const [diagnostics, hover] = await Promise.all([
    result("diagnostics"),
    result("hover", { position: position(4, "twice") }),
  ]);
  assert.ok(diagnostics.some(({ code }) => Number(code) === 2322), JSON.stringify(diagnostics));
  assert.match(JSON.stringify(hover), /twice/);
  assert.match(JSON.stringify(await result("definition", { position: position(4, "twice") })), /values\.ts/);
  assert.match(JSON.stringify(await result("type_definition", { position: position(6, "entry") })), /values\.ts/);
  assert.match(JSON.stringify(await result("document_symbols")), /total/);
  assert.ok((await result("references", { position: position(4, "count") })).length >= 2);
  assert.match(JSON.stringify(await result("signature_help", { position: position(4, "count", 0) })), /number/);
  const completion = await result("completions", { position: position(6, "label", 0), limit: 1 });
  assert.equal(completion.items[0].label, "label");
  const edit = await result("rename", { position: position(4, "count"), newName: "amount" });
  assert.match(JSON.stringify(edit), /"newText":"amount"/);
  const format = await result("format");
  assert.ok(format.some(({ newText }) => newText));
  assert.equal(await readFile(workspace, "utf8"), component);

  await writeFile(workspace, component.replace('"bad"', "2"));
  assert.ok(!(await result("diagnostics")).some(({ code }) => Number(code) === 2322));
  await symlink(fileURLToPath(new URL("../package.json", import.meta.url)), join(root, "link.svelte"));
  for (const args of [{ file: "link.svelte" }, { file: "values.ts" }, { file: "missing.svelte" }]) {
    assert.equal((await call("diagnostics", args)).isError, true);
  }
  assert.match(JSON.stringify((await call("diagnostics", { file: "missing.svelte" })).content), /as source instead/);
  assert.equal((await call("hover", { position: { line: 99, character: 0 } })).isError, true);
});
