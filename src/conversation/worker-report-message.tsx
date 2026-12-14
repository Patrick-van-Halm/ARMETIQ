import { ChevronRight } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Markdown } from "./lazy-markdown";
import type { WorkerReportText } from "./worker-report-text";

/** A worker's report that arrived as a user turn: one collapsed line, the full text on demand. */
export function WorkerReportMessage({ report }: { report: WorkerReportText }) {
  const first = report.body.split("\n").find((line) => line.trim()) ?? "";
  return (
    <Collapsible className="group/report min-w-0 border-l-2 border-primary/40 pl-2.5 text-xs">
      <CollapsibleTrigger
        aria-label={`Report from worker ${report.id}, ${report.outcome}`}
        className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-muted/60 focus-visible:-outline-offset-2"
      >
        <span className="shrink-0 font-medium">
          Report from worker {report.id}
        </span>
        <span className="shrink-0 text-muted-foreground">{report.outcome}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {first.replace(/`|\*\*/g, "")}
        </span>
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/report:rotate-90 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="px-2 pb-3">
          <Markdown text={report.body} className="leading-5" />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
