import { cn } from "../../../lib/utils.js";
import { relativeTime } from "../../market-state/format.js";
import {
  dangerStatuses,
  infoStatuses,
  providerStatus,
  statusColor,
  statusLabel,
  successStatuses,
} from "./provider-status-info.js";

export function ProviderStatusDot({ status }) {
  const cls = successStatuses.has(status)
    ? "bg-success"
    : infoStatuses.has(status)
      ? "bg-info"
      : dangerStatuses.has(status)
        ? "bg-destructive"
        : "bg-warning";
  return <span aria-hidden="true" className={cn("inline-block h-1.5 w-1.5 rounded-full", cls)} />;
}

/** Status, when it was last checked, and one line on what the provider needs. */
export function ProviderStatusHeader({ provider, description }) {
  const status = providerStatus(provider);
  const checkedAt = provider.statusDetail?.checkedAt;
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <ProviderStatusDot status={status} />
        <span className={cn("text-xs font-medium", statusColor(status))}>
          {statusLabel(status)}
        </span>
        {checkedAt ? (
          <span className="text-[11px] text-muted-foreground">
            Checked {relativeTime(checkedAt)}
          </span>
        ) : null}
      </div>
      <p className="text-sm leading-5 text-muted-foreground">{description}</p>
    </div>
  );
}
