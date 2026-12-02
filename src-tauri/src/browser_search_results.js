(() => {
  const results = [];
  const seen = new Set();
  const providerHost = (host) => /^([^.]+\.)*duckduckgo\.com\.?$/.test(host);
  const text = (element, limit) => (element?.textContent ?? '')
    .slice(0, limit * 2).replace(/\s+/g, ' ').trim().slice(0, limit).toWellFormed();

  function absoluteUrl(href) {
    if (!/^https?:\/\/[^/\\?#]/i.test(href) || /[\x00-\x20\\\x7f]/.test(href)) return null;
    try {
      const url = new URL(href);
      return url.username || url.password ? null : url;
    } catch {
      return null;
    }
  }

  function resultUrl(href) {
    if (!href || href.length > 8192) return null;
    const candidate = href.startsWith('//') ? `https:${href}`
      : href.startsWith('/l/?') ? `https://duckduckgo.com${href}` : href;
    let target = absoluteUrl(candidate);
    if (!target) return null;
    if (providerHost(target.hostname)) {
      if (target.protocol !== 'https:' || target.port || !/^(www\.)?duckduckgo\.com$/.test(target.hostname)
        || target.pathname !== '/l/') return null;
      const destinations = target.searchParams.getAll('uddg');
      if (destinations.length !== 1) return null;
      // URLSearchParams decodes once; a second pass would alter encoded target paths.
      target = absoluteUrl(destinations[0]);
    }
    if (!target || providerHost(target.hostname) || target.href.length > 2048) return null;
    return target.href;
  }

  // Requiring the organic layout keeps sponsored and other result modules out.
  for (const card of document.querySelectorAll('[data-layout="organic"] article[data-testid="result"]')) {
    const link = card.querySelector('a[data-testid="result-title-a"][href]');
    const title = text(link, 256);
    const url = resultUrl(link?.getAttribute('href'));
    if (!title || !url || seen.has(url)) continue;
    seen.add(url);
    results.push({ title, url, snippet: text(card.querySelector('[data-result="snippet"]'), 512) });
    if (results.length === 10) break;
  }
  return { results };
})()
