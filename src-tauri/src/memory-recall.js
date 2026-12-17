const contextCharacters = 800; // Approximate 200 tokens, excluding the message wrapper.
const ignored = new Set("a an and are as at be before by can could did do does for from give how i in is it its me of on or our please run should that the their them then this to try use we what when where which while will with would you your".split(" "));

function words(text) {
  const tokens = text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms = new Set();
  for (const word of tokens) {
    if (word.length <= 1 || ignored.has(word)) continue;
    const stem = word.length > 5 && word.endsWith("ing") ? word.slice(0, -3) : word;
    const singular = stem.length > 4 && /[^suia]s$/.test(stem) ? stem.slice(0, -1) : stem;
    terms.add(singular.replace(/ize$/, "iz"));
  }
  return terms;
}

// Match the memory store's identity rule without changing literal titles or cues that quote code.
const identity = (text) => /["'`]/.test(text) ? text : text.normalize("NFC").replace(/\p{Zs}+/gu, " ");

export function ambiguousBodies(notes) {
  const titles = new Map();
  const cues = new Map();
  const conflicts = new Set();
  function compare(index, key, body) {
    const first = index.get(key);
    if (first === undefined) index.set(key, body);
    else if (first !== body) {
      conflicts.add(first);
      conflicts.add(body);
    }
  }
  for (const { title, cue, body } of notes) {
    compare(titles, identity(title), body);
    compare(cues, identity(cue), body);
  }
  return conflicts;
}

function rankedNotes(notes, terms) {
  // Key conflicts by exact body so they also suppress aliases under other titles and cues.
  const conflicts = ambiguousBodies(notes);
  const ranked = [];
  for (const note of notes) {
    if (conflicts.has(note.body)) continue;
    const cues = words(`${note.title} ${note.cue}`);
    const body = words(note.body);
    let score = 0;
    let hits = 0;
    for (const term of terms) {
      const weight = cues.has(term) ? 2 : Number(body.has(term));
      score += weight;
      hits += Number(weight > 0);
    }
    // A title or cue must support the match; a single shared term is not enough.
    if (hits >= 2 && score > hits) ranked.push({ note, score });
  }
  return ranked.sort((a, b) => b.score - a.score);
}

function snippet(body, available) {
  if (body.length <= available) return body;
  const prefix = body.slice(0, available - 1).replace(/\p{Surrogate}$/u, "");
  const boundary = prefix.search(/\s+\S*$/u);
  return `${boundary >= available * 0.8 ? prefix.slice(0, boundary) : prefix}…`;
}

export function recallMemories(notes, query) {
  const terms = words(query);
  if (terms.size < 2) return [];
  const ranked = rankedNotes(notes, terms);
  if (ranked.length === 0) return [];
  const cutoff = ranked[0].score * 0.8;
  let remaining = contextCharacters;
  const matches = [];
  const included = new Set();
  for (const { note, score } of ranked) {
    if (score < cutoff) break;
    if (included.has(note.body)) continue;
    const available = remaining - note.title.length - 8;
    if (available < Math.min(80, note.body.length)) continue;
    const body = snippet(note.body, available);
    matches.push(body === note.body ? note : { ...note, body });
    included.add(note.body);
    remaining -= note.title.length + body.length + 8;
  }
  return matches;
}
