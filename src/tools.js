import { McpServer } from "@modelcontextprotocol/server";
import lsp from "vscode-languageserver-protocol/node";
import { z } from "zod";
import { Workspace } from "./workspace.js";

const file = z.string().min(1).describe("Path to a saved .svelte component inside the server's workspace. Relative paths start at the workspace root. The server may run on another machine or in a container and see none of your files: prefer source when you have the component text, and use file only for a path the server can reach.");
const source = z.string().describe("Full Svelte component source. Preferred: works wherever the server runs. Supply source or file. Source uses the bundled Svelte runtime.");
const instructions = "Pass the component text as source whenever you can. This server may run on another machine or in a container, so it may not be able to read your file paths. Source covers only that one component. Use file when the server can reach the path inside its workspace and you need project imports and types, references or renames across files, or formatting with the project's Prettier config.";
const position = z.strictObject({
  line: z.int().nonnegative().describe("Zero-based line number."),
  character: z.int().nonnegative().describe("Zero-based UTF-16 offset within the line."),
});

export function createServer(root, info) {
  const server = new McpServer(info, { instructions });
  const files = new Workspace(root);
  const snippets = new Workspace();
  server.server.onclose = () => {
    files.close();
    snippets.close();
  };

  function tool(name, description, fields, request) {
    server.registerTool("svelte_" + name, {
      description,
      inputSchema: z.strictObject({ source: source.optional(), file: file.optional(), ...fields })
        .refine(args => (args.source !== undefined) !== (args.file !== undefined), {
          message: "Provide either the component source (preferred) or the path to a saved .svelte file.",
        }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    }, async (args, ctx) => {
      const workspace = args.source === undefined ? files : snippets;
      const result = await workspace.query(args, ctx.mcpReq.signal, request);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: { result },
      };
    });
  }

  tool("diagnostics", "Get current compiler, markup, CSS and TypeScript diagnostics for a component.", {},
    async (connection, textDocument) => {
      const report = await connection.sendRequest(lsp.DocumentDiagnosticRequest.type, { textDocument });
      if (report?.kind !== "full") throw new Error("Language server did not return a full diagnostic report.");
      return report.items;
    });

  tool("document_symbols", "List the component's symbols and their source ranges.", {},
    (connection, textDocument) => connection.sendRequest(lsp.DocumentSymbolRequest.type, { textDocument }));

  for (const [name, description, request] of [
    ["hover", "Show type information and documentation at a position.", lsp.HoverRequest],
    ["definition", "Find where the symbol at a position is defined.", lsp.DefinitionRequest],
    ["type_definition", "Find the type declaration of the symbol at a position.", lsp.TypeDefinitionRequest],
    ["signature_help", "Show call signatures and the active parameter at a position.", lsp.SignatureHelpRequest],
  ]) {
    tool(name, description, { position }, (connection, textDocument, { position }) =>
      connection.sendRequest(request.type, { textDocument, position }));
  }

  tool("references", "Find project references to the symbol at a position.", {
    position, includeDeclaration: z.boolean().default(true),
  }, (connection, textDocument, { position, includeDeclaration }) =>
    connection.sendRequest(lsp.ReferencesRequest.type, { textDocument, position, context: { includeDeclaration } }));

  tool("completions", "List completion suggestions at the cursor. Use offset and limit to page through the result.", {
    position, offset: z.int().nonnegative().default(0), limit: z.int().min(1).max(200).default(50),
  }, async (connection, textDocument, { position, offset, limit }) => {
    const completions = await connection.sendRequest(lsp.CompletionRequest.type, { textDocument, position });
    const items = Array.isArray(completions) ? completions : (completions?.items ?? []);
    return {
      items: items.slice(offset, offset + limit),
      total: items.length,
      isIncomplete: completions?.isIncomplete ?? false,
    };
  });

  tool("rename", "Preview the workspace edit for renaming a symbol.", {
    position, newName: z.string().min(1).describe("Proposed symbol name."),
  }, (connection, textDocument, { position, newName }) =>
    connection.sendRequest(lsp.RenameRequest.type, { textDocument, position, newName }));

  tool("format", "Preview text edits to format the component using its project configuration.", {
    tabSize: z.int().positive().default(2), insertSpaces: z.boolean().default(true),
  }, (connection, textDocument, { tabSize, insertSpaces }) =>
    connection.sendRequest(lsp.DocumentFormattingRequest.type, { textDocument, options: { tabSize, insertSpaces } }));

  return server;
}
