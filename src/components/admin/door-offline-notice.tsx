import { WifiOff } from "lucide-react";
import { doorState, type DoorHealthFields } from "@/lib/door-health";
import { formatDate } from "@/lib/utils";

/**
 * Shown on screens where someone changes a door's access. Renders nothing while
 * the door is reachable. People already enrolled can still use an offline door;
 * only changes made from the CRM wait.
 */
export function DoorOfflineNotice({ device, label, compact = false }: { device: DoorHealthFields; label?: string; compact?: boolean }) {
  if (doorState(device) !== "offline") return null;
  const since = device.offline_since ?? device.last_ping_at;
  const what = label ? `${label} is` : "This door is";
  if (compact) {
    return (
      <span className="text-red-600 font-medium flex items-center gap-1">
        <WifiOff size={12} /> Offline{since ? ` since ${formatDate(since)}` : ""}
      </span>
    );
  }
  return (
    <div role="status" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
      <p className="font-medium flex items-center gap-1.5">
        <WifiOff size={13} /> {what} offline{since ? ` since ${formatDate(since)}` : ""}
      </p>
      <p className="mt-0.5">
        People already enrolled can still open it. New enrollments, access changes and the open-door action will not reach it until it is back online.
      </p>
    </div>
  );
}
