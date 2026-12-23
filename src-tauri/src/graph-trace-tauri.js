import { posix } from "node:path";

// Rust source is only inspected for explicit command declarations and literal handler lists.
// Keep strings and comments opaque so fixture text cannot create a registration.
function rustTokens(source) {
  const tokens = [];
  const pattern = /(?:(?:br|cr|r)(#*)"|\/\*|\/\/|(?:[bc])?"(?:\\[\s\S]|[^"\\])*"|b?'(?:\\(?:u\{[\da-fA-F_]+\}|x[\da-fA-F]{2}|[^\r\n])|[^'\\\r\n])'|[\p{ID_Start}_][\p{ID_Continue}]*|::|\s+|[^])/uy;
  let line = 1;
  let match;
  while ((match = pattern.exec(source))) {
    const [value, hashes] = match;
    if (hashes !== undefined) {
      const end = source.indexOf(`"${hashes}`, pattern.lastIndex);
      if (end < 0) break;
      pattern.lastIndex = end + hashes.length + 1;
    } else if (value === "//") {
      const end = source.indexOf("\n", pattern.lastIndex);
      pattern.lastIndex = end < 0 ? source.length : end;
    } else if (value === "/*") {
      const comments = /\/\*|\*\//g;
      comments.lastIndex = pattern.lastIndex;
      let depth = 1;
      for (let boundary; depth && (boundary = comments.exec(source));) depth += boundary[0] === "/*" ? 1 : -1;
      if (depth) break;
      pattern.lastIndex = comments.lastIndex;
    } else if (!/^\s/.test(value)) {
      tokens.push({ value, line, column: match.index - source.lastIndexOf("\n", match.index - 1) });
    }
    line += source.slice(match.index, pattern.lastIndex).split("\n").length - 1;
  }
  return tokens;
}

const commandAttribute = ["#", "[", "tauri", "::", "command", "]"];
const handlerMacro = [".", "invoke_handler", "(", "tauri", "::", "generate_handler", "!", "["];
const identifier = /^[\p{ID_Start}_][\p{ID_Continue}]*$/u;
const matches = (tokens, index, values) => values.every((value, offset) => tokens[index + offset]?.value === value);

function rustFacts(source, path) {
  const tokens = rustTokens(source);
  const commands = [];
  const modules = new Set();
  const registrations = [];
  let depth = 0;
  for (const [index, token] of tokens.entries()) {
    if (depth === 0 && token.value === "mod" && tokens[index + 2]?.value === ";" &&
        !matches(tokens, index - 6, ["#", "[", "path"])) modules.add(tokens[index + 1].value);
    if (depth === 0 && matches(tokens, index, commandAttribute)) {
      let start = index + commandAttribute.length;
      if (tokens[start]?.value === "pub") {
        start++;
        if (tokens[start]?.value === "(") {
          while (start < tokens.length && tokens[start].value !== ")") start++;
          start++;
        }
      }
      if (tokens[start]?.value === "async") start++;
      const name = tokens[start + 1];
      if (tokens[start]?.value === "fn" && name && identifier.test(name.value)) {
        commands.push({ path, name: name.value, line: name.line, column: name.column });
      }
    }
    if (matches(tokens, index, handlerMacro)) {
      let entry = [];
      for (let next = index + handlerMacro.length; next < tokens.length; next++) {
        const part = tokens[next];
        if (part.value === "," || part.value === "]") {
          if (entry.length && entry.every(({ value }, nth) => nth % 2 ? value === "::" : identifier.test(value)) && entry.length % 2) {
            registrations.push({ at: { path, line: entry[0].line, column: entry[0].column }, parts: entry.filter((_, nth) => nth % 2 === 0).map(({ value }) => value) });
          }
          if (part.value === "]") break;
          entry = [];
        } else entry.push(part);
      }
    }
    if (["{", "[", "("].includes(token.value)) depth++;
    if (["}", "]", ")"].includes(token.value)) depth--;
  }
  return { commands, modules, registrations };
}

export function tauriCommands(scope) {
  const cache = new Map();
  function facts(path) {
    if (!cache.has(path)) {
      const source = scope.read(path);
      cache.set(path, source === undefined ? undefined : rustFacts(source, path));
    }
    return cache.get(path);
  }
  let registry;
  function registrations() {
    if (registry) return registry;
    registry = new Map();
    for (const entry of scope.files) {
      if (!/(^|\/)src\/(main|lib)\.rs$/.test(entry) || !scope.files.has(posix.join(posix.dirname(entry), "../Cargo.toml"))) continue;
      for (const { at, parts } of facts(entry)?.registrations ?? []) {
        const name = parts.at(-1);
        let folder = posix.dirname(entry);
        let handler = entry;
        for (const mod of parts.slice(parts[0] === "crate" || parts[0] === "self" ? 1 : 0, -1)) {
          if (!facts(handler)?.modules.has(mod)) {
            handler = undefined;
            break;
          }
          folder = posix.join(folder, mod);
          const paths = [`${folder}.rs`, `${folder}/mod.rs`].filter((path) => scope.files.has(path));
          [handler] = paths.length === 1 ? paths : [];
          if (!handler) break;
        }
        const candidates = handler ? facts(handler)?.commands.filter((command) => command.name === name) : [];
        const bindings = registry.get(name) ?? [];
        if (candidates?.length === 1) bindings.push({ target: candidates[0], registration: at });
        else bindings.push({ registration: at });
        registry.set(name, bindings);
      }
    }
    return registry;
  }
  return {
    declarations: (path, name) => facts(path)?.commands.filter((command) => command.name === name) ?? [],
    resolve(name) {
      const bindings = registrations().get(name);
      return bindings?.length === 1 && bindings[0].target ? bindings[0] : undefined;
    },
  };
}
