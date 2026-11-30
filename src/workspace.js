import { fork } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import lsp from "vscode-languageserver-protocol/node.js";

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

async function readComponent(root, file, position) {
  const path = await realpath(resolve(root, file));
  const localPath = relative(root, path);
  if (localPath === ".." || localPath.startsWith(".." + sep) || isAbsolute(localPath)) {
    throw new Error("Choose a .svelte file inside the configured workspace.");
  }
  if (!path.endsWith(".svelte") || !(await stat(path)).isFile()) {
    throw new Error("Expected a regular .svelte file.");
  }
  const text = await readFile(path, "utf8");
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
    const document = await readComponent(this.#root, args.file, args.position);
    signal.throwIfAborted();
    if (this.#closed) throw new Error("Workspace closed.");
    if (!this.#session?.child.connected) this.#session = startServer(this.#root);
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
  }
}
