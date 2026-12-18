import { forwardRef, type InputHTMLAttributes, type TextareaHTMLAttributes } from 'react';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, error, hint, id, className = '', ...rest },
  ref
) {
  const inputId = id || rest.name;
  return (
    <div className="w-full">
      {label && (
        <label htmlFor={inputId} className="block text-xs font-semibold text-[#020B2D] mb-1.5">
          {label}
          {rest.required && <span className="text-red-600 ml-0.5">*</span>}
        </label>
      )}
      <input
        ref={ref}
        id={inputId}
        className={`hms-focus w-full min-h-[44px] lg:min-h-[40px] rounded-lg bg-white px-3 py-2 text-sm text-[#020B2D] placeholder:text-slate-400 border transition-colors ${
          error
            ? 'border-red-500 focus:border-red-600'
            : 'border-slate-300 focus:border-[#020B2D]'
        } disabled:bg-slate-100 disabled:text-slate-500 ${className}`}
        {...rest}
      />
      {error && <p className="mt-1 text-xs text-red-600 font-medium">{error}</p>}
      {!error && hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
});

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, error, hint, id, className = '', ...rest },
  ref
) {
  const inputId = id || rest.name;
  return (
    <div className="w-full">
      {label && (
        <label htmlFor={inputId} className="block text-xs font-semibold text-[#020B2D] mb-1.5">
          {label}
          {rest.required && <span className="text-red-600 ml-0.5">*</span>}
        </label>
      )}
      <textarea
        ref={ref}
        id={inputId}
        className={`hms-focus w-full rounded-lg bg-white px-3 py-2 text-sm text-[#020B2D] placeholder:text-slate-400 border transition-colors ${
          error ? 'border-red-500' : 'border-slate-300 focus:border-[#020B2D]'
        } ${className}`}
        {...rest}
      />
      {error && <p className="mt-1 text-xs text-red-600 font-medium">{error}</p>}
      {!error && hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
});
