# Native LSP catalog progress

Scope: the 74 server IDs requested from Serena’s catalog. ARMETIQ implements them in its built-in `code` tool; Serena is not required. A preset counts after an installed server passes a live ARMETIQ navigation check on Windows. Diagnostics and references are optional capabilities and must not silently report success when unavailable. See [setup](../README.md#semantic-code-tools).

## Available (74 of 74 catalog IDs)

| Catalog IDs | Notes |
| --- | --- |
| `bash`, `cpp`, `go`, `python`, `rust`, `typescript` | Native navigation and diagnostics. `cpp` uses clangd; `typescript` uses the workspace TypeScript server. |
| `python_basedpyright`, `python_jedi`, `python_pyrefly`, `python_ty` | Alternate Python backends; select with `code.server`. Jedi reports syntax diagnostics, not type errors. |
| `deno`, `svelte` | Native navigation and diagnostics. Deno auto-selects in Deno projects. Svelte runs with untrusted configuration. |
| `html`, `json`, `scss`, `yaml` | HTML references and diagnostics cover embedded code. JSON/JSONC and YAML have no semantic references. `scss` uses the CSS/SCSS server. |
| `hlsl`, `luau`, `systemverilog` | Navigation and diagnostics. HLSL has no semantic references. |
| `cue`, `dart`, `fortran`, `latex`, `lua`, `markdown`, `php`, `terraform`, `toml`, `typescript_vts`, `zig` | Navigation. No diagnostics. TOML has no references. Zig does not run build scripts and can omit cross-file references. |
| `clojure`, `csharp_omnisharp`, `elm`, `fsharp`, `gleam`, `perl`, `rego` | Navigation after explicit approval per server and project. No diagnostics. Perl provides outlines only; Rego provides outlines and rule bodies. |
| `ada`, `erlang`, `java`, `qml` | Navigation and references; no diagnostics. QML does not invoke CMake. The others require approval. |
| `al`, `powershell`, `solidity` | Outlines and symbol bodies after approval; no diagnostics or references. |
| `ruby_solargraph` | Outlines and symbol locations after approval; no bodies, diagnostics, or references. |
| `bsl`, `nextflow` | Navigation and versioned diagnostics after approval. For Nextflow, start references from the defining file. |
| `haxe`, `ruby` | Navigation and references after approval; no diagnostics. Haxe references can be local-only without `build.hxml`. Ruby skips Bundler setup and may not index project gems. |
| `angular` | Opt-in Angular template diagnostics and references from TypeScript declarations after approval. No Angular outlines or bodies. |
| `groovy` | Bodies and references after approval; no diagnostics. |
| `kotlin` | Outlines and bodies after approval. Project import and project-wide references are not verified; diagnostics are unavailable. |
| `php_phpantom` | Alternate PHP backend with navigation and diagnostics after approval. |
| `csharp` | Microsoft Roslyn after approval. Outlines and bodies work with a project; diagnostics and references require a loaded solution. |
| `csharp_unity` | ARMETIQ addition, not in Serena's catalog. Chosen automatically for C# inside a folder with `ProjectSettings/ProjectVersion.txt`. After approval, ARMETIQ uses the Unity CLI to generate the solution in batch mode (`unity run … -executeMethod UnityEditor.SyncVS.SyncSolution`), then runs Roslyn with Unity's C# version from the generated projects. Outlines, bodies, cross-file references, and diagnostics, including Unity analyzer rules, were verified with Unity 6000.3. If the project's editor version isn't installed, ARMETIQ shows a setup hint; it never downloads editors. |
| `elixir` | ElixirLS from a prebuilt installation; single-file outlines and bodies after approval. No diagnostics or references. |
| `lean4` | Navigation and diagnostics after elaboration and approval. Same-file references verified; cross-file references can be incomplete. |
| `r` | Navigation after approval. No diagnostics; cross-file references depend on scripts sourcing the defining file. |
| `gdscript` | Navigation and references after approval. ARMETIQ starts a headless Godot editor and verifies that it owns the TCP connection. No diagnostics. |
| `julia_fatou` | Navigation and syntax diagnostics after approval. No Julia runtime needed. |
| `msl` | Outlines and bodies from the standalone mIRC scripting server. Its reference matches are textual, so ARMETIQ does not expose them as semantic references. No diagnostics. |
| `ansible` | Module definitions by line and column through WSL after approval. No outlines, references, or diagnostics. |
| `nix` | Nixd through WSL after approval: navigation, same-file references, and versioned diagnostics. Cross-file navigation is unverified. |
| `php_phpactor` | Alternate PHP backend through WSL after approval. Navigation and references after indexing; no diagnostics. |
| `cpp_ccls` | Opt-in C/C++ alternate through WSL. Outlines, bodies, and cross-file references against saved files; no diagnostics. |
| `crystal` | Crystalline through WSL after approval. Outlines and bodies; no references or diagnostics. |
| `julia` | LanguageServer.jl after approval. Outlines, bodies, and same-file references; no diagnostics. Cold starts can time out until precompiled. |
| `haskell` | Haskell Language Server through WSL after approval. Outlines and bodies; no references or diagnostics. |
| `ocaml` | OCaml LSP through WSL after approval. Outlines and bodies; no references or diagnostics. |
| `pascal` | Pascal Language Server through WSL after approval. Outlines and implementation bodies; no references or diagnostics. |
| `scala` | Metals through WSL after approval. Outlines, bodies, and same-file references. Build-server import and cross-file indexing are not verified. No diagnostics. |
| `swift` | SourceKit-LSP through WSL after approval. Outlines, bodies, and references after indexing. No diagnostics. |
| `vue` | Native Vue Language Server and TypeScript companion. Outlines, bodies, and script-to-template references in JS/TS components after approval. No diagnostics. |
| `matlab` | License-free octave-lsp for `.m` files after approval. Outlines, bodies, references in opened documents, and versioned syntax diagnostics. Not MathWorks Code Analyzer. |
| `wolfram` | License-free Woxi 0.4.0 for `.wl` and `.wls`. Outlines, bodies, same-file references, and versioned syntax diagnostics for Woxi’s supported language subset. |

## Vendor servers not verified

The two catalog IDs above use license-free alternatives. MathWorks’ official server still needs a connected licensed MATLAB runtime, and Wolfram Research’s official LSPServer paclet needs an activated Wolfram Engine or Mathematica runtime. Neither vendor server is integrated or verified. Catalog coverage does not mean the server executables are installed on this machine.

## Automatic setup

When a session starts, ARMETIQ samples the workspace and lists the language servers it needs but can't find. One prompt covers the whole project. If you accept, ARMETIQ installs npm and .NET tool servers into its own folder (`%LOCALAPPDATA%\app.armetiq.desktop\language-servers`; set `ARMETIQ_LSP_TOOLS_DIR` to change it) and leaves your PATH unchanged. Go, rustup, winget, and Homebrew recipes use those tools. Unity projects also get their project files generated. ARMETIQ remembers a declined prompt for each project. Servers without an install recipe keep their setup hint.

## Call hierarchy, rename and code actions

`callers`, `callees`, `implementations`, `context`, `rename`, `fixes` and `fix` use the server's call hierarchy, implementation, rename and code action requests. A server that does not advertise a capability returns an error naming the fallback, never an empty success. Rename, fixes and fix are refused for servers that report byte or UTF-32 columns.

Verified live: `typescript` (all actions, including organize imports) and `rust` (callers, callees, implementations, context, rename preview and apply). Other servers are unverified for these actions.
