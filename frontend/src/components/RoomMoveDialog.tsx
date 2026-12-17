import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, CreditCard } from 'lucide-react';

import { api } from '@/lib/api';
import { useAction, useGet } from '@/lib/hooks';
import { money } from '@/lib/utils';
import { ErrorBox, Field } from '@/components/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input, NativeSelect, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';

type Settlement = { status: 'PAY_EXTRA' | 'CREDIT' | 'SETTLED'; amount: number; message: string };

const tone = {
  PAY_EXTRA: { box: 'border-red-200 bg-red-50 text-red-800', label: 'Guest must pay' },
  CREDIT: { box: 'border-green-200 bg-green-50 text-green-800', label: 'Guest has credit' },
  SETTLED: { box: 'border-slate-200 bg-slate-50 text-slate-700', label: 'Settled' },
} as const;

function SettlementBanner({ s }: { s: Settlement }) {
  const t = tone[s.status];
  return (
    <div className={`rounded-lg border p-3 ${t.box}`}>
      <div className="text-xs font-semibold uppercase tracking-wide">{t.label}</div>
      {s.status !== 'SETTLED' && <div className="text-2xl font-bold">{money(s.amount)}</div>}
      <div className="mt-1 text-sm">{s.message}</div>
    </div>
  );
}

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="flex items-center justify-between gap-4 py-1 text-sm">
    <span className="text-muted-foreground">{label}</span>
    <span className="text-right font-medium">{children}</span>
  </div>
);

/**
 * Move an in-house guest to another room. The price difference and the "guest owes / has credit"
 * result are calculated by the server and shown BEFORE anything is saved.
 */
export function RoomMoveDialog({ stay, onClose }: { stay: any | null; onClose: () => void }) {
  const [toRoomId, setToRoomId] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState<'TONIGHT' | 'TOMORROW'>('TONIGHT');
  const [reason, setReason] = useState('');
  const [collect, setCollect] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('CASH');
  const [done, setDone] = useState<any>(null);

  // One Idempotency-Key per distinct request, kept across retries so a double-click or a flaky
  // connection can never post the same move twice.
  const keyRef = useRef<{ sig: string; key: string } | null>(null);

  useEffect(() => {
    if (!stay) {
      setToRoomId('');
      setEffectiveFrom('TONIGHT');
      setReason('');
      setCollect(false);
      setPayAmount('');
      setPayMethod('CASH');
      setDone(null);
      keyRef.current = null;
    }
  }, [stay]);

  const stayId = stay?.id as string | undefined;

  const options = useGet(`/stays/${stayId}/room-move/options`, undefined, !!stayId);
  const preview = useGet(
    `/stays/${stayId}/room-move/preview`,
    { toRoomId, effectiveFrom },
    !!stayId && !!toRoomId,
  );
  const q = preview.data;

  // Pre-fill the payment box with what is owed whenever the quote changes.
  useEffect(() => {
    if (q?.settlement?.status === 'PAY_EXTRA') setPayAmount(String(q.settlement.amount));
    else setCollect(false);
  }, [q?.settlement?.status, q?.settlement?.amount]);

  const keyFor = () => {
    const sig = `${stayId}|${toRoomId}|${effectiveFrom}`;
    if (keyRef.current?.sig !== sig) keyRef.current = { sig, key: crypto.randomUUID() };
    return keyRef.current.key;
  };

  const confirm = useAction(
    async () => {
      try {
        return await api.post(
          `/stays/${stayId}/room-move`,
          {
            toRoomId,
            effectiveFrom,
            reason,
            expectedAdjustment: q?.adjustment,
            payment:
              collect && Number(payAmount) > 0
                ? { amount: Number(payAmount), method: payMethod }
                : undefined,
          },
          { 'Idempotency-Key': keyFor() },
        );
      } catch (e) {
        // Price or room availability may have changed: show the guest-facing numbers again before retrying.
        void preview.refetch();
        throw e;
      }
    },
    {
      success: 'Guest moved to the new room',
      invalidate: [
        '/stays/in-house',
        '/stays/next-checkout',
        '/rooms',
        '/guests',
        '/folios',
        `/guest-key-cards/stay/${stayId}`,
      ],
      onSuccess: (r) => {
        keyRef.current = null;
        setDone(r);
      },
    },
  );

  const canConfirm =
    !!q && !preview.isFetching && reason.trim().length >= 3 && !confirm.isPending;

  const dir = q?.direction as 'UPGRADE' | 'DOWNGRADE' | 'SAME_RATE' | undefined;

  return (
    <Dialog open={!!stay} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            Move {stay?.guest?.firstName} {stay?.guest?.lastName} to another room
          </DialogTitle>
          <DialogDescription>
            Currently in Room {stay?.room?.number}. Pick the new room to see the price difference before you confirm.
          </DialogDescription>
        </DialogHeader>

        {done ? (
          <div className="space-y-3">
            <div className="rounded-lg border bg-muted/20 p-3 text-sm">
              <div className="flex items-center gap-2 font-semibold">
                Room {done.fromRoom} <ArrowRight className="h-4 w-4" /> Room {done.toRoom}
                <Badge variant={done.direction === 'UPGRADE' ? 'blue' : done.direction === 'DOWNGRADE' ? 'orange' : 'gray'}>
                  {done.direction.replace('_', ' ')}
                </Badge>
              </div>
              {done.replayed && (
                <div className="mt-1 text-xs text-muted-foreground">This move had already been recorded.</div>
              )}
            </div>
            <SettlementBanner s={done.settlement} />
            {done.paymentRecorded > 0 && (
              <p className="text-sm">Payment of {money(done.paymentRecorded)} was recorded on the folio.</p>
            )}
            {done.keyCardsRevoked > 0 && (
              <div className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                <CreditCard className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  {done.keyCardsRevoked} key card(s) for the old room were marked revoked. Issue a new key card for
                  Room {done.toRoom} and collect the old one.
                </span>
              </div>
            )}
            <Button onClick={onClose} className="w-full">Done</Button>
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="Move to room">
              <NativeSelect value={toRoomId} onChange={(e) => setToRoomId(e.target.value)} disabled={options.isLoading}>
                <option value="">{options.isLoading ? 'Loading rooms…' : 'Select a room'}</option>
                {options.data?.rooms?.map((r: any) => (
                  <option key={r.id} value={r.id}>
                    {r.number} · {r.typeName} · {money(r.rate)}/night
                    {r.direction === 'UPGRADE' ? ` (+${money(r.rateDifferencePerNight)})` : r.direction === 'DOWNGRADE' ? ` (−${money(Math.abs(r.rateDifferencePerNight))})` : ''}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {options.isError && <ErrorBox error={options.error} />}
            {options.data && options.data.rooms.length === 0 && (
              <p className="text-sm text-amber-700">
                No clean, free room is available for the guest's remaining stay.
              </p>
            )}

            <Field
              label="New rate applies from"
              hint="Tonight re-prices every remaining night. Tomorrow leaves tonight at the old rate."
            >
              <NativeSelect value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value as any)}>
                <option value="TONIGHT">Tonight (all remaining nights)</option>
                <option value="TOMORROW">Tomorrow (tonight stays at the old rate)</option>
              </NativeSelect>
            </Field>

            {toRoomId && preview.isError && <ErrorBox error={preview.error} />}

            {toRoomId && q && (
              <div className={`space-y-3 ${preview.isFetching ? 'opacity-60' : ''}`}>
                <div className="rounded-lg border p-3">
                  <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
                    Room {q.fromRoom.number} <ArrowRight className="h-4 w-4" /> Room {q.toRoom.number}
                    <Badge variant={dir === 'UPGRADE' ? 'blue' : dir === 'DOWNGRADE' ? 'orange' : 'gray'}>
                      {dir?.replace('_', ' ')}
                    </Badge>
                  </div>
                  <Row label="Rate per night">
                    {money(q.fromRoom.rate)} <ArrowRight className="mx-1 inline h-3 w-3" /> {money(q.toRoom.rate)}
                  </Row>
                  <Row label="Nights re-priced">{q.nightsRepriced}</Row>
                  <Row label="Those nights, before">{money(q.oldAmount)}</Row>
                  <Row label="Those nights, after">{money(q.newAmount)}</Row>
                  <div className="my-1 border-t" />
                  <Row label={q.adjustment >= 0 ? 'Added to bill' : 'Credited to bill'}>
                    <span className={q.adjustment > 0 ? 'text-red-600' : q.adjustment < 0 ? 'text-green-600' : ''}>
                      {q.adjustment > 0 ? '+' : q.adjustment < 0 ? '−' : ''}
                      {money(Math.abs(q.adjustment))}
                    </span>
                  </Row>
                  <Row label="Folio balance now → after">
                    {money(q.balanceBefore)} <ArrowRight className="mx-1 inline h-3 w-3" /> {money(q.balanceAfter)}
                  </Row>
                </div>

                <SettlementBanner s={q.settlement} />

                {q.warnings?.map((w: string) => (
                  <div key={w} className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {w}
                  </div>
                ))}

                {q.settlement.status === 'PAY_EXTRA' && (
                  <div className="rounded-lg border p-3">
                    <label className="flex items-center justify-between text-sm">
                      <span>Collect payment now</span>
                      <Switch checked={collect} onCheckedChange={setCollect} />
                    </label>
                    {collect && (
                      <div className="mt-3 grid grid-cols-2 gap-3">
                        <Field label="Amount (NGN)">
                          <Input
                            type="number"
                            min="0"
                            max={q.settlement.amount}
                            value={payAmount}
                            onChange={(e) => setPayAmount(e.target.value)}
                          />
                        </Field>
                        <Field label="Method">
                          <NativeSelect value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                            <option value="CASH">Cash</option>
                            <option value="CARD">Card</option>
                            <option value="TRANSFER">Transfer</option>
                          </NativeSelect>
                        </Field>
                      </div>
                    )}
                  </div>
                )}

                {q.settlement.status === 'CREDIT' && (
                  <p className="text-xs text-muted-foreground">
                    The credit stays on the guest's folio. Use it against other charges, or settle it at check-out.
                  </p>
                )}
              </div>
            )}

            <Field label="Reason for the room change">
              <Textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Guest requested a larger room / AC fault in 101"
              />
            </Field>

            <Button className="w-full" disabled={!canConfirm} onClick={() => confirm.mutate(undefined)}>
              {confirm.isPending ? 'Moving guest…' : 'Confirm room move'}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}