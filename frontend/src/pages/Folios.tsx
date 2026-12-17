import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { CalendarPlus, Eye, FileDown, FileText, KeyRound, LogOut, Printer, Receipt, Search, Send } from 'lucide-react';
import { api, openPdf } from '@/lib/api';
import { toast } from 'sonner';
import { DeliveryHistory, SendFolioDialog } from '@/components/SendFolioDialog';
import { PaymentReceiptModal } from '@/components/PaymentReceiptModal';
import { useAction, useGet } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { d, money } from '@/lib/utils';
import { Field, PageHeader, Stat } from '@/components/common';
import { ListCard } from '@/components/DataTable';
import { Badge, statusVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, NativeSelect } from '@/components/ui/input';
import { CheckoutDialog } from './InHouse';
import { clearStayExtensionKey, getStayExtensionKey } from '@/lib/stay-extension';

/** "Nov 19, 2026 16:35" */
const stamp = (v: unknown) =>
  v
    ? new Date(String(v))
        .toLocaleString('en-NG', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
        .replace(/, (\d{2}:\d{2})$/, ' $1')
    : '—';
/** Folio balances: positive = the guest owes the hotel. */
const owed = (v: unknown) => (Number(v) > 0 ? 'text-red-600' : 'text-green-600');
const REVERSE_ROLES = ['ADMIN', 'MANAGER', 'ACCOUNTANT'];

export default function Folios() {
  const [q, setQ] = useState('');
  const { data, isLoading } = useGet('/folios', { q });
  const c = data?.counts;
  return (
    <>
      <PageHeader title="All Folios" subtitle="Complete overview of all guest and group folios">
        <div className="relative"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" /><Input className="w-64 pl-8" placeholder="Search guest/group folios" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      </PageHeader>
      <div className="mb-4 grid gap-3 md:grid-cols-4"><Stat label="Total Folios" value={c?.total ?? 0} /><Stat label="Active" value={<span className="text-green-600">{c?.active ?? 0}</span>} /><Stat label="Checked Out" value={<span className="text-yellow-600">{c?.checkedOut ?? 0}</span>} /><Stat label="Settled" value={c?.settled ?? 0} /></div>
      <ListCard rows={data?.rows} loading={isLoading} cols={[
        { header: 'Folio ID', cell: (f: any) => <span className="font-mono text-xs">{f.folioNo}</span> },
        { header: 'Guest / Group', cell: (f: any) => <div><div className="font-semibold">{f.guest ? `${f.guest.firstName} ${f.guest.lastName}` : f.group?.name}</div>{f.group && <div className="text-xs text-muted-foreground">Group: {f.group.name}</div>}</div> },
        { header: 'Room', cell: (f: any) => f.stay?.room?.number ?? '—' },
        { header: 'Check-in', cell: (f: any) => <div>{d(f.createdAt)}<div className="text-xs text-muted-foreground">{new Date(f.createdAt).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' })}</div></div> },
        { header: 'Balance', cell: (f: any) => <span className="font-semibold text-red-600">{money(f.balance)}</span> },
        { header: 'Status', cell: (f: any) => <Badge variant={statusVariant(f.status)}>{f.status === 'ACTIVE' ? 'Checked in' : f.status === 'CHECKED_OUT' ? 'Checked out' : 'Settled'}</Badge> },
        { header: 'Actions', cell: (f: any) => <div className="flex gap-3"><Link to={`/folios/${f.id}`} className="text-blue-700"><Eye className="h-4 w-4" /></Link><Link
  to={`/folios/${f.id}/print-preview`}
  title="Print guest folio"
  className="text-slate-700 hover:text-blue-700"
>
  <Printer className="h-4 w-4" />
</Link></div> },
      ]} />
    </>
  );
}

export function FolioDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const { data: f } = useGet(`/folios/${id}`);
  const [amt, setAmt] = useState('');
  const [method, setMethod] = useState('');
  const [note, setNote] = useState('');
  const [sendFor, setSendFor] = useState<{ txId?: string } | null>(null);
  const [receiptFor, setReceiptFor] = useState<any>(null);
  const [checkout, setCheckout] = useState(false);
  const qc = useQueryClient();

  const pdf = (path: string, name?: string) => openPdf(path, name).catch((e: Error) => toast.error(e.message));
  const invalidate = [`/folios/${id}`, '/stays/in-house'];
  const pay = useAction(
    () => api.post(`/folios/${id}/payments`, { amount: Number(amt), method, description: note.trim() || undefined }),
    { success: 'Payment recorded', invalidate, onSuccess: () => { setAmt(''); setMethod(''); setNote(''); } },
  );
  const reverse = useAction(
    async (txId: string) => api.post(`/folios/${id}/transactions/${txId}/reverse`, {}),
    { success: 'Transaction reversed', invalidate },
  );
  // Same endpoint and idempotency handling as the In-House page (1 night).
  const extend = useAction(
    async ({ id: stayId, idempotencyKey }: { id: string; idempotencyKey: string }) => {
      const r = await api.post(`/stays/${stayId}/extend`, { nights: 1 }, { 'Idempotency-Key': idempotencyKey });
      clearStayExtensionKey(stayId);
      return r;
    },
    { success: 'Stay extended by 1 night', invalidate: [...invalidate, '/stays/next-checkout'] },
  );
  // Same key-card status and issue endpoints as the In-House page.
  const canKeyCards = ['ADMIN', 'MANAGER', 'RECEPTIONIST'].includes(user?.role ?? '');
  const { data: kc } = useGet('/guest-key-cards/status', undefined, canKeyCards && !!f?.stay && f?.status === 'ACTIVE');
  const issue = useAction(
    async (stayId: string) => api.post(`/guest-key-cards/${stayId}/issue`, {}),
    { success: 'Guest key card issued and verified', invalidate: [`/guest-key-cards/stay/${f?.stay?.id}`] },
  );

  if (!f) return null;

  const name = f.guest ? `${f.guest.firstName} ${f.guest.lastName}` : f.group?.name;
  const txs: any[] = f.txs ?? [];
  const sum = (k: string) => txs.reduce((a, t) => a + Number(t[k] ?? 0), 0);
  const canReverse = f.status === 'ACTIVE' && REVERSE_ROLES.includes(user?.role ?? '');
  const keyReady = canKeyCards && !!f.stay && f.status === 'ACTIVE' && kc?.hardwareEnabled === true;
  const statusLabel = f.status === 'ACTIVE' ? 'Checked in' : f.status === 'CHECKED_OUT' ? 'Checked out' : 'Settled';
  const btn = 'inline-flex h-9 items-center gap-1.5 rounded-md px-3 text-sm font-medium text-white';
  const th = 'py-2 text-xs font-semibold uppercase text-muted-foreground';

  return (
    <div className="mx-auto max-w-5xl">
      <Card className="p-6">
        {/* Title + existing PDF / Send / Print actions (unchanged) */}
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-xl font-bold">Guest Folio - {name}</h1>
            <p className="text-sm text-muted-foreground">Total Guest Balance: <b className={owed(f.balance)}>{money(f.balance)}</b></p>
          </div>
          <div className="no-print flex gap-2">
            <Button variant="outline" onClick={() => pdf(`/folios/${id}/invoice.pdf`)}><FileDown className="h-4 w-4" /> PDF</Button>
            <Button variant="outline" onClick={() => setSendFor({})}><Send className="h-4 w-4" /> Send</Button>
            <Button variant="dark" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
          </div>
        </div>

        {/* Folio strip */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border bg-blue-50 p-3 text-sm">
          <div>
            <div className="font-semibold text-blue-800">Folio: {f.folioNo}</div>
            <div className="text-xs text-blue-700">Check-in: {stamp(f.stay?.checkInAt ?? f.createdAt)}</div>
            <div className="text-xs text-blue-700">Status: <b className="text-green-600">{statusLabel}</b></div>
          </div>
          <div className="text-center">
            <div className="text-xs text-blue-600">{f.groupId ? 'Group Balance' : 'Private Balance'}</div>
            <div className={`text-xl font-bold ${owed(f.balance)}`}>{money(f.balance)}</div>
          </div>
          <div className="no-print flex flex-wrap gap-2">
            {f.stay && f.guest && (
              <Link to={`/folios/${id}/registration-card`} className={`${btn} bg-green-600 hover:bg-green-700`}><FileText className="h-4 w-4" /> Registration Card</Link>
            )}
            {f.stay && f.status === 'ACTIVE' && (
              <button disabled={extend.isPending} className={`${btn} bg-green-600 hover:bg-green-700 disabled:opacity-60`}
                onClick={() => {
                  if (!window.confirm(`Extend ${name}'s stay in Room ${f.stay.room?.number} by one night?`)) return;
                  extend.mutate({ id: f.stay.id, idempotencyKey: getStayExtensionKey(f.stay.id) });
                }}>
                <CalendarPlus className="h-4 w-4" /> {extend.isPending ? 'Extending...' : f.stay.groupId ? 'Extend Group Guest Stay' : 'Extend Individual Guest Stay'}
              </button>
            )}
          </div>
        </div>

        {/* Add payment */}
        {f.status === 'ACTIVE' && (
          <div className="no-print mt-5 rounded-md border bg-slate-50 p-4">
            <h2 className="mb-3 text-sm font-semibold">Add Payment</h2>
            <div className="grid gap-3 md:grid-cols-[1fr_1fr_2fr]">
              <Field label="Amount (₦)"><Input type="number" min="0" placeholder="0.00" value={amt} onChange={(e) => setAmt(e.target.value)} /></Field>
              <Field label="Payment Method">
                <NativeSelect value={method} onChange={(e) => setMethod(e.target.value)}>
                  <option value="">Select Method</option><option value="CASH">Cash</option><option value="CARD">Card</option><option value="TRANSFER">Transfer</option>
                </NativeSelect>
              </Field>
              <Field label="Description"><Input placeholder="e.g., Payment for room charges" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            </div>
            <div className="mt-3 flex justify-end">
              <Button className="bg-green-600 text-white hover:bg-green-700" onClick={() => pay.mutate(undefined)} disabled={!Number(amt) || !method || pay.isPending}>Add Payment</Button>
            </div>
          </div>
        )}

        {/* Transaction history */}
        <h2 className="mb-2 mt-6 font-semibold">Transaction History</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="border-b bg-slate-50">
              <tr>
                <th className={`${th} px-1 text-left`}>Date</th><th className={`${th} text-left`}>Description</th>
                <th className={`${th} text-right`}>Bills</th><th className={`${th} text-right`}>Room Rate</th><th className={`${th} text-right`}>Payments</th><th className={`${th} text-right`}>Discount</th><th className={`${th} text-right`}>Balance</th>
                <th className={`${th} pl-3 text-left`}>Sales Point</th><th className={`${th} no-print text-left`}>Action</th>
              </tr>
            </thead>
            <tbody>
              {txs.map((t) => (
                <tr key={t.id} className={`border-b ${t.reversed ? 'opacity-60' : ''}`}>
                  <td className="whitespace-nowrap px-1 py-1.5">{stamp(t.createdAt)}</td>
                  <td className={t.reversed ? 'line-through' : ''}>{t.description}</td>
                  <td className="text-right text-red-600">{Number(t.bill) ? money(t.bill) : ''}</td>
                  <td className="text-right font-medium">{Number(t.roomRate) ? money(t.roomRate) : ''}</td>
                  <td className="text-right text-green-600">{Number(t.payment) ? money(t.payment) : ''}</td>
                  <td className="text-right text-amber-600">{Number(t.discount) ? money(t.discount) : ''}</td>
                  <td className={`text-right font-medium ${owed(t.balance)}`}>{money(t.balance)}</td>
                  <td className="pl-3">{t.salesPoint?.name ?? 'Frontdesk'}</td>
                  <td className="no-print whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      {Number(t.payment) > 0 && !t.isReversal && <button className="text-blue-700 hover:underline" onClick={() => setReceiptFor(t)}>Receipt</button>}
                      {t.reversed
                        ? <span className="text-slate-400">Reversed</span>
                        : !t.isReversal && canReverse && (
                          <button className="text-red-600 hover:underline" disabled={reverse.isPending}
                            onClick={() => { if (!window.confirm('Reverse this transaction?')) return; reverse.mutate(t.id); }}>Reverse</button>
                        )}
                      {/* Existing per-payment PDF + Send actions (unchanged) */}
                      {Number(t.payment) > 0 && !t.isReversal && (
                        <>
                          <button title="Receipt PDF" className="text-blue-700" onClick={() => pdf(`/folios/${id}/payments/${t.id}/receipt.pdf`)}><Receipt className="h-4 w-4" /></button>
                          <button title="Send receipt" className="text-blue-700" onClick={() => setSendFor({ txId: t.id })}><Send className="h-4 w-4" /></button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="px-1 py-2" colSpan={2}>Totals</td>
                <td className="text-right text-red-600">{money(sum('bill'))}</td>
                <td className="text-right">{money(sum('roomRate'))}</td>
                <td className="text-right text-green-600">{money(sum('payment'))}</td>
                <td className="text-right text-amber-600">{money(sum('discount'))}</td>
                <td className={`text-right ${owed(f.balance)}`}>{money(f.balance)}</td>
                <td colSpan={2} />
              </tr>
            </tbody>
          </table>
        </div>

        {/* Bottom actions */}
        <div className="no-print mt-6 flex items-center justify-between">
          <button className={`${btn} bg-blue-600 hover:bg-blue-700`} onClick={() => window.print()}><Printer className="h-4 w-4" /> Print Folio</button>
          <button
            disabled={!keyReady || issue.isPending}
            title={keyReady ? undefined : 'Key card issuance is unavailable (card reader not enabled, or no permission)'}
            className={`inline-flex h-9 items-center gap-1.5 rounded-md px-3 text-sm font-medium ${keyReady ? 'bg-slate-700 text-white hover:bg-slate-800' : 'cursor-not-allowed bg-slate-200 text-slate-500'}`}
            onClick={() => {
              if (!window.confirm(`Issue an additional guest key card for ${name} in Room ${f.stay.room?.number}?\n\nCopy mode keeps previously issued cards valid.`)) return;
              issue.mutate(f.stay.id);
            }}>
            <KeyRound className="h-4 w-4" /> {issue.isPending ? 'Issuing...' : 'Issue Key Card'}
          </button>
          {f.stay && f.status === 'ACTIVE'
            ? <button className={`${btn} bg-red-600 hover:bg-red-700`} onClick={() => setCheckout(true)}><LogOut className="h-4 w-4" /> Check Out</button>
            : <span />}
        </div>

        <DeliveryHistory folioId={id!} />
      </Card>

      <SendFolioDialog folioId={id!} open={!!sendFor} txId={sendFor?.txId} onClose={() => setSendFor(null)} />
      {receiptFor && <PaymentReceiptModal folio={f} tx={receiptFor} onClose={() => setReceiptFor(null)} />}
      <CheckoutDialog stay={checkout && f.stay ? { id: f.stay.id, guest: f.guest, room: f.stay.room } : null} onClose={() => { setCheckout(false); qc.invalidateQueries({ predicate: (q) => JSON.stringify(q.queryKey).includes('/folios') }); }} />
    </div>
  );
}