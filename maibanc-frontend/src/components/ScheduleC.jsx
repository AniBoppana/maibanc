import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { useNavigate } from '../App';
import api, { describeError } from '../api';
import { downloadCsv } from '../download';
import { formatCategory, formatMoney } from '../format';
import { useWorkspace } from '../workspace';
import { BasisField, ErrorNote, Field, LinkButton, Notice, PageHeader } from './Form';

const optionLabel = (o) => (o.line ? `${o.line}  ${o.label}` : o.label);

function Lines({ rows, netProfit }) {
  return (
    <section className="mc-card mb-6 p-6">
      <table className="w-full border-collapse font-body text-[13.5px]">
        <thead className="sr-only">
          <tr>
            <th>Line</th>
            <th>Description</th>
            <th>Amount</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.line}-${r.label}`} className={`border-b border-line align-top ${r.total ? 'bg-cream/70 font-semibold' : ''}`}>
              <td className="mc-tnum w-12 py-2.5 pl-2 text-charcoal-soft">{r.line}</td>
              <td className="py-2.5 pr-4 text-charcoal">
                {r.label}
                {r.note && <span className="block text-[12px] font-normal text-charcoal-soft">{r.note}</span>}
                {r.categories.length > 0 && (
                  <span className="block text-[12px] font-normal text-charcoal-soft">
                    {r.categories.map((c, i) => (
                      <Fragment key={c.category}>
                        {i > 0 && ', '}
                        {formatCategory(c.category)} <span className="mc-tnum">{formatMoney(c.amount)}</span>
                      </Fragment>
                    ))}
                  </span>
                )}
              </td>
              <td className={`mc-tnum py-2.5 pr-2 text-right ${r.line === '31' && netProfit < 0 ? 'text-negative' : 'text-charcoal'}`}>{formatMoney(r.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Categories({ data, canEdit }) {
  const queryClient = useQueryClient();
  const choose = useMutation({
    mutationFn: async ({ category, kind, line }) => api.put('/api/tax/lines', { category, kind, line }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['schedule-c'] }),
  });
  if (data.categories.length === 0) return null;
  return (
    <section className="mc-card p-6">
      <h2 className="mb-1 font-display text-[15px] font-bold text-charcoal">Which Line Each Category Goes On</h2>
      <p className="mb-3 font-body text-[13px] text-charcoal-soft">
        Lines are suggested from a category's name until you choose one. Your choice is kept for every year.
      </p>
      <ErrorNote>{choose.error && describeError(choose.error, 'That did not work.')}</ErrorNote>
      <ul>
        {data.categories.map((c) => (
          <li
            key={`${c.kind}:${c.category}`}
            className="flex flex-col gap-2 border-b border-line py-2.5 font-body text-[13px] last:border-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
          >
            <span className="min-w-0 break-words text-charcoal">
              {formatCategory(c.category)}
              <span className="mc-tnum block text-[12px] text-charcoal-soft">
                {formatMoney(c.amount)} {c.kind === 'income' ? 'in' : 'out'}
              </span>
            </span>
            <span className="flex flex-wrap items-center gap-3 sm:justify-end">
              {c.chosen && canEdit && <LinkButton onClick={() => choose.mutate({ ...c, line: null })}>Use Suggestion</LinkButton>}
              {!c.chosen && <span className={`mc-chip ${c.line ? 'bg-blue-soft text-blue' : 'bg-coral-soft text-negative'}`}>{c.line ? 'Suggested' : 'Not counted yet'}</span>}
              <select
                aria-label={`Line for ${formatCategory(c.category)}`}
                value={c.line ?? ''}
                disabled={!canEdit || choose.isPending}
                onChange={(e) => choose.mutate({ ...c, line: e.target.value })}
                className="mc-select mc-select-sm w-full sm:w-72"
              >
                {!c.line && (
                  <option value="" disabled>
                    Choose a line
                  </option>
                )}
                {data.options
                  .filter((o) => o.kind === c.kind)
                  .map((o) => (
                    <option key={o.key} value={o.key}>
                      {optionLabel(o)}
                    </option>
                  ))}
              </select>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function ScheduleC() {
  const { canEdit, current } = useWorkspace();
  const navigate = useNavigate();
  const thisYear = new Date().getFullYear();
  const [params, setParams] = useState({ year: thisYear }); // basis and car stay out until chosen
  const set = (key) => (value) => setParams((p) => ({ ...p, [key]: value }));
  const { data, error } = useQuery({
    queryKey: ['schedule-c', params],
    queryFn: async () => (await api.get('/api/tax/schedule-c', { params })).data,
    placeholderData: keepPreviousData, // the page keeps its place while a choice is applied
  });
  const unassigned = data?.unassigned.length ?? 0;

  return (
    <div className="p-8">
      <PageHeader
        title="Schedule C"
        actions={
          <button
            disabled={!data}
            onClick={() => downloadCsv(`/api/tax/schedule-c.csv?${new URLSearchParams(params)}`, `maibanc-schedule-c-${params.year}.csv`)}
            className="mc-btn-secondary"
          >
            Export CSV
          </button>
        }
      >
        For sole proprietors and single-member LLCs. An estimate from your records, to review with a tax professional before filing.
      </PageHeader>
      <ErrorNote>{error && describeError(error, "Couldn't work this out.")}</ErrorNote>
      {data && (
        <>
          <div className="mb-6 flex flex-wrap items-end gap-4">
            <Field label="Year">
              <select value={params.year} onChange={(e) => set('year')(Number(e.target.value))} className="mc-select">
                {Array.from({ length: 6 }, (_, i) => thisYear - i).map((y) => (
                  <option key={y}>{y}</option>
                ))}
              </select>
            </Field>
            <BasisField value={data.basis} onChange={set('basis')} />
            <Field label="Car Costs">
              <select value={data.car.method} onChange={(e) => set('car')(e.target.value)} className="mc-select">
                <option value="mileage">Standard mileage rate</option>
                <option value="actual">What the car really cost</option>
              </select>
            </Field>
          </div>

          {unassigned > 0 && (
            <Notice>
              {unassigned === 1 ? 'One category is' : `${unassigned} categories are`} not on a line yet, so {unassigned === 1 ? 'it is' : 'they are'} left out. Choose below.
            </Notice>
          )}
          {data.possibleDuplicates > 0 && (
            <Notice>
              {data.possibleDuplicates === 1 ? 'A payment looks' : `${data.possibleDuplicates} payments look`} like a bank transaction too, and may be counted twice.{' '}
              <LinkButton className="underline" onClick={() => navigate('statements')}>
                See Statements
              </LinkButton>
            </Notice>
          )}
          {data.car.missingRate && (
            <Notice>
              Some of your miles have no rate for {data.year}.{' '}
              <LinkButton className="underline" onClick={() => navigate('mileage')}>
                Set a Rate
              </LinkButton>
            </Notice>
          )}
          {data.car.method === 'mileage' && data.car.actualCosts !== 0 && (
            <Notice>
              {formatMoney(data.car.actualCosts)} of car costs is left out, because the mileage rate covers gas, repairs and insurance. Use one method or the other.
            </Notice>
          )}

          <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
            {[
              ['Gross Income', data.rows.find((r) => r.line === '7')?.amount],
              ['Total Expenses', data.rows.find((r) => r.line === '28')?.amount],
              ['Net Profit or Loss', data.netProfit],
            ].map(([label, amount]) => (
              <div key={label} className="mc-card p-5">
                <div className="font-body text-[12px] font-semibold uppercase tracking-wide text-charcoal-soft">{label}</div>
                <div className="mc-tnum mt-1 font-display text-xl font-bold text-charcoal">{formatMoney(amount)}</div>
              </div>
            ))}
          </div>
          <Lines rows={data.rows} netProfit={data.netProfit} />
          <Categories data={data} canEdit={canEdit} />
          <p className="mt-4 font-body text-[12px] text-charcoal-soft">
            {data.formYear !== data.year && `Line numbers are from the ${data.formYear} form. `}
            {current.kind === 'personal' && 'Counts your business accounts, and anything tagged Business in other accounts. '}
            Self-employment tax, depreciation and the home office deduction are not worked out here.
          </p>
        </>
      )}
    </div>
  );
}
