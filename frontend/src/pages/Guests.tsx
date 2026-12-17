import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Eye, FileText, History, LogOut, Pencil, Search, ShieldAlert } from 'lucide-react';
import { api } from '@/lib/api';
import { useAction, useGet } from '@/lib/hooks';
import { d, dt, money } from '@/lib/utils';
import { Field, PageHeader, PrintButton } from '@/components/common';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ListCard } from '@/components/DataTable';
import { Badge, statusVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { CheckoutDialog } from './InHouse';
import { GuestCrmCard } from '@/components/GuestCrmCard';
import { useAuth } from '@/lib/auth';

export default function Guests() {
  const [sp] = useSearchParams();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState(sp.get('status') ?? 'CHECKED_IN');
  const [page, setPage] = useState(1);
  const [target, setTarget] = useState<any>(null);
  const { data, isLoading } = useGet('/guests', { q, status: status === 'ALL' ? undefined : status, page });
  const filters = [['CHECKED_IN', 'Checked In'], ['ALL', 'All Guests'], ['CHECKED_OUT', 'Checked Out']];
  return (
    <>
      <PageHeader title="Guests Management" subtitle="Manage all guest information and status" />
      <Card className="mb-4 flex flex-wrap items-end gap-4 p-4">
        <div className="min-w-[280px] flex-1"><label className="mb-1 block text-xs font-medium">Search by Name, Room, or Group</label>
          <div className="relative"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" /><Input className="pl-8" placeholder="Search guest name, room number, or group…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div></div>
        <div><label className="mb-1 block text-xs font-medium">Filter by Status</label>
          <div className="flex gap-2">{filters.map(([v, l]) => <Button key={v} size="sm" variant={status === v ? 'success' : 'outline'} onClick={() => { setStatus(v); setPage(1); }}>{l}</Button>)}</div></div>
      </Card>
      <p className="mb-2 text-sm text-muted-foreground">Showing {data?.rows?.length ?? 0} of {data?.total ?? 0} guests</p>
      <ListCard rows={data?.rows} loading={isLoading} cols={[
        { header: 'Guest Name', cell: (g: any) => <div><div className="font-semibold uppercase">{g.firstName} {g.lastName} {g.isVip && <Badge variant="yellow">VIP</Badge>} {g.isBlacklisted && <Badge variant="red">Blacklisted</Badge>}</div><div className="text-xs text-muted-foreground">{g.idNumber}</div></div> },
        { header: 'Contact', cell: (g: any) => g.phone },
        { header: 'Room', cell: (g: any) => g.room ? <Badge variant="green">{g.room}</Badge> : '—' },
        { header: 'Group', cell: (g: any) => g.group ?? '—' },
        { header: 'Status', cell: (g: any) => g.status ? <Badge variant={statusVariant(g.status)}>{g.status === 'CHECKED_IN' ? 'Checked In' : 'Checked Out'}</Badge> : '—' },
        { header: 'Balance', cell: (g: any) => <span className="font-semibold text-red-600">{money(g.balance)}</span> },
        { header: 'Actions', cell: (g: any) => <div className="flex gap-3"><Link to={`/guests/${g.id}`} className="text-blue-700"><Eye className="h-4 w-4" /></Link>{g.status === 'CHECKED_IN' && <button className="text-orange-600" onClick={() => setTarget({ id: g.stayId, guest: g, room: { number: g.room } })}><LogOut className="h-4 w-4" /></button>}</div> },
      ]} />
      <div className="mt-3 flex justify-end gap-2"><Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button><Button variant="outline" size="sm" disabled={(data?.rows?.length ?? 0) < 20} onClick={() => setPage(page + 1)}>Next</Button></div>
      <CheckoutDialog stay={target} onClose={() => setTarget(null)} />
    </>
  );
}

const ACTION = 'flex h-9 w-full items-center justify-center gap-2 rounded-md px-4 text-sm font-medium transition-colors';
const FOLIO_ROLES = ['ADMIN', 'MANAGER', 'RECEPTIONIST', 'ACCOUNTANT'];
const EDIT_ROLES = ['ADMIN', 'MANAGER', 'RECEPTIONIST'];

/** Edit guest details. Uses the existing PUT /guests/:id endpoint. */
function EditGuestDialog({ guest, onClose }: { guest: any; onClose: () => void }) {
  const [f, setF] = useState({
    firstName: guest.firstName ?? '', lastName: guest.lastName ?? '', phone: guest.phone ?? '', email: guest.email ?? '',
    address: guest.address ?? '', idType: guest.idType ?? '', idNumber: guest.idNumber ?? '', nationality: guest.nationality ?? '',
  });
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = useAction(
    () => {
      const t = (v: string) => v.trim();
      return api.put(`/guests/${guest.id}`, {
        firstName: t(f.firstName), lastName: t(f.lastName), phone: t(f.phone),
        ...(t(f.email) ? { email: t(f.email) } : {}),
        address: t(f.address), idType: t(f.idType), idNumber: t(f.idNumber), nationality: t(f.nationality),
      });
    },
    { success: 'Guest details updated', invalidate: [`/guests/${guest.id}`, '/guests', '/stays/in-house'], onSuccess: onClose },
  );
  const invalid = !f.firstName.trim() || !f.lastName.trim() || f.phone.trim().length < 5;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Edit Guest</DialogTitle><DialogDescription>Update this guest's contact and identification details.</DialogDescription></DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <Field label="First name"><Input value={f.firstName} onChange={set('firstName')} /></Field>
          <Field label="Last name"><Input value={f.lastName} onChange={set('lastName')} /></Field>
          <Field label="Phone"><Input value={f.phone} onChange={set('phone')} /></Field>
          <Field label="Email"><Input type="email" value={f.email} onChange={set('email')} /></Field>
          <Field label="ID type"><Input value={f.idType} onChange={set('idType')} /></Field>
          <Field label="ID number"><Input value={f.idNumber} onChange={set('idNumber')} /></Field>
          <Field label="Nationality"><Input value={f.nationality} onChange={set('nationality')} /></Field>
          <Field label="Address"><Input value={f.address} onChange={set('address')} /></Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save.mutate(undefined)} disabled={invalid || save.isPending}>{save.isPending ? 'Saving...' : 'Save changes'}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function GuestDetail() {
  const { user } = useAuth();
  const { id } = useParams();
  const { data: g } = useGet(`/guests/${id}`);

  // The current stay's folio supplies room, check-in time, balance and transaction count.
  const cur = g?.stays?.[0];
  const folioId: string | undefined = cur?.folio?.id;
  const canSeeFolio = FOLIO_ROLES.includes(user?.role ?? '');
  const { data: folio } = useGet(`/folios/${folioId}`, undefined, !!folioId && canSeeFolio);
  const [editing, setEditing] = useState(false);

  if (!g) return null;

  const room = folio?.stay?.room?.number ?? cur?.room?.number ?? g.room;
  const checkIn = folio?.stay?.checkInAt ?? cur?.checkInAt;
  const balance = folio?.balance ?? cur?.folio?.balance;
  const txCount = folio?.txs?.length ?? g.recentTransactions?.length ?? 0;
  const owed = (v: unknown) => (Number(v) > 0 ? 'text-red-600' : 'text-green-600');

  const Row = ({ k, v }: { k: string; v: any }) => <div><div className="text-xs text-muted-foreground">{k}</div><div className="font-semibold">{v || 'Not provided'}</div></div>;

  return (
    <div className="mx-auto max-w-5xl">
      {editing && <EditGuestDialog guest={g} onClose={() => setEditing(false)} />}
      <div className="mb-4 flex items-center justify-between rounded-lg bg-gradient-to-r from-blue-600 to-indigo-600 p-5 text-white">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-white/20 font-bold">{g.firstName[0]}{g.lastName[0]}</div>
          <div><div className="text-xl font-bold">{g.firstName} {g.lastName}</div><div className="text-sm opacity-80">Guest Details</div></div>
        </div>
        <Link to="/guests" className="inline-flex h-9 items-center gap-2 rounded-md bg-white/20 px-4 text-sm font-medium text-white transition-colors hover:bg-white/30">
          <ArrowLeft className="h-4 w-4" /> Back to Guests
        </Link>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <div className="space-y-4 md:col-span-2">
          <Card>
            <CardHeader><CardTitle>Guest Information</CardTitle></CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 gap-x-6 gap-y-4">
                <div className="space-y-4">
                  <div className="text-xs font-semibold text-muted-foreground">Personal Information</div>
                  <Row k="Full Name" v={`${g.firstName} ${g.lastName}`} /><Row k="Email" v={g.email} /><Row k="Phone" v={g.phone} />
                </div>
                <div className="space-y-4">
                  <div className="text-xs font-semibold text-muted-foreground">Identification</div>
                  <Row k="ID Type" v={g.idType} /><Row k="ID Number" v={g.idNumber} /><Row k="Address" v={g.address} />
                </div>
              </div>
              {cur && (
                <div className="mt-5 border-t pt-4">
                  <div className="mb-2 text-xs font-semibold text-muted-foreground">Current Stay</div>
                  <div className="grid grid-cols-3 gap-3">
                    <div className="rounded-md bg-blue-50 p-3"><div className="text-xs text-blue-600">Room Number</div><div className="text-2xl font-bold text-blue-700">{room ?? '—'}</div></div>
                    <div className="rounded-md bg-green-50 p-3"><div className="text-xs text-green-600">Check-in Time</div><div className="text-base font-bold text-green-700">{checkIn ? dt(checkIn) : '—'}</div></div>
                    <div className="rounded-md bg-purple-50 p-3"><div className="text-xs text-purple-600">Current Balance</div><div className="text-xl font-bold text-purple-700">{balance !== undefined ? money(balance) : '—'}</div></div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Recent Transactions</CardTitle></CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <thead className="text-xs uppercase text-muted-foreground"><tr><th className="py-1 text-left">Date</th><th className="text-left">Description</th><th className="text-left">Type</th><th className="text-right">Amount</th></tr></thead>
                <tbody>
                  {g.recentTransactions.map((t: any) => {
                    const credit = t.type === 'CREDIT';
                    return (
                      <tr key={t.id} className="border-t">
                        <td className="py-2.5">{d(t.createdAt)}</td><td>{t.description}</td>
                        <td><Badge variant={credit ? 'green' : 'red'}>{credit ? 'Credit' : 'Debit'}</Badge></td>
                        <td className={`text-right font-semibold ${credit ? 'text-green-600' : 'text-red-600'}`}>{money(t.bill || t.payment)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          <GuestCrmCard id={g.id} />

          <Card>
            <CardHeader><CardTitle>Guest Status</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Check-in Status</span><Badge>{g.checkInStatus === 'CHECKED_IN' ? 'Checked In' : 'Checked Out'}</Badge></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Group Status</span><Badge>{g.groupStatus}</Badge></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Created</span><span className="font-medium">{d(g.createdAt)}</span></div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Quick Actions</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              {cur?.folio && (
                <Link to={`/folios/${cur.folio.id}`} className={`${ACTION} bg-blue-600 text-white hover:bg-blue-700`}><FileText className="h-4 w-4" /> View Folio</Link>
              )}
              {/* Existing print feature, unchanged */}
              <PrintButton label="Print Folio" />
              {EDIT_ROLES.includes(user?.role ?? '') && (
                <Button variant="secondary" className={`${ACTION} bg-yellow-100 text-yellow-800 hover:bg-yellow-200`} onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> Edit Guest</Button>
              )}
              <Link to="/reports/security" className={`${ACTION} bg-blue-600 text-white hover:bg-blue-700`}><ShieldAlert className="h-4 w-4" /> Create Security Report</Link>
              {FOLIO_ROLES.includes(user?.role ?? '') && (
                <Link to={`/guests/${id}/history`} className={`${ACTION} bg-green-600 text-white hover:bg-green-700`}><History className="h-4 w-4" /> Guest History</Link>
              )}
            </CardContent>
          </Card>

          {cur && (
            <Card>
              <CardHeader><CardTitle>Balance Summary</CardTitle></CardHeader>
              <CardContent className="space-y-2">
                <div className="rounded-md bg-slate-50 p-3"><div className="text-xs text-muted-foreground">Current Balance</div><div className={`text-xl font-bold ${owed(balance)}`}>{balance !== undefined ? money(balance) : '—'}</div></div>
                <div className="rounded-md bg-blue-50 p-3"><div className="text-xs text-blue-600">Total Transactions</div><div className="text-xl font-bold text-blue-700">{txCount}</div></div>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}