import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import api, { describeError } from '../api';
import { parseTags } from '../format';
import { useWorkspace } from '../workspace';

export function TagSelect({ value, onChange, tags }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className="mc-select w-full">
      <option value="">All tags</option>
      {tags.map(({ tag }) => (
        <option key={tag} value={tag}>
          {tag}
        </option>
      ))}
    </select>
  );
}

/** A transaction's tags, edited as a comma-separated list. */
export function EditableTags({ tags, onSave, disabled }) {
  const [value, setValue] = useState(null); // null while not editing
  if (value !== null) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSave(parseTags(value));
          setValue(null);
        }}
        className="mt-1 flex items-center gap-2"
      >
        <input
          autoFocus
          aria-label="Tags, separated by commas"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setValue(null)}
          placeholder="trip, shared"
          className="mc-input w-full py-1 text-[11.5px]"
        />
        <button type="submit" className="font-body text-[11px] font-semibold text-green">
          Save
        </button>
      </form>
    );
  }
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {tags.map((t) => (
        <span key={t} className="mc-chip bg-blue-soft text-[10.5px] text-blue">
          {t}
        </span>
      ))}
      {!disabled && (
        <button onClick={() => setValue(tags.join(', '))} className="font-body text-[10.5px] text-charcoal-soft hover:underline">
          {tags.length > 0 ? 'Edit tags' : '+ Tag'}
        </button>
      )}
    </div>
  );
}

function TagRow({ tag, count, onChanged }) {
  const { canEdit } = useWorkspace();
  const [mode, setMode] = useState(null); // 'rename' | 'remove'
  const [name, setName] = useState(tag);
  const change = useMutation({
    mutationFn: async (to) => api.post('/api/transactions/tags/rename', { from: tag, to }),
    onSuccess: () => {
      setMode(null);
      onChanged();
    },
  });
  const link = 'font-body text-[11.5px] font-semibold hover:underline';
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-2 font-body text-[12.5px]">
      {mode === 'rename' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            change.mutate(name);
          }}
          className="flex items-center gap-3"
        >
          <input autoFocus required maxLength={40} aria-label={`New name for ${tag}`} value={name} onChange={(e) => setName(e.target.value)} className="mc-input py-1 text-[12px]" />
          <button type="submit" disabled={change.isPending} className={`${link} text-green`}>
            Save
          </button>
        </form>
      ) : (
        <span className="text-charcoal">
          {tag} <span className="text-charcoal-soft">({count})</span>
        </span>
      )}
      {change.error && <span className="text-negative">{describeError(change.error, 'That did not work.')}</span>}
      {canEdit && (
        <span className="flex gap-3">
          {mode === null ? (
            <>
              <button onClick={() => setMode('rename')} className={`${link} text-charcoal`}>
                Rename
              </button>
              <button onClick={() => setMode('remove')} className={`${link} text-negative`}>
                Remove
              </button>
            </>
          ) : (
            <>
              {mode === 'remove' && (
                <button onClick={() => change.mutate(null)} disabled={change.isPending} className={`${link} text-negative`}>
                  Remove from {count} transaction{count === 1 ? '' : 's'}
                </button>
              )}
              <button onClick={() => setMode(null)} className={`${link} text-charcoal-soft`}>
                Cancel
              </button>
            </>
          )}
        </span>
      )}
    </div>
  );
}

export function TagsPanel({ tags, onChanged }) {
  const [open, setOpen] = useState(false);
  if (tags.length === 0) return null;
  return (
    <div className="mc-card mb-6 p-5">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="font-body text-[12.5px] font-semibold text-charcoal">
        Tags ({tags.length}) {open ? '▾' : '▸'}
      </button>
      {open && (
        <div className="mt-3">
          <p className="mb-2 font-body text-[12px] text-charcoal-soft">Renaming a tag to one you already have merges the two.</p>
          {tags.map((t) => (
            <TagRow key={t.tag} {...t} onChanged={onChanged} />
          ))}
        </div>
      )}
    </div>
  );
}
