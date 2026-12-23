# Language server setup and coverage

[Automatic setup](#automatic-setup) · [Manual setup by language](#manual-setup-by-language) · [Code actions](#call-hierarchy-rename-and-code-actions)

Scope: the 74 server IDs requested from Serena’s catalog. ARMETIQ implements them in its built-in `code` tool; Serena is not required. A preset counts after an installed server passes a live ARMETIQ navigation check on Windows. Diagnostics and references are optional capabilities and must not silently report success when unavailable. See [how to use the code tools](../README.md#semantic-code-tools).

## Available (74 of 74 catalog IDs)

| Catalog IDs | Notes |
| --- | --- |
| `bash`, `cpp`, `go`, `python`, `rust`, `typescript` | Native navigation and diagnostics. `cpp` uses clangd; `typescript` uses the workspace TypeScript server. |
| `python_basedpyright`, `python_jedi`, `python_pyrefly`, `python_ty` | Alternate Python backends; select with `code.server`. Jedi reports syntax diagnostics, not type errors. |
| `deno`, `svelte` | Native navigation and diagnostics. Deno auto-selects in Deno projects. Svelte runs with untrusted configuration. |
| `html`, `json`, `scss`, `yaml` | HTML references and diagnostics cover embedded code. JSON/JSONC and YAML have no semantic references. For the `scss` catalog entry, use `server: "css"` for both CSS and SCSS. |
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

ARMETIQ samples project files and can offer to set up missing language servers at session startup or when a stack worker first requests code tools. Review the proposed commands before approving. ARMETIQ remembers a decline for that project. Servers without an install recipe show a manual setup hint.

ARMETIQ installs npm and .NET tools under `%APPDATA%\app.armetiq.desktop\language-servers` and uses a managed `GOBIN` for Go tools. Other recipes use rustup, winget or Homebrew. Unity solution generation runs project editor scripts. Only approve projects you trust.

## Manual setup by language

<details>
  <summary><strong>Servers that do not require launch approval</strong></summary>

- **JavaScript / TypeScript:** use a workspace with `tsconfig.json` and TypeScript installed in `node_modules`.
- **Rust:** install `rust-analyzer` (for Rustup, `rustup component add rust-analyzer rust-src`). Open a workspace containing your Cargo project.
- **Python:** install Pyright (`npm install -g pyright`) so `pyright-langserver` is on PATH. Basedpyright, Jedi Language Server, Pyrefly, and ty are alternatives. Select them with `code.server`: `python_basedpyright`, `python_jedi`, `python_pyrefly`, or `python_ty`. Pyright remains the default when installed. Pyrefly uses the nearest Python project configuration for cross-file analysis.
- **Go:** install Go and `gopls` (`go install golang.org/x/tools/gopls@latest`). Put both on PATH and open a workspace containing your Go module or workspace.
- **Bash:** install `bash-language-server` (`npm install -g bash-language-server`). Install ShellCheck separately for additional lint diagnostics.
- **C / C++:** install `clangd`. Provide `compile_commands.json` or `compile_flags.txt` for project-specific flags. ARMETIQ does not load `.clangd` settings or enable clang-tidy.
- **HTML, CSS / SCSS, JSON / JSONC:** install `vscode-langservers-extracted` (`npm install -g vscode-langservers-extracted`).
- **YAML:** install `yaml-language-server` (`npm install -g yaml-language-server`).
- **TOML:** install the Taplo CLI with language-server support. Outlines and value lookup are available; references and diagnostics are not.
- **Markdown:** install `marksman`. Cross-file heading references require a repository or `.marksman.toml`. Diagnostics are not exposed.
- **Lua:** install `lua-language-server`. Symbol lookup and references are available. ARMETIQ disables workspace plug-ins and does not expose diagnostics.
- **Terraform:** install `terraform-ls` for `.tf` symbol lookup and references. ARMETIQ does not run the Terraform CLI for these lookups or expose diagnostics.
- **Deno:** install `deno`. Files under `deno.json` or `deno.jsonc` use Deno when available; select `code.server: "typescript"` to use the workspace TypeScript server instead.
- **Svelte:** install `svelte-language-server` (`npm install -g svelte-language-server`). ARMETIQ does not load workspace Svelte configuration.
- **Zig:** install matching `zig` and `zls` versions. ARMETIQ needs Zig’s standard library, but does not run Zig build scripts. References may omit other files, and diagnostics are unavailable.
- **CUE:** install `cue` and open a CUE module. Symbol and reference lookup only; registry access is disabled.
- **PHP:** install Intelephense (`npm install -g intelephense`) for symbol and reference lookup. Diagnostics are unavailable.
- **Luau:** install `luau-lsp` for `.luau` files. `.lua` still uses LuaLS.
- **HLSL:** install Shader Sense (`shader-language-server`) with its bundled compiler libraries. References are not available.
- **SystemVerilog:** install Verible (`verible-verilog-ls`). A `verible.filelist` enables cross-file references.
- **Dart, Fortran, LaTeX:** install the Dart SDK (`dart`), `fortls`, or TexLab (`texlab`). Navigation and references are available; diagnostics are not. ARMETIQ disables Dart analyzer plug-ins, Fortran preprocessing, and TexLab’s automatic build and lint actions.
- **vtsls:** install `@vtsls/language-server` and select `code.server: "typescript_vts"` for JS/TS navigation. Uses its bundled TypeScript; no diagnostics. References can be incomplete during initial indexing.
- **QML:** put Qt’s `qmlls` on PATH. Navigation and references are available; diagnostics and automatic CMake calls are disabled.
- **Wolfram Language:** put [Woxi](https://github.com/ad-si/Woxi/releases/tag/v0.4.0) on PATH for `.wl` and `.wls` outlines, bodies, same-file references, and syntax diagnostics. It supports a subset of Wolfram Language and does not require Wolfram Engine.
- **mIRC scripting:** put Python 3.11 or later on PATH with `pygls` 2.1.1 and `lsprotocol` 2025.0.0 available. Point `ARMETIQ_MSL_LSP_SCRIPT` at the standalone [mSL server script](https://github.com/oraios/serena/blob/46f5dca7a0847be965bee988b4efa3ca14cedb3b/src/solidlsp/language_servers/msl_lsp_server.py). No Serena service is needed. `.mrc` outlines and bodies are available; references and diagnostics are not.

</details>

<details>
  <summary><strong>Servers that require approval</strong></summary>

ARMETIQ asks before starting the servers below. Approval applies to one server and project for the current session. These servers can run project commands, download dependencies, or start local services. Only approve projects you trust. These presets provide navigation. Angular, BSL, Fatou, Lean 4, Nextflow, octave-lsp, PHPantom, and Roslyn also provide diagnostics.

- **Clojure:** install `clojure-lsp`. Defaults to analyzing `src/` without a classpath scan; project configuration can override those defaults.
- **Gleam:** install `gleam` and open a project with `gleam.toml`.
- **Elm:** install Elm and `@elm-tooling/elm-language-server`. Open a project with `elm.json`.
- **F# / C# (OmniSharp):** install `fsautocomplete` or `OmniSharp` with a compatible .NET SDK. Open a project containing an `.fsproj` or `.csproj`, respectively. Select `code.server: "csharp_omnisharp"` to override Roslyn.
- **C# (Roslyn):** extract Microsoft’s platform-specific `roslyn-language-server` NuGet package. Put the directory containing `Microsoft.CodeAnalysis.LanguageServer` and a compatible .NET SDK on PATH. Roslyn is the default for non-Unity C# when installed. References and diagnostics require a `.sln` or `.slnx` containing the project.
- **Unity C#:** ARMETIQ selects `csharp_unity` inside a project with `ProjectSettings/ProjectVersion.txt`. If a solution is missing, ARMETIQ can use the Unity CLI to generate one after approval. This runs project editor scripts. Roslyn then provides navigation, references and diagnostics.
- **Perl:** install Perl and `perlnavigator-server`. Outlines only; automatic compiling and linting are disabled.
- **Rego:** install `regal`. Outlines and rule bodies are available; semantic references are not. Regal starts local documentation and debugger listeners.
- **Ada:** put AdaCore’s `ada_language_server` on PATH. ARMETIQ selects a `.gpr` when one project file is present in the project root.
- **AL:** put `altool` from the Microsoft AL extension on PATH and open a project with `app.json`. Local symbols and bodies are available; no references.
- **Angular:** install `@angular/language-server`, `@angular/language-service`, and TypeScript together outside the workspace. Put a compatible Node.js on PATH and set `ARMETIQ_ANGULAR_LSP_SCRIPT` to `@angular/language-server/bin/ngserver` in that installation. Use `code.server: "angular"` for HTML template diagnostics or references to a TypeScript declaration. References also need workspace TypeScript; omit the override for other JS/TS lookups.
- **BSL:** put Java 21 or a compatible newer runtime on PATH and set `ARMETIQ_BSL_LSP_JAR` to the BSL Language Server executable JAR (verified with 1.0.7). Navigation and versioned diagnostics are available.
- **Elixir:** put compatible Erlang `erl` on PATH and install Hex in `MIX_HOME` (default `~/.mix`). Set `ARMETIQ_ELIXIR_LIB` to the Elixir distribution’s `lib` and `ARMETIQ_ELIXIR_LS_BUILD` to the prebuilt ElixirLS Mix install’s `_build/prod/lib`. ARMETIQ does not build or download the server. Outlines and bodies are single-file only; Mix projects, references, and diagnostics are unavailable.
- **Erlang:** put `elp`, `erl`, and `escript` on PATH. Use the outline’s name and arity (for example, `greet/1`).
- **GDScript (Windows):** point `ARMETIQ_GODOT_EXE` at the Godot 4 editor executable, not its console wrapper. Use a copy without an `_sc_` or `._sc_` marker. Open a workspace with `project.godot`. ARMETIQ starts its own headless editor in recovery mode with separate editor settings. Navigation and references are available; no diagnostics.
- **Groovy:** put a compatible `java` on PATH and set `ARMETIQ_GROOVY_LSP_JAR` to the GroovyLanguageServer standalone JAR. Bodies and references are available; no diagnostics.
- **Haxe:** put `node`, `haxe`, and `haxelib` on PATH. Set `ARMETIQ_HAXE_LSP_SCRIPT` to `extension/bin/server.js` from the extracted vshaxe VSIX. ARMETIQ uses the nearest `build.hxml` if present; it may only find local references without one.
- **Java:** put a compatible `java` on PATH and set `ARMETIQ_JDTLS_HOME` to the extracted Eclipse JDT LS directory. Maven and Gradle import are disabled. Use the exact signature from the outline, such as `greeting()`.
- **Julia (LanguageServer.jl):** put `julia` on PATH. Set `ARMETIQ_JULIA_LS_PROJECT` to a separate Julia environment with LanguageServer.jl installed and precompiled (verified with 5.0.0). If needed, set `ARMETIQ_JULIA_LS_DEPOT` to its depot directory (default `~/.julia`). This backend is the default when configured. Outlines, bodies, and same-file references were verified; no diagnostics.
- **Julia (Fatou):** put `fatou` on PATH and select `code.server: "julia_fatou"` to choose it explicitly. The Julia runtime is not required. Outlines, bodies, references, and syntax diagnostics are available.
- **Kotlin:** extract JetBrains’ standalone Kotlin Language Server and put its `bin` directory on PATH (`intellij-server`). Outlines and bodies are available; semantic references and diagnostics are not.
- **Lean 4:** put `lean` from an installed toolchain on PATH. ARMETIQ waits for elaboration before reporting diagnostics. Cross-file references can be incomplete.
- **MATLAB / Octave:** build [octave-lsp](https://github.com/stewsat/octave-lsp/tree/8a043dd4517eaa4461c400ed82e39cc8e2ae59bd) with its grammar submodule and put `octave-lsp` on PATH. It provides `.m` outlines, bodies, references in open documents, and syntax diagnostics without a MATLAB or Octave runtime. It is not a substitute for MATLAB Code Analyzer.
- **Nextflow:** put Java 21 or a compatible newer runtime on PATH and point `ARMETIQ_NEXTFLOW_LSP_JAR` at Nextflow’s `language-server-all.jar`. For cross-file references, start from the definition rather than a call site.
- **PHPantom:** put `phpantom_lsp` on PATH. Use `code.server: "php_phpantom"` for navigation and diagnostics. Intelephense remains the default when installed.
- **PowerShell (Windows):** put Windows PowerShell (`powershell.exe`) on PATH and set `ARMETIQ_PSES_SCRIPT` to `Start-EditorServices.ps1` in an extracted PowerShell Editor Services release. Profiles are not loaded. References are unavailable.
- **R:** put `Rscript` on PATH and install the CRAN `languageserver` package in an R library available to it. Startup profiles and lint diagnostics are disabled. Cross-file references depend on scripts sourcing the defining file.
- **Ruby:** put `ruby` on PATH, install Shopify’s `ruby-lsp` gem, and point `ARMETIQ_RUBY_LSP_SCRIPT` at its Ruby launcher script, not its `.bat` shim. ARMETIQ skips the automatic Bundler setup, so project gems may not be indexed. Outlines, bodies, and references are available.
- **Ruby (Solargraph):** point `ARMETIQ_SOLARGRAPH_SCRIPT` at the installed Solargraph Ruby script, not its `.bat` shim. Choose `code.server: "ruby_solargraph"`. Outlines and symbol locations are available; use `read` for bodies and `grep` for references.
- **Solidity:** install `@nomicfoundation/solidity-language-server` so `nomicfoundation-solidity-language-server` is on PATH. Outlines and bodies are available; no references.
- **Vue:** put Node.js on PATH and install `@vue/language-server`, `@vue/typescript-plugin`, and compatible TypeScript together outside the workspace. Set `ARMETIQ_VUE_LS_PROJECT` to the directory containing that installation’s `node_modules`. `.vue` outlines, bodies, and script-to-template references are available; no diagnostics.

Set launcher variables to absolute paths outside the workspace, then restart ARMETIQ.

</details>

<details>
  <summary><strong>Language servers through WSL</strong></summary>

On Windows, set `ARMETIQ_WSL_DISTRO` to a WSL distribution name (for example, `Ubuntu`) with Python 3.10 or newer at `/usr/bin/python3`. Use a workspace on a Windows drive mounted at `/mnt/<drive>`. Set each variable below to an absolute Linux path to a trusted executable outside the workspace, then restart ARMETIQ. The executable should start its server over stdio without prompting. ARMETIQ asks before starting these servers; it does not install them or change WSL settings.

- **Ansible:** install Ansible Language Server and `ansible-core` in WSL. Set `ARMETIQ_ANSIBLE_LS_WSL` to a launcher that starts the server with `--stdio` and can find Node and Ansible. When configured, the Ansible backend adds a definition lookup. Use `code` with `action: "definition"`, `server: "ansible"`, a playbook `path`, and the 1-based `line` and UTF-16 `column` of a module name. Outlines, references, and diagnostics are unavailable.
- **C/C++ (ccls):** install `ccls` in WSL and set `ARMETIQ_CCLS_WSL` to its executable. Select `code.server: "cpp_ccls"`. Outlines, bodies, and references use saved files; no diagnostics. Clangd remains the default.
- **Crystal:** install Crystalline and Crystal in WSL. Set `ARMETIQ_CRYSTALLINE_WSL` to an executable that can find `crystal` on PATH and accepts `--stdio`. Outlines and bodies are available; no references or diagnostics.
- **Haskell:** set `ARMETIQ_HASKELL_LS_WSL` to `haskell-language-server-wrapper` or a launcher that accepts `--lsp`. Install a matching GHC in WSL. Outlines and bodies are available; no references or diagnostics.
- **Nix:** install Nixd in WSL and set `ARMETIQ_NIXD_WSL` to its executable. Navigation and versioned diagnostics are available. Cross-file references can be incomplete.
- **OCaml:** set `ARMETIQ_OCAML_LSP_WSL` to `ocamllsp` or a launcher that provides the project’s OCaml and Dune environment. Outlines and bodies are available; no references or diagnostics.
- **Pascal:** set `ARMETIQ_PASLS_WSL` to `pasls` or a launcher that provides Free Pascal and its source paths. Use `implementation.Symbol` when the outline also lists an interface declaration. No references or diagnostics.
- **PHP (Phpactor):** install Phpactor with POSIX-capable PHP in WSL. Set `ARMETIQ_PHPACTOR_WSL` to a launcher that runs `phpactor language-server`. Choose `code.server: "php_phpactor"`; diagnostics are unavailable.
- **Scala:** set `ARMETIQ_METALS_WSL` to a launcher that starts Metals over stdio. Outlines, bodies, and same-file references are available. Build-server import and cross-file indexing were not verified; no diagnostics.
- **Swift:** set `ARMETIQ_SOURCEKIT_LSP_WSL` to `sourcekit-lsp` from the Swift toolchain or a launcher that puts the matching toolchain on PATH. Use a Swift package for indexed references (verified with Swift 6.2.4). No diagnostics.

</details>

Restart ARMETIQ after changing PATH. Pass the source file when using a language other than JavaScript or TypeScript. For references, pass the defining file. JSON and YAML do not support semantic references. HTML references and diagnostics cover embedded JavaScript and CSS, not markup. ARMETIQ disables remote JSON, YAML, and TOML schema fetching.

Servers start only when requested. Rust diagnostics are editor checks, not a replacement for `cargo check`. Automatic post-edit checks still cover JavaScript and TypeScript only. Use language servers in workspaces you trust; they are not sandboxed.

## Call hierarchy, rename and code actions

`callers`, `callees`, `implementations`, `context`, `rename`, `fixes` and `fix` use the server's call hierarchy, implementation, rename and code action requests. A server that does not advertise a capability returns an error naming the fallback, never an empty success. Rename, fixes and fix are refused for servers that report byte or UTF-32 columns.

Verified live: `typescript` (all actions, including organize imports) and `rust` (callers, callees, implementations, context, rename preview and apply). Other servers are unverified for these actions.
