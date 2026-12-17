"use client";

import { useState } from "react";
import { formatUnits } from "viem";

import { Input } from "../ui/input";

export type PositionGrantEditorProps = {
  roleTypeId: string;
  /** Current grant in wei (decimal string); absent or "0" means none. */
  current?: string;
  disabled: boolean;
  saveLabel: string;
  hint: string;
  onSave: (roleTypeId: string, tokens: string) => void;
};

/** One position type's membership grant, edited in whole tokens (the contract stores wei). */
export function PositionGrantEditor({ roleTypeId, current, disabled, saveLabel, hint, onSave }: PositionGrantEditorProps) {
  const initial = formatUnits(BigInt(current ?? "0"), 18);
  const [tokens, setTokens] = useState(initial);

  return (
    <div className="flex items-center gap-2" title={hint}>
      <Input
        aria-label={`membership-grant-${roleTypeId}`}
        className="h-9 w-28 rounded-xl border border-border bg-background px-2 text-sm"
        value={tokens}
        onChange={(e) => setTokens(e.target.value)}
        inputMode="decimal"
      />
      <button type="button" className="btn-outline text-xs" disabled={disabled} onClick={() => onSave(roleTypeId, tokens)}>
        {saveLabel}
      </button>
    </div>
  );
}
