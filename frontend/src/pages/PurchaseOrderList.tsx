import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Download,
  FileSpreadsheet,
  FileText,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Loading } from '@/components/common';
import { downloadCsv, errText, naira, shortDate, ui } from '@/lib/finUi';

type Status = 'DRAFT' | 'PENDING' | 'APPROVED' | 'PARTIALLY_RECEIVED' | 'RECEIVED' | 'CANCELLED';
type VatTreatment = 'PENDING_REVIEW' | 'RECOVERABLE' | 'NON_RECOVERABLE';

interface Reviewer {
  id: string;
  fullName: string | null;
  username: string;
}

interface Row {
  id: string;
  poNo: string;
  supplier: string;
  orderDate: string;
  expectedDelivery: string | null;
  status: Status;
  total: string | number;
  itemCount: number;
  vatAmount?: string | number;
  vatTreatment?: VatTreatment;
  vatInvoiceNumber?: string | null;
  vatInvoiceDate?: string | null;
  vatSupplierTin?: string | null;
  vatReviewedAt?: string | null;
  vatReviewNote?: string | null;
  vatReviewedBy?: Reviewer | null;
}

interface Response {
  summary: {
    total: number;
    draft: number;
    pending: number;
    approved: number;
    partiallyReceived: number;
    received: number;
    cancelled: number;
  };
  rows: Row[];
}

interface SupplierOption {
  id: string;
  name: string;
}

interface Filters {
  status: string;
  start: string;
  end: string;
  supplierId: string;
  q: string;
}

interface PurchaseOrderDocument {
  id: string;
  poId: string;
  uploadedById: string | null;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  uploadedBy?: {
    id: string;
    fullName: string | null;
    username: string;
  } | null;
}

interface DocumentsResponse {
  documents: PurchaseOrderDocument[];
}

const EMPTY: Filters = {
  status: '',
  start: '',
  end: '',
  supplierId: '',
  q: '',
};

const STATUSES: { value: Status; label: string }[] = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'PARTIALLY_RECEIVED', label: 'Partially received' },
  { value: 'RECEIVED', label: 'Received' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

const BADGE: Record<Status, string> = {
  DRAFT: 'bg-blue-100 text-blue-700',
  PENDING: 'bg-yellow-100 text-yellow-800',
  APPROVED: 'bg-green-100 text-green-700',
  PARTIALLY_RECEIVED: 'bg-orange-100 text-orange-800',
  RECEIVED: 'bg-purple-100 text-purple-700',
  CANCELLED: 'bg-red-100 text-red-700',
};

const VAT_BADGE: Record<VatTreatment, string> = {
  PENDING_REVIEW: 'bg-amber-100 text-amber-800',
  RECOVERABLE: 'bg-green-100 text-green-700',
  NON_RECOVERABLE: 'bg-gray-100 text-gray-700',
};

const TILES: {
  key: keyof Response['summary'];
  label: string;
  text: string;
  border: string;
}[] = [
  { key: 'total', label: 'Total', text: 'text-gray-900', border: 'border-gray-200' },
  { key: 'draft', label: 'Draft', text: 'text-blue-700', border: 'border-blue-100' },
  { key: 'pending', label: 'Pending', text: 'text-yellow-700', border: 'border-yellow-200' },
  { key: 'approved', label: 'Approved', text: 'text-green-700', border: 'border-green-200' },
  { key: 'partiallyReceived', label: 'Partially received', text: 'text-orange-700', border: 'border-orange-200' },
  { key: 'received', label: 'Received', text: 'text-purple-700', border: 'border-purple-200' },
  { key: 'cancelled', label: 'Cancelled', text: 'text-red-700', border: 'border-red-200' },
];

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const ACCEPTED_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];

function vatLabel(value?: VatTreatment) {
  if (value === 'RECOVERABLE') return 'Recoverable';
  if (value === 'NON_RECOVERABLE') return 'Non-recoverable';
  return 'Pending review';
}

function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function PurchaseOrderList() {
  const qc = useQueryClient();
  const { user } = useAuth();

  const role = user?.role ?? '';
  const canApprove = role === 'ADMIN' || role === 'MANAGER';
  const canAccount = role === 'ACCOUNTANT' || role === 'ADMIN' || role === 'MANAGER';
  const canReviewVat = role === 'ACCOUNTANT';
  const canReceive = ['STOREKEEPER', 'ADMIN', 'MANAGER'].includes(role);
  const canUploadDocuments = ['ACCOUNTANT', 'ADMIN', 'MANAGER'].includes(role);
  const canDeleteDocuments = role === 'ADMIN' || role === 'MANAGER';

  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [applied, setApplied] = useState<Filters>(EMPTY);
  const [error, setError] = useState('');

  const [selectedPo, setSelectedPo] = useState<Row | null>(null);
  const [modalError, setModalError] = useState('');
  const [reviewTreatment, setReviewTreatment] =
    useState<'RECOVERABLE' | 'NON_RECOVERABLE'>('NON_RECOVERABLE');
  const [confirmRecoverable, setConfirmRecoverable] = useState(false);
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState('');
  const [supplierTin, setSupplierTin] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const suppliers = useQuery({
    queryKey: ['po-supplier-options'],
    queryFn: () => api.get('/finance/suppliers/options') as Promise<SupplierOption[]>,
  });

  const q = useQuery({
    queryKey: ['purchase-orders', applied],
    queryFn: () => api.get('/finance/purchase-orders', { ...applied }) as Promise<Response>,
  });

  const documentsQuery = useQuery({
    queryKey: ['purchase-order-documents', selectedPo?.id],
    queryFn: () =>
      api.get<DocumentsResponse>(
        `/documents/purchase-orders/${encodeURIComponent(selectedPo!.id)}`,
      ),
    enabled: Boolean(selectedPo),
  });

  const act = useMutation({
    mutationFn: (v: {
      id: string;
      action: 'submit' | 'approve' | 'cancel' | 'receive';
      body?: unknown;
    }) => api.post(`/finance/purchase-orders/${v.id}/${v.action}`, v.body),
    onSuccess: () => {
      setError('');
      void qc.invalidateQueries({ queryKey: ['purchase-orders'] });
    },
    onError: (e) => setError(errText(e)),
  });

  const reviewMutation = useMutation({
    mutationFn: (v: { id: string; body: Record<string, unknown> }) =>
      api.post(`/finance/purchase-orders/${v.id}/review-vat`, v.body),
    onSuccess: () => {
      setModalError('');
      setSelectedPo(null);
      void qc.invalidateQueries({ queryKey: ['purchase-orders'] });
    },
    onError: (e) => setModalError(errText(e)),
  });

  const uploadMutation = useMutation({
    mutationFn: async (v: { id: string; file: File }) => {
      const form = new FormData();
      form.append('file', v.file);
      return api.upload(
        `/documents/purchase-orders/${encodeURIComponent(v.id)}`,
        form,
      );
    },
    onSuccess: () => {
      setSelectedFile(null);
      setModalError('');
      void qc.invalidateQueries({
        queryKey: ['purchase-order-documents', selectedPo?.id],
      });
    },
    onError: (e) => setModalError(errText(e)),
  });

  const deleteMutation = useMutation({
    mutationFn: (v: { poId: string; documentId: string }) =>
      api.del(
        `/documents/purchase-orders/${encodeURIComponent(v.poId)}/${encodeURIComponent(v.documentId)}`,
      ),
    onSuccess: () => {
      setModalError('');
      void qc.invalidateQueries({
        queryKey: ['purchase-order-documents', selectedPo?.id],
      });
    },
    onError: (e) => setModalError(errText(e)),
  });

  const downloadMutation = useMutation({
    mutationFn: (doc: PurchaseOrderDocument) => {
      if (!selectedPo) throw new Error('Select a purchase order first.');
      return api.download(
        `/documents/purchase-orders/${encodeURIComponent(selectedPo.id)}/${encodeURIComponent(doc.id)}/download`,
        doc.originalName,
      );
    },
    onError: (e) => setModalError(errText(e)),
  });

  const run = (
    id: string,
    action: 'submit' | 'approve' | 'cancel',
    question: string,
  ) => {
    if (window.confirm(question)) act.mutate({ id, action });
  };

  const receive = (id: string) => {
    if (!window.confirm(
      'Receive this order into stock? This adds the items to inventory and posts the journal.',
    )) return;

    const paid = window.confirm(
      'Has the supplier already been paid?\n\nOK = paid from bank, Cancel = still owed.',
    );
    act.mutate({ id, action: 'receive', body: { paid } });
  };

  const openDocuments = (row: Row) => {
    setModalError('');
    setSelectedFile(null);
    setSelectedPo(row);
  };

  const openVatReview = (row: Row) => {
    setModalError('');
    setReviewTreatment('NON_RECOVERABLE');
    setConfirmRecoverable(false);
    setInvoiceNumber('');
    setInvoiceDate('');
    setSupplierTin('');
    setReviewNote('');
    setSelectedFile(null);
    setSelectedPo(row);
  };

  const submitVatReview = () => {
    if (!selectedPo) return;

    if (reviewNote.trim().length < 10) {
      setModalError('Enter a review note of at least 10 characters.');
      return;
    }

    if (
      reviewTreatment === 'RECOVERABLE' &&
      (
        !confirmRecoverable ||
        !invoiceNumber.trim() ||
        !invoiceDate ||
        !supplierTin.trim() ||
        (documentsQuery.data?.documents.length ?? 0) < 1
      )
    ) {
      setModalError(
        'Recoverable VAT requires explicit confirmation, invoice number, invoice date, supplier TIN and at least one supporting document.',
      );
      return;
    }

    const body: Record<string, unknown> = {
      vatTreatment: reviewTreatment,
      confirmRecoverable:
        reviewTreatment === 'RECOVERABLE' && confirmRecoverable,
      vatReviewNote: reviewNote.trim(),
    };

    if (invoiceNumber.trim()) body.vatInvoiceNumber = invoiceNumber.trim();
    if (invoiceDate) body.vatInvoiceDate = invoiceDate;
    if (supplierTin.trim()) body.vatSupplierTin = supplierTin.trim();

    reviewMutation.mutate({ id: selectedPo.id, body });
  };

  const uploadDocument = () => {
    if (!selectedPo || !selectedFile) return;

    if (selectedFile.size > MAX_FILE_SIZE) {
      setModalError('The selected file exceeds the 10 MB limit.');
      return;
    }

    if (!ACCEPTED_FILE_TYPES.includes(selectedFile.type)) {
      setModalError('Only PDF, JPG, JPEG and PNG files are allowed.');
      return;
    }

    uploadMutation.mutate({ id: selectedPo.id, file: selectedFile });
  };

  const exportCsv = () => {
    const rows = q.data?.rows ?? [];
    downloadCsv('purchase-orders.csv', [
      [
        'PO Number',
        'Supplier',
        'Order Date',
        'Expected Delivery',
        'Items',
        'Total (NGN)',
        'VAT Amount (NGN)',
        'VAT Treatment',
        'Status',
      ],
      ...rows.map((r) => [
        r.poNo,
        r.supplier,
        shortDate(r.orderDate),
        shortDate(r.expectedDelivery),
        r.itemCount,
        Number(r.total).toFixed(2),
        Number(r.vatAmount ?? 0).toFixed(2),
        vatLabel(r.vatTreatment),
        r.status,
      ]),
    ]);
  };

  const set = (k: keyof Filters) => (e: { target: { value: string } }) =>
    setDraft((d) => ({ ...d, [k]: e.target.value }));

  const selectedDocuments = documentsQuery.data?.documents ?? [];
  const selectedVatTreatment = selectedPo?.vatTreatment ?? 'PENDING_REVIEW';
  const canUploadSelected =
    Boolean(selectedPo) &&
    selectedVatTreatment === 'PENDING_REVIEW' &&
    selectedPo?.status !== 'PARTIALLY_RECEIVED' &&
    selectedPo?.status !== 'RECEIVED' &&
    selectedPo?.status !== 'CANCELLED' &&
    canUploadDocuments;

  const canReviewSelected =
    Boolean(selectedPo) &&
    canReviewVat &&
    selectedPo?.status === 'APPROVED' &&
    selectedVatTreatment === 'PENDING_REVIEW' &&
    Number(selectedPo?.vatAmount ?? 0) > 0;

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between">
        <div>
          <h1 className={ui.h1}>Purchase Orders</h1>
          <p className={ui.sub}>Manage your procurement and supplier orders</p>
        </div>
        <div className="flex gap-3">
          <button type="button" className={ui.btnGreen} onClick={exportCsv}>
            <FileSpreadsheet className="h-4 w-4" />
            Export
          </button>
          <Link to="/finance/purchase-orders/new" className={ui.btnBlue}>
            <Plus className="h-4 w-4" />
            New Purchase Order
          </Link>
        </div>
      </div>

      <div className={`p-5 ${ui.card}`}>
        <div className="grid gap-4 md:grid-cols-4">
          <div>
            <label className={ui.label}>Status</label>
            <select className={ui.input} value={draft.status} onChange={set('status')}>
              <option value="">All Status</option>
              {STATUSES.map((s) => (
                <option key={s.value} value={s.value}>{s.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={ui.label}>Start Date</label>
            <input type="date" className={ui.input} value={draft.start} onChange={set('start')} />
          </div>
          <div>
            <label className={ui.label}>End Date</label>
            <input type="date" className={ui.input} value={draft.end} onChange={set('end')} />
          </div>
          <div>
            <label className={ui.label}>Supplier</label>
            <select className={ui.input} value={draft.supplierId} onChange={set('supplierId')}>
              <option value="">All Suppliers</option>
              {(suppliers.data ?? []).map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="mt-4 grid items-end gap-4 md:grid-cols-4">
          <div className="md:col-span-3">
            <label className={ui.label}>Search</label>
            <input
              className={ui.input}
              placeholder="Search by PO number or supplier name..."
              value={draft.q}
              onChange={set('q')}
            />
          </div>
          <div className="flex gap-3">
            <button
              type="button"
              className={`${ui.btnBlue} flex-1 justify-center`}
              onClick={() => setApplied(draft)}
            >
              Filter
            </button>
            <button
              type="button"
              className={`${ui.btnGrey} justify-center`}
              onClick={() => {
                setDraft(EMPTY);
                setApplied(EMPTY);
              }}
            >
              Clear
            </button>
          </div>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-7">
        {TILES.map((t) => (
          <div key={t.key} className={`rounded-lg border bg-white p-4 text-center ${t.border}`}>
            <div className={`text-sm font-medium ${t.key === 'total' ? 'text-gray-900' : t.text}`}>
              {t.label}
            </div>
            <div className={`text-2xl font-bold ${t.text}`}>
              {q.data?.summary[t.key] ?? 0}
            </div>
          </div>
        ))}
      </div>

      {error && (
        <p className="rounded-md bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>
      )}

      <div className={ui.card}>
        <div className="border-b border-gray-100 px-5 py-4">
          <h2 className={ui.section}>Purchase Orders</h2>
          <p className="text-sm text-gray-500">
            {q.data?.rows.length ?? 0} purchase orders found
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50">
                {[
                  'PO Number',
                  'Supplier',
                  'Order Date',
                  'Expected Delivery',
                  'Items',
                  'Total',
                  'VAT Amount',
                  'VAT Review',
                  'Status',
                  'Actions',
                ].map((h) => (
                  <th key={h} className={ui.th}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {q.isLoading ? (
                <tr><td colSpan={10}><Loading /></td></tr>
              ) : !q.data?.rows.length ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-gray-500">
                    No purchase orders found.
                  </td>
                </tr>
              ) : (
                q.data.rows.map((r) => (
                  <tr key={r.id} className="border-t border-gray-100 text-gray-900">
                    <td className="whitespace-nowrap px-4 py-3 font-medium">{r.poNo}</td>
                    <td className="px-4 py-3">{r.supplier}</td>
                    <td className="whitespace-nowrap px-4 py-3">{shortDate(r.orderDate)}</td>
                    <td className="whitespace-nowrap px-4 py-3">{shortDate(r.expectedDelivery)}</td>
                    <td className="px-4 py-3">{r.itemCount}</td>
                    <td className="whitespace-nowrap px-4 py-3">{naira(r.total)}</td>
                    <td className="whitespace-nowrap px-4 py-3">
                      {naira(r.vatAmount ?? 0)}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${VAT_BADGE[r.vatTreatment ?? 'PENDING_REVIEW']}`}>
                        {vatLabel(r.vatTreatment)}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${BADGE[r.status]}`}>
                        {r.status.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (char) => char.toUpperCase())}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <div className="flex flex-wrap gap-3">
                        {r.status === 'DRAFT' && canAccount && (
                          <button
                            type="button"
                            className="text-blue-600 hover:underline"
                            onClick={() => run(r.id, 'submit', 'Submit this order for approval?')}
                          >
                            Submit
                          </button>
                        )}
                        {r.status === 'PENDING' && canApprove && (
                          <button
                            type="button"
                            className="text-green-600 hover:underline"
                            onClick={() => run(r.id, 'approve', 'Approve this purchase order?')}
                          >
                            Approve
                          </button>
                        )}
                        {(r.status === 'APPROVED' || r.status === 'PARTIALLY_RECEIVED') && canReceive && (
                          <button
                            type="button"
                            className="text-purple-600 hover:underline"
                            onClick={() => receive(r.id)}
                          >
                            Receive
                          </button>
                        )}
                        {r.status !== 'PARTIALLY_RECEIVED' &&
                          r.status !== 'RECEIVED' &&
                          r.status !== 'CANCELLED' &&
                          canAccount && (
                            <button
                              type="button"
                              className="text-red-600 hover:underline"
                              onClick={() => run(r.id, 'cancel', 'Cancel this purchase order?')}
                            >
                              Cancel
                            </button>
                          )}
                        <button
                          type="button"
                          className="text-slate-600 hover:underline"
                          onClick={() => openDocuments(r)}
                        >
                          Documents
                        </button>
                        {canReviewVat &&
                          r.status === 'APPROVED' &&
                          Number(r.vatAmount ?? 0) > 0 &&
                          (r.vatTreatment ?? 'PENDING_REVIEW') === 'PENDING_REVIEW' && (
                            <button
                              type="button"
                              className="text-amber-700 hover:underline"
                              onClick={() => openVatReview(r)}
                            >
                              Review VAT
                            </button>
                          )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selectedPo && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 sm:p-8"
          role="dialog"
          aria-modal="true"
          aria-labelledby="po-document-title"
        >
          <div className="my-auto w-full max-w-3xl rounded-xl bg-white shadow-xl">
            <div className="flex items-start justify-between border-b border-gray-200 px-6 py-4">
              <div>
                <h2 id="po-document-title" className="text-lg font-semibold text-gray-900">
                  {selectedPo.poNo} — Documents and VAT
                </h2>
                <p className="mt-1 text-sm text-gray-500">
                  {selectedPo.supplier}
                </p>
              </div>
              <button
                type="button"
                className="rounded-md p-2 text-gray-500 hover:bg-gray-100"
                aria-label="Close"
                onClick={() => setSelectedPo(null)}
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-6 px-6 py-5">
              {modalError && (
                <p className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
                  {modalError}
                </p>
              )}

              <section>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold text-gray-900">VAT information</h3>
                  <span className={`rounded-full px-2 py-1 text-xs font-medium ${VAT_BADGE[selectedVatTreatment]}`}>
                    {vatLabel(selectedVatTreatment)}
                  </span>
                </div>

                <div className="mt-3 grid gap-3 rounded-lg bg-gray-50 p-4 sm:grid-cols-2">
                  <div>
                    <p className="text-xs text-gray-500">VAT amount</p>
                    <p className="font-semibold text-gray-900">
                      {naira(selectedPo.vatAmount ?? 0)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">Review date</p>
                    <p className="font-medium text-gray-900">
                      {selectedPo.vatReviewedAt ? shortDate(selectedPo.vatReviewedAt) : 'Not reviewed'}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">Invoice number</p>
                    <p className="font-medium text-gray-900">
                      {selectedPo.vatInvoiceNumber || '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">Invoice date</p>
                    <p className="font-medium text-gray-900">
                      {selectedPo.vatInvoiceDate ? shortDate(selectedPo.vatInvoiceDate) : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">Supplier TIN</p>
                    <p className="font-medium text-gray-900">
                      {selectedPo.vatSupplierTin || '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">Reviewed by</p>
                    <p className="font-medium text-gray-900">
                      {selectedPo.vatReviewedBy
                        ? selectedPo.vatReviewedBy.fullName || selectedPo.vatReviewedBy.username
                        : '—'}
                    </p>
                  </div>
                  {selectedPo.vatReviewNote && (
                    <div className="sm:col-span-2">
                      <p className="text-xs text-gray-500">Review note</p>
                      <p className="whitespace-pre-wrap text-sm text-gray-800">
                        {selectedPo.vatReviewNote}
                      </p>
                    </div>
                  )}
                </div>
              </section>

              <section>
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-semibold text-gray-900">Supporting documents</h3>
                  <span className="text-xs text-gray-500">
                    {selectedDocuments.length} file(s)
                  </span>
                </div>

                {documentsQuery.isLoading ? (
                  <div className="py-4"><Loading /></div>
                ) : documentsQuery.isError ? (
                  <p className="mt-3 text-sm text-red-600">
                    {errText(documentsQuery.error)}
                  </p>
                ) : selectedDocuments.length === 0 ? (
                  <p className="mt-3 rounded-lg border border-dashed border-gray-300 p-5 text-center text-sm text-gray-500">
                    No supporting documents uploaded.
                  </p>
                ) : (
                  <div className="mt-3 divide-y divide-gray-100 rounded-lg border border-gray-200">
                    {selectedDocuments.map((doc) => (
                      <div
                        key={doc.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <FileText className="h-5 w-5 shrink-0 text-gray-500" />
                          <div className="min-w-0">
                            <p className="break-all text-sm font-medium text-gray-900">
                              {doc.originalName}
                            </p>
                            <p className="text-xs text-gray-500">
                              {fileSize(doc.sizeBytes)} · {shortDate(doc.createdAt)}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 text-sm text-blue-600 hover:underline disabled:opacity-50"
                            disabled={downloadMutation.isPending}
                            onClick={() => downloadMutation.mutate(doc)}
                          >
                            <Download className="h-4 w-4" />
                            Download
                          </button>
                          {canDeleteDocuments && canUploadSelected && (
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 text-sm text-red-600 hover:underline disabled:opacity-50"
                              disabled={deleteMutation.isPending}
                              onClick={() => {
                                if (window.confirm(`Delete ${doc.originalName}?`)) {
                                  deleteMutation.mutate({
                                    poId: selectedPo.id,
                                    documentId: doc.id,
                                  });
                                }
                              }}
                            >
                              <Trash2 className="h-4 w-4" />
                              Delete
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {canUploadSelected && (
                  <div className="mt-4 rounded-lg border border-gray-200 p-4">
                    <label className={ui.label}>Upload supporting document</label>
                    <p className="mb-3 text-xs text-gray-500">
                      PDF, JPG or PNG. Maximum file size: 10 MB.
                    </p>
                    <div className="flex flex-col gap-3 sm:flex-row">
                      <input
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                        className="block w-full text-sm text-gray-700 file:mr-3 file:rounded-md file:border-0 file:bg-gray-100 file:px-3 file:py-2"
                        onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                      />
                      <button
                        type="button"
                        className={`${ui.btnBlue} justify-center`}
                        disabled={!selectedFile || uploadMutation.isPending}
                        onClick={uploadDocument}
                      >
                        <Upload className="h-4 w-4" />
                        {uploadMutation.isPending ? 'Uploading...' : 'Upload'}
                      </button>
                    </div>
                    {selectedFile && (
                      <p className="mt-2 text-xs text-gray-600">
                        Selected: {selectedFile.name} ({fileSize(selectedFile.size)})
                      </p>
                    )}
                  </div>
                )}
              </section>

              {canReviewSelected && (
                <section className="border-t border-gray-200 pt-5">
                  <h3 className="font-semibold text-gray-900">Review supplier VAT</h3>
                  <p className="mt-1 text-sm text-gray-500">
                    Review the supplier's tax documentation before deciding whether the VAT is recoverable.
                  </p>

                  <div className="mt-4 space-y-4">
                    <div>
                      <label className={ui.label}>VAT treatment</label>
                      <select
                        className={ui.input}
                        value={reviewTreatment}
                        onChange={(e) => {
                          setReviewTreatment(e.target.value as 'RECOVERABLE' | 'NON_RECOVERABLE');
                          setConfirmRecoverable(false);
                        }}
                      >
                        <option value="NON_RECOVERABLE">Non-recoverable — include VAT in cost</option>
                        <option value="RECOVERABLE">Recoverable — input VAT receivable</option>
                      </select>
                    </div>

                    {reviewTreatment === 'RECOVERABLE' && (
                      <>
                        <div className="grid gap-4 sm:grid-cols-3">
                          <div>
                            <label className={ui.label}>VAT invoice number</label>
                            <input
                              className={ui.input}
                              maxLength={100}
                              value={invoiceNumber}
                              onChange={(e) => setInvoiceNumber(e.target.value)}
                            />
                          </div>
                          <div>
                            <label className={ui.label}>VAT invoice date</label>
                            <input
                              type="date"
                              className={ui.input}
                              value={invoiceDate}
                              onChange={(e) => setInvoiceDate(e.target.value)}
                            />
                          </div>
                          <div>
                            <label className={ui.label}>Supplier TIN</label>
                            <input
                              className={ui.input}
                              maxLength={50}
                              value={supplierTin}
                              onChange={(e) => setSupplierTin(e.target.value)}
                            />
                          </div>
                        </div>
                        <label className="flex items-start gap-2 text-sm text-gray-700">
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={confirmRecoverable}
                            onChange={(e) => setConfirmRecoverable(e.target.checked)}
                          />
                          <span>
                            I confirm that I have reviewed the supporting tax documentation
                            and this purchase qualifies for recoverable input VAT.
                          </span>
                        </label>
                        <p className="text-xs text-amber-700">
                          At least one supporting document must be uploaded before recoverable VAT can be approved.
                        </p>
                      </>
                    )}

                    <div>
                      <label className={ui.label}>Review note (minimum 10 characters)</label>
                      <textarea
                        className={ui.input}
                        rows={3}
                        maxLength={1000}
                        value={reviewNote}
                        onChange={(e) => setReviewNote(e.target.value)}
                        placeholder="Record the reason for this VAT treatment..."
                      />
                    </div>

                    <div className="flex flex-wrap justify-end gap-3">
                      <button
                        type="button"
                        className={ui.btnGrey}
                        onClick={() => setSelectedPo(null)}
                      >
                        Close
                      </button>
                      <button
                        type="button"
                        className={ui.btnBlue}
                        disabled={
                          reviewMutation.isPending ||
                          reviewNote.trim().length < 10 ||
                          (
                            reviewTreatment === 'RECOVERABLE' &&
                            (
                              !confirmRecoverable ||
                              !invoiceNumber.trim() ||
                              !invoiceDate ||
                              !supplierTin.trim() ||
                              selectedDocuments.length === 0
                            )
                          )
                        }
                        onClick={submitVatReview}
                      >
                        {reviewMutation.isPending ? 'Saving review...' : 'Save VAT review'}
                      </button>
                    </div>
                  </div>
                </section>
              )}
            </div>

            <div className="flex justify-end border-t border-gray-200 px-6 py-4">
              <button
                type="button"
                className={ui.btnGrey}
                onClick={() => setSelectedPo(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}