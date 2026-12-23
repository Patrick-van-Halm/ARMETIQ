// A lexical fallback for grep snippets, not a language parser. Mask literals and comments
// without moving offsets so each match starts in code and can retain its own location.
const lexeme = /(?:\b(?:br|r)(#+)"[\s\S]*?"\1)|(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$))|["'`]|\/\*|<!--|\/\/[^\n]*|#[ \t][^\n]*/g;

export function contractCode(source) {
  let masked = "";
  let end = 0;
  for (const match of source.matchAll(lexeme)) {
    const start = match.index;
    if (start < end) continue;
    masked += source.slice(end, start);
    const marker = match[0];
    if (marker === "/*" || marker === "<!--") {
      const close = marker === "/*" ? "*/" : "-->";
      const stop = source.indexOf(close, start + marker.length);
      end = stop < 0 ? source.length : stop + close.length;
    } else if (marker === '"' || marker === "'" || marker === "`") {
      end = start + 1;
      for (; end < source.length; end++) {
        if (source[end] === marker) { end++; break; }
        if (source[end] === "\\") end++;
        else if (source[end] === "\n" && marker !== "`") break;
      }
      end = Math.min(end, source.length);
    } else end = start + marker.length;
    masked += source.slice(start, end).replace(/[^\n]/g, " ");
  }
  return masked + source.slice(end);
}

const matching = { "(": ")", "{": "}", "[": "]" };
export function boundary(code, start, end = code.length) {
  const stack = [];
  for (let i = start; i < end; i++) {
    const char = code[i];
    if (Object.hasOwn(matching, char)) stack.push(matching[char]);
    else if (char === ")" || char === "}" || char === "]") {
      if (stack.pop() !== char) break;
      if (!stack.length) return i;
    }
  }
  return -1;
}

// Rust cfg(test) regions are found on the matching marker lines as well as in full source.
export function withoutRustTests(code) {
  const regions = /#\s*\[\s*(?:cfg\s*\(\s*test\s*\)|(?:\w+::)*test)\s*\]/g;
  let previous = 0;
  let kept = "";
  for (const { index, 0: marker } of code.matchAll(regions)) {
    if (index < previous) continue;
    const start = code.indexOf("{", index + marker.length);
    const stop = start === -1 ? -1 : boundary(code, start);
    const end = stop < 0 ? code.length : stop + 1;
    kept += code.slice(previous, index) + code.slice(index, end).replace(/[^\n]/g, " ");
    previous = end;
  }
  return kept + code.slice(previous);
}
