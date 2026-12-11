(() => {
  const { mode = "locate", target, index, x, y, option, confirmed = false } = /* interaction target */ {};
  // Numbers from the latest list point at these elements until the next list.
  const key = Symbol.for("armetiq.browser-targets");
  const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
  // Never report what the user typed into fields; button-like inputs show their caption as value.
  const caption = (el) => (el.localName === "input" && /^(button|submit|reset)$/i.test(el.type) ? el.value : "");
  const name = (el) => clean(el.getAttribute("aria-label") || el.labels?.[0]?.innerText
    || (el.localName === "input" || el.isContentEditable ? "" : el.innerText)
    || caption(el) || el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("alt") || el.getAttribute("name"));
  const describe = (el) => {
    if (!el) return "the page";
    const text = name(el).slice(0, 80);
    return `<${el.localName}>${text ? ` "${text}"` : ""}`;
  };
  // Box in top-level viewport pixels, adding the offsets of same-origin frames.
  const rect = (el) => {
    const box = el.getBoundingClientRect();
    let left = box.left;
    let top = box.top;
    for (let view = el.ownerDocument.defaultView; view && view !== window; view = view.parent) {
      const frame = view.frameElement;
      if (!frame) break;
      const outer = frame.getBoundingClientRect();
      left += outer.left + frame.clientLeft;
      top += outer.top + frame.clientTop;
    }
    return { left, top, width: box.width, height: box.height, right: left + box.width, bottom: top + box.height };
  };
  // Outlines what the agent shows the user, then fades; it ignores the pointer so the page stays usable.
  const flash = (el) => {
    const box = rect(el);
    const ring = document.createElement("div");
    ring.style.cssText = `position:fixed;left:${box.left - 4}px;top:${box.top - 4}px;width:${box.width + 8}px;height:${box.height + 8}px;border:3px solid #22d3ee;border-radius:6px;pointer-events:none;z-index:2147483647;transition:opacity .4s`;
    document.documentElement.append(ring);
    setTimeout(() => {
      ring.style.opacity = "0";
      setTimeout(() => ring.remove(), 400);
    }, 3000);
  };
  const visible = (el) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && el.ownerDocument.defaultView.getComputedStyle(el).visibility !== "hidden";
  };
  // Like querySelectorAll, but also inside open shadow roots and same-origin frames.
  const deepAll = (selector) => {
    const found = [];
    let roots = 0;
    const visit = (root) => {
      if (++roots > 200) return;
      found.push(...root.querySelectorAll(selector));
      for (const host of root.querySelectorAll("*")) {
        if (host.shadowRoot) visit(host.shadowRoot);
        if (host.localName === "iframe" || host.localName === "frame") {
          try {
            if (host.contentDocument) visit(host.contentDocument);
          } catch {
            // Cross-origin frames stay closed; use screenshot coordinates there.
          }
        }
      }
    };
    visit(document);
    return found;
  };
  const deepQuery = (selector) => {
    try {
      return deepAll(selector)[0] ?? null;
    } catch {
      return null;
    }
  };
  const controls = () => deepAll('a[href],button,input:not([type=hidden]),select,textarea,summary,label,canvas,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=radio],[role=switch],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])')
    .filter(visible);
  const page = innerHeight;

  if (mode === "list") {
    const detail = (el) => {
      const tag = el.localName;
      const role = el.getAttribute("role");
      const label = name(el).slice(0, 80);
      let extra = "";
      if (/^(checkbox|radio)$/.test(el.type) || /^(checkbox|radio|switch)$/.test(role)) {
        extra = (el.checked || el.getAttribute("aria-checked") === "true") ? " checked" : " unchecked";
      } else if ((tag === "input" && !caption(el)) || tag === "textarea") {
        extra = el.value ? " (has text)" : " (empty)";
      } else if (tag === "select") {
        const options = [...el.options];
        extra = ` = ${JSON.stringify(clean(el.selectedOptions[0]?.text).slice(0, 40))}; options: ${options.slice(0, 12).map((o) => JSON.stringify(clean(o.text).slice(0, 40))).join(", ")}${options.length > 12 ? `, +${options.length - 12} more` : ""}`;
      } else if (tag === "a") {
        const href = el.getAttribute("href") ?? "";
        if (!/^javascript:/i.test(href)) extra = ` -> ${href.slice(0, 80)}`;
      } else if (tag === "canvas") {
        const box = el.getBoundingClientRect();
        extra = ` ${Math.round(box.width)}x${Math.round(box.height)}`;
      }
      if (el.disabled || el.getAttribute("aria-disabled") === "true") extra += " disabled";
      const type = tag === "input" ? ` type=${el.type}` : "";
      const where = el.ownerDocument !== document ? " in frame" : "";
      return `<${tag}${role ? ` role=${role}` : ""}${type}>${label ? ` "${label}"` : ""}${extra}${where}`;
    };
    const inView = controls()
      .map((el) => [el, rect(el)])
      .filter(([, box]) => box.bottom >= 0 && box.top <= innerHeight && box.right >= 0 && box.left <= innerWidth)
      // Reading order, so shadow and frame content sits where it appears.
      .sort(([, a], [, b]) => (Math.abs(a.top - b.top) < 4 ? a.left - b.left : a.top - b.top));
    const list = [];
    const lines = [];
    for (const [el] of inView) {
      // A label repeats its visible control, and nested elements often repeat their parent.
      if (el.localName === "label" && el.control && visible(el.control)) continue;
      const parent = list.findLast((other) => other.el.contains(el));
      if (parent && parent.name === name(el)) continue;
      list.push({ el, tag: el.localName, name: name(el) });
      lines.push(`[${list.length}] ${detail(el)}`);
      if (list.length >= 100) break;
    }
    window[key] = list;
    const below = Math.max(0, document.documentElement.scrollHeight - scrollY - innerHeight) / innerHeight;
    return {
      text: [
        `${(scrollY / innerHeight).toFixed(1)} pages above, ${below.toFixed(1)} pages below. Elements in view:`,
        ...(lines.length ? lines : ["None. Scroll or wait for the page to load."]),
      ].join("\n"),
    };
  }

  // Focus can sit inside shadow roots and same-origin frames.
  const focused = () => {
    let el = document.activeElement;
    for (let i = 0; i < 20 && el; i++) {
      let inner = null;
      try {
        inner = el.shadowRoot?.activeElement ?? el.contentDocument?.activeElement ?? null;
      } catch {
        // Cross-origin frame.
      }
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  };
  const signInFields = 'input[type=password],input[autocomplete~="current-password"],input[autocomplete~="new-password"],input[autocomplete~="one-time-code"]';
  const signInReason = (el) => {
    if (el?.matches?.(signInFields)) return `it uses the password or code field ${describe(el)}`;
    if (deepAll(signInFields).some(visible)) return "this page has a password or code field";
    const label = el?.matches?.('a,button,input,[role=button],[role=link],[role=menuitem]') ? name(el) : "";
    if (label.length <= 80 && /\b(sign|log)[\s-]?(in|on|up)\b|\blogin\b|\bcontinue with\b|\bauthori[sz]e\b/i.test(label)) {
      return `it activates ${describe(el)}`;
    }
    return "";
  };
  let el = null;
  let at = null;
  let healed = "";
  if (index != null) {
    const entry = window[key]?.[index - 1];
    el = entry?.el ?? null;
    if (entry && (!el.isConnected || !visible(el))) {
      // Pages often re-render a control; find the same one again by kind and name.
      const same = entry.name ? controls().filter((c) => c.localName === entry.tag && name(c) === entry.name) : [];
      el = same.length === 1 ? same[0] : null;
      healed = el ? " (found again after the page changed)" : "";
    }
    if (!el) {
      return { error: `Element [${index}] is no longer on the page. Read the page or take a screenshot to get current numbers.` };
    }
  } else if (target != null) {
    el = deepQuery(target);
    const found = controls();
    if (!el) {
      const wanted = clean(target).toLowerCase();
      const named = found.map((control) => [control, name(control).toLowerCase()])
        .filter(([, text]) => text.includes(wanted))
        .sort((a, b) => a[1].length - b[1].length);
      el = named.find(([, text]) => text === wanted)?.[0] ?? named[0]?.[0] ?? null;
    }
    if (!el || !visible(el)) {
      const options = [...new Set(found.map(name).filter(Boolean).map((text) => text.slice(0, 60)))].slice(0, 40);
      return {
        error: `No visible element matches ${JSON.stringify(String(target).slice(0, 200))}.${options.length ? ` Visible controls: ${options.map((text) => JSON.stringify(text)).join(", ")}` : ""}`,
      };
    }
  } else if (x != null) {
    const px = x / devicePixelRatio;
    const py = y / devicePixelRatio;
    if (px > innerWidth || py > innerHeight) {
      return { error: `That point is outside the ${Math.round(innerWidth * devicePixelRatio)}×${Math.round(innerHeight * devicePixelRatio)} screenshot.` };
    }
    el = document.elementFromPoint(px, py);
    at = { x: px, y: py, label: describe(el) };
  } else {
    el = focused();
    at = { x: innerWidth / 2, y: innerHeight / 2, label: "the page" };
  }
  // Sign-ins always need the user's explicit approval, so check before acting.
  if (!confirmed) {
    const reason = signInReason(el);
    if (reason) return { signIn: reason };
  }
  if (at) {
    if (mode === "show" && el) flash(el);
    return { ...at, page };
  }

  if (mode === "select") {
    if (el.localName !== "select") {
      return { error: `${describe(el)} is not a dropdown list. Click it to open it, then click the option.` };
    }
    const wanted = clean(option).toLowerCase();
    const options = [...el.options];
    const text = (o) => clean(o.text).toLowerCase();
    const match = options.find((o) => text(o) === wanted) ?? options.find((o) => text(o).includes(wanted));
    if (!match) {
      return { error: `No option matches ${JSON.stringify(String(option).slice(0, 200))}. Options: ${options.slice(0, 40).map((o) => JSON.stringify(clean(o.text).slice(0, 60))).join(", ")}` };
    }
    match.selected = true;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { x: 0, y: 0, label: `${JSON.stringify(clean(match.text).slice(0, 80))} in ${describe(el)}${healed}`, page };
  }
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  if (mode === "show") flash(el);
  const box = rect(el);
  return { x: box.left + box.width / 2, y: box.top + box.height / 2, label: `${describe(el)}${healed}`, page };
})()
