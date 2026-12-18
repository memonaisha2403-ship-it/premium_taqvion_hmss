import { forwardRef, type SelectHTMLAttributes } from 'react';

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  error?: string;
  options?: SelectOption[];
  placeholderOption?: string;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { label, error, options, placeholderOption, id, className = '', children, ...rest },
  ref
) {
  const selectId = id || rest.name;
  return (
    <div className="w-full">
      {label && (
        <label htmlFor={selectId} className="block text-xs font-semibold text-[#020B2D] mb-1.5">
          {label}
          {rest.required && <span className="text-red-600 ml-0.5">*</span>}
        </label>
      )}
      <select
        ref={ref}
        id={selectId}
        className={`hms-focus w-full min-h-[44px] lg:min-h-[40px] rounded-lg bg-white px-3 py-2 text-sm text-[#020B2D] border transition-colors ${
          error ? 'border-red-500' : 'border-slate-300 focus:border-[#020B2D]'
        } disabled:bg-slate-100 disabled:text-slate-500 ${className}`}
        {...rest}
      >
        {placeholderOption && <option value="">{placeholderOption}</option>}
        {options
          ? options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))
          : children}
      </select>
      {error && <p className="mt-1 text-xs text-red-600 font-medium">{error}</p>}
    </div>
  );
});
