function literalOpening(raw, index, char, { heredoc, hereString, rawCpp, backtick, doubleSingle, triple, quotedLines }) {
  const here = char === "<" ? heredoc?.exec(raw.slice(index))?.[1] : undefined;
  const psHere = char === "@" && hereString ? /^@(["'])\s*$/.exec(raw.slice(index))?.[1] : undefined;
  if (here || psHere) {
    const closingLine = here ? new RegExp(`^\\s*${here};?\\s*$`) : new RegExp(`^${psHere}@\\s*$`);
    return { closingLine, length: raw.length - index };
  }
  const cpp = char === "R" && rawCpp ? /^R"([\w!#%+,.-]{0,16})\(/.exec(raw.slice(index)) : undefined;
  if (!cpp && char !== '"' && char !== "'" && !(backtick && char === "`")) return undefined;
  const multi = doubleSingle && raw.startsWith("''", index) ? "''" :
    triple && raw.startsWith(char.repeat(3), index) ? char.repeat(3) : undefined;
  const open = cpp?.[0] ?? multi ?? char;
  return { length: open.length, end: cpp ? `)${cpp[1]}"` : open, multiline: Boolean(cpp || multi || quotedLines || char === "`") };
}

// Python import syntax contains no string literals. Feed every source line (or
// native boundary marker) through the same file-scoped mask before matching.
export function pythonImportMask(file) {
  if (/\.pyi?$/.test(file)) return importMask({ line: ["#"], triple: true });
}

// An offset-preserving mask for the literal import patterns, not a language parser.
// Keep state across the entire file so sparse import hits cannot activate a comment.
export function importMask(options) {
  const { line, block, lineBlock, nestedBlock, php, splice, lua } = options;
  let end = "";
  let multiline = false;
  let comment = false;
  let depth = 0;
  let closingLine;
  let phpCode = !php;
  let continued = false;
  return (raw) => {
    if (continued) {
      continued = raw.endsWith("\\");
      return { text: "", code: "" };
    }
    if (closingLine) {
      if (closingLine.test(raw)) closingLine = undefined;
      return { text: "", code: "" };
    }
    if (lineBlock?.[0].test(raw)) {
      closingLine = lineBlock[1];
      return { text: "", code: "" };
    }
    let index = 0;
    let text = "";
    let code = "";
    const append = (length, keepText = true, keepCode = true) => {
      const part = raw.slice(index, index + length);
      const space = " ".repeat(part.length);
      text += keepText ? part : space;
      code += keepCode ? part : space;
      index += length;
    };
    while (index < raw.length) {
      const char = raw.charAt(index);
      const luaOpen = lua && !end && (char === "[" || raw.startsWith("--[", index))
        ? /^(--)?\[(=*)\[/.exec(raw.slice(index)) : null;
      if (!phpCode) {
        const tail = raw.slice(index);
        const tag = /<\?(?:php(?=\s|$)|=)/i.exec(tail);
        append(tag ? tag.index + tag[0].length : tail.length, false, false);
        phpCode = Boolean(tag);
      } else if (end) {
        if (comment && nestedBlock && raw.startsWith(block[0], index)) {
          depth++;
          append(block[0].length, false, false);
        } else if (end === "''" && (raw.startsWith("'''", index) || raw.startsWith("''${", index))) {
          append(3, true, false);
        } else if (raw.startsWith(end, index)) {
          append(end.length, !comment, false);
          if (!comment || --depth === 0) end = "";
        } else {
          append(!comment && char === "\\" && index + 1 < raw.length ? 2 : 1, !comment, false);
        }
      } else if (block && raw.startsWith(block[0], index)) {
        end = block[1];
        depth = 1;
        comment = true;
        multiline = true;
        append(block[0].length, false, false);
      } else if (php && raw.startsWith("?>", index)) {
        append(2, false, false);
        phpCode = false;
      } else if (luaOpen) {
        comment = Boolean(luaOpen[1]);
        depth = 1;
        multiline = true;
        end = `]${luaOpen[2]}]`;
        append(luaOpen[0].length, !comment, false);
      } else if (line?.some((prefix) => raw.startsWith(prefix, index))) {
        const close = php ? raw.indexOf("?>", index) : -1;
        append((close === -1 ? raw.length : close) - index, false, false);
        continued = splice && raw.endsWith("\\");
      } else {
        const opening = literalOpening(raw, index, char, options);
        if (opening?.closingLine) {
          closingLine = opening.closingLine;
          append(opening.length, false, false);
        } else if (opening) {
          ({ end, multiline } = opening);
          comment = false;
          append(opening.length, true, false);
        } else append(1);
      }
    }
    if (end && !multiline && !raw.endsWith("\\")) end = "";
    return { text, code };
  };
}
