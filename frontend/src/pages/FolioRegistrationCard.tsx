import { Link, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { openPdf } from '@/lib/api';
import { useGet } from '@/lib/hooks';
import { dt, d, money } from '@/lib/utils';

/** Guest Registration Card for a folio's stay. Route: /folios/:id/registration-card */
export default function FolioRegistrationCard() {
  const { id } = useParams();
  const { data: f } = useGet(`/folios/${id}`);
  if (!f) return null;

  const g = f.guest;
  const s = f.stay;
  if (!g || !s) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center text-sm">
        <p className="mb-3 text-muted-foreground">A registration card is only available for an individual guest stay.</p>
        <Link to={`/folios/${id}`} className="text-blue-700 underline">Back to Folio</Link>
      </div>
    );
  }

  const hotel = f.hotel ?? {};
  const txs: any[] = f.txs ?? [];
  const charges = txs.reduce((a, t) => a + Number(t.bill ?? 0), 0);
  const payments = txs.reduce((a, t) => a + Number(t.payment ?? 0), 0);
  const recent = [...txs].reverse().slice(0, 5);
  const bal = Number(f.balance ?? 0);

  const Item = ({ k, children, className = '' }: { k: string; children: any; className?: string }) => (
    <div className={`min-w-0 ${className}`}><div className="text-xs text-slate-500">{k}</div><div className="break-words text-sm font-medium">{children || 'N/A'}</div></div>
  );

  return (
    <div className="mx-auto max-w-3xl">
      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          #reg-card, #reg-card * { visibility: visible !important; }
          #reg-card { position: absolute; left: 0; top: 0; width: 100%; box-shadow: none !important; }
          .reg-actions { display: none !important; }
          @page { size: A4 portrait; margin: 10mm; }
        }
      `}</style>

      <div id="reg-card" className="overflow-hidden rounded-lg bg-white shadow-md">
        <div className="flex items-start justify-between bg-gradient-to-r from-blue-800 to-blue-600 p-5 text-white">
          <div>
            <h1 className="text-2xl font-bold">{hotel.name}</h1>
            <div className="mt-1 text-xs opacity-90">{hotel.address}</div>
            <div className="text-xs opacity-90">{[hotel.phone, hotel.email].filter(Boolean).join(' | ')}</div>
          </div>
          <div className="text-right">
            <div className="text-[10px] tracking-wide opacity-80">GUEST REGISTRATION CARD</div>
            <div className="text-xl font-bold">#{f.folioNo}</div>
          </div>
        </div>

        <div className="space-y-5 p-6">
          <div className="grid gap-6 md:grid-cols-2">
            <section>
              <h2 className="mb-3 border-b pb-1 text-sm font-semibold">Guest Information</h2>
              <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                <Item k="Full Name">{g.firstName} {g.lastName}</Item>
                <Item k="Phone">{g.phone}</Item>
                <Item k="Email">{g.email}</Item>
                <Item k="ID Type">{g.idType}</Item>
                <Item k="ID Number">{g.idNumber}</Item>
                <Item k="Address">{g.address}</Item>
              </div>
            </section>
            <section>
              <h2 className="mb-3 border-b pb-1 text-sm font-semibold">Stay Details</h2>
              <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                <div><div className="text-xs text-slate-500">Room Number</div><div className="text-lg font-semibold text-blue-700">{s.room?.number ?? 'N/A'}</div></div>
                <Item k="Room Type">{s.room?.roomType?.name}</Item>
                <div><div className="text-xs text-slate-500">Rate (per night)</div><div className="text-sm font-medium text-green-600">{money(s.nightlyRate)}</div></div>
                <Item k="Status">{s.status === 'CHECKED_IN' ? 'Active' : 'Checked Out'}</Item>
                <Item k="Check-in Date">{dt(s.checkInAt)}</Item>
                <Item k="Departure Date">{dt(s.checkOutAt ?? s.expectedDeparture)}</Item>
              </div>
            </section>
          </div>

          <div className="grid grid-cols-3 gap-4 border-t border-dashed pt-4">
            <Item k="Number of Guests">{String(s.numGuests ?? 1)}</Item>
            <Item k="Group">{f.group?.name ?? 'None'}</Item>
            <Item k="Checked In By">{f.checkedInBy ?? 'System'}</Item>
          </div>

          <div>
            <div className="mb-1 text-xs text-slate-500">Special Requests</div>
            <div className="rounded border border-yellow-200 bg-yellow-50 px-3 py-2 text-sm">{s.specialRequests || 'None'}</div>
          </div>

          <section className="border-t border-dashed pt-4">
            <h2 className="mb-3 text-sm font-semibold">Financial Summary</h2>
            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="rounded-md border bg-slate-50 p-3"><div className="text-[10px] text-slate-500">TOTAL CHARGES</div><div className="text-lg font-bold text-red-600">{money(charges)}</div></div>
              <div className="rounded-md border bg-slate-50 p-3"><div className="text-[10px] text-slate-500">TOTAL PAYMENTS</div><div className="text-lg font-bold text-green-600">{money(payments)}</div></div>
              <div className="rounded-md border border-green-200 bg-green-50/40 p-3"><div className="text-[10px] text-slate-500">BALANCE</div><div className={`text-lg font-bold ${bal > 0 ? 'text-red-600' : 'text-green-600'}`}>{money(bal)}</div></div>
            </div>
          </section>

          <section>
            <h2 className="mb-2 text-sm font-semibold">Recent Transactions</h2>
            <table className="w-full text-xs">
              <thead className="border-b text-[10px] uppercase text-slate-500"><tr><th className="py-1.5 text-left">Date</th><th className="text-left">Description</th><th className="text-right">Amount</th></tr></thead>
              <tbody>
                {recent.map((t) => {
                  const credit = Number(t.payment) > 0;
                  return (
                    <tr key={t.id} className="border-b">
                      <td className="py-1.5">{d(t.createdAt)}</td>
                      <td>{t.description}</td>
                      <td className={`text-right font-medium ${credit ? 'text-green-600' : 'text-red-600'}`}>{credit ? '+' : '-'}{money(credit ? t.payment : t.bill)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>

          <div className="flex items-end justify-between border-t pt-3 text-[10px] text-slate-500">
            <span>Generated: {new Date().toLocaleString('en-NG')}</span>
            <span className="text-center"><b className="block text-slate-700">{hotel.name}</b>Thank you for choosing us</span>
            <span>{hotel.website}</span>
          </div>
        </div>

        <div className="reg-actions flex items-center justify-between border-t bg-slate-50 px-6 py-3">
          <span className="text-xs text-slate-500">This registration card is for record keeping purposes.</span>
          <div className="flex gap-2">
            {/* Existing registration-card PDF endpoint (unchanged) */}
            <button className="rounded border border-slate-300 bg-white px-4 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
              onClick={() => openPdf(`/stays/${s.id}/registration-card.pdf`).catch((e: Error) => toast.error(e.message))}>PDF</button>
            <button className="rounded bg-blue-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-700" onClick={() => window.print()}>Print</button>
            <Link to={`/folios/${id}`} className="rounded bg-slate-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-700">Back to Folio</Link>
          </div>
        </div>
      </div>
    </div>
  );
}