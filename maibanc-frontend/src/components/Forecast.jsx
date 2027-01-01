import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart, Bar, Tooltip, ResponsiveContainer, XAxis, YAxis, CartesianGrid, Cell } from 'recharts';
import api from '../api';
import { useNavigate } from '../App';
import { CHART_PALETTE, CHART_LINE, CHART_CHARCOAL_SOFT } from '../chartColors';
import { formatCategory } from '../format';

function money(n, opts = {}) {
  if (n == null) return '—';
  const abs = Math.abs(n);
  const maximumFractionDigits = opts.maximumFractionDigits ?? 2;
  const minimumFractionDigits = opts.minimumFractionDigits ?? Math.min(2, maximumFractionDigits);
  return `${n < 0 ? '−' : ''}$${abs.toLocaleString('en-US', { minimumFractionDigits, maximumFractionDigits })}`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

// Grid cells are built from plain local Date objects (new Date(y, m, d)) —
// this keys them by the viewer's own local calendar, which is what "today"
// and "which weekday is the 1st" actually mean.
function dateKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// Transaction dates and recurring-charge dates come from the backend as
// Plaid's date-only strings, which JS (and Postgres) always treat as UTC
// midnight — the backend's own from/to filter parses date strings the same
// way. Bucketing those by *local* calendar day would silently shift every
// transaction back a day for any viewer west of UTC, so a cell could show
// a transaction that clicking through to Transactions (which filters in
// that same UTC sense) would then fail to find.
function utcDateKey(d) {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function buildMonthGrid(year, month) {
  const firstOfMonth = new Date(year, month, 1);
  const startOffset = firstOfMonth.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrevMonth = new Date(year, month, 0).getDate();

  const cells = [];
  for (let i = startOffset - 1; i >= 0; i--) {
    cells.push({ date: new Date(year, month - 1, daysInPrevMonth - i), inMonth: false });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ date: new Date(year, month, d), inMonth: true });
  }
  while (cells.length % 7 !== 0) {
    const next = new Date(cells[cells.length - 1].date);
    next.setDate(next.getDate() + 1);
    cells.push({ date: next, inMonth: false });
  }
  return cells;
}

const ITEM_STYLES = { paid: 'bg-green-soft', overdue: 'bg-coral-soft', bill: 'bg-blue-soft', invoice: 'bg-violet-soft', recurring: 'bg-gold-soft' };
const itemStyle = (item) => ITEM_STYLES[item.status] ?? ITEM_STYLES[item.kind];
const LEGEND = [
  ['bill', 'Bill due'],
  ['overdue', 'Overdue'],
  ['paid', 'Paid bill'],
  ['recurring', 'Expected recurring charge'],
];
const itemTitle = (item) =>
  `${item.name}, ${item.kind === 'recurring' ? 'about ' : ''}${money(item.amount)}${item.kind === 'invoice' ? ' owed to you' : ''}`;

function MonthCalendar() {
  const navigate = useNavigate();
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  // Built as plain date strings rather than via a local Date + toISOString()
  // — that conversion can push the month's last day into the next UTC
  // calendar day for any viewer west of UTC (e.g. 11:59pm PDT on the 31st
  // is already 6:59am UTC on the 1st).
  const monthStartStr = `${year}-${pad2(month + 1)}-01`;
  const monthEndStr = `${year}-${pad2(month + 1)}-${pad2(daysInMonth)}`;

  const { data: transactions, isError: transactionsFailed } = useQuery({
    queryKey: ['transactions-calendar', year, month],
    queryFn: async () => {
      return (await api.get(`/api/transactions?from=${monthStartStr}&to=${monthEndStr}&limit=500`)).data
        ?.transactions || [];
    },
  });

  const cells = useMemo(() => buildMonthGrid(year, month), [year, month]);

  const transactionsByDay = useMemo(() => {
    const map = new Map();
    for (const t of transactions ?? []) {
      const key = utcDateKey(new Date(t.date));
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(t);
    }
    return map;
  }, [transactions]);

  const { data: items, isError: itemsFailed } = useQuery({
    queryKey: ['forecast', 'calendar', year, month],
    queryFn: async () =>
      (await api.get('/api/forecast/calendar', { params: { from: monthStartStr, to: monthEndStr } })).data.items,
  });
  const itemsByDay = useMemo(() => {
    const map = new Map();
    for (const item of items ?? []) map.set(item.date, [...(map.get(item.date) ?? []), item]);
    return map;
  }, [items]);

  const todayKey = dateKey(new Date());

  return (
    <div className="mc-card mb-6 p-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="font-display text-[15px] font-bold text-charcoal">
          {cursor.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
        </h2>
        <div className="flex gap-2">
          <button
            onClick={() => setCursor(new Date(year, month - 1, 1))}
            aria-label="Previous month"
            className="mc-btn-secondary px-3 py-1.5 text-[12px]"
          >
            ‹
          </button>
          <button
            onClick={() => {
              const now = new Date();
              setCursor(new Date(now.getFullYear(), now.getMonth(), 1));
            }}
            className="mc-btn-secondary px-3 py-1.5 text-[12px]"
          >
            Today
          </button>
          <button
            onClick={() => setCursor(new Date(year, month + 1, 1))}
            aria-label="Next month"
            className="mc-btn-secondary px-3 py-1.5 text-[12px]"
          >
            ›
          </button>
        </div>
      </div>

      <div className="grid grid-cols-7 overflow-hidden rounded-lg border-l border-t border-line">
        {WEEKDAYS.map((w) => (
          <div
            key={w}
            className="border-b border-r border-line bg-cream p-2 text-center font-body text-[11.5px] font-semibold uppercase tracking-wide text-charcoal-soft"
          >
            {w}
          </div>
        ))}
        {cells.map((cell, i) => {
          const key = dateKey(cell.date);
          const dayTxns = transactionsByDay.get(key) || [];
          const dayItems = itemsByDay.get(key) || [];
          const net = dayTxns.reduce((s, t) => s - t.amount, 0);
          return (
            <div
              key={i}
              className={`min-h-[92px] border-b border-r border-line p-1.5 ${cell.inMonth ? 'bg-card' : 'bg-cream/60 [&>*]:opacity-50'} ${
                key === todayKey ? 'ring-2 ring-inset ring-green' : ''
              }`}
            >
              <div className="font-body text-[12px] text-charcoal-soft">{cell.date.getDate()}</div>
              {dayTxns.length > 0 && (
                <button
                  onClick={() => navigate('transactions', { date: key })}
                  title={`View ${dayTxns.length} transaction${dayTxns.length === 1 ? '' : 's'} from this day`}
                  className={`mt-0.5 block font-body text-[12px] font-semibold hover:underline ${
                    net < 0 ? 'text-negative' : 'text-green'
                  }`}
                >
                  {net < 0 ? '−' : '+'}${Math.abs(net).toLocaleString('en-US', { maximumFractionDigits: 0 })}
                </button>
              )}
              {dayItems.slice(0, 3).map((item, idx) => (
                <button
                  key={idx}
                  onClick={() => (item.kind === 'invoice' ? navigate('invoices', { invoiceId: item.invoiceId }) : navigate('bills'))}
                  title={itemTitle(item)}
                  className={`mt-0.5 block w-full truncate rounded px-1.5 py-0.5 text-left font-body text-[11.5px] text-charcoal ${itemStyle(item)}`}
                >
                  {item.name}
                </button>
              ))}
              {dayItems.length > 3 && (
                <div
                  title={dayItems.slice(3).map((item) => item.name).join(', ')}
                  className="mt-0.5 font-body text-[11.5px] text-charcoal-soft"
                >
                  +{dayItems.length - 3} more
                </div>
              )}
            </div>
          );
        })}
      </div>

      {(transactionsFailed || itemsFailed) && (
        <p className="mt-3 font-body text-[12.5px] text-negative">Part of this month couldn't be loaded. Please reload the page.</p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 font-body text-[12px] text-charcoal-soft">
        {(items?.some((i) => i.kind === 'invoice') ? [...LEGEND, ['invoice', 'Invoice due to you']] : LEGEND).map(([style, label]) => (
          <span key={style} className="flex items-center gap-1.5">
            <span className={`inline-block h-2.5 w-2.5 rounded-sm ${ITEM_STYLES[style]}`} />
            {label}
          </span>
        ))}
        <span>Daily totals are money in less money out. Select one to see its transactions.</span>
      </div>
    </div>
  );
}

export default function Forecast() {
  const { data: forecast, isLoading } = useQuery({
    queryKey: ['forecast'],
    queryFn: async () => (await api.get('/api/forecast')).data,
  });

  if (isLoading) return <div className="p-8 font-body text-sm text-charcoal-soft">Loading forecast…</div>;

  const categoryAverages = forecast?.categoryAverages ?? [];
  const bp = forecast?.balanceProjection;

  return (
    <div className="p-8">
      <h1 className="mb-6 font-display text-2xl font-bold text-charcoal">Calendar & Forecast</h1>

      <MonthCalendar />

      {bp && (
        <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
          {[
            { label: 'Current Balance', value: bp.currentBalance, accent: 'text-charcoal' },
            {
              label: 'Projected Month-End',
              value: bp.projectedEndOfMonthBalance,
              accent: bp.projectedEndOfMonthBalance < 0 ? 'text-negative' : 'text-green',
            },
            { label: 'Expected Spending Left', value: bp.projectedRemainingSpend, accent: 'text-negative' },
            { label: 'Days Left This Month', value: bp.daysRemainingInMonth, accent: 'text-charcoal', raw: true },
          ].map((s) => (
            <div key={s.label} className="mc-card p-5">
              <div className="font-body text-[12px] font-semibold uppercase tracking-wide text-charcoal-soft">{s.label}</div>
              <div className={`mc-tnum mt-1 font-display text-xl font-bold ${s.accent}`}>
                {s.raw ? s.value : money(s.value)}
              </div>
            </div>
          ))}
        </div>
      )}

      {categoryAverages.length > 0 && (
        <div className="mb-6 mc-card p-6">
          <h2 className="mb-4 font-display text-[15px] font-bold text-charcoal">
            Average Monthly Spending, Last 3 Months
          </h2>
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={categoryAverages}>
              <CartesianGrid stroke={CHART_LINE} vertical={false} />
              <XAxis
                dataKey="category"
                tickFormatter={formatCategory}
                tick={{ fontSize: 11.5, fill: CHART_CHARCOAL_SOFT }}
                angle={-35}
                textAnchor="end"
                height={80}
                axisLine={false}
                tickLine={false}
              />
              <YAxis tick={{ fontSize: 12, fill: CHART_CHARCOAL_SOFT }} tickFormatter={(v) => money(v, { maximumFractionDigits: 0 })} axisLine={false} tickLine={false} />
              <Tooltip separator=": " formatter={(v) => money(v)} labelFormatter={formatCategory} contentStyle={{ borderRadius: 10, border: '1px solid #e6eae5', fontSize: 12.5 }} />
              <Bar dataKey="monthlyAverage" name="Monthly Average" maxBarSize={72} radius={[6, 6, 0, 0]} isAnimationActive={false}>
                {categoryAverages.map((entry, i) => (
                  <Cell key={entry.category} fill={CHART_PALETTE[i % CHART_PALETTE.length]} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {forecast?.recurring && forecast.recurring.length > 0 && (
          <div className="mc-card p-6">
            <h2 className="mb-4 font-display text-[15px] font-bold text-charcoal">Recurring Charges</h2>
            <table className="mc-table w-full">
              <tbody>
                {forecast.recurring.map((charge, idx) => (
                  <tr key={idx}>
                    <td className="font-body text-[13px] text-charcoal">{charge.merchant}</td>
                    <td className="font-body text-[12px] text-charcoal-soft">
                      {charge.category ? formatCategory(charge.category) : '—'}
                    </td>
                    <td className="mc-tnum text-right font-body text-[13px] font-semibold text-negative">
                      {money(charge.averageAmount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {forecast?.budgetPacing && forecast.budgetPacing.length > 0 && (
          <div className="mc-card p-6">
            <h2 className="mb-4 font-display text-[15px] font-bold text-charcoal">Projected Budget Use</h2>
            <div className="space-y-4">
              {forecast.budgetPacing.map((pacing) => (
                <div key={pacing.category}>
                  <div className="mb-1.5 flex items-baseline justify-between font-body text-[12.5px]">
                    <span className="text-charcoal">{formatCategory(pacing.category)}</span>
                    <span className={`mc-tnum font-semibold ${pacing.onTrack ? 'text-green' : 'text-negative'}`}>
                      {pacing.projectedPctOfBudget}% of budget
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-cream">
                    <div
                      className={`h-full rounded-full ${pacing.onTrack ? 'bg-green' : 'bg-negative'}`}
                      style={{ width: `${Math.min(100, pacing.projectedPctOfBudget)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
