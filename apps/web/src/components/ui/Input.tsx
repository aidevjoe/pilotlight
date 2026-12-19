import { forwardRef, type InputHTMLAttributes } from "react";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  size?: "md" | "sm";
  mono?: boolean;
  invalid?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { size = "md", mono = false, invalid, className = "", "aria-invalid": ariaInvalid, ...rest },
  ref,
) {
  const cls = ["pl-input", size === "sm" ? "pl-input--sm" : "", mono ? "mono" : "", className]
    .filter(Boolean)
    .join(" ");
  return <input ref={ref} className={cls} aria-invalid={invalid ? true : ariaInvalid} {...rest} />;
});
