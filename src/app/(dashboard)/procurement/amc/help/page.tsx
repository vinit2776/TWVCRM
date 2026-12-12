"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { ACTION_ORDER, AMC_ACTIONS } from "@/lib/procurement/amc-what-happens";

const STORAGE_KEY = "amc-hide-what-happens";

export default function AmcButtonsHelpPage() {
  const [show, setShow] = useState(true);
  useEffect(() => { setShow(window.localStorage.getItem(STORAGE_KEY) !== "1"); }, []);
  const toggle = (next: boolean) => {
    setShow(next);
    if (next) window.localStorage.removeItem(STORAGE_KEY); else window.localStorage.setItem(STORAGE_KEY, "1");
  };

  return (
    <div className="space-y-4 max-w-4xl">
      <Link href="/procurement/amc" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="h-4 w-4" />Back to AMC
      </Link>
      <div>
        <h1 className="text-2xl font-semibold">What each AMC button does</h1>
        <p className="text-sm text-muted-foreground">Read this to learn the screens without pressing anything. Nothing here saves or changes data.</p>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={show} onChange={(e) => toggle(e.target.checked)} />
        Show a &quot;what happens&quot; box inside each form
      </label>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left">
            <tr>{["Button", "What it starts", "Where it goes", "Message", "If it is a mistake"].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {ACTION_ORDER.map((k) => {
              const a = AMC_ACTIONS[k];
              return (
                <tr key={k} className="border-t align-top">
                  <td className="px-3 py-2 font-medium">{a.button}</td>
                  <td className="px-3 py-2">{a.starts}</td>
                  <td className="px-3 py-2">{a.goesTo}</td>
                  <td className="px-3 py-2">{a.message}</td>
                  <td className="px-3 py-2">{a.undo}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
