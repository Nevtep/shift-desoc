import { forwardRef, type SelectHTMLAttributes } from "react";

import { cx } from "./cx";
import { CONTROL_CLASS } from "./input";

/** Shared select with the theme background/text set explicitly (SHI-239/240). */
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...props }, ref) {
  return (
    <select ref={ref} className={cx(CONTROL_CLASS, className)} {...props}>
      {children}
    </select>
  );
});
