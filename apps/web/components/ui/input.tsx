import { forwardRef, type InputHTMLAttributes } from "react";

import { cx } from "./cx";

export const CONTROL_CLASS =
  "w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground transition-colors placeholder:text-muted-foreground hover:border-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-60";

/** Shared text input: carries the theme background/text itself so it never depends on the global cascade (SHI-239/240). */
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...props }, ref) {
  return <input ref={ref} className={cx(CONTROL_CLASS, className)} {...props} />;
});
