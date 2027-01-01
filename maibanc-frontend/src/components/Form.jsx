/** A labelled control, as used across the app's forms. */
export function Field({ label, children, className = '' }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1.5 block font-body text-[12px] font-semibold uppercase tracking-wide text-charcoal-soft">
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

/** A small text button, for the less common actions on a card. */
export function LinkButton({ tone = 'text-charcoal', className = '', ...props }) {
  return <button type="button" className={`font-body text-[12px] font-semibold hover:underline disabled:opacity-50 ${tone} ${className}`} {...props} />;
}

/** A page's title, its one-line explanation, and its main actions. */
export function PageHeader({ title, children, actions }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="mb-1 font-display text-2xl font-bold text-charcoal">{title}</h1>
        <p className="max-w-xl font-body text-[13.5px] text-charcoal-soft">{children}</p>
      </div>
      {actions && <div className="no-print flex flex-wrap items-center gap-3">{actions}</div>}
    </div>
  );
}

/** Buttons that switch between views of one page. */
export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="no-print mb-6 flex flex-wrap gap-2">
      {tabs.map(([id, label]) => (
        <button
          key={id}
          aria-pressed={value === id}
          onClick={() => onChange(id)}
          className={`rounded-full px-4 py-2 font-body text-[12.5px] font-semibold transition-colors ${
            value === id ? 'bg-charcoal text-white' : 'border border-line bg-card text-charcoal-soft hover:text-charcoal'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Something worth checking, above the figures it affects. */
export function Notice({ children }) {
  return <div className="no-print mb-4 rounded-xl border border-gold/40 bg-gold-soft p-4 font-body text-[13px] text-charcoal">{children}</div>;
}

const BASES = { cash: 'Cash: when money moves', accrual: 'Accrual: when billed' };
export function BasisField({ value, onChange }) {
  return (
    <Field label="Basis">
      <select value={value} onChange={(e) => onChange(e.target.value)} className="mc-select">
        {Object.entries(BASES).map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </Field>
  );
}
