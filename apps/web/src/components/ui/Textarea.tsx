import { forwardRef, type TextareaHTMLAttributes } from "react";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  mono?: boolean;
  invalid?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { mono = false, invalid, className = "", "aria-invalid": ariaInvalid, ...rest },
  ref,
) {
  const cls = ["pl-textarea", mono ? "mono" : "", className].filter(Boolean).join(" ");
  return (
    <textarea ref={ref} className={cls} aria-invalid={invalid ? true : ariaInvalid} {...rest} />
  );
});
