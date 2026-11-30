# Svelte LSP as MCP

Give an MCP client the same language intelligence that the Svelte Language Server provides to an editor. Ask where a prop is defined, why a component fails type checking, or which files a rename would affect. The bridge starts the official language server in your Svelte workspace and returns its answers over stdio.

## Run with npx

Use Node.js 22.12 or newer. Install your Svelte project's dependencies first so the language server can resolve its imports, preprocessors and configuration. Select a trusted checkout, since Svelte project configuration can execute JavaScript.

```sh
npx --yes @pacnpal/svelte-lsp-as-mcp --workspace /absolute/path/to/svelte-project
```

The process waits for MCP messages on standard input. A quiet terminal is expected. Use `--help` to check the command, or `--version` to print the installed version. The workspace defaults to the process's current directory. An explicit absolute path works when a desktop client starts the server from a different directory.

### Connect a local MCP client

Add this entry to a client that accepts `mcpServers` configuration, replace the workspace path, and reload the client.

```json
{
  "mcpServers": {
    "svelte": {
      "command": "npx",
      "args": ["--yes", "@pacnpal/svelte-lsp-as-mcp", "--workspace", "/absolute/path/to/svelte-project"]
    }
  }
}
```

To pin a release, append the version to the package name, for example `@pacnpal/svelte-lsp-as-mcp@0.1.0`. To run the source directly from GitHub with npm, use `github:pacnpal/svelte-lsp-as-mcp#main` in the same argument slot. You can replace `main` with a commit SHA.

## Deploy with MCPElevator

MCPElevator runs the stdio process and gives clients a Streamable HTTP endpoint. The Svelte workspace must be readable from the **MCPElevator host**. If it runs in Docker, add a bind mount to the existing `mcpelevator` service and recreate the container. This example makes the checkout available as `/workspaces/my-app`.

```yaml
# compose.override.yaml
services:
  mcpelevator:
    volumes:
      - /absolute/host/path/to/my-app:/workspaces/my-app:ro
```

Include the dependencies and generated types used by the Svelte project. With pnpm workspaces or linked packages, mount the workspace root so dependency links also resolve inside the container. Native preprocessors need dependencies installed for the runner's OS.

1. In MCPElevator, open **Servers → Add server → Import JSON** and paste the following configuration. For a native MCPElevator install, replace `/workspaces/my-app` with the local project path.
2. Save and start the server. Open its tools list and call `svelte_diagnostics` with a real component path to verify the mount.
3. Copy the server's MCP URL into a client that supports Streamable HTTP. With the default local port and the slug `svelte`, the URL is `http://127.0.0.1:8080/s/svelte/mcp`. Remote clients use the public MCPElevator base URL and the access credentials configured for that server.

```json
{
  "mcpServers": {
    "svelte": {
      "command": "npx",
      "args": ["-y", "@pacnpal/svelte-lsp-as-mcp", "--workspace", "/workspaces/my-app"]
    }
  }
}
```

In the manual form choose the `npx` runner and use the same command and argument list. Create a separate server entry for each Svelte project you want to expose. [MCPElevator setup and client connections](https://github.com/pacnpal/mcpelevator#adding-a-server)

## Tools

All tools take a `file` argument pointing to a saved `.svelte` component inside the workspace. Relative paths start at the workspace root. A `position` has a zero-based `line` and a zero-based `character` measured in UTF-16 code units. Locations returned by the language server use file URIs and the same coordinates.

| Tool | Additional arguments | Result |
| --- | --- | --- |
| `svelte_diagnostics` | — | Current diagnostics, including severity, message and source range |
| `svelte_hover` | `position` | Type information and documentation |
| `svelte_definition` | `position` | Declaration locations, including imported symbols |
| `svelte_type_definition` | `position` | Type declaration locations |
| `svelte_references` | `position`, optional `includeDeclaration` (default `true`) | Symbol references in the project |
| `svelte_document_symbols` | — | Component outline with source ranges |
| `svelte_signature_help` | `position` | Call signatures and the active parameter |
| `svelte_completions` | `position`, optional `offset` (default 0) and `limit` (default 50, max 200) | Suggestions, total count and LSP's `isIncomplete` flag |
| `svelte_rename` | `position`, `newName` | Proposed LSP workspace edit |
| `svelte_format` | Optional `tabSize` (default 2) and `insertSpaces` (default `true`) | Proposed formatting edits |

For example, call `svelte_diagnostics` with `{"file":"src/App.svelte"}`. For the definition of a symbol on line 7 at UTF-16 offset 4, call `svelte_definition` with `{"file":"src/App.svelte","position":{"line":6,"character":4}}`.

Each call reads the saved component from disk. Results are available as JSON text and under `structuredContent.result`. An empty array or `null` can be a valid answer when the language server has no matches. Rename and format return edits for the client to review and apply. Server logs go to stderr.

## Troubleshooting

- **Client cannot launch npx.** Check `node --version` and `npx --version` in the runner environment. A desktop client may need the absolute path to `npx` and Node's bin directory on its `PATH`.
- **File missing or outside the workspace.** Check the path from the server process. In Docker, use the mount destination. Symlinks supplied as input must also resolve inside the workspace.
- **Missing types or unresolved imports.** Install dependencies and run the project's type-generation or SvelteKit sync step. Point `--workspace` at the project or monorepo containing its configuration.
- **Unexpected position or stale editor content.** Save the file and check the zero-based coordinates. An emoji outside the Basic Multilingual Plane occupies two UTF-16 code units.

## Development

```sh
npm ci
npm test
npm start -- --workspace /absolute/path/to/svelte-project
npm pack --dry-run
```

The integration test launches the CLI over stdio, checks all ten tools against a Svelte component and a TypeScript import, and verifies that a second diagnostics request observes a saved edit. The executable ships as JavaScript and runs directly from the npm tarball.

## Publishing

The GitHub Actions workflow tests pushes to `main` and pull requests. Pushing a version tag such as `v0.1.0` runs the tests and package smoke check, verifies the tag matches `package.json`, then publishes the public package with provenance to npm using OIDC.

The npm package's GitHub Actions trusted publisher uses owner `pacnpal`, repository `svelte-lsp-as-mcp`, workflow filename `publish.yml`, and an empty environment field. Enable the `npm publish` action. The GitHub-hosted publish job requests `id-token: write`. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)

For the next patch release, run these commands from a clean, up-to-date `main` checkout. npm updates the manifest and lockfile, commits the change and tags the version.

```sh
npm version patch
git push --follow-tags origin main
```

## License

[MIT](LICENSE)
