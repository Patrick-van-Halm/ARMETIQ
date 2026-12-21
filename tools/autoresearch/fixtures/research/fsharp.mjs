export const fsharp = {
  'fs-settlement-ledger': {
    split: 'dev',
    source: 'ledger',
    request: 'Build the nightly settlement report as solution.fsx using the settlement manual.',
    spec: `# Nightly settlement manual

The first stdin line is the number of journal entries. Read that many space-separated lines in order. Merchant codes and sale IDs are case-sensitive tokens of ASCII letters and digits. Sale IDs are globally unique across SALE entries. Amounts are positive integer cents (each at most 1,000,000); there are at most 100,000 entries.

- SALE id merchant amount opens a sale and adds the amount to that merchant's balance.
- REFUND id amount subtracts at most the sale's remaining balance. Excess is discarded; it is not carried to other sales or later entries.
- VOID id subtracts the sale's entire remaining balance. The sale stays recorded with zero remaining.
- REFUND and VOID for unknown IDs have no effect, even if a later entry opens that ID.

At close, report every merchant with at least one SALE, even if the balance is zero. Sort merchant codes by ascending ordinal order. Each output line is merchant balance fee payout (single spaces). Charge a 2.5% fee on the merchant's total remaining balance, rounded UP to a whole cent, with a fee of zero at a zero balance. Payout is balance minus fee. With no sales, print nothing.`,
    sample: [
      '6\nSALE A1 KITE 101\nSALE A2 KITE 40\nREFUND A1 1\nSALE B1 BIRD 200\nVOID B1\nREFUND A2 10\n',
      'BIRD 0 0 0\nKITE 130 4 126',
    ],
    checks: [
      [
        '9\nREFUND X 90\nVOID Y\nSALE X zoo 81\nSALE Y Alpha 79\nREFUND X 100\nREFUND X 9\nSALE Z zoo 1\nREFUND Y 39\nVOID X\n',
        'Alpha 40 1 39\nzoo 1 1 0',
      ],
      [
        '8\nSALE P A9 39\nSALE Q A9 1\nSALE R A2 83\nREFUND R 2\nSALE S A2 200\nVOID S\nREFUND S 1\nVOID Missing\n',
        'A2 81 3 78\nA9 40 1 39',
      ],
      ['2\nVOID Z\nREFUND Z 7\n', ''],
    ],
    solution: `open System
open System.Collections.Generic

let count = Console.ReadLine() |> int
let sales = Dictionary<string, string * int64>(StringComparer.Ordinal)
let balances = SortedDictionary<string, int64>(StringComparer.Ordinal)

let refund id amount =
    match sales.TryGetValue(id) with
    | true, (merchant, remaining) ->
        let debit = min amount remaining
        sales[id] <- (merchant, remaining - debit)
        balances[merchant] <- balances[merchant] - debit
    | false, _ -> ()

for _ in 1 .. count do
    match Console.ReadLine().Split(' ') with
    | [| "SALE"; id; merchant; value |] ->
        let amount = int64 value
        sales[id] <- (merchant, amount)
        let _, previous = balances.TryGetValue(merchant)
        balances[merchant] <- previous + amount
    | [| "REFUND"; id; value |] -> refund id (int64 value)
    | [| "VOID"; id |] -> refund id Int64.MaxValue
    | _ -> failwith "Invalid entry"

for KeyValue(merchant, balance) in balances do
    let fee = (balance + 39L) / 40L
    printfn "%s %d %d %d" merchant balance fee (balance - fee)
`,
  },
  'fs-aisle-robot': {
    split: 'dev',
    source: 'robot-simulator',
    request: 'Implement the warehouse robot replay command in solution.fsx using the controller manual.',
    spec: `# Warehouse robot controller

Input starts with 'width height blockedCount'. The next blockedCount lines provide blocked cell positions as 'x y'. Then read the starting pose as 'x y facing' and one line containing the command string (possibly empty). Width and height are 1 to 1000, and the command string contains at most 100,000 characters. Coordinates are zero-based; increasing x is east and increasing y is south. The start and blocked cells are in bounds, and the start is not blocked. Facing is N, E, S, or W.

Commands are processed from left to right. L and R turn the robot 90 degrees without moving. F attempts one step in the facing direction. B attempts one step in the opposite direction without changing facing. G attempts up to two consecutive forward steps. Any attempted step into a blocked cell or out of bounds adds one fault, leaves the robot where it is, and cancels the rest of that command only. In particular, if the second step of G fails, the first step is not undone. A failed movement never changes facing. Faults start at zero.

Print one line: 'x y facing faults', separated by single spaces.`,
    sample: ['4 3 1\n2 1\n0 1 E\nGFRF\n', '1 2 S 2'],
    checks: [
      ['3 4 1\n0 1\n0 0 N\nBGGRGBLLF\n', '0 0 W 3'],
      ['5 3 2\n2 1\n3 0\n4 1 W\nGBRFLGBB\n', '4 0 W 4'],
      ['1 1 0\n0 0 S\n\n', '0 0 S 0'],
    ],
    solution: `open System
open System.Collections.Generic

let readFields () = Console.ReadLine().Split(' ')
let header = readFields () |> Array.map int
let width, height, blockedCount = header[0], header[1], header[2]
let blocked = HashSet<int * int>()
for _ in 1 .. blockedCount do
    let cells = readFields () |> Array.map int
    blocked.Add((cells[0], cells[1])) |> ignore

let directions = "NESW"
let steps = [| (0, -1); (1, 0); (0, 1); (-1, 0) |]
let start = readFields ()
let mutable x = int start[0]
let mutable y = int start[1]
let mutable facing = directions.IndexOf(start[2])
let mutable faults = 0

let step direction =
    let dx, dy = steps[direction]
    let nx, ny = x + dx, y + dy
    if nx < 0 || nx >= width || ny < 0 || ny >= height || blocked.Contains((nx, ny)) then
        faults <- faults + 1
        false
    else
        x <- nx
        y <- ny
        true

for command in Console.ReadLine() do
    match command with
    | 'L' -> facing <- (facing + 3) % 4
    | 'R' -> facing <- (facing + 1) % 4
    | 'F' -> step facing |> ignore
    | 'B' -> step ((facing + 2) % 4) |> ignore
    | 'G' -> if step facing then step facing |> ignore
    | _ -> failwith "Invalid command"

printfn "%d %d %c %d" x y directions[facing] faults
`,
  },
  'fs-calibration-lookup': {
    split: 'holdout',
    source: 'binary-search',
    request: 'Implement the sensor calibration table lookup in solution.fsx using the registry guide.',
    spec: `# Sensor calibration registry

The first line is 'rowCount queryCount'. Read rowCount lines of 'reading label' followed by queryCount query lines. All fields are separated by single spaces. Reading and query values are signed integers in [-1000000000, 1000000000]. Labels are nonempty ASCII letters and digits. Each count is between 0 and 100000.

Rows appear in nondecreasing reading order. If a reading appears more than once, its last label supersedes all previous labels for that reading. Queries never modify the registry. Produce one output line per query in input order:

- PICK reading: use the registered reading with the smallest absolute difference. In a tie, prefer the larger registered reading. Print its reading and effective label separated by one space, or 'NONE' when there are no rows.
- COUNT low high: print the number of DISTINCT registered readings x with low <= x < high. Print 0 when high <= low.

Queries are frequent: index the effective readings once and use binary search rather than scanning the table on each query.`,
    sample: [
      '5 4\n-6 A\n0 B\n0 C\n4 D\n9 E\nPICK 2\nPICK 0\nCOUNT -6 4\nCOUNT 9 9\n',
      '4 D\n0 C\n2\n0',
    ],
    checks: [
      [
        '8 7\n-1000000000 a\n-8 b\n-8 c\n-4 d\n6 e\n6 f\n6 g\n1000000000 h\nPICK -1000000000\nPICK -6\nPICK 1\nPICK 999999999\nCOUNT -8 6\nCOUNT -7 1000000000\nCOUNT 6 7\n',
        '-1000000000 a\n-4 d\n6 g\n1000000000 h\n2\n2\n1',
      ],
      [
        '4 6\n-10 OLD\n-10 NEW\n20 FIRST\n20 LAST\nPICK -11\nPICK 21\nPICK 4\nPICK 5\nCOUNT 5 -10\nCOUNT 0 20\n',
        '-10 NEW\n20 LAST\n-10 NEW\n20 LAST\n0\n0',
      ],
      ['0 3\nPICK -3\nCOUNT -3 90\nCOUNT 9 0\n', 'NONE\n0\n0'],
    ],
    solution: `open System

let readFields () = Console.ReadLine().Split(' ')
let header = readFields () |> Array.map int
let rowCount, queryCount = header[0], header[1]
let rows = ResizeArray<int * string>()
for _ in 1 .. rowCount do
    let fields = readFields ()
    let reading, label = int fields[0], fields[1]
    let last = rows.Count - 1
    if last >= 0 && fst (rows[last]) = reading then
        rows[last] <- (reading, label)
    else
        rows.Add((reading, label))

let lowerBound value =
    let mutable lo, hi = 0, rows.Count
    while lo < hi do
        let middle = lo + (hi - lo) / 2
        if fst (rows[middle]) < value then lo <- middle + 1
        else hi <- middle
    lo

for _ in 1 .. queryCount do
    match readFields () with
    | [| "COUNT"; low; high |] ->
        let count = lowerBound (int high) - lowerBound (int low)
        printfn "%d" (max 0 count)
    | [| "PICK"; reading |] when rows.Count > 0 ->
        let value = int reading
        let right = lowerBound value
        let chosen =
            if right = 0 then 0
            elif right = rows.Count then right - 1
            elif value - fst (rows[right - 1]) < fst (rows[right]) - value then right - 1
            else right
        let result, label = rows[chosen]
        printfn "%d %s" result label
    | [| "PICK"; _ |] -> printfn "NONE"
    | _ -> failwith "Invalid query"
`,
  },
  'fs-dispatch-clock': {
    split: 'holdout',
    source: 'clock',
    request: 'Build the daily dispatch scheduling tool in solution.fsx using the depot clock manual.',
    spec: `# Depot dispatch clock

All clock times are local 24-hour HH:MM; every day is exactly 1440 minutes and the same quiet windows repeat every day. The first input line is 'windowCount requestCount' (up to 1440 windows and 100000 requests; either count may be zero). Read the quiet windows, one 'start end' pair per line, followed by requests, one 'time offset' pair per line. Fields are separated by single spaces. Offset is a signed whole number of minutes with magnitude at most 1000000000.

A quiet window prohibits dispatch at its start but permits dispatch at its end unless another window covers that minute. A window whose end is earlier than its start crosses midnight. Equal start and end mean an empty window, not a full day. Overlapping windows are combined by union.

For each request, treat its input time as being on day zero. Apply the offset first, which may take the time to a different day. If that resulting minute is quiet, advance minute by minute conceptually until a permitted minute, even across midnight. A permitted minute is used unchanged. Print 'day HH:MM', where day is the signed count relative to day zero (no '+' prefix), and HH and MM are zero-padded. Compute day so that one minute before day zero is '-1 23:59'. If no minute of the day is permitted, print 'CLOSED' for every request.`,
    sample: [
      '3 4\n23:57 00:03\n00:03 00:05\n12:00 12:00\n23:55 3\n00:00 -10\n12:00 0\n00:05 0\n',
      '1 00:05\n-1 23:50\n0 12:00\n0 00:05',
    ],
    checks: [
      [
        '3 6\n23:55 00:05\n00:03 00:11\n06:15 06:25\n00:02 -3\n06:14 1\n06:25 0\n00:11 -1440\n00:00 2890\n23:50 1440\n',
        '0 00:11\n0 06:25\n0 06:25\n-1 00:11\n2 00:11\n1 23:50',
      ],
      ['3 3\n19:00 06:30\n06:20 12:00\n12:00 19:01\n00:00 -1441\n08:30 17\n23:59 1\n', 'CLOSED\nCLOSED\nCLOSED'],
      ['0 3\n00:00 -1\n23:59 1441\n00:01 -2881\n', '-1 23:59\n2 00:00\n-2 00:00'],
    ],
    solution: `open System

let minutesPerDay = 1440
let positiveMod value = (value % minutesPerDay + minutesPerDay) % minutesPerDay
let readFields () = Console.ReadLine().Split(' ')
let parseTime (value: string) =
    let parts = value.Split(':') |> Array.map int
    parts[0] * 60 + parts[1]

let header = readFields () |> Array.map int
let windowCount, requestCount = header[0], header[1]
let quiet = Array.create minutesPerDay false
for _ in 1 .. windowCount do
    let fields = readFields () |> Array.map parseTime
    let duration = positiveMod (fields[1] - fields[0])
    for i in 0 .. duration - 1 do
        quiet[(fields[0] + i) % minutesPerDay] <- true

let delay = Array.zeroCreate minutesPerDay
let firstPermitted = quiet |> Array.tryFindIndex not
match firstPermitted with
| Some permitted ->
    let mutable wait = 0
    for i in permitted - 1 .. -1 .. permitted - minutesPerDay do
        let minute = positiveMod i
        wait <- if quiet[minute] then wait + 1 else 0
        delay[minute] <- wait
| None -> ()

for _ in 1 .. requestCount do
    let fields = readFields ()
    match firstPermitted with
    | None -> printfn "CLOSED"
    | Some _ ->
        let requested = parseTime fields[0] + int fields[1]
        let actual = requested + delay[positiveMod requested]
        let minute = positiveMod actual
        let day = (actual - minute) / minutesPerDay
        printfn "%d %02d:%02d" day (minute / 60) (minute % 60)
`,
  },
};
