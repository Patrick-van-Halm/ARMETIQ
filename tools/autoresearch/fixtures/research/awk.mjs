// Original operational variants of https://github.com/exercism/awk/tree/main/exercises/practice
export const awk = {
  "awk-rollout-table": {
    split: "dev", source: "tournament",
    request: "Generate the rollout standings from our deployment duel feed. Replayed events are inflating totals.",
    spec: `Duel feed v3: pipe-separated event id, left service, right service, outcome (L/R/=). An id may be retransmitted; the first occurrence wins, even if the replay changes its outcome. Ignore lines starting #. Award 3 to the winner or 1 each for a tie. Include zero scorers. Emit service|distinct games|points, descending points then ascending service in C locale. Names consist of lowercase ASCII letters.`,
    sample: ["1|api|web|L\n2|web|api|=\n", "api|2|4\nweb|2|1"],
    checks: [
      ["# retry\na|db|api|R\na|db|api|L\nb|web|db|L\n", "api|1|3\nweb|1|3\ndb|2|0"],
      ["p|a|x|=\nq|b|a|=\nr|x|b|R\n", "b|2|4\na|2|2\nx|2|1"],
    ],
    solution: `BEGIN { FS=OFS="|" }
function rank(i,a,j,b) { return a==b ? (i<j ? -1 : i>j) : b-a }
/^#/ || seen[$1]++ { next }
{ games[$2]++; games[$3]++; points[$2]+=($4=="L" ? 3 : $4=="="); points[$3]+=($4=="R" ? 3 : $4=="=") }
END { PROCINFO["sorted_in"]="rank"; for (s in points) print s,games[s],points[s] }`,
  },
  "awk-batch-index": {
    split: "dev", source: "etl",
    request: "Rebuild the routing index from the old alias registry. Aliases may be reassigned across batches.",
    spec: `Paragraphs (one or more blank lines between them) are independent batches. Each line is a zone then one or more aliases, separated by whitespace. Alias matching ignores ASCII case. A leading minus revokes an alias only if it currently belongs to that zone. A normal alias replaces any earlier binding. At each paragraph end print [batch N] (number from 1) then lowercase alias=zone in byte order. No blank output lines.`,
    sample: ["eu Mail WWW\nus www\n", "[batch 1]\nmail=eu\nwww=us"],
    checks: [
      ["a X y\nb x\na -X -y\n\n\nz B a\n", "[batch 1]\nx=b\n[batch 2]\na=z\nb=z"],
      ["east One -one\n\nwest A B c\nwest -b\neast -c\n", "[batch 1]\n[batch 2]\na=west\nc=west"],
    ],
    solution: `BEGIN { RS=""; FS="\\n"; PROCINFO["sorted_in"]="@ind_str_asc" }
{ delete routes
  for (i=1;i<=NF;i++) {
    n=split($i,a," ")
    for (j=2;j<=n;j++) {
      key=tolower(a[j]); revoke=sub(/^-/ ,"",key)
      if (!revoke) routes[key]=a[1]
      else if (key in routes && routes[key]==a[1]) delete routes[key]
    }
  }
  print "[batch " NR "]"; for (key in routes) print key "=" routes[key]
}`,
  },
  "awk-event-runs": {
    split: "holdout", source: "run-length-encoding",
    request: "Compress heartbeat logs for the legacy collector. It needs one stream per worker, even when events interleave.",
    spec: `Each line is worker, timestamp in whole seconds, state (space separated). Within each worker times never decrease. Extend a run only for identical state and a gap of at most 5 seconds from that worker's previous sample. Emit worker:start-end:state:count once per run, in order of run START in the input, not completion. Do not drop singletons.`,
    sample: ["db 1 up\ndb 5 up\ndb 6 down\n", "db:1-5:up:2\ndb:6-6:down:1"],
    checks: [
      ["a 1 ok\nb 2 ok\nb 3 bad\na 6 ok\na 11 ok\n", "a:1-11:ok:3\nb:2-2:ok:1\nb:3-3:bad:1"],
      ["w 0 a\nw 6 a\nw 6 a\nw 7 b\nx 9 a\n", "w:0-0:a:1\nw:6-6:a:2\nw:7-7:b:1\nx:9-9:a:1"],
    ],
    solution: `{ i=current[$1]
  if (!i || state[i]!=$3 || $2-last[i]>5) { i=current[$1]=++n; start[i]=$2; state[i]=$3; who[i]=$1 }
  last[i]=$2; count[i]++
}
END { for (i=1;i<=n;i++) print who[i] ":" start[i] "-" last[i] ":" state[i] ":" count[i] }`,
  },
  "awk-trace-search": {
    split: "holdout", source: "grep",
    request: "Find the first matching warning per trace in our quoted event export. Search strings can contain regex punctuation.",
    spec: `The first line is the literal ASCII search string. Subsequent lines contain three TAB-separated values: trace, severity, message. Messages can include more tabs. Search only the message, ignoring case. Severity must equal WARN. Output trace:line where line is the first matching physical input line (the search string is line 1). Emit in order of matches. No header.`,
    sample: ["retry\na\tINFO\tretry\na\tWARN\tRETRY soon\n", "a:3"],
    checks: [
      ["a.b\nz\tWARN\ta-b\ny\tWARN\tbad\tA.B\nz\tWARN\ta.b\ny\tWARN\ta.b\n", "y:3\nz:4"],
      ["[v2]\n[v2]\tWARN\tok\nb\tERROR\t[v2]\nb\tWARN\tx[V2]\n", "b:4"],
    ],
    solution: `BEGIN { FS="\\t" }
NR==1 { needle=tolower($0); next }
$2=="WARN" && !seen[$1] { text=$0; sub(/^[^\\t]*\\t[^\\t]*\\t/,"",text)
  if (index(tolower(text),needle)) { print $1 ":" NR; seen[$1]=1 }
}`,
  },
};
