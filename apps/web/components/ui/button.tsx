import type { ButtonHTMLAttributes } from "react";

import { cx } from "./cx";

const VARIANT_CLASS = {
  primary: "btn-primary",
  secondary: "btn-outline-pill",
} as const;

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof VARIANT_CLASS;
  /** A write is in flight: disables the button and exposes aria-busy. */
  busy?: boolean;
};

/** Shared button over the existing `.btn-*` classes; `type` defaults to "button" so it never submits by accident. */
export function Button({ variant = "primary", busy = false, className, disabled, type = "button", ...props }: Props) {
  return <button type={type} className={cx(VARIANT_CLASS[variant], className)} disabled={disabled || busy} aria-busy={busy || undefined} {...props} />;
}
