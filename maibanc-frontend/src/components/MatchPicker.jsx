import { useQuery } from '@tanstack/react-query';
import api from '../api';
import { formatDay, formatMoney } from '../format';

/** Lets the user pick the bank transaction that a payment is. `url` lists the candidates. */
export default function MatchPicker({ url, onPick, pending }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['matches', url],
    queryFn: async () => (await api.get(url)).data.matches,
    staleTime: 0,
  });
  const note = 'font-body text-[12.5px] text-charcoal-soft';
  if (isLoading) return <p className={note}>Looking through your transactions…</p>;
  if (error) return <p className={note}>Couldn't load your transactions.</p>;
  if (data.length === 0) return <p className={note}>No bank transaction fits yet. Record the payment now and match it when it arrives.</p>;
  return (
    <ul className="max-h-72 overflow-y-auto rounded-xl border border-line">
      {data.map((t) => (
        <li key={t.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-2.5 font-body text-[12.5px] last:border-0">
          <span className="min-w-0 break-words text-charcoal">
            {t.name}
            {t.likely && <span className="mc-chip ml-2 bg-green-soft text-green">Likely</span>}
            <span className="block text-[11.5px] text-charcoal-soft">
              {formatDay(t.date)}, {t.account}
            </span>
          </span>
          <span className="flex items-center gap-4">
            <span className="mc-tnum text-charcoal">
              {formatMoney(t.amount)}
              {t.left !== t.amount && <span className="block text-[11.5px] text-charcoal-soft">{formatMoney(t.left)} unmatched</span>}
            </span>
            <button type="button" disabled={pending} onClick={() => onPick(t)} className="font-semibold text-green hover:underline disabled:opacity-50">
              This one
            </button>
          </span>
        </li>
      ))}
    </ul>
  );
}
