
import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  LogOut,
  CalendarPlus,
  ArrowRightLeft,
  FileText,
  CreditCard,
  Plus,
  ShieldCheck,
} from 'lucide-react';

import { api } from '@/lib/api';
import { useAction, useGet } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { dt, initials, money } from '@/lib/utils';
import { Field, PageHeader } from '@/components/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Input, NativeSelect } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { RoomMoveDialog } from '@/components/RoomMoveDialog';
import {
  getStayExtensionKey,
  clearStayExtensionKey,
} from '@/lib/stay-extension';

/**
 * Guest key-card history and issuance.
 *
 * Only ADMIN, MANAGER and RECEPTIONIST see this component.
 * Hardware availability is obtained from the backend.
 */
function GuestKeyCardsPanel({ stay }: { stay: any }) {
  const historyPath = `/guest-key-cards/stay/${stay.id}`;

  const {
    data: status,
    isLoading: statusLoading,
    isError: statusError,
  } = useGet('/guest-key-cards/status');

  const {
    data: history,
    isLoading: cardsLoading,
    isError: cardsError,
  } = useGet(historyPath);

  const issue = useAction(
    () => api.post(`/guest-key-cards/${stay.id}/issue`, {}),
    {
      success: 'Guest key card issued and verified',
      invalidate: [historyPath],
    },
  );

  const hardwareEnabled = status?.hardwareEnabled === true;

  const handleIssue = () => {
    if (!hardwareEnabled || issue.isPending) return;

    const confirmed = window.confirm(
      `Issue an additional guest key card for ${stay.guest.firstName} ${stay.guest.lastName} in Room ${stay.room.number}?\n\nCopy mode will be used so previously issued guest cards remain valid.`,
    );

    if (confirmed) {
      issue.mutate(undefined);
    }
  };

  return (
    <div className="mt-3 w-full rounded-lg border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <CreditCard className="h-4 w-4 text-muted-foreground" />
          <span className="text-sm font-semibold">
            Guest Key Cards
          </span>
        </div>

        {statusLoading ? (
          <Badge variant="gray">Checking reader...</Badge>
        ) : statusError ? (
          <Badge variant="yellow">Status unavailable</Badge>
        ) : hardwareEnabled ? (
          <Badge variant="blue">Reader enabled</Badge>
        ) : (
          <Badge variant="yellow">Issuance disabled</Badge>
        )}
      </div>

      {statusLoading && (
        <p className="mt-2 text-xs text-muted-foreground">
          Checking guest key-card hardware availability...
        </p>
      )}

      {statusError && (
        <p className="mt-2 text-xs text-amber-700">
          Hardware status could not be verified. Card issuance is disabled
          until the server status can be confirmed.
        </p>
      )}

      {!statusLoading && !statusError && !hardwareEnabled && (
        <p className="mt-2 text-xs text-muted-foreground">
          Guest key-card issuance is currently unavailable because the
          physical lock reader has not been enabled and verified.
          Existing card records remain available for viewing.
        </p>
      )}

      {hardwareEnabled && (
        <div className="mt-2">
          <Button
            size="sm"
            variant="outline"
            onClick={handleIssue}
            disabled={issue.isPending}
          >
            <Plus className="mr-1 h-3.5 w-3.5" />
            {issue.isPending
              ? 'Issuing card...'
              : 'Issue Additional Card'}
          </Button>

          <p className="mt-1 text-xs text-muted-foreground">
            Additional cards use copy mode. Previously issued cards
            must remain valid.
          </p>
        </div>
      )}

      <div className="mt-3 border-t pt-3">
        <div className="mb-2 flex items-center gap-2 text-xs font-semibold">
          <ShieldCheck className="h-3.5 w-3.5" />
          Issued Card History
        </div>

        {cardsLoading && (
          <p className="text-xs text-muted-foreground">
            Loading card history...
          </p>
        )}

        {cardsError && (
          <p className="text-xs text-red-600">
            Unable to load guest key-card history.
          </p>
        )}

        {!cardsLoading &&
          !cardsError &&
          (history?.cards?.length ?? 0) === 0 && (
            <p className="text-xs text-muted-foreground">
              No guest key cards have been recorded for this stay.
            </p>
          )}

        {!cardsLoading &&
          !cardsError &&
          history?.cards?.map((card: any) => (
            <div
              key={card.id}
              className="flex flex-wrap items-center justify-between gap-3 border-b py-2 last:border-b-0"
            >
              <div className="min-w-[180px]">
                <div className="text-sm font-medium">
                  Card: {card.cardSerial}
                </div>

                <div className="text-xs text-muted-foreground">
                  Room {card.roomNumber}
                  {' · '}
                  Issued {dt(card.issuedAt)}
                </div>

                <div className="text-xs text-muted-foreground">
                  Checkout: {dt(card.checkoutAt)}
                </div>

                <div className="text-xs text-muted-foreground">
                  Issued by: {card.issuedBy?.username ?? 'Unknown'}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={card.status === 'ACTIVE' ? 'blue' : 'gray'}
                >
                  {card.status}
                </Badge>

                {card.verified && (
                  <Badge variant="green">
                    Verified
                  </Badge>
                )}

                {card.copyMode && card.sdkFlags === 8 && (
                  <Badge variant="gray">
                    Copy mode
                  </Badge>
                )}
              </div>
            </div>
          ))}
      </div>
    </div>
  );
}

export function CheckoutDialog({
  stay,
  onClose,
}: {
  stay: any;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('CASH');
  const [city, setCity] = useState(false);

  const go = useAction(
    () =>
      api.post(`/stays/${stay.id}/check-out`, {
        payment:
          Number(amount) > 0
            ? { amount: Number(amount), method }
            : undefined,
        moveToCityLedger: city,
      }),
    {
      success: 'Guest checked out',
      invalidate: [
        '/stays/in-house',
        '/stays/next-checkout',
        '/rooms',
        '/guests',
      ],
      onSuccess: onClose,
    },
  );

  return (
    <Dialog open={!!stay} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Check out {stay?.guest?.firstName} {stay?.guest?.lastName}
          </DialogTitle>
          <DialogDescription>
            Room {stay?.room?.number}. Record any final payment, then confirm.
          </DialogDescription>
        </DialogHeader>

        <Field label="Payment amount (NGN)">
          <Input
            type="number"
            min="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>

        <Field label="Payment method">
          <NativeSelect
            value={method}
            onChange={(e) => setMethod(e.target.value)}
          >
            <option value="CASH">Cash</option>
            <option value="CARD">Card</option>
            <option value="TRANSFER">Transfer</option>
          </NativeSelect>
        </Field>

        <label className="flex items-center justify-between text-sm">
          <span>Move any balance to the city ledger</span>
          <Switch checked={city} onCheckedChange={setCity} />
        </label>

        <Button onClick={() => go.mutate(undefined)} disabled={go.isPending}>
          Confirm check-out
        </Button>
      </DialogContent>
    </Dialog>
  );
}

export default function InHouse() {
  const { data } = useGet('/stays/in-house');
  const [target, setTarget] = useState<any>(null);
 const [moveTarget, setMoveTarget] = useState<any>(null);
  const { user } = useAuth();

  const canViewGuestKeyCards = [
    'ADMIN',
    'MANAGER',
    'RECEPTIONIST',
  ].includes(user?.role ?? '');

  const extend = useAction(
    async ({
      id,
      idempotencyKey,
    }: {
      id: string;
      idempotencyKey: string;
    }) => {
      const result = await api.post(
        `/stays/${id}/extend`,
        { nights: 1 },
        { 'Idempotency-Key': idempotencyKey },
      );

      // Clear the key only after the server confirms success.
      clearStayExtensionKey(id);

      return result;
    },
    {
      success: 'Stay extended by 1 night',
      invalidate: ['/stays/in-house', '/stays/next-checkout'],
    },
  );

  return (
    <>
      <PageHeader
        title="In-House Guests"
        subtitle={`${data?.length ?? 0} guests currently checked in`}
      />

      <Card className="divide-y">
        {data?.map((s: any) => (
          <div key={s.id} className="p-4">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-blue-100 text-xs font-bold text-blue-700">
                {initials(`${s.guest.firstName} ${s.guest.lastName}`)}
              </div>

              <div className="min-w-[180px] flex-1">
                <div className="font-medium">
                  {s.guest.firstName} {s.guest.lastName}{' '}
                  {s.guest.isVip && <Badge variant="yellow">VIP</Badge>}
                </div>

                {s.guest.preferences && (
                  <div className="text-xs text-amber-700">
                    Prefers: {s.guest.preferences}
                  </div>
                )}

                <div className="text-xs text-muted-foreground">
                  Checked In: {dt(s.checkInAt)} · Proposed Departure:{' '}
                  {dt(s.expectedDeparture)}
                </div>
              </div>

              <div>
                <Badge variant="blue">Room {s.room.number}</Badge>
                <div className="mt-1 text-xs text-muted-foreground">
                  {s.group ? s.group.name : 'Individual Guest'}
                </div>
              </div>

              <div className="text-xs text-muted-foreground">
                {s.guest.email ?? 'No email'}
                <br />
                {s.guest.phone}
              </div>

              <div className="w-28 text-right font-semibold text-red-600">
                {money(s.balance)}
              </div>

              <div className="flex items-center gap-2">
                {s.folio && (
                  <Link to={`/folios/${s.folio.id}`} title="Folio">
                    <FileText className="h-4 w-4 text-green-600" />
                  </Link>
                )}

                <Button
                  size="sm"
                  variant="outline"
                  className="text-green-700"
                  disabled={extend.isPending}
                  onClick={() => {
                    const confirmed = window.confirm(
                      `Extend ${s.guest.firstName} ${s.guest.lastName}'s stay in Room ${s.room.number} by one night?`,
                    );

                    if (confirmed) {
                      extend.mutate({
                        id: s.id,
                        idempotencyKey: getStayExtensionKey(s.id),
                      });
                    }
                  }}
                >
                  <CalendarPlus className="h-3.5 w-3.5" />
                  {extend.isPending ? 'Extending...' : 'Extend'}
                </Button>
                                  {canViewGuestKeyCards && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-blue-700"
                    onClick={() => setMoveTarget(s)}
                  >
                    <ArrowRightLeft className="h-3.5 w-3.5" />
                    Move Room
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  className="text-red-700"
                  onClick={() => setTarget(s)}
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Check Out
                </Button>
              </div>
            </div>

            {canViewGuestKeyCards && (
              <GuestKeyCardsPanel stay={s} />
            )}
          </div>
        ))}

        {!data?.length && (
          <div className="py-10 text-center text-sm text-muted-foreground">
            No guests are checked in.
          </div>
        )}
      </Card>

      <CheckoutDialog
        stay={target}
        onClose={() => setTarget(null)}
      />
            <RoomMoveDialog
        stay={moveTarget}
        onClose={() => setMoveTarget(null)}
      />
    </>
  );
}
