import { fork } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import lsp from "vscode-languageserver-protocol/node";

function startServer(root) {
  const executable = fileURLToPath(import.meta.resolve("svelte-language-server/bin/server.js"));
  const child = fork(executable, [], {
    cwd: root,
    execArgv: [],
    // Reserve the parent's stdout for MCP. Svelte and project config logs go to stderr.
    stdio: ["ignore", 2, 2, "ipc"],
  });
  const connection = lsp.createProtocolConnection(
    new lsp.IPCMessageReader(child),
    new lsp.IPCMessageWriter(child),
  );
  const dispose = () => {
    connection.dispose();
    child.kill();
  };
  child.once("close", () => connection.dispose());
  connection.listen();
  const rootUri = pathToFileURL(root).href;
  const ready = connection.sendRequest(lsp.InitializeRequest.type, {
    processId: process.pid,
    rootUri,
    workspaceFolders: [{ name: basename(root), uri: rootUri }],
    capabilities: {
      textDocument: {
        diagnostic: {},
        hover: { contentFormat: ["markdown", "plaintext"] },
        documentSymbol: { hierarchicalDocumentSymbolSupport: true },
      },
      workspace: { workspaceEdit: { documentChanges: true } },
    },
  }).then(() => connection.sendNotification(lsp.InitializedNotification.type, {}));
  return { child, connection, ready, dispose };
}

const snippetName = "Component.svelte";

// Svelte resolves its compiler and types relative to the document URI. Give
// inline documents a private root that resolves the Svelte shipped in the tarball.
function createSnippetRoot() {
  const root = mkdtempSync(join(tmpdir(), "svelte-lsp-snippet-"));
  try {
    mkdirSync(join(root, "node_modules"));
    const svelte = dirname(fileURLToPath(import.meta.resolve("svelte/package.json")));
    symlinkSync(svelte, join(root, "node_modules", "svelte"), "junction");
    // TypeScript includes files from disk in its project. The LSP supplies the live buffer.
    writeFileSync(join(root, snippetName), "");
    writeFileSync(join(root, "svelte.config.cjs"), "module.exports = {};\n");
    writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
      compilerOptions: { strict: true, module: "ESNext", moduleResolution: "bundler", target: "ES2022" },
      include: [snippetName],
    }));
    writeFileSync(join(root, ".prettierrc"), "{}");
    return root;
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

const useSource = "The server may not have access to this path; pass the component text as source instead.";

async function componentPath(root, file) {
  const path = await realpath(resolve(root, file)).catch(() => {
    throw new Error(`Cannot read ${file} from the server's workspace. ${useSource}`);
  });
  const localPath = relative(root, path);
  if (localPath === ".." || localPath.startsWith(".." + sep) || isAbsolute(localPath)) {
    throw new Error(`Choose a .svelte file inside the configured workspace. ${useSource}`);
  }
  if (!path.endsWith(".svelte") || !(await stat(path)).isFile()) {
    throw new Error("Expected a regular .svelte file.");
  }
  return path;
}

async function readComponent(root, { file, source, position }) {
  const path = source === undefined ? await componentPath(root, file) : join(root, snippetName);
  const text = source ?? await readFile(path, "utf8");
  if (position) {
    const line = text.split(/\r\n|\r|\n/)[position.line];
    if (line === undefined || position.character > line.length) {
      throw new Error("Position is outside the file. Use zero-based lines and UTF-16 characters.");
    }
  }
  return { uri: pathToFileURL(path).href, languageId: "svelte", version: 1, text };
}

export class Workspace {
  #root;
  #snippetRoot;
  #session;
  #closed = false;
  #queue = Promise.resolve();

  constructor(root) {
    this.#root = root;
  }

  // One open/query/close transaction at a time so overlapping calls on the
  // same component cannot close or replace one another's document.
  query(args, signal, request) {
    const result = this.#queue.then(() => this.#query(args, signal, request));
    this.#queue = result.catch(() => {});
    return result;
  }

  async #query(args, signal, request) {
    signal.throwIfAborted();
    if (this.#closed) throw new Error("Workspace closed.");
    const root = this.#root ?? (this.#snippetRoot ??= createSnippetRoot());
    const document = await readComponent(root, args);
    signal.throwIfAborted();
    if (this.#closed) throw new Error("Workspace closed.");
    if (!this.#session?.child.connected) this.#session = startServer(root);
    const session = this.#session;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
    deadline.addEventListener("abort", session.dispose, { once: true });
    try {
      await session.ready;
      const { connection } = session;
      const textDocument = { uri: document.uri };
      await connection.sendNotification(lsp.DidOpenTextDocumentNotification.type, { textDocument: document });
      try {
        return await request(connection, textDocument, args);
      } finally {
        if (session.child.connected && !deadline.aborted) {
          await connection.sendNotification(lsp.DidCloseTextDocumentNotification.type, { textDocument });
        }
      }
    } catch (error) {
      session.dispose();
      this.#session = undefined;
      deadline.throwIfAborted();
      throw error;
    } finally {
      deadline.removeEventListener("abort", session.dispose);
    }
  }

  close() {
    this.#closed = true;
    this.#session?.dispose();
    if (this.#snippetRoot) rmSync(this.#snippetRoot, { recursive: true, force: true, maxRetries: 5 });
  }
}
