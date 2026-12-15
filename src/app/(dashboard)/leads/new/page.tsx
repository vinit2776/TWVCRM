"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LeadForm } from "@/components/leads/lead-form";
import { NewLeadMobileStep, ExistingLeadCard } from "@/components/leads/new-lead-mobile-step";
import { toast } from "sonner";
import type { CreateLeadInput } from "@/lib/validations";
import type { LeadPhoneMatch } from "@/lib/lead-duplicate";

export default function NewLeadPage() {
  const router = useRouter();
  // Step 1 checks the mobile number; the full form opens only once it is free.
  const [checkedMobile, setCheckedMobile] = useState<string | null>(null);
  const [editingMobile, setEditingMobile] = useState(true);
  // Set when the save is refused: the landline (or a lead made meanwhile) holds a number.
  const [saveMatch, setSaveMatch] = useState<LeadPhoneMatch | null>(null);

  const handleSubmit = async (data: CreateLeadInput) => {
    setSaveMatch(null);
    const res = await fetch("/api/leads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });

    if (!res.ok) {
      const err = await res.json();
      if (res.status === 409 && err.code === "duplicate_phone" && err.match) {
        setSaveMatch(err.match as LeadPhoneMatch);
        window.scrollTo({ top: 0, behavior: "smooth" });
        toast.error(err.error);
        // Handled: the card above the form shows the lead; nothing to throw.
        return;
      }
      toast.error(err.error || "Failed to create lead");
      throw new Error(err.error || "Failed to create lead");
    }

    const { data: lead } = await res.json();
    toast.success("Lead created successfully");
    router.push(`/leads/${lead.id}`);
  };

  return (
    <div className="max-w-4xl mx-auto">
      <h1 className="text-2xl font-bold mb-6">Create New Lead</h1>
      {editingMobile && (
        <NewLeadMobileStep
          initialMobile={checkedMobile ?? ""}
          onClear={(mobile) => {
            setCheckedMobile(mobile);
            setEditingMobile(false);
          }}
          onCancel={() => (checkedMobile === null ? router.back() : setEditingMobile(false))}
        />
      )}
      {/* Kept mounted while the number is changed, so nothing typed below is lost. */}
      {checkedMobile !== null && (
        <div className={editingMobile ? "hidden" : "space-y-6"}>
          {saveMatch && (
            <ExistingLeadCard
              match={saveMatch}
              onTryAnother={() => setSaveMatch(null)}
              tryAnotherLabel="Fix the numbers below"
            />
          )}
          <p className="text-sm text-muted-foreground">Step 2 of 2 · Lead details</p>
          <LeadForm
            checkedMobile={checkedMobile}
            onChangeMobile={() => {
              setSaveMatch(null);
              setEditingMobile(true);
            }}
            onSubmit={handleSubmit}
            onCancel={() => router.back()}
          />
        </div>
      )}
    </div>
  );
}
