import { cn } from "cn";
import { CircleAlert } from "lucide-react";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "./alert";
import { Button } from "./button";

/** A destructive shadcn Alert that pairs an error with its recovery action. */
export function InlineError({
  message,
  detail,
  action,
  compact = false,
  className,
}: {
  message: string;
  detail?: string | undefined;
  action?:
    | { label: string; onClick: () => void; disabled?: boolean | undefined }
    | undefined;
  compact?: boolean;
  className?: string;
}) {
  return (
    <Alert
      variant="destructive"
      className={cn(
        "border-destructive/35 bg-destructive/5 has-data-[slot=alert-action]:pr-2.5",
        className,
      )}
    >
      <CircleAlert aria-hidden="true" />
      <AlertTitle
        className={cn(
          "max-h-24 overflow-auto font-normal whitespace-pre-wrap wrap-anywhere",
          compact ? "text-xs leading-4" : "text-sm leading-5",
        )}
      >
        {message}
      </AlertTitle>
      {detail && (
        <AlertDescription className="col-start-2 text-xs leading-5 text-muted-foreground">
          {detail}
        </AlertDescription>
      )}
      {action && (
        <AlertAction className="static col-start-2 mt-1.5">
          <Button
            variant="outline"
            size="sm"
            disabled={action.disabled}
            onClick={action.onClick}
          >
            {action.label}
          </Button>
        </AlertAction>
      )}
    </Alert>
  );
}
