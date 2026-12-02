(() => {
  const tags = /^(a|b|blockquote|br|code|dd|del|div|dl|dt|em|h[1-6]|hr|i|img|li|ol|p|pre|s|section|strong|table|tbody|td|th|thead|tr|ul)$/;
  const skip = /^(aside|button|canvas|dialog|footer|form|iframe|input|nav|noscript|script|select|style|svg|template|textarea|video)$/;
  const root = document.body;
  const escape = (value) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const parts = [];
  let length = 0;
  let nodes = 0;
  let truncated = false;
  function append(text) {
    length += text.length;
    parts.push(text);
  }
  function visit(node, depth) {
    if (++nodes > 12_000 || length > 220_000 || depth > 80) {
      truncated = true;
      return;
    }
    if (node.nodeType === 3) {
      const text = node.data;
      const budget = Math.floor((220_000 - length) / 6);
      if (text.length > budget) truncated = true;
      append(escape(text.slice(0, budget)));
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.localName;
    if (skip.test(tag) || node.hidden) return;
    const keep = tags.test(tag);
    if (keep) {
      const href = tag === 'a' && /^https?:/i.test(node.href || '') ? node.href.slice(0, 2048) : '';
      const attr = href ? ` href="${escape(href)}"` : tag === 'img' ? ` alt="${escape((node.alt || '').slice(0, 512))}"` : '';
      append(`<${tag}${attr}>`);
      if (tag === 'br' || tag === 'hr' || tag === 'img') return;
    }
    for (let child = node.firstChild; child && !truncated; child = child.nextSibling) visit(child, depth + 1);
    if (keep) append(`</${tag}>`);
  }
  if (root) visit(root, 0);
  return { html: parts.join(''), truncated };
})()
