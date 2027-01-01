import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from '../App';
import api, { describeError } from '../api';
import { downloadCsv } from '../download';
import { formatCategory, formatDay, formatMoney, localToday } from '../format';
import { useWorkspace } from '../workspace';
import { BasisField, ErrorNote, Field, LinkButton, Notice, PageHeader, Tabs } from './Form';

const day = (year, month, date) => new Date(Date.UTC(year, month, date)).toISOString().slice(0, 10);

/** Common periods, as first and last day. */
function periods() {
  const [year, month] = localToday().split('-').map(Number);
  const m = month - 1;
  const q = m - (m % 3);
  return {
    year: ['This year', day(year, 0, 1), day(year, 12, 0)],
    lastYear: ['Last year', day(year - 1, 0, 1), day(year, 0, 0)],
    quarter: ['This quarter', day(year, q, 1), day(year, q + 3, 0)],
    lastQuarter: ['Last quarter', day(year, q - 3, 1), day(year, q, 0)],
    month: ['This month', day(year, m, 1), day(year, m + 1, 0)],
    lastMonth: ['Last month', day(year, m - 1, 1), day(year, m, 0)],
  };
}

/** Two lists of amounts side by side, in the order of the first. */
function sideBySide(now, then, key) {
  const earlier = new Map((then ?? []).map((r) => [r[key], r]));
  const rows = now.map((r) => {
    const match = earlier.get(r[key]);
    earlier.delete(r[key]);
    return { ...r, then: match?.amount ?? 0 };
  });
  return [...rows, ...Array.from(earlier.values(), (r) => ({ ...r, amount: 0, then: r.amount }))];
}

const NUMBER = 'mc-tnum w-28 py-2 pl-3 text-right align-top sm:w-36';
const BORDERS = { row: 'border-b border-line', total: 'border-b border-line font-semibold', grand: 'bg-cream font-bold' };

function Row({ label, now, then, compared, kind = 'row' }) {
  return (
    <tr className={BORDERS[kind]}>
      <th scope="row" className={`break-words py-2 text-left align-top ${kind === 'row' ? 'pl-3 font-normal' : 'pl-2'}`}>
        {label}
      </th>
      <td className={`${NUMBER} ${compared ? '' : 'pr-2'}`}>{formatMoney(now)}</td>
      {compared && <td className={`${NUMBER} pr-2 text-charcoal-soft sm:pr-0`}>{formatMoney(then)}</td>}
      {compared && <td className={`${NUMBER} hidden pr-2 text-charcoal-soft sm:table-cell`}>{formatMoney(now - then)}</td>}
    </tr>
  );
}

/** `sections`: { title, rows: [{ label, amount, then }], total: [label, now, then] }. */
function Statement({ title, subtitle, columns, sections, closing }) {
  const compared = columns.length > 1;
  return (
    <section className="mc-card mb-6 p-6">
      <h2 className="font-display text-[17px] font-bold text-charcoal">{title}</h2>
      <p className="mb-4 font-body text-[12.5px] text-charcoal-soft">{subtitle}</p>
      <table className="w-full border-collapse font-body text-[13.5px] text-charcoal">
        <thead>
          <tr className="text-[12px] text-charcoal-soft">
            <td />
            {columns.map((c, i) => (
              <th key={i} className={`${NUMBER} align-bottom font-semibold ${i === columns.length - 1 ? 'pr-2 sm:pr-0' : ''}`}>
                {c}
              </th>
            ))}
            {compared && <th className={`${NUMBER} hidden pr-2 align-bottom font-semibold sm:table-cell`}>Change</th>}
          </tr>
        </thead>
        {sections.map((s) => (
          <tbody key={s.title}>
            <tr>
              <th colSpan={4} className="pb-1 pt-4 text-left text-[12px] font-semibold uppercase tracking-wide text-charcoal-soft">
                {s.title}
              </th>
            </tr>
            {s.rows.map((r) => (
              <Row key={r.key} label={r.label} now={r.amount} then={r.then} compared={compared} />
            ))}
            <Row kind="total" label={s.total[0]} now={s.total[1]} then={s.total[2]} compared={compared} />
          </tbody>
        ))}
        <tbody>
          <tr>
            <td className="h-3" />
          </tr>
          <Row kind="grand" label={closing[0]} now={closing[1]} then={closing[2]} compared={compared} />
        </tbody>
      </table>
    </section>
  );
}

const range = (p) => `${formatDay(p.from)} to ${formatDay(p.to)}`;
/** A column's heading: "2026" for a whole year, otherwise its dates. */
const columnName = (p) => (p.from.endsWith('-01-01') && p.to === `${p.from.slice(0, 4)}-12-31` ? p.from.slice(0, 4) : range(p));

function ProfitLoss({ report }) {
  const { period, comparison } = report;
  const rows = (kind) => sideBySide(period[kind], comparison?.[kind], 'category').map((r) => ({ ...r, key: r.category, label: formatCategory(r.category) }));
  return (
    <Statement
      title="Profit and Loss"
      subtitle={`${range(period)}, ${report.basis} basis`}
      columns={comparison ? [columnName(period), columnName(comparison)] : ['Amount']}
      sections={[
        { title: 'Income', rows: rows('income'), total: ['Total income', period.totalIncome, comparison?.totalIncome] },
        { title: 'Expenses', rows: rows('expenses'), total: ['Total expenses', period.totalExpenses, comparison?.totalExpenses] },
      ]}
      closing={['Net income', period.netIncome, comparison?.netIncome]}
    />
  );
}

function BalanceSheet({ report }) {
  const { sheet, comparison } = report;
  const rows = (kind) => sideBySide(sheet[kind], comparison?.[kind], 'id').map((r) => ({ ...r, key: r.id, label: r.name }));
  return (
    <Statement
      title="Balance Sheet"
      subtitle={`End of ${formatDay(sheet.asOf)}, ${report.basis} basis`}
      columns={comparison ? [formatDay(sheet.asOf), formatDay(comparison.asOf)] : ['Amount']}
      sections={[
        { title: 'What You Own', rows: rows('assets'), total: ['Total assets', sheet.totalAssets, comparison?.totalAssets] },
        { title: 'What You Owe', rows: rows('liabilities'), total: ['Total liabilities', sheet.totalLiabilities, comparison?.totalLiabilities] },
        { title: 'Equity', rows: rows('equity'), total: ['Total equity', sheet.totalEquity, comparison?.totalEquity] },
      ]}
      closing={[
        'Liabilities and equity',
        sheet.totalLiabilities + sheet.totalEquity,
        comparison && comparison.totalLiabilities + comparison.totalEquity,
      ]}
    />
  );
}

/** Payments recorded by hand that are probably in the bank's transactions as well. */
function Duplicates({ list }) {
  const navigate = useNavigate();
  if (list.length === 0) return null;
  return (
    <Notice>
      <p className="mb-1 font-semibold">These may be counted twice</p>
      <p className="mb-2">Each payment looks like a bank transaction. Match the two, and the money counts once.</p>
      <ul className="mc-tnum mb-2 list-disc pl-5">
        {list.slice(0, 5).map((d, i) => (
          <li key={i}>
            {d.label}: {formatMoney(d.amount)} on {formatDay(d.paidOn)}, and {d.transaction} on {formatDay(d.date)}
          </li>
        ))}
      </ul>
      {list.length > 5 && <p className="mb-2">And {list.length - 5} more.</p>}
      <span className="flex gap-4">
        <LinkButton className="underline" onClick={() => navigate('invoices')}>
          Open Invoices
        </LinkButton>
        <LinkButton className="underline" onClick={() => navigate('bills')}>
          Open Bills
        </LinkButton>
      </span>
    </Notice>
  );
}

export default function Statements() {
  const { canEdit, current } = useWorkspace();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState('profit-loss'); // the same names as in the API
  const [presets] = useState(periods);
  const [preset, setPreset] = useState('year');
  const [dates, setDates] = useState({ from: presets.year[1], to: presets.year[2] });
  const [compare, setCompare] = useState('none');
  const [asOf, setAsOf] = useState(localToday);
  const [against, setAgainst] = useState('none');
  const [basis, setBasis] = useState(null); // null: the workspace's usual one
  const [scope, setScope] = useState('business');

  const isPL = tab === 'profit-loss';
  const year = Number(asOf.slice(0, 4));
  const compareTo = { none: null, yearEnd: `${year - 1}-12-31`, year: asOf && day(year - 1, Number(asOf.slice(5, 7)) - 1, Number(asOf.slice(8))) }[against];
  const params = { ...(basis && { basis }), scope, ...(isPL ? { ...dates, compare } : { asOf, ...(compareTo && { compareTo }) }) };
  const ready = isPL ? dates.from && dates.to && dates.from <= dates.to : Boolean(asOf);
  const { data, error } = useQuery({
    queryKey: ['statements', tab, params],
    queryFn: async () => ({ tab, ...(await api.get(`/api/books/${tab}`, { params })).data }),
    enabled: Boolean(ready),
    placeholderData: keepPreviousData,
  });
  const keepBasis = useMutation({
    mutationFn: async () => api.put('/api/invoices/settings', { basis }),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      setBasis(null);
    },
  });
  const save = (name) => downloadCsv(`/api/books/${name}.csv?${new URLSearchParams(params)}`, `maibanc-${name}-${isPL ? `${dates.from}-to-${dates.to}` : asOf}.csv`);

  const choosePreset = (id) => {
    setPreset(id);
    if (id !== 'custom') setDates({ from: presets[id][1], to: presets[id][2] });
  };
  const setDate = (key) => (e) => {
    setPreset('custom');
    setDates((d) => ({ ...d, [key]: e.target.value }));
  };

  return (
    <div className="p-8">
      <PageHeader
        title="Statements"
        actions={
          <>
            <button onClick={() => window.print()} disabled={!data} className="mc-btn-secondary">
              Print
            </button>
            {isPL && (
              <button onClick={() => save('journal')} disabled={!data || !ready} title="Every double entry behind these figures, for an accountant" className="mc-btn-secondary">
                Export Journal
              </button>
            )}
            <button onClick={() => save(tab)} disabled={!data || !ready} className="mc-btn-secondary">
              Export CSV
            </button>
          </>
        }
      >
        {current.name}. Worked out from your transactions, invoices and bills.
      </PageHeader>
      <Tabs
        tabs={[
          ['profit-loss', 'Profit and Loss'],
          ['balance-sheet', 'Balance Sheet'],
        ]}
        value={tab}
        onChange={setTab}
      />
      <div className="no-print mb-6 flex flex-wrap items-end gap-4">
        {isPL ? (
          <>
            <Field label="Period">
              <select value={preset} onChange={(e) => choosePreset(e.target.value)} className="mc-select">
                {Object.entries(presets).map(([id, [label]]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
                <option value="custom">Other dates</option>
              </select>
            </Field>
            <Field label="From">
              <input type="date" value={dates.from} max={dates.to} onChange={setDate('from')} className="mc-input" />
            </Field>
            <Field label="To">
              <input type="date" value={dates.to} min={dates.from} onChange={setDate('to')} className="mc-input" />
            </Field>
            <Field label="Compare With">
              <select value={compare} onChange={(e) => setCompare(e.target.value)} className="mc-select">
                <option value="none">Nothing</option>
                <option value="previous">The period before</option>
                <option value="year">A year earlier</option>
              </select>
            </Field>
          </>
        ) : (
          <>
            <Field label="As Of">
              <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} className="mc-input" />
            </Field>
            <Field label="Compare With">
              <select value={against} onChange={(e) => setAgainst(e.target.value)} className="mc-select">
                <option value="none">Nothing</option>
                <option value="yearEnd">End of the year before</option>
                <option value="year">A year earlier</option>
              </select>
            </Field>
          </>
        )}
        {data && <BasisField value={basis ?? data.basis} onChange={setBasis} />}
        {current.kind === 'personal' && (
          <Field label="Include">
            <select value={scope} onChange={(e) => setScope(e.target.value)} className="mc-select">
              <option value="business">Business only</option>
              <option value="all">Everything</option>
            </select>
          </Field>
        )}
        {basis && canEdit && (
          <LinkButton className="pb-2.5" disabled={keepBasis.isPending} onClick={() => keepBasis.mutate()}>
            Always Use {basis === 'cash' ? 'Cash' : 'Accrual'}
          </LinkButton>
        )}
      </div>
      <ErrorNote>{(error || keepBasis.error) && describeError(error ?? keepBasis.error, "Couldn't work this out.")}</ErrorNote>
      {data && data.tab === tab && (
        <>
          <Duplicates list={data.possibleDuplicates} />
          {isPL ? <ProfitLoss report={data} /> : <BalanceSheet report={data} />}
          <p className="max-w-3xl font-body text-[12px] text-charcoal-soft">
            {isPL
              ? data.basis === 'accrual' && 'Invoices, and bills with a bill date, count on that date. Other spending counts when it is paid. '
              : 'Opening balances are what each account held before its first transaction here. '}
            {data.scope === 'business' && current.kind === 'personal' && 'Business only means your business accounts, and anything tagged Business in other accounts. '}
            Review with an accountant before relying on these for taxes or a loan.
          </p>
        </>
      )}
    </div>
  );
}
