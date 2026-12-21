"use client";

import { useEffect, useState } from "react";
import { DoorOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/providers/current-user-provider";
import { isGrantedRole, opensAllLocations } from "@/lib/door-open";
import { OpenDoorDialog } from "@/components/cosec/open-door-dialog";

/**
 * Top-bar "Open a door" button. Only people who can open doors see it: admin and IT by role,
 * floor managers once an admin has given them at least one location. The server checks again.
 */
export function OpenDoorButton() {
  const { user } = useCurrentUser();
  const role = user?.role;
  const [open, setOpen] = useState(false);
  const [hasGrant, setHasGrant] = useState(false);

  useEffect(() => {
    if (!isGrantedRole(role)) return;
    let cancelled = false;
    fetch("/api/cosec/openable-doors")
      .then((r) => r.json())
      .then((d) => { if (!cancelled) setHasGrant((d.doors ?? []).length > 0); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [role]);

  if (!opensAllLocations(role) && !hasGrant) return null;

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} title="Open a door">
        {/* Label from md up: between 640 and 768px (a phone on its side) it crowded the search box out */}
        <DoorOpen className="h-4 w-4 md:mr-1.5" />
        <span className="hidden md:inline">Open a door</span>
      </Button>
      <OpenDoorDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
