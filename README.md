<a id="readme-top"></a>

<!-- PROJECT SHIELDS -->
[![Stargazers][stars-shield]][stars-url]
[![Issues][issues-shield]][issues-url]
[![MPL-2.0 License][license-shield]][license-url]

<!-- PROJECT LOGO -->
<br />
<div align="center">
  <a href="https://github.com/Patrick-van-Halm/ARMETIQ">
    <img src="src/assets/logo.png" alt="ARMETIQ logo" width="120" height="120">
  </a>

<h3 align="center">ARMETIQ</h3>

  <p align="center">
    A Windows desktop coding assistant built on the Pi engine.
    <br />
    <a href="docs/native-lsp-coverage.md"><strong>Explore the docs »</strong></a>
    <br />
    <br />
    <a href="https://github.com/Patrick-van-Halm/ARMETIQ/issues/new?labels=bug">Report Bug</a>
    &middot;
    <a href="https://github.com/Patrick-van-Halm/ARMETIQ/issues/new?labels=enhancement">Request Feature</a>
  </p>
</div>

<!-- TABLE OF CONTENTS -->
<details>
  <summary>Table of Contents</summary>
  <ol>
    <li>
      <a href="#about-the-project">About The Project</a>
      <ul>
        <li><a href="#built-with">Built With</a></li>
      </ul>
    </li>
    <li>
      <a href="#getting-started">Getting Started</a>
      <ul>
        <li><a href="#prerequisites">Prerequisites</a></li>
        <li><a href="#installation">Installation</a></li>
      </ul>
    </li>
    <li>
      <a href="#usage">Usage</a>
      <ul>
        <li><a href="#sessions-and-providers">Sessions and providers</a></li>
        <li><a href="#workspaces-and-worktrees">Workspaces and worktrees</a></li>
        <li><a href="#semantic-code-tools">Semantic code tools</a></li>
        <li><a href="#language-servers">Language servers</a></li>
      </ul>
    </li>
    <li><a href="#checks">Checks</a></li>
    <li><a href="#roadmap">Roadmap</a></li>
    <li><a href="#contributing">Contributing</a></li>
    <li><a href="#license">License</a></li>
    <li><a href="#contact">Contact</a></li>
    <li><a href="#acknowledgments">Acknowledgments</a></li>
  </ol>
</details>

<!-- ABOUT THE PROJECT -->
## About The Project

ARMETIQ is a Windows x64 desktop coding assistant built on the Pi engine. It opens local Git workspaces and linked checkouts, runs Pi as a child process, and stores native Pi sessions in desktop app data.

* Sign in to providers from the composer and switch models, reasoning effort and speed per conversation.
* Group conversations by checkout and create, rename or remove linked Git worktrees from the sidebar.
* Look up symbols, references, diagnostics and affected tests through language servers for dozens of languages.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Built With

* [![Tauri][Tauri-shield]][Tauri-url]
* [![React][React-shield]][React-url]
* [![TypeScript][TypeScript-shield]][TypeScript-url]
* [![Rust][Rust-shield]][Rust-url]
* [![Vite][Vite-shield]][Vite-url]
* [![Tailwind CSS][Tailwind-shield]][Tailwind-url]

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- GETTING STARTED -->
## Getting Started

### Prerequisites

* Git
* Node.js
* The [Tauri Windows build prerequisites](https://v2.tauri.app/start/prerequisites/#windows)

### Installation

1. Clone the repository.

   ```console
   git clone https://github.com/Patrick-van-Halm/ARMETIQ.git
   cd ARMETIQ
   ```

2. Install dependencies.

   ```console
   npm ci
   ```

3. Run the app.

   ```console
   npm run tauri dev
   ```

Open a folder and start a session. First use downloads the official Windows x64 Pi release and verifies its published SHA-256 checksum. Later sessions reuse the installed Pi without checking GitHub.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- USAGE -->
## Usage

### Sessions and providers

Use **Connect provider** in the composer to sign in using an API key or browser flow offered by Pi. ARMETIQ saves new credentials with Windows user-scoped encryption (DPAPI) and refreshes the model picker without reopening the session. Existing Pi configuration and environment credentials still work.

Use the composer controls to select a provider and model that Pi already has configured, set reasoning effort to a level Pi supports, or request Fast for supported direct OpenAI and Anthropic models. Fast is opt-in and may cost more. Reopening a conversation restores its last available provider, model, reasoning effort, and speed. Changing models resets speed unless the new provider has a saved speed default.

### Workspaces and worktrees

Opening a folder outside Git creates an empty repository. It does not stage files or make a commit. The sidebar groups conversations under Main and each linked worktree. Select a checkout row to start a session there, or select a conversation to reopen it in its own checkout.

**New worktree** creates a local branch and linked checkout from the selected checkout’s last commit. Enter a name for both the folder and branch, or leave it blank to generate one. Use the edit button beside a linked worktree to rename its branch without moving its folder or sessions. If the checkout has no commits yet, it creates an empty linked checkout on a new branch without staging files or making a commit. This requires Git with `git worktree add --orphan` support. Uncommitted and untracked files stay in the original checkout.

Use the trash button beside an inactive worktree created by ARMETIQ to delete its clean checkout or clean up Git’s registration if its folder is missing. Confirmation is required. The branch is kept. Saved conversations are archived under the original checkout path unless you select **Permanently delete saved conversations**. If normal removal fails, **Force remove worktree** can discard local changes and extra files. It does not override Git’s worktree lock.

ARMETIQ remembers your last workspace locally and restores the same checkout on launch without starting Pi. If the checkout cannot be restored, ARMETIQ reports the error and lets you choose another folder.

### Semantic code tools

ARMETIQ can look up symbols, read definitions, find references, and report file diagnostics through its `code` tool.

The `code` tool can also:

- list `callers`, `callees` and `implementations`, or gather a symbol's `context` (body, callers and callees) in one call;
- `rename` a symbol, list `fixes` for a file, and apply one `fix`, such as organize imports. Rename and fix show a preview first and write only with `apply: true`. Writes are refused if a file changed after the preview, would be created or deleted, or lies outside the workspace;
- find the `tests` affected by uncommitted changes, using the JS/TS import graph, test file names and Rust inline tests;
- run a structural `pattern` search with [ast-grep](https://ast-grep.github.io/) when `ast-grep` is on PATH.

Rename and fix are available for TypeScript and for language servers that report standard positions. The `instructions_audit` tool checks `AGENTS.md`, `CLAUDE.md` and similar rule files for missing paths, unknown npm scripts and stale symbol names. In a stack session, `stack_contracts` scans every member repository for HTTP routes and calls, environment variables and message topics, and reports how the repositories connect. Outside a stack, `api_contracts` runs the same scan on the open folder. Both group external calls and calls with no matching route by where they are sent: a host such as `api.github.com`, a base URL variable such as `${API_BASE}`, or a relative URL. It is a text scan, so treat matches as leads.

### Language servers

Use `code` with `action: "servers"` to discover backends from a sample of workspace files. Pass a file or folder as `path` to narrow the results. For a file, the report includes automatic selection, compatible overrides, and missing setup. Discovery does not install or start servers.

See the [native LSP catalog](docs/native-lsp-coverage.md) for verified backends and their limits. Except for workspace TypeScript, ARMETIQ discovers separately installed servers; it does not bundle or install them.

<details>
  <summary><strong>Servers that start automatically</strong></summary>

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
- **C# (Roslyn):** extract Microsoft’s platform-specific `roslyn-language-server` NuGet package. Put the directory containing `Microsoft.CodeAnalysis.LanguageServer` and a compatible .NET SDK on PATH. Roslyn is the default when installed. References and diagnostics require a `.sln` or `.slnx` containing the project.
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
- **Julia (LanguageServer.jl):** put `julia` on PATH. Set `ARMETIQ_JULIA_LS_PROJECT` to a separate Julia environment with LanguageServer.jl installed and precompiled (verified with 5.0.0). If needed, set `ARMETIQ_JULIA_LS_DEPOT` to its depot directory (default `~/.julia`). This backend is the default when configured. Outlines, bodies, and references are available; no diagnostics.
- **Julia (Fatou):** put `fatou` on PATH and select `code.server: "julia_fatou"` to choose it explicitly. The Julia runtime is not required. Outlines, bodies, references, and syntax diagnostics are available.
- **Kotlin:** extract JetBrains’ standalone Kotlin Language Server and put its `bin` directory on PATH (`intellij-server`). Outlines and bodies are available; project-wide references and diagnostics are not.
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

- **Ansible:** install Ansible Language Server and `ansible-core` in WSL. Set `ARMETIQ_ANSIBLE_LS_WSL` to a launcher that starts the server with `--stdio` and can find Node and Ansible. Use `code` with `action: "definition"`, `server: "ansible"`, a playbook `path`, and the 1-based `line` and UTF-16 `column` of a module name. Outlines, references, and diagnostics are unavailable.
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

> [!WARNING]
> Pi runs with the launching user's permissions. Worktrees do not sandbox it.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CHECKS -->
## Checks

Run `npm run check` for Biome, strict TypeScript, rustfmt, and Clippy. Run `npm run check:web` or `npm run check:rust` to check just one side. If the Rust components are missing, install them with `rustup component add rustfmt clippy`.

```console
npm run build
cargo test --manifest-path src-tauri/Cargo.toml -- --test-threads=1
```

Run `npm run clean:tauri` to remove generated Rust/Tauri build output. Stop running builds and close the development app first. The next build will take longer.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- ROADMAP -->
## Roadmap

See the [open issues](https://github.com/Patrick-van-Halm/ARMETIQ/issues) for proposed features and known issues.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTRIBUTING -->
## Contributing

Contributions are welcome. To propose a change:

1. Fork the project.
2. Create a feature branch (`git checkout -b feature/AmazingFeature`).
3. Commit your changes (`git commit -m 'Add some AmazingFeature'`).
4. Run `npm run check` and make sure it passes.
5. Push to the branch (`git push origin feature/AmazingFeature`).
6. Open a pull request.

### Benchmarking the harness

[How we benchmark ARMETIQ](tools/autoresearch/program.md) covers the public tasks, validators and keep/discard rule. The 68 end-to-end tasks cover 12 pinned GitHub bug fixes, 10 multi-repository scenarios, 34 Python exercises from [Aider Polyglot](https://github.com/Aider-AI/polyglot-benchmark) and 12 [research and prototyping tasks](tools/autoresearch/program.md#research-and-prototyping) in GNU Awk, Tcl and F#. A separate [tool benchmark](tools/autoresearch/program.md#tool-specific-cases) adds 258 cases for 42 tools, including when not to use each tool. We measure correctness, time to the final answer, total tokens and cache reuse. Windows users can also run [sandboxed trials and offline controls](tools/autoresearch/program.md#local-windows-controls). Start offline:

```sh
npm run test:bench
npm run --silent bench:tools -- --list
npm run --silent bench:tools -- --coverage
npm run --silent bench:tools -- plan dev --pack tool:read
npm run --silent bench:tools -- plan dev
npm run --silent bench:tools -- plan dev --pack stack
npm run --silent bench:tools -- plan dev --pack research
```

Only `trial` contacts a model and may incur charges. Do not publish local transcripts, credentials or run directories.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- LICENSE -->
## License

Copyright © 2026 ARMETIQ contributors. ARMETIQ's original source code is subject to the terms of the [Mozilla Public License, v. 2.0](LICENSE). Third-party code and assets retain their own licenses, including the [shadcn UI components](public/shadcn-license.txt) and [Lucide icons](public/lucide-icon-license.txt).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTACT -->
## Contact

Patrick van Halm — [@Patrick-van-Halm](https://github.com/Patrick-van-Halm)

Project link: [https://github.com/Patrick-van-Halm/ARMETIQ](https://github.com/Patrick-van-Halm/ARMETIQ)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- ACKNOWLEDGMENTS -->
## Acknowledgments

* [Pi](https://github.com/earendil-works/pi)
* [Tauri](https://tauri.app)
* [shadcn/ui](https://ui.shadcn.com)
* [Lucide](https://lucide.dev)
* [ast-grep](https://ast-grep.github.io/)
* [Best-README-Template](https://github.com/othneildrew/Best-README-Template)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- MARKDOWN LINKS & IMAGES -->
[stars-shield]: https://img.shields.io/github/stars/Patrick-van-Halm/ARMETIQ.svg?style=for-the-badge
[stars-url]: https://github.com/Patrick-van-Halm/ARMETIQ/stargazers
[issues-shield]: https://img.shields.io/github/issues/Patrick-van-Halm/ARMETIQ.svg?style=for-the-badge
[issues-url]: https://github.com/Patrick-van-Halm/ARMETIQ/issues
[license-shield]: .github/assets/badges/license.svg
[license-url]: LICENSE
[Tauri-shield]: .github/assets/badges/tauri.svg
[Tauri-url]: https://tauri.app
[React-shield]: .github/assets/badges/react.svg
[React-url]: https://react.dev
[TypeScript-shield]: .github/assets/badges/typescript.svg
[TypeScript-url]: https://www.typescriptlang.org
[Rust-shield]: .github/assets/badges/rust.svg
[Rust-url]: https://www.rust-lang.org
[Vite-shield]: .github/assets/badges/vite.svg
[Vite-url]: https://vite.dev
[Tailwind-shield]: .github/assets/badges/tailwind.svg
[Tailwind-url]: https://tailwindcss.com
