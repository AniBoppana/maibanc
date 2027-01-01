/** A labelled control, as used across the app's forms. */
export function Field({ label, children, className = '' }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1.5 block font-body text-[11.5px] font-semibold uppercase tracking-wide text-charcoal-soft">
        {label}
      </span>
      {children}
    </label>
  );
}

export function ErrorNote({ children }) {
  if (!children) return null;
  return (
    <div role="alert" className="mb-4 rounded-xl border border-negative/30 bg-coral-soft p-3 font-body text-[12.5px] text-negative">
      {children}
    </div>
  );
}
