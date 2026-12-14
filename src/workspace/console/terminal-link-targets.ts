const loopback =
  /(?<![\w./:@-])(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/?#),;"'`]|\s|$)(?::\d+)?(?:[/?#][^\s<>"'`]+)?/gi;
const fileLocations =
  /[("'`]((?:[a-z]:)?[\\/][^\r\n():"'`]+:\d+(?::\d+)?)(?=[)"'`])|(?:^|[\s("'`])((?:file:\/\/[^\s"'`]+|(?:[a-z]:)?[\p{L}\p{N}\w.@~+/\\%-]+(?:\.[\w-]+|[\\/][\w-]+)):\d+(?::\d+)?)(?=$|[\s),;"'`])/giu;

export function devUrls(text: string) {
  return Array.from(text.matchAll(loopback), (match) => {
    const label = match[0].replace(/[),.;]+$/, "");
    // Do not link the loopback prefix of a hostname, credential, or invalid port.
    if (
      !/[:/?#]/.test(label) ||
      /[\w.@:%-]/.test(text[match.index + match[0].length] ?? "")
    )
      return null;
    try {
      const url = new URL(
        /^https?:\/\//i.test(label) ? label : `http://${label}`,
      );
      if (
        !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
        url.username ||
        url.password
      )
        return null;
      return { label, index: match.index, url: url.href };
    } catch {
      return null;
    }
  }).filter((link) => link !== null);
}

export function terminalFileLocations(text: string) {
  return Array.from(text.matchAll(fileLocations)).flatMap((match) => {
    const label = match[1] ?? match[2];
    return label
      ? [{ label, index: match.index + match[0].length - label.length }]
      : [];
  });
}
