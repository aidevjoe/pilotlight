import { forwardRef, type SelectHTMLAttributes } from "react";

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> {
  size?: "md" | "sm";
  mono?: boolean;
  invalid?: boolean;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { size = "md", mono = false, invalid, className = "", "aria-invalid": ariaInvalid, ...rest },
  ref,
) {
  const cls = ["pl-select", size === "sm" ? "pl-select--sm" : "", mono ? "mono" : "", className]
    .filter(Boolean)
    .join(" ");
  return <select ref={ref} className={cls} aria-invalid={invalid ? true : ariaInvalid} {...rest} />;
});
