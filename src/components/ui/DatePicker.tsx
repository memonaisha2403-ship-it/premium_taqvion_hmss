import { forwardRef, type InputHTMLAttributes } from 'react';
import { Calendar } from 'lucide-react';

interface DatePickerProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label?: string;
  error?: string;
}

export const DatePicker = forwardRef<HTMLInputElement, DatePickerProps>(function DatePicker(
  { label, error, id, className = '', ...rest },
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
      <div className="relative">
        <Calendar className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
        <input
          ref={ref}
          id={inputId}
          type="date"
          className={`hms-focus w-full min-h-[44px] lg:min-h-[40px] rounded-lg bg-white pl-9 pr-3 py-2 text-sm text-[#020B2D] tabular-nums border ${
            error ? 'border-red-500' : 'border-slate-300 focus:border-[#020B2D]'
          } ${className}`}
          {...rest}
        />
      </div>
      {error && <p className="mt-1 text-xs text-red-600 font-medium">{error}</p>}
    </div>
  );
});
