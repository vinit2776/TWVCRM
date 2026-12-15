"use client";

import { useEffect, useState } from "react";
import { Info } from "lucide-react";
import { toast } from "sonner";
import { AMC_ACTIONS, type ActionKey } from "@/lib/procurement/amc-what-happens";

const STORAGE_KEY = "amc-hide-what-happens";

function useExplain(): [boolean, (show: boolean) => void] {
  const [show, setShow] = useState(true);
  useEffect(() => { setShow(window.localStorage.getItem(STORAGE_KEY) !== "1"); }, []);
  const update = (next: boolean) => {
    setShow(next);
    if (next) window.localStorage.removeItem(STORAGE_KEY); else window.localStorage.setItem(STORAGE_KEY, "1");
  };
  return [show, update];
}

/** Shown for everyone by default. A person can switch it off here and back on from the help page. */
export function WhatHappens({ action }: { action: ActionKey }) {
  const [show, setShow] = useExplain();
  const a = AMC_ACTIONS[action];
  if (!show) {
    return (
      <button type="button" onClick={() => setShow(true)} className="text-xs text-muted-foreground underline">
        What happens when I save?
      </button>
    );
  }
  const rows: Array<[string, string]> = [
    ["Starts", a.starts], ["Goes to", a.goesTo], ["Changes", a.changes],
    ["Does not touch", a.untouched], ["Message", a.message], ["If it is a mistake", a.undo],
  ];
  return (
    <div className="rounded-md border bg-muted/30 px-3 py-2 text-xs space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-medium text-sm"><Info className="h-3.5 w-3.5" />What happens when I save</span>
        <button type="button" onClick={() => setShow(false)} className="text-muted-foreground underline">Hide</button>
      </div>
      <dl className="grid grid-cols-[7.5rem_1fr] gap-x-2 gap-y-0.5">
        {rows.map(([k, v]) => (<div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd>{v}</dd></div>))}
      </dl>
    </div>
  );
}

/** Toast shown after a save: what was done and where to find it. */
export function showReceipt(text: string, poId: string) {
  toast.success(text, {
    description: "You can find it on the contract.",
    duration: 8000,
    action: { label: "Open contract", onClick: () => { window.location.href = `/procurement/orders/${poId}`; } },
  });
}
