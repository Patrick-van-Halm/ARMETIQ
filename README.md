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
    <a href="https://github.com/Patrick-van-Halm/ARMETIQ/releases/latest"><strong>Download for Windows x64 »</strong></a>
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
        <li><a href="#install-on-windows-x64">Install on Windows x64</a></li>
        <li><a href="#run-from-source">Run from source</a></li>
      </ul>
    </li>
    <li>
      <a href="#usage">Usage</a>
      <ul>
        <li><a href="#sessions-and-providers">Sessions and providers</a></li>
        <li><a href="#workspaces-and-worktrees">Workspaces and worktrees</a></li>
        <li><a href="#panes-and-permissions">Panes and permissions</a></li>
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

ARMETIQ is a Windows x64 desktop coding assistant built on the Pi engine. Work in a local Git checkout, open a project in WSL or over SSH, or coordinate changes across repositories in a stack.

* Switch models in a conversation or create an agent profile that delegates work to other models.
* Keep separate changes in linked Git worktrees and return to the chats for each checkout.
* Explore dependencies in Code Graph, inspect files and run commands alongside the conversation.
* Ask the agent to navigate code, suggest affected tests or check a running app in the Browser pane.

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

### Install on Windows x64

1. Download the `*-setup.exe` installer from the [latest release](https://github.com/Patrick-van-Halm/ARMETIQ/releases/latest), run it and open ARMETIQ.
2. Choose **Connect provider** if prompted. Follow the provider’s sign-in instructions.
3. Open the workspace menu (`Ctrl+O`), choose **Open Local** (`Alt+L`) and select a project. If the folder isn’t a Git repository, choose **Initialize Git** or **Cancel**. Initializing doesn’t stage files or make a commit.
4. Choose a model and send your first request. For example: “Where does this project start, and how do I run its tests?”

<img src=".github/assets/workspace-guide.png" width="720" alt="Ctrl+O opens the workspace menu. Choose Open Local for this PC, Open Remote for WSL or SSH, New stack for multiple repositories, or a one-off chat that is discarded on close.">

ARMETIQ downloads the Windows x64 Pi engine when first needed and verifies the archive against the published SHA-256 checksum. Sessions reuse the installed engine. ARMETIQ checks for updates at startup and every six hours.

### Run from source

Install Git, Node.js 24 LTS with npm, and the [Tauri Windows build prerequisites](https://v2.tauri.app/start/prerequisites/#windows), including Rust and the Microsoft C++ build tools.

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
   npm run dev
   ```

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- USAGE -->
## Usage

### Sessions and providers

<img src=".github/assets/settings-guide.png" width="720" alt="Ctrl+comma opens Settings. Providers manages connections, Agents sets up workflows, Skills and MCP add instructions and tools, Browser controls permissions, Desktop controls startup, and Privacy manages telemetry.">

Use **Connect provider** during setup or in **Settings → Providers**. Sign-in options depend on the provider. ARMETIQ protects newly saved credentials with Windows user-scoped encryption (DPAPI).

Choose a model in the composer. Reasoning effort and speed options depend on the model. Faster speeds may cost more. To reuse a workflow, open **Settings → Agents → New agent**, choose the main model and define when it should delegate or request validation.

If you reach a usage limit and your provider offers a reset, choose **Use reset** in the chat and confirm. This spends one reset. Choose **Continue** to resume the reply.

Use **Settings → Skills** for instructions and **Settings → MCP** for external tools. Only enable servers you trust. Changes apply to new sessions, not open ones. In a stack, repository workers can use approved tools for their checkout; the coordinator does not connect to MCP servers.

For a temporary chat, choose **Start one-off session** from the workspace menu. Closing it discards the conversation instead of archiving it. For regular sessions, choose **Continue where I left off**, **Open last project** or **Start fresh** under **Settings → Desktop → On startup**.

### Workspaces and worktrees

Press `Ctrl+O` to open the workspace menu. The shortcuts below work while the menu is open.

| Action | Use it for |
| --- | --- |
| **Open Local** (`Alt+L`) | Work in a folder on this PC. Select a checkout in the sidebar to start a chat there, or reopen a saved conversation. |
| **Open Remote** (`Alt+R`) | Choose a WSL distribution or SSH host and open a folder. The [remote server](docs/remote-server.md) runs the Pi engine on the target. |
| **New stack** (`Alt+S`) | Select at least two repositories, then choose **Create stack**. A coordinator can delegate changes to each repository and relay results between them. |

Use **New worktree** to work on a separate branch without moving uncommitted changes out of the current checkout. Set a folder name and branch or use generated names. With no commits yet, Git needs `git worktree add --orphan` support. In a stack, use **New group** for related worktrees. **Settings → Worktrees** lets you configure files to copy and commands to run after creation or before removal.

Before deleting a worktree, review the folder and close any sessions listed as blockers. Deletion keeps the branch and archives saved sessions unless you choose to delete them permanently. **Force delete** discards local changes and untracked files. Review the paths shown before confirming.

### Panes and permissions

<img src=".github/assets/panes-guide.png" width="720" alt="Below the composer, left to right: Code Graph (Ctrl+G), Terminal (Ctrl+backtick), Browser (Ctrl+B), Todos (Ctrl+T) and Files (Ctrl+E).">

**Browser access** applies to the built-in Browser pane. You handle sign-ins. Under **Settings → Browser**, sites marked **Always ask** still require approval even if **Always allow browser actions** is on.

**Windows desktop access** is separate. Approving reads shares window titles and requested accessibility text with the model for that session. Screenshots, background clicks and text replacements each require separate confirmation.

**Settings → Privacy** controls local run telemetry. When enabled, it records timings, token usage and failures, not prompts, replies or tool payloads.

### Semantic code tools

Ask the agent to explain a symbol, find its callers or preview a rename. You don’t need to type tool commands. For example: “Show me where this function is called and which tests I should run.”

- `code` can outline a file, read a definition, find references, show callers and callees, or report diagnostics. Supply the defining file outside JavaScript and TypeScript. Use `skip` to page through references.
- Rename and code fixes preview by default. `apply: true` recomputes the plan and writes supported text edits. It cannot create, delete or rename files or run command-only fixes.
- `code` with `action: "tests"` suggests tests for a file or, without a path, for uncommitted changes. It uses import relationships, naming and content clues, and inline Rust tests. It does not run them.
- `code` with `action: "pattern"` searches syntax with [ast-grep](https://ast-grep.github.io/) on PATH. `instructions_audit` checks agent instructions for stale paths, npm scripts and symbols.
- `code_graph` is read-only. Use `connections` (default) for project links, `dependencies` for direct packages, their declaring manifests (including nested projects) and lockfile evidence, or `contracts` for HTTP routes, environment variables and message topics. Hosts without the native helper offer only contracts. Text matches are leads, not proof of a connection.

For example, ask “Which files depend on this module, and which tests might my staged changes affect?” The agent can use these sections:

| Section | What it returns |
| --- | --- |
| `imports` | Direct imports, including literal local paths such as C/C++ quoted includes, Ruby `require_relative` and Dart imports. Supply a project-relative `path` and `direction` (`in`, `out` or `both`) to focus on one file. Set `byTarget: true` to sort by resolved file and list unresolved references last. |
| `impact` | Shortest import chains from a required `path`. Defaults to incoming dependencies, two hops; maximum five. Imports do not prove execution. |
| `changes` | Staged and unstaged Git changes, including eligible untracked files, with affected files, tests and contract evidence. Set `scope` to `staged` or `unstaged` to narrow it. Use `filesOnly: true` without `depth` for a quick file list, or Git for the raw patch. Working-tree symbols can use an already-running language server when the text matches. Historical snapshots use parser evidence or labeled declaration hints, never live ranges. Tests are suggestions, not executed. |
| `trace` | A supported call path between `from` and `to`, each with a `path` and `symbol`. Uses TypeScript navigation, verified Tauri registrations, or the selected language server’s document symbols and outgoing call hierarchy. Use `code action=servers` with a path to find an optional `server` override. The same project trust checks apply as for `code`. Defaults to six hops; maximum twelve. Set `callsOnly: true` for symbols and call-site lines without declaration coordinates. |

Server registration alone does not guarantee call hierarchy or static import support. Check the reported gaps before treating an empty graph as evidence. Import scans do not run build tools to resolve search paths, and traces do not predict runtime dispatch.

In stacks, select a `project` by unique label or numbered ID for path queries. For remote source analysis, run the query in the member’s checkout session. Use `query` to filter results, then the returned `offset` to continue. Restart from zero after edits. Check scan warnings: unresolved links, unavailable language servers and traversal limits can hide consumers.

### Language servers

Ask “Which language servers are available for this project?” The `code` tool’s `servers` action samples the workspace or checks a specific file or folder. Discovery does not launch a server. ARMETIQ can offer to install supported tools with your approval.

See the [language server guide](docs/native-lsp-coverage.md#manual-setup-by-language) for Windows and WSL setup, approval prompts and backend limits. Language servers are not sandboxed. Only approve projects you trust.

> [!WARNING]
> Pi runs with the launching user's permissions. Worktrees do not sandbox it.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CHECKS -->
## Checks

Run `npm run check` for Biome, strict TypeScript, rustfmt, Clippy, file size and aislop checks. Run `npm run check:web` or `npm run check:rust` to check just one side. If the Rust components are missing, install them with `rustup component add rustfmt clippy`.

| Goal | Command |
| --- | --- |
| Build the web frontend only | `npm run build` |
| Check Rust types | `cargo check --manifest-path src-tauri/Cargo.toml` |
| Run Rust tests serially | `cargo test --manifest-path src-tauri/Cargo.toml -- --test-threads=1` |
| Build the Windows installer without launching it | `npx tauri build --bundles nsis -- --locked` |

The default installer output is `src-tauri/target/release/bundle/nsis/*-setup.exe`. To build **and launch** the installer, use `npm run build:install`.

Run `npm run clean:tauri` to remove generated Rust/Tauri build output. Stop running builds and close the development app first. The next build will take longer.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- ROADMAP -->
## Roadmap

See the [open issues](https://github.com/Patrick-van-Halm/ARMETIQ/issues) for proposed features and known issues.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTRIBUTING -->
## Contributing

This repository includes two workspace skills. Ask ARMETIQ to “use [update-docs](.agents/skills/update-docs/SKILL.md) to refresh the README” or “use [tools-changed](.agents/skills/tools-changed/SKILL.md) to review the tool changes in this diff.” If needed, allow them in workspace **Skills** and start a new session.

To propose a change:

1. Fork the project.
2. Create a feature branch (`git checkout -b feature/AmazingFeature`).
3. Check this README against your changes. Update affected instructions and examples. For tool changes, follow the [tool change gate](tools/autoresearch/program.md#tool-change-gate) to keep descriptions, usage guidance and tests in sync.
4. Run `npm run check` and the applicable [completion checks](AGENTS.md#completion-gates). For UI changes, [check the running desktop app](docs/native-ui-checks.md). Commit once the checks pass.
5. Push to the branch (`git push origin feature/AmazingFeature`).
6. Open a pull request.

### Benchmarking the harness

[How we benchmark ARMETIQ](tools/autoresearch/program.md) covers the public tasks, validators and keep/discard rule. The 68 end-to-end tasks cover 12 pinned GitHub bug fixes, 10 multi-repository scenarios, 34 Python exercises from [Aider Polyglot](https://github.com/Aider-AI/polyglot-benchmark) and 12 [research and prototyping tasks](tools/autoresearch/program.md#research-and-prototyping) in GNU Awk, Tcl and F#. A separate [tool benchmark](tools/autoresearch/program.md#tool-specific-cases) adds 300 cases for 42 tools, including when not to use each tool. Its 54 Code Graph cases cover all seven sections, with separate packs for contract evidence and mixed-language imports. Multi-action tasks check which operation succeeded, not just which tool ran. Use `--coverage` to see which actions have development and holdout cases. We measure correctness, time to the final answer, total tokens and cache reuse. Windows users can [screen candidates in parallel and validate finalists serially](tools/autoresearch/program.md#adaptive-development-screening) or run [sandboxed trials and offline controls](tools/autoresearch/program.md#local-windows-controls). Start offline:

```sh
npm run test:bench
npm run --silent bench:tools -- --list
npm run --silent bench:tools -- --coverage
npm run --silent bench:tools -- plan dev --pack tool:read
npm run --silent bench:tools -- plan dev
npm run --silent bench:tools -- plan dev --pack stack
npm run --silent bench:tools -- plan dev --pack research
```

Benchmark each tool change against the original and iterate from the best version. The development runner reports `plateau: true` after two distinct variants fail to improve on it. Stop there and validate the winner on fresh holdout tasks.

Only `trial` contacts a model and may incur charges. Do not publish local transcripts, credentials or run directories.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- LICENSE -->
## License

Copyright © 2026 ARMETIQ contributors. ARMETIQ's original source code is subject to the terms of the [Mozilla Public License, v. 2.0](LICENSE). Third-party code and assets retain their own licenses, including the [shadcn UI components](public/shadcn-license.txt), [Lucide icons](public/lucide-icon-license.txt) and [agent-desktop](src-tauri/agent-desktop-LICENSE.txt).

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
