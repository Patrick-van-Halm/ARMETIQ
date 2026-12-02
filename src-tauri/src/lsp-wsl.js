import { win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const wslProfiles = {
  haskell: {
    label: "Haskell Language Server", command: "haskell-language-server-wrapper", wslEntry: "ARMETIQ_HASKELL_LS_WSL", args: ["--lsp"],
    diagnosticsUnavailable: true, referencesUnavailable: true,
    trustReason: "Haskell Language Server loads the project's build cradle and compiler. Build hooks and Template Haskell can execute code.",
  },
  ocaml: {
    label: "OCaml LSP", command: "ocamllsp", wslEntry: "ARMETIQ_OCAML_LSP_WSL", args: [],
    diagnosticsUnavailable: true, referencesUnavailable: true,
    trustReason: "OCaml LSP can connect to Dune and read project build artifacts. Build the project only if you trust its configuration.",
  },
  pascal: {
    label: "Pascal Language Server", command: "pasls", wslEntry: "ARMETIQ_PASLS_WSL", args: [], clientVersion: "0.1.0",
    diagnosticsUnavailable: true, referencesUnavailable: true,
    trustReason: "Pascal Language Server uses the project's compiler settings and may run Free Pascal to discover its environment.",
  },
  scala: {
    label: "Metals", command: "metals", wslEntry: "ARMETIQ_METALS_WSL", args: [], diagnosticsUnavailable: true,
    trustReason: "Metals can start project-defined build servers and download build tools and dependencies.",
  },
  swift: {
    label: "SourceKit-LSP", command: "sourcekit-lsp", wslEntry: "ARMETIQ_SOURCEKIT_LSP_WSL", args: [], diagnosticsUnavailable: true,
    referencesBarrier: { method: "workspace/synchronize", params: { index: true } },
    trustReason: "SourceKit-LSP can run Swift Package Manager, evaluate package manifests and build plug-ins, and fetch dependencies.",
  },
  cpp_ccls: {
    label: "ccls", command: "ccls", language: "cpp", wslEntry: "ARMETIQ_CCLS_WSL", args: [], explicitOnly: true,
    diskUtf32Navigation: true, diagnosticsUnavailable: true,
    initializationOptions: { cache: { directory: "" } },
    trustReason: "ccls reads .ccls and the compilation database in WSL. These can change compiler flags and indexed files.",
  },
  crystal: {
    label: "Crystalline", command: "crystalline", wslEntry: "ARMETIQ_CRYSTALLINE_WSL", args: ["--stdio"],
    diagnosticsUnavailable: true, referencesUnavailable: true, inclusiveBodyEnd: true,
    trustReason: "Crystalline can compile Crystal code in WSL. Compile-time macros can execute commands.",
  },
  nix: {
    label: "Nixd", command: "nixd", wslEntry: "ARMETIQ_NIXD_WSL", args: [],
    trustReason: "Nixd evaluates Nix expressions in WSL. Evaluation may inspect files or fetch inputs.",
  },
  php_phpactor: {
    label: "Phpactor", command: "phpactor", language: "php", wslEntry: "ARMETIQ_PHPACTOR_WSL", args: [], diagnosticsUnavailable: true,
    readyNotification: "window/showMessage", readyMessagePrefix: "Done indexing (",
    trustReason: "Phpactor runs in WSL and can load the project's Composer autoloader, which executes PHP code.",
  },
  ansible: {
    label: "Ansible", command: "ansible-language-server", language: "yaml", explicitOnly: true, documentLanguageId: "ansible",
    wslEntry: "ARMETIQ_ANSIBLE_LS_WSL", args: [], definitionOnly: true,
    settings: { ansible: { validation: { enabled: false, lint: { enabled: false, autoFixOnSave: false } }, executionEnvironment: { enabled: false } } },
    trustReason: "Ansible Language Server runs local Ansible commands in WSL to resolve modules. Syntax checks and linting are disabled.",
  },
};

export function configuredWsl(profile, env, outsideExecutable) {
  if (process.platform !== "win32" || !env.SystemRoot) return undefined;
  const distro = env.ARMETIQ_WSL_DISTRO;
  const program = env[profile.wslEntry];
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(distro ?? "") || !program?.startsWith("/") || /[\x00-\x1f\x7f]/.test(program)) return undefined;
  const executable = outsideExecutable(win32.join(env.SystemRoot, "System32", "wsl.exe"));
  return executable ? { ...profile, executable, wsl: { distro, program } } : undefined;
}

export function wslMountPath(file) {
  const path = win32.normalize(file);
  if (!/^[a-z]:\\/i.test(path)) return undefined;
  return `/mnt/${path[0].toLowerCase()}/${path.slice(3).replaceAll("\\", "/")}`;
}

export function wslFilePath(uri, distro) {
  if (typeof uri !== "string" || !uri.startsWith("file://")) return undefined;
  try {
    // Phpactor emits raw paths containing spaces and #, rather than escaped file URIs.
    const path = fileURLToPath(uri.replaceAll("#", "%23").replaceAll("?", "%3F"), { windows: false });
    if (/[\\\x00-\x1f\x7f]/.test(path) || path.split("/").some((part) => part === ".." || part === ".")) return undefined;
    const drive = /^\/mnt\/([a-z])\/(.*)$/s.exec(path);
    return drive ? `${drive[1]}:\\${drive[2].replaceAll("/", "\\")}` : `\\\\wsl.localhost\\${distro}${path.replaceAll("/", "\\")}`;
  } catch {
    return undefined;
  }
}

export function prepareWsl(server, root, workspace, ansibleConfig) {
  const linuxRoot = wslMountPath(root);
  const linuxWorkspace = wslMountPath(workspace);
  if (!linuxRoot || !linuxWorkspace) return undefined;
  const { distro, program } = server.wsl;
  const toUri = (file) => pathToFileURL(wslMountPath(file), { windows: false }).href;
  return {
    ...server, wslRelay: true, rootUri: toUri(root), toUri, fromUri: (uri) => wslFilePath(uri, distro),
    args: ["--distribution", distro, "--cd", linuxRoot, "--exec", "/usr/bin/python3", "-I", "-c", relay,
      linuxWorkspace, linuxRoot, program, ansibleConfig ?? "", ...server.args],
  };
}

// WSL can leave Linux children running when the Windows relay exits. Own a process group
// and end it when the client input closes. Only stdout from the server reaches LSP.
const relay = `
import os, select, signal, stat, subprocess, sys
workspace, root, program, ansible_config, *args = sys.argv[1:]
workspace = os.path.realpath(workspace, strict=True)
root = os.path.realpath(root, strict=True)
if not os.path.samefile(root, os.getcwd()) or os.path.commonpath([root, workspace]) != workspace:
    sys.exit('WSL workspace does not match the Windows drive mount')
program = os.path.realpath(program, strict=True)
if os.path.commonpath([program, workspace]) == workspace or not stat.S_ISREG(os.stat(program).st_mode):
    sys.exit('WSL language server must be an installed executable outside the workspace')
if ansible_config:
    os.environ['ANSIBLE_CONFIG'] = ansible_config
    os.environ['ANSIBLE_NOCOLOR'] = '1'
child = subprocess.Popen([program, *args], stdin=subprocess.PIPE, start_new_session=True)
def stop(signum, frame):
    raise SystemExit(128 + signum)
signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGHUP, stop)
fd = child.stdin.fileno()
os.set_blocking(fd, False)
queue = bytearray()
try:
    while child.poll() is None:
        poll = select.poll()
        poll.register(0, select.POLLIN if len(queue) < 65536 else 0)
        poll.register(fd, select.POLLOUT if queue else 0)
        for channel, event in poll.poll(250):
            if event & (select.POLLERR | select.POLLHUP | select.POLLNVAL):
                raise SystemExit(0)
            if channel == 0 and event & select.POLLIN:
                data = os.read(0, 65536)
                if not data:
                    raise SystemExit(0)
                queue.extend(data)
            if channel == fd and event & select.POLLOUT and queue:
                del queue[:os.write(fd, queue)]
finally:
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(child.pid, sig)
        except ProcessLookupError:
            break
        if sig == signal.SIGTERM:
            try:
                child.wait(timeout=0.5)
            except subprocess.TimeoutExpired:
                pass
    child.wait()
sys.exit(child.returncode or 0)
`;
