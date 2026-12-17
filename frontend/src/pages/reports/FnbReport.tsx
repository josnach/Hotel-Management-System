import { useState } from 'react';
import { Banknote, Percent, Printer, ShoppingCart, TrendingUp } from 'lucide-react';
import { useGet } from '@/lib/hooks';
import { ErrorBox, Loading } from '@/components/common';
import {
  Btn, Card, DataTable, EmptyRow, FieldBox, inputCls, naira, PageTitle, Pill,
  ReportPage, SectionCard, StatCard, Td, Tile, TotalRow, useFilters, ymd,
} from '@/components/reports/ui';

type Row = {
  name: string; orders: number; quantity: number; sales: number; cost: number;
  grossProfit: number; margin: number; share: number; [k: string]: any;
};

const SECTIONS = [
  ['', 'All Sections'],
  ['FOOD', 'Foods'],
  ['DRINKS', 'Drinks'],
  ['PASTRIES', 'Pastries'],
] as const;

const initial = () => {
  const now = new Date();
  return {
    start: ymd(new Date(now.getFullYear(), now.getMonth(), 1)),
    end: ymd(now),
    salesPointId: '',
    section: '',
  };
};

const pctText = (v: unknown) => `${Number(v ?? 0).toFixed(1)}%`;

const COLS = [
  { label: 'Name' },
  { label: 'Qty', right: true },
  { label: 'Orders', right: true },
  { label: 'Sales', right: true },
  { label: 'Cost', right: true },
  { label: 'Gross Profit', right: true },
  { label: 'Margin', right: true },
  { label: 'Share', right: true },
];

function Breakdown({
  title, rows, sub, showTotal = false,
}: { title: string; rows?: Row[]; sub?: (r: Row) => string | undefined; showTotal?: boolean }) {
  const sum = (f: (r: Row) => number) => (rows ?? []).reduce((t, r) => t + f(r), 0);
  const sales = sum((r) => r.sales);
  const profit = sum((r) => r.grossProfit);

  return (
    <SectionCard title={title}>
      <DataTable cols={COLS} minWidth="min-w-[820px]">
        {!rows?.length ? (
          <EmptyRow span={COLS.length}>No sales for this selection.</EmptyRow>
        ) : (
          rows.map((r) => (
            <tr key={`${r.section ?? ''}-${r.name}-${r.itemId ?? r.salesPointId ?? ''}`}>
              <Td>
                <div className="font-medium">{r.name}</div>
                {sub?.(r) && <div className="text-xs text-slate-500">{sub(r)}</div>}
              </Td>
              <Td right>{r.quantity}</Td>
              <Td right>{r.orders}</Td>
              <Td right className="font-medium">{naira(r.sales)}</Td>
              <Td right>{naira(r.cost)}</Td>
              <Td right>{naira(r.grossProfit)}</Td>
              <Td right>{pctText(r.margin)}</Td>
              <Td right>{pctText(r.share)}</Td>
            </tr>
          ))
        )}
        {showTotal && !!rows?.length && (
          <TotalRow>
            <Td>Total</Td>
            <Td right>{sum((r) => r.quantity)}</Td>
            <Td right>—</Td>
            <Td right>{naira(sales)}</Td>
            <Td right>{naira(sum((r) => r.cost))}</Td>
            <Td right>{naira(profit)}</Td>
            <Td right>{sales ? pctText((profit / sales) * 100) : '0.0%'}</Td>
            <Td right>—</Td>
          </TotalRow>
        )}
      </DataTable>
    </SectionCard>
  );
}

export default function FnbReport() {
  const { draft, setDraft, applied, setApplied, apply } = useFilters(initial());
  const { data, isLoading, error } = useGet<any>('/reports/fnb', applied);

  const s = data?.stats;
  const items: Row[] = data?.items ?? [];
  const top = items.slice(0, 10);
  const bottom = items.length > 10 ? [...items].reverse().slice(0, 10) : [];
  const maxDay = Math.max(1, ...(data?.trend ?? []).map((t: any) => Number(t.sales ?? 0)));
  const rec = data?.reconciliation;
  const invalid = !draft.start || !draft.end || draft.start > draft.end;

  const reset = () => { const v = initial(); setDraft(v); setApplied(v); };

  const exportCsv = () => {
    if (!items.length) return;
    const headers = ['ITEM', 'CATEGORY', 'SECTION', 'QTY', 'ORDERS', 'SALES', 'COST', 'GROSS PROFIT', 'MARGIN %'];
    const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [headers, ...items.map((r) => [r.name, r.category, r.section, r.quantity, r.orders, r.sales, r.cost, r.grossProfit, r.margin])]
      .map((row) => row.map(q).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `fnb-report-${applied.start}-to-${applied.end}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <ReportPage wide>
      <PageTitle title="Food & Beverage Report" sub="Sales, profitability and exceptions across all F&B outlets">
        <Btn variant="outline" onClick={exportCsv} disabled={!items.length}>Export Items CSV</Btn>
        <Btn variant="primary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Btn>
      </PageTitle>

      <Card className="no-print p-5">
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <FieldBox label="Start Date">
            <input type="date" className={inputCls} value={draft.start} onChange={(e) => setDraft((c) => ({ ...c, start: e.target.value }))} />
          </FieldBox>
          <FieldBox label="End Date">
            <input type="date" className={inputCls} value={draft.end} onChange={(e) => setDraft((c) => ({ ...c, end: e.target.value }))} />
          </FieldBox>
          <FieldBox label="Sales Point">
            <select className={inputCls} value={draft.salesPointId} onChange={(e) => setDraft((c) => ({ ...c, salesPointId: e.target.value }))}>
              <option value="">All Sales Points</option>
              {data?.salesPoints?.map((sp: any) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
            </select>
          </FieldBox>
          <FieldBox label="Section">
            <select className={inputCls} value={draft.section} onChange={(e) => setDraft((c) => ({ ...c, section: e.target.value }))}>
              {SECTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </FieldBox>
        </div>
        <div className="mt-4 flex gap-2">
          <Btn variant="blue" onClick={apply} disabled={invalid}>Apply Filters</Btn>
          <Btn variant="outline" onClick={reset}>Reset</Btn>
        </div>
      </Card>

      {isLoading && <Loading />}
      {error && <ErrorBox error={error} />}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile tone="green" icon={Banknote} value={naira(s?.netSales)} label="Net Sales" />
        <Tile tone="blue" icon={ShoppingCart} value={s?.orders ?? 0} label={`Orders · ${s?.itemsSold ?? 0} items sold`} />
        <Tile tone="purple" icon={TrendingUp} value={naira(s?.averageOrderValue)} label="Average Order Value" />
        <Tile tone="amber" icon={Percent} value={naira(s?.grossProfit)} label={`Gross Profit · ${pctText(s?.margin)} margin`} />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard label="Cost of Sales" value={naira(s?.costOfSales)} icon={<Banknote className="h-5 w-5 text-slate-500" />} />
        <StatCard
          label="Outstanding Credit"
          value={naira(s?.outstandingCredit)}
          sub="Unpaid orders in this period"
          icon={<Banknote className="h-5 w-5 text-red-600" />}
          circle="bg-red-100"
        />
        <StatCard
          label="VAT / Service Charge"
          value={naira(s?.vat)}
          sub={`Service charge ${naira(s?.serviceCharge)}`}
          icon={<Banknote className="h-5 w-5 text-slate-500" />}
        />
      </div>

      <Breakdown title="Sales by Section" rows={data?.bySection} showTotal />
      <Breakdown title="Sales by Category" rows={data?.byCategory} sub={(r) => r.section} />
      <Breakdown title="Top Selling Items" rows={top} sub={(r) => r.category} />
      {bottom.length > 0 && <Breakdown title="Lowest Selling Items" rows={bottom} sub={(r) => r.category} />}
      <Breakdown title="Sales by Sales Point" rows={data?.bySalesPoint} showTotal />
      <Breakdown title="Sales by Staff" rows={data?.byStaff} />
      <Breakdown title="Sales by Payment Method" rows={data?.byPaymentMethod} />

      <SectionCard title="Daily Sales Trend">
        <div className="space-y-3 px-5 pb-5">
          {!data?.trend?.length && <p className="py-4 text-center text-sm text-slate-500">No daily sales data for this period.</p>}
          {data?.trend?.map((t: any) => (
            <div key={t.date} className="grid grid-cols-[100px_1fr_150px] items-center gap-3 text-sm">
              <span className="text-slate-700">{t.date}</span>
              <div className="h-5 overflow-hidden rounded bg-slate-100">
                <div className="h-full rounded bg-[#eb9e12]" style={{ width: `${Math.max(1, (Number(t.sales) / maxDay) * 100)}%` }} />
              </div>
              <span className="text-right font-medium">
                {naira(t.sales)} <span className="text-xs font-normal text-slate-500">({t.orders})</span>
              </span>
            </div>
          ))}
        </div>
      </SectionCard>

      <div className="grid gap-4 md:grid-cols-2">
        <SectionCard title="Complimentary Orders">
          <div className="grid grid-cols-3 gap-3 px-5 pb-5 text-sm">
            <div><div className="text-xs text-slate-500">Orders</div><b>{data?.complimentary?.orders ?? 0}</b></div>
            <div><div className="text-xs text-slate-500">Value</div><b>{naira(data?.complimentary?.value)}</b></div>
            <div><div className="text-xs text-slate-500">Cost</div><b>{naira(data?.complimentary?.cost)}</b></div>
          </div>
        </SectionCard>
        <SectionCard title="Voided Orders">
          <div className="grid grid-cols-2 gap-3 px-5 pb-5 text-sm">
            <div><div className="text-xs text-slate-500">Count</div><b>{data?.voids?.count ?? 0}</b></div>
            <div><div className="text-xs text-slate-500">Value</div><b>{naira(data?.voids?.total)}</b></div>
          </div>
        </SectionCard>
      </div>

      {!!data?.voids?.rows?.length && (
        <SectionCard title="Void Details">
          <DataTable
            minWidth="min-w-[720px]"
            cols={[{ label: 'Order' }, { label: 'Sales Point' }, { label: 'Staff' }, { label: 'Reason' }, { label: 'Amount', right: true }]}
          >
            {data.voids.rows.map((v: any) => (
              <tr key={v.id}>
                <Td>{v.orderNo}</Td>
                <Td>{v.salesPoint}</Td>
                <Td>{v.staff ?? '—'}</Td>
                <Td>{v.reason ?? '—'}</Td>
                <Td right className="font-medium">{naira(v.amount)}</Td>
              </tr>
            ))}
          </DataTable>
        </SectionCard>
      )}

      {rec && (
        <SectionCard title="Ledger Reconciliation">
          <p className="px-5 pb-3 text-xs text-slate-500">
            POS sales plus complimentary value, compared with the net credit on the F&B revenue account for the same period.
          </p>
          <div className="grid gap-4 px-5 pb-5 sm:grid-cols-3">
            <StatCard label="POS Sales + Comps" value={naira(rec.posSales)} icon={<Banknote className="h-5 w-5 text-slate-500" />} />
            <StatCard label="Ledger Revenue" value={naira(rec.ledgerRevenue)} icon={<Banknote className="h-5 w-5 text-slate-500" />} />
            <StatCard
              label="Variance"
              value={naira(rec.variance)}
              icon={<Pill tone={Math.abs(rec.variance) < 1 ? 'green' : 'red'}>{Math.abs(rec.variance) < 1 ? 'Balanced' : 'Check'}</Pill>}
            />
          </div>
        </SectionCard>
      )}
    </ReportPage>
  );
}