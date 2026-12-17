import { useNavigate } from 'react-router-dom';
import {
  Bell,
  ChevronRight,
  ClipboardCheck,
  DoorOpen,
  PackageMinus,
  ReceiptText,
  ShieldAlert,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export type DashboardAlerts = {
  total?: number;
  overdueCheckouts?: number;
  unpaidBills?: number;
  lowStock?: number;
  guardHigh?: number;
  pendingAdjustments?: number;
};

const ALERT_ROWS = [
  { key: 'overdueCheckouts', label: 'Overdue checkouts', to: '/next-checkout', icon: DoorOpen },
  { key: 'unpaidBills', label: 'Unpaid bills', to: '/credit', icon: ReceiptText },
  { key: 'lowStock', label: 'Low stock items', to: '/inventory/stock-position', icon: PackageMinus },
  { key: 'guardHigh', label: 'High-risk Revenue Guard flags', to: '/guard', icon: ShieldAlert },
  { key: 'pendingAdjustments', label: 'Pending stock adjustments', to: '/inventory/adjustments', icon: ClipboardCheck },
] as const;

const trigger =
   'relative flex items-center gap-1.5 rounded-md px-2 py-2 text-sm font-medium text-white/90 outline-none hover:bg-white/10 data-[state=open]:bg-white/15 sm:px-3';

export function NotificationBell({
  alerts,
  showAlerts,
  unreadStaff,
}: {
  alerts?: DashboardAlerts;
  showAlerts: boolean;
  unreadStaff: number;
}) {
  const nav = useNavigate();
  const alertTotal = showAlerts ? alerts?.total ?? 0 : 0;
  const badge = alertTotal + unreadStaff;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Notifications" title="Notifications" className={trigger}>
        <Bell className="h-5 w-5" />
        {badge > 0 && (
          <span className="absolute right-0.5 top-0.5 min-w-[18px] rounded-full bg-red-600 px-1 text-center text-[10px] font-bold leading-[18px] text-white">
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-1rem)]">
        {showAlerts && (
          <>
            <div className="px-2 pb-1 pt-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Needs attention
            </div>

            {ALERT_ROWS.map(({ key, label, to, icon: Icon }) => {
              const count = alerts?.[key] ?? 0;
              return (
                <DropdownMenuItem key={key} className="justify-between" onSelect={() => nav(to)}>
                  <span className="flex items-center gap-2">
                    <Icon className={cn('h-4 w-4', count > 0 ? 'text-red-600' : 'text-slate-400')} />
                    <span className={count > 0 ? 'font-medium' : 'text-slate-500'}>{label}</span>
                  </span>
                  <span
                    className={cn(
                      'min-w-[22px] rounded-full px-1.5 text-center text-[11px] font-bold',
                      count > 0 ? 'bg-red-600 text-white' : 'bg-slate-100 text-slate-500',
                    )}
                  >
                    {count}
                  </span>
                </DropdownMenuItem>
              );
            })}

            <DropdownMenuSeparator />
          </>
        )}

        <div className="px-2 pb-1 pt-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Staff notifications
        </div>

        <DropdownMenuItem className="justify-between" onSelect={() => nav('/staff-notifications')}>
          <span className={unreadStaff > 0 ? 'font-medium' : 'text-slate-500'}>
            {unreadStaff > 0 ? `${unreadStaff} unread` : 'No unread notifications'}
          </span>
          <span className="flex items-center gap-0.5 text-xs text-blue-600">
            View all
            <ChevronRight className="h-3.5 w-3.5" />
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}