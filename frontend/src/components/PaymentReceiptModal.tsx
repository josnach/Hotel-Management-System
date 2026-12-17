import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Printer, X } from 'lucide-react';
import { money } from '@/lib/utils';

const LOGO = '/koraf-hotel-logo.png';
type PrintMode = 'thermal' | 'a4' | null;

/**
 * Receipt for ONE payment on a folio, with two print layouts:
 *  - Thermal 80mm (previewed in the modal)
 *  - A4 (a full-page layout; it only appears when printing)
 * The per-payment PDF button on the folio table is unchanged.
 */
export function PaymentReceiptModal({ folio, tx, onClose }: { folio: any; tx: any; onClose: () => void }) {
  const [printing, setPrinting] = useState<PrintMode>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Set the page size for the chosen layout first, then open the print dialog.
  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(null);
    window.addEventListener('afterprint', done, { once: true });
    const t = window.setTimeout(() => window.print(), 60);
    return () => { window.clearTimeout(t); window.removeEventListener('afterprint', done); };
  }, [printing]);

  const hotel = folio.hotel ?? {};
  const guest = folio.guest ? `${folio.guest.firstName} ${folio.guest.lastName}` : folio.group?.name ?? '—';
  const room = folio.stay?.room?.number;
  const receiptNo = `RCT-${folio.folioNo}-${String(tx.id).slice(-5).toUpperCase()}`;
  const when = new Date(tx.createdAt)
    .toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
    .replace(',', '');
  const method = tx.method ? tx.method.charAt(0) + tx.method.slice(1).toLowerCase() : '—';
  const cashier = tx.user?.fullName ?? tx.user?.username ?? '—';

  const pageRule = printing === 'a4' ? '@page { size: A4 portrait; margin: 14mm; }' : '@page { size: 80mm auto; margin: 0; }';
  const modeRule = printing === 'a4'
    ? '#thermal-receipt { display: none !important; } #a4-receipt { display: block !important; }'
    : '#a4-receipt { display: none !important; }';

  const Row = ({ k, v }: { k: string; v: string }) => (
    <div className="grid grid-cols-[92px_1fr] gap-1"><span>{k}:</span><span>{v}</span></div>
  );
  const Field = ({ k, v }: { k: string; v: string }) => (
    <div><div className="text-[11px] uppercase tracking-wide text-slate-500">{k}</div><div className="text-sm font-semibold">{v}</div></div>
  );

  return createPortal(
    <div className="receipt-overlay fixed inset-0 z-50 flex flex-col items-center gap-3 overflow-y-auto bg-slate-200/95 py-6">
      <style>{`
        @media print {
          #root { display: none !important; }
          body { background: #fff !important; }
          .receipt-overlay { position: static !important; display: block !important; padding: 0 !important; background: none !important; overflow: visible !important; }
          .receipt-toolbar, .receipt-head { display: none !important; }
          #thermal-receipt { width: 80mm !important; margin: 0 !important; box-shadow: none !important; border-radius: 0 !important; }
          ${pageRule}
          ${modeRule}
        }
      `}</style>

      <div className="receipt-toolbar flex gap-2 rounded-md bg-white p-2 shadow">
        <button className="inline-flex items-center gap-1.5 rounded bg-green-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-green-700" onClick={() => setPrinting('thermal')}>
          <Printer className="h-3.5 w-3.5" /> Print Thermal Receipt (80mm)
        </button>
        <button className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700" onClick={() => setPrinting('a4')}>
          <FileText className="h-3.5 w-3.5" /> Print A4 Receipt
        </button>
        <button className="inline-flex items-center gap-1.5 rounded bg-slate-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700" onClick={onClose}>
          <X className="h-3.5 w-3.5" /> Close
        </button>
      </div>

      {/* Thermal 80mm preview */}
      <div id="thermal-receipt" className="w-[80mm] overflow-hidden rounded-md bg-white shadow-lg">
        <div className="receipt-head bg-slate-700 px-3 py-1.5 text-center text-[11px] font-semibold text-white">Thermal Receipt Preview (80mm)</div>
        <div className="space-y-1 p-4 font-mono text-[12px] leading-snug text-black">
          <img src={LOGO} alt="" className="mx-auto mb-2 h-16" onError={hideBrokenLogo} />
          <div className="font-bold">{hotel.name}</div>
          <div className="font-bold">{hotel.address}</div>
          {hotel.phone && <div>Tel: {hotel.phone}</div>}
          <div className="pt-1">PAYMENT RECEIPT</div>
          <Row k="Receipt No" v={receiptNo} />
          <Row k="Date" v={when} />
          <Row k="Guest" v={guest} />
          <Row k="Folio" v={folio.folioNo} />
          <Row k="Payment Method" v={method} />
          <Row k="Cashier" v={cashier} />
          <div className="mt-2 grid grid-cols-[1fr_auto] gap-2 border-t border-dashed border-black pt-2 font-bold"><span>Description</span><span>Amount</span></div>
          <div className="grid grid-cols-[1fr_auto] gap-2"><span>{tx.description}</span><span>{money(tx.payment)}</span></div>
          <div className="mt-2 flex justify-between border-t border-dashed border-black pt-2 font-bold"><span>TOTAL PAID:</span><span>{money(tx.payment)}</span></div>
          <div className="flex justify-between"><span>Current Balance:</span><span>{money(folio.balance)}</span></div>
          <div className="pt-2">Thank you for your patronage!</div>
          <div>Computer Generated Receipt</div>
        </div>
      </div>

      {/* A4 layout: hidden on screen, shown only when printing A4 */}
      <div id="a4-receipt" className="hidden w-full bg-white font-sans text-slate-900">
        <div className="flex items-start justify-between border-b-2 border-blue-900 pb-4">
          <div className="flex items-center gap-4">
            <img src={LOGO} alt="" className="h-20 w-auto" onError={hideBrokenLogo} />
            <div>
              <div className="text-2xl font-bold text-blue-900">{hotel.name}</div>
              <div className="text-xs text-slate-600">{hotel.address}</div>
              <div className="text-xs text-slate-600">{[hotel.phone, hotel.email].filter(Boolean).join('  |  ')}</div>
              {hotel.website && <div className="text-xs text-slate-600">{hotel.website}</div>}
            </div>
          </div>
          <div className="text-right">
            <div className="text-xl font-bold">PAYMENT RECEIPT</div>
            <div className="mt-1 text-xs text-slate-600">No. {receiptNo}</div>
            <div className="text-xs text-slate-600">{when}</div>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-3 gap-x-8 gap-y-4">
          <Field k="Received from" v={guest} />
          <Field k="Room" v={room ?? '—'} />
          <Field k="Folio" v={folio.folioNo} />
          <Field k="Payment method" v={method} />
          <Field k="Received by" v={cashier} />
          <Field k="Date" v={when} />
        </div>

        <table className="mt-8 w-full border-collapse text-sm">
          <thead>
            <tr className="bg-slate-100 text-left text-xs uppercase tracking-wide text-slate-600">
              <th className="border border-slate-300 px-3 py-2">Description</th>
              <th className="border border-slate-300 px-3 py-2">Method</th>
              <th className="border border-slate-300 px-3 py-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="border border-slate-300 px-3 py-3">{tx.description}</td>
              <td className="border border-slate-300 px-3 py-3">{method}</td>
              <td className="border border-slate-300 px-3 py-3 text-right font-semibold">{money(tx.payment)}</td>
            </tr>
          </tbody>
        </table>

        <div className="mt-6 flex justify-end">
          <div className="w-80 space-y-2 text-sm">
            <div className="flex items-center justify-between rounded-md border border-green-300 bg-green-50 px-4 py-3">
              <span className="font-semibold text-green-800">Amount received</span>
              <span className="text-xl font-bold text-green-700">{money(tx.payment)}</span>
            </div>
            <div className="flex justify-between px-1"><span className="text-slate-600">Balance after this payment</span><span className="font-medium">{money(tx.balance)}</span></div>
            <div className="flex justify-between px-1"><span className="text-slate-600">Current folio balance</span><span className="font-medium">{money(folio.balance)}</span></div>
          </div>
        </div>

        <div className="mt-20 grid grid-cols-2 gap-16 text-xs text-slate-600">
          <div><div className="border-t border-slate-500 pt-1">Received by ({cashier})</div></div>
          <div><div className="border-t border-slate-500 pt-1">Guest signature</div></div>
        </div>

        <div className="mt-12 border-t pt-3 text-center text-xs text-slate-500">
          Thank you for choosing {hotel.name}. This receipt was generated electronically and is valid without a signature.
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Hide the logo if the file is missing, so the receipt still prints cleanly. */
function hideBrokenLogo(e: { currentTarget: HTMLImageElement }) {
  e.currentTarget.style.display = 'none';
}