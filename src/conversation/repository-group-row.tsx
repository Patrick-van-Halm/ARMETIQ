import type { ExecutionRow } from "./stack-tool-execution";
import {
  attention,
  type DraftNext,
  RunDisclosure,
  SubagentStatusRow,
} from "./subagent-status-row";

/** Each repository's runs, in the order the repositories first appear. */
export function byRepository(rows: ExecutionRow[]) {
  const groups = new Map<string, ExecutionRow[]>();
  for (const row of rows) {
    const key = row.repoAddress ?? row.repo ?? row.id;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.entries()];
}

/** Show the most urgent run, preferring the latest assignment on ties. */
export function RepositoryGroupRow({
  rows,
  onDraftNext,
}: {
  rows: ExecutionRow[];
  onDraftNext?: DraftNext | undefined;
}) {
  const [lead, ...rest] = [...rows]
    .reverse()
    .sort(
      (a, b) =>
        attention(a) - attention(b) || Number(!!a.direct) - Number(!!b.direct),
    );
  if (!lead) return null;
  const previous = rest.filter((item) => !item.direct && attention(item) === 5);
  return (
    <SubagentStatusRow
      item={lead}
      onDraftNext={onDraftNext}
      operation={
        rest.find((item) => item.direct && attention(item) === 5)?.model
      }
    >
      {rest.map((item) =>
        attention(item) !== 5 ? (
          <SubagentStatusRow
            key={item.id}
            item={item}
            onDraftNext={onDraftNext}
            nested
          />
        ) : null,
      )}
      {previous.length > 0 && (
        <RunDisclosure label={`Previous runs (${previous.length})`}>
          {previous.map((item) => (
            <SubagentStatusRow key={item.id} item={item} nested />
          ))}
        </RunDisclosure>
      )}
    </SubagentStatusRow>
  );
}
