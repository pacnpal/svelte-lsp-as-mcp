---
name: svelte-lsp
description: Check and navigate Svelte components with the svelte_* MCP tools from the Svelte Language Server. Use after writing or editing a .svelte file, when a Svelte component has type or compiler errors, or when you need hover types, definitions, references, completions, a rename preview or formatting for Svelte code.
---

# Svelte LSP

The `svelte_*` tools run the official Svelte Language Server. Every tool takes either `source` or `file`.

## Send source

Pass the full component text as `source` by default. The server might run in a container or on another machine, so your paths may not exist there. Source works wherever it runs, and the server reads nothing from disk to answer it.

Source covers only the one component you sent. `svelte_references` and `svelte_rename` won't see other files, and `svelte_format` uses Prettier defaults. Use `file` when you know the server can reach the checkout and you need the project's own imports or types, references or renames across files, or formatting that follows the project's config. If you can't use `file`, treat a rename preview as covering this component only and update other files yourself. If a `file` call fails because the path can't be read or sits outside the workspace, retry the same call with `source`. Don't keep guessing paths.

Inline source can import `svelte` and its subpaths. Imports from the user's own modules won't resolve, so expect "cannot find module" diagnostics for them and ignore those.

## After you edit a component

Call `svelte_diagnostics` with the new text. Fix what it reports and call it again until the errors you introduced are gone. Report anything left over that you didn't cause.

## Positions

`position` is `{ "line", "character" }`, both zero-based, and `character` counts UTF-16 code units. Count from the text you sent. An emoji outside the Basic Multilingual Plane takes two units.

## Edits come back as previews

`svelte_rename` returns a workspace edit and `svelte_format` returns text edits. Neither touches the file. Apply the edits yourself. Inline results point at a temporary `Component.svelte`, so map them back to the real file.

## Tools

- `svelte_diagnostics`: compiler, markup, CSS and TypeScript errors.
- `svelte_hover`, `svelte_definition`, `svelte_type_definition`, `svelte_references`, `svelte_signature_help`: take a `position`.
- `svelte_document_symbols`: outline with ranges.
- `svelte_completions`: takes a `position`, pages with `offset` and `limit`.
- `svelte_rename`: takes a `position` and `newName`.
- `svelte_format`: optional `tabSize` and `insertSpaces`.
