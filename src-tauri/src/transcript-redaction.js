const replacement = "REDACTED";
const credentialNames = "authorization|proxy-authorization|x-api-key|x-goog-api-key|api-key";
const cookieNames = "cookie|set-cookie";
const authNames = `${credentialNames}|${cookieNames}`;
const authName = new RegExp(`^(?:${authNames})$`, "i");
const jsonString = String.raw`"(?:\\.|[^"\\])*"`;
const jsonValue = String.raw`${jsonString}|\[\s*(?:${jsonString}(?:\s*,\s*${jsonString})*)?\s*\]`;
const jsonHeader = new RegExp(String.raw`("(?:${authNames})"\s*:\s*)(${jsonValue})`, "gi");
const jsonTuple = new RegExp(String.raw`(\[\s*"(?:${authNames})"\s*,\s*)(${jsonValue})(?=\s*\])`, "gi");
const quotedValue = String.raw`"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'`;
const token = String.raw`(?:${quotedValue}|[^\s"'<>()[\]{}\x60;])+`;
// Cookie pairs are semicolon-separated; for other headers a semicolon ends the field.
const nextToken = String.raw`[ \t]+(?![\w.-]+[ \t]*[:=])`;
const header = (names, separator) => new RegExp(String.raw`(^|[^\w"'-])((?:${names})[ \t]*:[ \t]*)(${token}(?:(?:${separator})${token})*)`, "gim");
const textHeader = header(credentialNames, nextToken);
const cookieHeader = header(cookieNames, String.raw`;[ \t]*|${nextToken}`);
const quotedHeader = new RegExp(`^(?:${quotedValue})$`);
const signedParams = new Set([
  "sig", "signature", // Azure SAS and legacy/custom signers
  "x-amz-signature", "x-amz-credential", "x-amz-security-token", "awsaccesskeyid",
  "x-goog-signature", "x-goog-credential", "x-goog-security-token", "googleaccessid",
  "access_token", "id_token", "token", "api_key",
]);

function signedParam(key) {
  try {
    return signedParams.has(decodeURIComponent(key).toLowerCase());
  } catch {
    return false;
  }
}

function redactJsonHeader(_match, prefix, value) {
  return `${prefix}${value.startsWith("[") ? '["REDACTED"]' : '"REDACTED"'}`;
}

function redactQueryParam(match, delimiter, key, value) {
  if (!signedParam(key)) return match;
  const trailing = value.match(/\)+$/)?.[0] ?? "";
  // Keep closing Markdown parentheses, not balanced parentheses in the URL.
  let balance = 0;
  for (const char of value.slice(0, value.length - trailing.length)) {
    if (char === "(") balance++;
    else if (char === ")" && balance) balance--;
  }
  return `${delimiter}${key}=${replacement}${trailing.slice(balance)}`;
}

function redactTextHeader(_match, boundary, name, value) {
  const quote = quotedHeader.test(value) ? value[0] : "";
  return `${boundary}${name}${quote}${replacement}${quote}`;
}

// Keep the destination, ordinary parameters, and markdown/HTML around the link.
export function redactTranscriptText(text) {
  return text.replace(/([?&](?:amp;)?)([\w.%~-]+)=([^\s&#"'<>[\]{}\\\x60]+)/gi, redactQueryParam)
    .replace(jsonHeader, redactJsonHeader)
    .replace(jsonTuple, redactJsonHeader)
    .replace(cookieHeader, redactTextHeader)
    .replace(textHeader, redactTextHeader);
}

// Tool result data is JSON-shaped. Preserve untouched branches and don't mutate the live result.
export function redactTranscriptValue(value) {
  if (typeof value === "string") return redactTranscriptText(value);
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    if (value.length === 2 && typeof value[0] === "string" && authName.test(value[0])) {
      return value[1] === replacement ? value : [value[0], replacement];
    }
    const items = value.map(redactTranscriptValue);
    return items.some((item, index) => !Object.is(item, value[index])) ? items : value;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  let redacted = value;
  for (const [key, entry] of Object.entries(value)) {
    const next = authName.test(key) ? replacement : redactTranscriptValue(entry);
    if (!Object.is(entry, next)) {
      if (redacted === value) redacted = { ...value };
      redacted[key] = next;
    }
  }
  return redacted;
}

export function registerTranscriptRedaction(pi) {
  pi.on("tool_result", ({ content, details, structuredContent }) => {
    const clean = redactTranscriptValue({ content, details, structuredContent });
    if (clean.content !== content || clean.details !== details || clean.structuredContent !== structuredContent) {
      // Pi drops structuredContent if content changes without an explicit replacement.
      return clean;
    }
  });
  // Catch final tool messages, including errors that bypass tool_result.
  pi.on("message_end", ({ message }) => {
    if (message.role !== "toolResult") return;
    const clean = redactTranscriptValue(message);
    if (clean !== message) return { message: clean };
  });
}
