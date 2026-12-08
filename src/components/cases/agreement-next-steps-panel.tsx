import type { ReactNode } from "react";
import type { AgreementNextStep } from "@/lib/agreement-next-steps";

interface Props {
  /** Why every action below is disabled, or null when none is. */
  locked: string | null;
  /** Undefined or null when they could not be checked. */
  steps: AgreementNextStep[] | null | undefined;
  /** The button that fixes a message, if there is one. */
  action: (message: string) => ReactNode;
}

/** Sits above the action buttons: why they are off, and what to do about it. */
export function AgreementNextStepsPanel({ locked, steps, action }: Props) {
  if (!locked && !steps) return null;
  const items = [
    ...(locked ? [{ message: locked, neededFor: "Every action below" }] : []),
    ...(steps ?? []),
  ];
  return (
    <div className="rounded-md border p-3 text-sm">
      <p className="font-medium">{items.length ? "Steps to take" : "Ready to send, stamp or upload the signed copy."}</p>
      {!locked && items.length > 0 && <p className="text-muted-foreground">You can send it to the customer now.</p>}
      {items.length > 0 && (
        <ol className="mt-2 list-decimal space-y-3 pl-5">
          {items.map((item) => (
            <li key={item.message}>
              <span className="block text-xs text-muted-foreground">Needed for: {item.neededFor}</span>
              <span>{item.message}</span>
              {action(item.message)}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
