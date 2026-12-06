(() => {
  const boxes = /* inspect boxes */ [];
  const styleNames = [
    "font-family", "font-size", "font-weight", "line-height", "color",
    "background-color", "padding", "margin", "border-radius", "display",
    "width", "height",
  ];
  const clip = (value, limit) => value.slice(0, limit).toWellFormed();

  function pick({ x, y, width, height }) {
    const hit = document.elementFromPoint(x + width / 2, y + height / 2);
    if (!hit || !width || !height || Math.max(width, height) <= 8) return hit;

    for (let element = hit; element; element = element.parentElement) {
      const rect = element.getBoundingClientRect();
      const overlapX = Math.min(rect.right, x + width) - Math.max(rect.left, x);
      const overlapY = Math.min(rect.bottom, y + height) - Math.max(rect.top, y);
      if (overlapX > 0 && overlapY > 0 && overlapX * overlapY >= width * height * 0.9) {
        return element;
      }
    }
    return hit;
  }

  function selectorFor(element) {
    const id = element.id.length <= 128 && element.id ? `#${CSS.escape(element.id)}` : "";
    if (id && document.querySelectorAll(id).length === 1) return id;

    const path = [];
    for (let current = element; current && path.length < 5; current = current.parentElement) {
      if (current.localName.length > 128) break;
      const name = current.classList.item(0);
      const classSelector = name && name.length <= 64 ? `.${CSS.escape(name)}` : "";
      let index = 1;
      for (let sibling = current.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        if (sibling.localName === current.localName && sibling.namespaceURI === current.namespaceURI) {
          index++;
        }
      }
      path.unshift(`${CSS.escape(current.localName)}${classSelector}:nth-of-type(${index})`);
      const selector = path.join(" > ");
      if (document.querySelectorAll(selector).length === 1) return selector;
    }
    return path.join(" > ");
  }

  return boxes.map((box) => {
    const element = pick(box);
    if (!element) return null;
    const tag = element.localName;
    const html = element.outerHTML;
    const computed = getComputedStyle(element);
    const { x, y, width, height } = element.getBoundingClientRect();
    return {
      selector: selectorFor(element),
      tag: clip(tag, 128),
      text: clip((element.innerText ?? element.textContent ?? "").trim(), 300).trimEnd(),
      html: html.length > 2000 ? `${clip(html, 1999)}…` : clip(html, 2000),
      styles: Object.fromEntries(
        styleNames.map((name) => [name, clip(computed.getPropertyValue(name), 256)]),
      ),
      rect: { x, y, width, height },
    };
  });
})()
