
import { useState } from 'react';
import { Link, Outlet, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Clock3,
  Building2,
  ChevronDown,
  ChevronUp,
  DoorOpen,
  KeyRound,
  LayoutDashboard,
  LogOut,
  ShieldCheck,
  Store,
  UserCircle,
  Users,
} from 'lucide-react';

import { ApiError, api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { canAccessPath, filterNavigation } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { useGet } from '@/lib/hooks';
import { useStaffNotificationsSocket } from '@/hooks/useStaffNotificationsSocket';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import { NAV, isGroup, type NavSection } from './nav';
import { NotificationBell } from './NotificationBell';
import { MobileNav } from './MobileNav';

const trigger =
  'flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium text-white/90 outline-none hover:bg-white/10 data-[state=open]:bg-white/15';

type SalesPointLink = { id: string; name: string };

function SectionMenu({
  section,
  unpaid,
  salesPoints,
}: {
  section: NavSection;
  unpaid: number;
  salesPoints: SalesPointLink[];
}) {
  const nav = useNavigate();
  const [open, setOpen] = useState<string | null>(null);
  const [spOpen, setSpOpen] = useState(false);
  const Icon = section.icon;

  return (
    <DropdownMenu
      onOpenChange={(o) => {
        if (!o) {
          setOpen(null);
          setSpOpen(false);
        }
      }}
    >
      <DropdownMenuTrigger className={trigger}>
        <Icon className="h-4 w-4" />
        {section.label}
        <ChevronDown className="h-3.5 w-3.5 opacity-70" />
      </DropdownMenuTrigger>

      <DropdownMenuContent className="w-64">
        {section.items.map((it) =>
          isGroup(it) ? (
            <div key={it.label}>
              <DropdownMenuItem
                className="justify-between font-medium"
                onSelect={(e) => {
                  e.preventDefault();
                  setOpen(open === it.label ? null : it.label);
                }}
              >
                {it.label}
                {open === it.label ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </DropdownMenuItem>

              {open === it.label &&
                it.children.map((c) => (
                  <DropdownMenuItem
                    key={c.to}
                    className="pl-7 text-slate-600"
                    onSelect={() => nav(c.to)}
                  >
                    {c.label}
                  </DropdownMenuItem>
                ))}
            </div>
          ) : it.to === '/sales-points' ? (
            /* Sales Points: label opens the management page, chevron opens the list. */
            <div key={it.to}>
              <div className="flex items-center">
                <DropdownMenuItem
                  className="flex-1 gap-2 font-medium"
                  onSelect={() => nav('/sales-points')}
                >
                  <Store className="h-4 w-4" />
                  {it.label}
                </DropdownMenuItem>

                <button
                  type="button"
                  aria-label={spOpen ? 'Hide sales points' : 'Show sales points'}
                  aria-expanded={spOpen}
                  className="mr-1 rounded p-2 text-slate-600 hover:bg-accent"
                  onClick={() => setSpOpen((v) => !v)}
                >
                  {spOpen ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>

              {spOpen &&
                salesPoints.map((sp) => (
                  <DropdownMenuItem
                    key={sp.id}
                    className="gap-2 pl-7 text-slate-600"
                    onSelect={() => nav(`/pos?salesPoint=${sp.id}`)}
                  >
                    <Store className="h-3.5 w-3.5" />
                    {sp.name}
                  </DropdownMenuItem>
                ))}
            </div>
          ) : (
            <DropdownMenuItem
              key={it.to}
              className="justify-between font-medium"
              onSelect={() => nav(it.to)}
            >
              {it.label}

              {it.badge === 'unpaid' && unpaid > 0 && (
                <span className="rounded-full bg-red-600 px-1.5 text-[10px] font-bold text-white">
                  {unpaid}
                </span>
              )}
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppShell() {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const role = user?.role;

  // Only roles with an approved front-desk workflow see next checkout.
  const canViewNextCheckout = canAccessPath(role, '/next-checkout');

  // Unpaid bills are relevant to POS staff and management/accounting.
  const canViewUnpaidBills = [
    'ADMIN',
    'MANAGER',
    'WAITER',
  ].includes(role ?? '');

  // The current dashboard notification endpoint aggregates sensitive
  // information across finance, inventory and hotel operations.
  // Until it has role-specific responses, restrict it to management.
  const canViewDashboardNotifications = [
    'ADMIN',
    'MANAGER',
  ].includes(role ?? '');

  const { data: due } = useQuery({
    queryKey: ['due-count'],
    queryFn: () => api.get('/stays/due-count'),
    refetchInterval: 60_000,
    enabled: canViewNextCheckout,
  });

  const { data: unpaid } = useQuery({
    queryKey: ['unpaid-count'],
    queryFn: () => api.get('/orders/unpaid-count'),
    refetchInterval: 60_000,
    enabled: canViewUnpaidBills,
  });

  const { data: notes } = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api.get('/dashboard/notifications'),
    refetchInterval: 60_000,
    enabled: canViewDashboardNotifications,
    refetchOnWindowFocus: true,
    retry: (failureCount, error) => {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        return false;
      }
      return failureCount < 2;
    },
    retryDelay: (attemptIndex) => Math.min(1_000 * 2 ** attemptIndex, 5_000),
  });

  const queryClient = useQueryClient();

  // Unread count for the bell: every role sees only the notifications for its own role.
  const { data: myNotes } = useQuery({
    queryKey: ['staff-notifications-unread'],
    queryFn: () =>
      api.get<{ unreadCount: number }>('/staff-notifications', {
        status: 'unread',
        limit: 1,
      }),
    refetchInterval: 60_000,
    enabled: Boolean(user),
  });

  // A new notification arrives over the WebSocket, so refresh the badge straight away.
  useStaffNotificationsSocket(() => {
    void queryClient.invalidateQueries({
      queryKey: ['staff-notifications-unread'],
    });
  });

  // Active sales points for the Sales & Retail menu (same endpoint POS uses).
  const canViewSalesPoints = ['ADMIN', 'MANAGER', 'WAITER'].includes(role ?? '');
  const { data: salesPoints } = useGet<SalesPointLink[]>(
    '/sales-points',
    {},
    canViewSalesPoints,
  );

  // Filter both sections and their nested links using the same
  // permissions used by Protected() in App.tsx.
  const visibleSections = NAV
    .filter((section) => !section.roles || section.roles.includes(role ?? ''))
    .map((section) => ({
      ...section,
      items: filterNavigation(section.items, role),
    }))
    .filter((section) => section.items.length > 0);

  return (
    <div className="min-h-screen">
      <header className="no-print sticky top-0 z-40">
        <div className="flex items-center gap-1 bg-gradient-to-r from-blue-900 via-blue-800 to-indigo-800 px-2 py-1.5 shadow sm:gap-2 sm:px-4">
          {/* Phones, tablets and laptops below 1536px: menu lives in a slide-out drawer. */}
          <div className="shrink-0 2xl:hidden">
            <MobileNav
              sections={visibleSections}
              unpaid={unpaid?.count ?? 0}
              salesPoints={salesPoints ?? []}
            />
          </div>

          <Link to="/" className="mr-1 flex shrink-0 items-center gap-2 text-white sm:mr-3">
            <Building2 className="h-6 w-6" />
            <span className="hidden text-sm font-bold leading-tight sm:block">
              Koraf
              <br />
              Hotels
            </span>
          </Link>

          {canViewNextCheckout && (
            <Link
              to="/next-checkout"
              title="Next Checkout"
              aria-label="Next Checkout"
              className={cn(trigger, 'shrink-0 bg-white/10 px-2 lg:px-3')}
            >
              <DoorOpen className="h-4 w-4" />
              <span className="hidden lg:inline">Next Checkout</span>

              {!!due?.count && (
                <span className="rounded-full bg-red-600 px-1.5 py-0.5 text-[11px] font-bold text-white">
                  {due.count}
                </span>
              )}
            </Link>
          )}

          {['RECEPTIONIST', 'WAITER'].includes(role ?? '') && (
            <Link
              to="/my-shift"
              title="My Shift"
              aria-label="My Shift"
              className={cn(trigger, 'shrink-0 bg-white/10 px-2 lg:px-3')}
            >
              <Clock3 className="h-4 w-4" />
              <span className="hidden lg:inline">My Shift</span>
            </Link>
          )}

          {/* Full menu bar: only on wide screens where it fits. */}
          <nav className="hidden min-w-0 items-center gap-2 2xl:flex">
            {visibleSections.map((section) => (
              <SectionMenu
                key={section.label}
                section={section}
                unpaid={unpaid?.count ?? 0}
                salesPoints={salesPoints ?? []}
              />
            ))}
          </nav>

          {/* Always visible, never pushed off-screen. */}
          <div className="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-1">
            <NotificationBell
              alerts={notes}
              showAlerts={canViewDashboardNotifications}
              unreadStaff={myNotes?.unreadCount ?? 0}
            />

            <DropdownMenu>
              <DropdownMenuTrigger className={cn(trigger, 'px-2 sm:px-3')}>
                <UserCircle className="h-5 w-5" />

                <span className="hidden max-w-[9rem] truncate text-left text-xs leading-tight sm:block">
                  Welcome,
                  <br />
                  {user?.fullName ?? user?.username}
                </span>

                <ChevronDown className="h-3.5 w-3.5" />
              </DropdownMenuTrigger>

              <DropdownMenuContent align="end" className="w-56 max-w-[calc(100vw-1rem)]">
                <div className="px-2 py-1.5 text-sm">
                  <div className="font-semibold">{user?.fullName ?? user?.username}</div>
                  <div className="text-xs text-muted-foreground">
                    {user?.username}
                    <br />
                    {user?.email}
                  </div>
                </div>

                <DropdownMenuSeparator />

                <DropdownMenuItem onSelect={() => nav('/change-password')}>
                  <KeyRound className="h-4 w-4" />
                  Change Password
                </DropdownMenuItem>

                <DropdownMenuItem onSelect={() => nav('/security')}>
                  <ShieldCheck className="h-4 w-4" />
                  Security &amp; Devices
                </DropdownMenuItem>

                {user?.role === 'ADMIN' && (
                  <DropdownMenuItem onSelect={() => nav('/users')}>
                    <Users className="h-4 w-4" />
                    Users
                  </DropdownMenuItem>
                )}

                <DropdownMenuItem onSelect={() => nav('/')}>
                  <LayoutDashboard className="h-4 w-4" />
                  Dashboard
                </DropdownMenuItem>

                <DropdownMenuSeparator />

                <DropdownMenuItem className="text-red-600" onSelect={logout}>
                  <LogOut className="h-4 w-4" />
                  Logout
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1500px] p-3 sm:p-4 lg:p-6">
        <Outlet />
      </main>
    </div>
  );
}
