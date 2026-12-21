// Original operational variants of https://github.com/exercism/tcl/tree/main/exercises/practice
export const tcl = {
  "tcl-job-tree": {
    split: "dev", source: "flatten-array",
    request: "Convert nested release plans to the flat job list expected by our old runner. Preserve literal arguments.",
    spec: `Each input line is one Tcl list representing a node. A node is {job NAME}, {group CHILD ...}, or {skip CHILD}. The braces here denote list boundaries, not a literal extra wrapper around each line. Groups nest arbitrarily. Visit jobs depth first in source order. Never descend into skip. Print one name per line, preserving spaces and punctuation; suppress repeated names across all roots. Treat text as data, never evaluate it.`,
    sample: ["group {job lint} {job {unit tests}}\n", "lint\nunit tests"],
    checks: [
      ["group {group {job {QA EU}} {skip {job docs}}} {job build}\njob {QA EU}\njob docs\n", "QA EU\nbuild\ndocs"],
      ["group {job {[staging]}} {group} {job {$pool}} {job {[staging]}}\n", "[staging]\n$pool"],
    ],
    solution: `proc walk {node} {
  global seen
  switch -- [lindex $node 0] {
    group {foreach child [lrange $node 1 end] {walk $child}}
    job {
      set name [lindex $node 1]
      if {![info exists seen($name)]} {set seen($name) 1; puts $name}
    }
  }
}
while {[gets stdin node] >= 0} {walk $node}`,
  },
  "tcl-sensor-window": {
    split: "dev", source: "circular-buffer",
    request: "Repair a telemetry spool after a firmware change. Snapshots must not consume queued readings.",
    spec: `First line is the initial positive capacity. Remaining lines are Tcl lists. PUT value queues only if there is space. FORCE value replaces the oldest item if full. TAKE silently drops the oldest if present. SIZE n changes capacity, retaining the newest n items. SNAP prints the canonical Tcl list from oldest to newest, or a single dash for an empty queue. No other operations print anything.`,
    sample: ["2\nPUT 1\nPUT 2\nPUT 3\nSNAP\n", "1 2"],
    checks: [
      ["2\nTAKE\nSNAP\nFORCE {east 1}\nPUT b\nSNAP\nFORCE c\nSNAP\nTAKE\nSNAP\n", "-\n{east 1} b\nb c\nc"],
      ["3\nPUT a\nPUT b\nPUT c\nSIZE 1\nSNAP\nSIZE 2\nPUT d\nSNAP\nSNAP\n", "c\nc d\nc d"],
    ],
    solution: `gets stdin cap
set q {}
while {[gets stdin line] >= 0} {
  lassign $line op v
  switch -- $op {
    PUT {if {[llength $q] < $cap} {lappend q $v}}
    FORCE {lappend q $v}
    TAKE {set q [lrange $q 1 end]}
    SIZE {set cap $v}
    SNAP {if {[llength $q]} {puts [list {*}$q]} else {puts -}}
  }
  if {[llength $q] > $cap} {set q [lrange $q [expr {[llength $q]-$cap}] end]}
}`,
  },
  "tcl-budget-transfer": {
    split: "holdout", source: "bank-account",
    request: "Replay a queue of quota transfers after a scheduler crash without double-charging any tenant.",
    spec: `First line is a Tcl dictionary of tenant names and nonnegative balances. The rest are lists: transfer-id source destination amount. Accept only positive integer amounts between different known tenants with sufficient funds. Ignore a previously successful transfer-id; rejected transfers can be retried. Updates are atomic. Print name=balance in Tcl dictionary sort order (so node2 precedes node10). Tenant names can contain spaces.`,
    sample: ["qa 10 prod 0\nx qa prod 4\n", "prod=4\nqa=6"],
    checks: [
      ["node10 2 node2 8\nr node10 node2 4\ns node2 node10 4\nr node10 node2 4\nr node10 node2 1\n", "node2=8\nnode10=2"],
      ["{qa eu} 12 x 0\na x x 1\na {qa eu} unknown 2\na {qa eu} x -1\na {qa eu} x 5\n", "qa eu=7\nx=5"],
    ],
    solution: `gets stdin balances
while {[gets stdin txn] >= 0} {
  lassign $txn id src dst n
  if {[info exists seen($id)] || $src eq $dst || ![string is integer -strict $n] || $n <= 0} continue
  if {![dict exists $balances $src] || ![dict exists $balances $dst] || [dict get $balances $src] < $n} continue
  dict incr balances $src [expr {-$n}]
  dict incr balances $dst $n
  set seen($id) 1
}
foreach k [lsort -dictionary [dict keys $balances]] {puts "$k=[dict get $balances $k]"}`,
  },
  "tcl-config-scan": {
    split: "holdout", source: "matching-brackets",
    request: "Locate broken delimiters in a template export. Our editor expects an offset, not just valid or invalid.",
    spec: `Each line is an independent ASCII template, not Tcl code. Outside double quotes, pair (), [] and {} with correct nesting. Inside quotes ignore delimiters. A backslash escapes the next character everywhere. Print the 1-based position of the first unexpected or mismatched closer. If none, print the position of an unterminated opening quote, otherwise the most recent unclosed opener, or OK. A final lone backslash is literal.`,
    sample: ["a(b[c])\n([)]\n", "OK\n3"],
    checks: [
      ['a"[)]"{}\nabc\\]x\n{{x\n"oops\n', "OK\nOK\n2\n1"],
      ['(\\))\n{["x\n[abc}x\n]\\\n', "OK\n3\n5\n1"],
    ],
    solution: String.raw`proc scan {line} {
  set pairs [dict create ( ) \[ \] \{ \}]
  set stack {}; set quote 0; set escape 0; set i 0
  foreach c [split $line ""] {
    incr i
    if {$escape} {set escape 0; continue}
    if {$c eq "\\"} {set escape 1; continue}
    if {$c eq "\""} {set quote [expr {$quote ? 0 : $i}]; continue}
    if {$quote} continue
    if {[dict exists $pairs $c]} {
      lappend stack [list [dict get $pairs $c] $i]
    } elseif {$c in [dict values $pairs]} {
      if {[lindex $stack end 0] ne $c} {return $i}
      set stack [lrange $stack 0 end-1]
    }
  }
  if {$quote} {return $quote}
  if {[llength $stack]} {return [lindex $stack end 1]}
  return OK
}
while {[gets stdin line] >= 0} {puts [scan $line]}`,
  },
};
