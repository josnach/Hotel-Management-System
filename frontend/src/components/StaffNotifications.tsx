
import { useCallback, useEffect, useState } from 'react';
import { Clock, User } from 'lucide-react';
import { api } from '@/lib/api';
import { useStaffNotificationsSocket } from '@/hooks/useStaffNotificationsSocket';
import { useQueryClient } from '@tanstack/react-query';

type Tone = 'green' | 'red' | 'blue' | 'amber' | 'purple' | 'teal' | 'slate';
type StatusFilter = 'all' | 'unread' | 'read';

interface NotificationItem {
  id: string;
  title: string;
  body: string;
  category: string;
  typeLabel: string;
  tone: Tone;
  status: 'UNREAD' | 'READ' | 'ARCHIVED';
  createdAt: string;
  actorName: string;
}

interface TypeOption {
  value: string;
  label: string;
  tone: Tone;
}

interface Counts {
  all: number;
  unread: number;
  read: number;
}

interface NotificationsResponse {
  notifications: NotificationItem[];
  unreadCount: number;
  counts: Counts;
  types: TypeOption[];
}

/** Glossy round dots (the 3D-looking dot on the left of each card). */
const DOT: Record<Tone, string> = {
  green: 'radial-gradient(circle at 32% 30%, #bbf7d0 0%, #4ade80 45%, #16a34a 100%)',
  red: 'radial-gradient(circle at 32% 30%, #fda4af 0%, #e11d48 55%, #9f1239 100%)',
  blue: 'radial-gradient(circle at 32% 30%, #bfdbfe 0%, #60a5fa 45%, #1d4ed8 100%)',
  amber: 'radial-gradient(circle at 32% 30%, #fde68a 0%, #f59e0b 55%, #b45309 100%)',
  purple: 'radial-gradient(circle at 32% 30%, #ddd6fe 0%, #a78bfa 50%, #6d28d9 100%)',
  teal: 'radial-gradient(circle at 32% 30%, #99f6e4 0%, #2dd4bf 50%, #0f766e 100%)',
  slate: 'radial-gradient(circle at 32% 30%, #e2e8f0 0%, #94a3b8 50%, #475569 100%)',
};

/** Soft pill badge colours. */
const BADGE: Record<Tone, string> = {
  green: 'bg-green-100 text-green-800',
  red: 'bg-rose-100 text-rose-900',
  blue: 'bg-blue-100 text-blue-800',
  amber: 'bg-amber-100 text-amber-800',
  purple: 'bg-purple-100 text-purple-800',
  teal: 'bg-teal-100 text-teal-800',
  slate: 'bg-slate-200 text-slate-700',
};

function formatWhen(iso: string) {
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const time = d.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${date} at ${time}`;
}

export default function StaffNotifications() {
  const queryClient = useQueryClient();

  const [items, setItems] = useState<NotificationItem[]>([]);
  const [counts, setCounts] = useState<Counts>({
    all: 0,
    unread: 0,
    read: 0,
  });
  const [types, setTypes] = useState<TypeOption[]>([]);
  const [status, setStatus] = useState<StatusFilter>('all');
  const [type, setType] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await api.get<NotificationsResponse>(
        '/staff-notifications',
        { status, type },
      );

      setItems(data.notifications);
      setCounts(data.counts);
      setTypes(data.types);
      setError('');
    } catch {
      setError('Unable to load notifications');
    } finally {
      setLoading(false);
    }
  }, [status, type]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  // New notifications arrive over the WebSocket; polling is only a fallback.
  useStaffNotificationsSocket(() => {
    void load();
  });

  useEffect(() => {
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void load();
      }
    }, 60_000);

    return () => window.clearInterval(t);
  }, [load]);

  const markRead = async (id: string) => {
    try {
      await api.post(`/staff-notifications/${id}/read`);
    } finally {
      await load();
      void queryClient.invalidateQueries({
        queryKey: ['staff-notifications-unread'],
      });
    }
  };

  const markAllRead = async () => {
    try {
      await api.post('/staff-notifications/read-all');
    } finally {
      await load();
      void queryClient.invalidateQueries({
        queryKey: ['staff-notifications-unread'],
      });
    }
  };

  const remove = async (id: string) => {
    setItems((list) => list.filter((n) => n.id !== id)); // optimistic

    try {
      await api.del(`/staff-notifications/${id}`);
    } finally {
      await load();
      void queryClient.invalidateQueries({
        queryKey: ['staff-notifications-unread'],
      });
    }
  };

  const pill = (active: boolean) =>
    `rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
      active
        ? 'bg-blue-100 text-blue-700'
        : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
    }`;

  return (
    <div className="min-h-full bg-slate-50 px-4 py-8">
      <div className="mx-auto max-w-5xl rounded-xl bg-white p-6 shadow-sm">
        {/* Header */}
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              Notifications
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Stay updated with hotel activities
            </p>
          </div>

          <button
            type="button"
            onClick={markAllRead}
            disabled={counts.unread === 0}
            className="rounded-md bg-blue-600 px-5 py-2.5 text-xs font-semibold uppercase tracking-wider text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Mark all as read
          </button>
        </div>

        {/* Filter bar */}
        <div className="mb-5 flex flex-wrap items-center gap-3 rounded-lg bg-slate-50 px-4 py-3.5">
          <span className="text-sm font-semibold text-slate-700">
            Filter by:
          </span>

          <button
            type="button"
            className={pill(status === 'all')}
            onClick={() => setStatus('all')}
          >
            All ({counts.all})
          </button>

          <button
            type="button"
            className={pill(status === 'unread')}
            onClick={() => setStatus('unread')}
          >
            Unread ({counts.unread})
          </button>

          <button
            type="button"
            className={pill(status === 'read')}
            onClick={() => setStatus('read')}
          >
            Read ({counts.read})
          </button>

          <select
            value={type}
            onChange={(e) => setType(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          >
            <option value="">All Types</option>
            {types.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label.charAt(0).toUpperCase() + t.label.slice(1)}
              </option>
            ))}
          </select>
        </div>

        {/* List */}
        {error && (
          <p className="py-6 text-center text-sm text-rose-700">
            {error}
          </p>
        )}

        {loading && !items.length && (
          <p className="py-10 text-center text-sm text-slate-500">
            Loading…
          </p>
        )}

        {!loading && !error && items.length === 0 && (
          <p className="py-10 text-center text-sm text-slate-500">
            No notifications
          </p>
        )}

        <div className="space-y-3">
          {items.map((n) => {
            const unread = n.status === 'UNREAD';

            return (
              <div
                key={n.id}
                className={`rounded-lg border border-slate-200 border-l-4 bg-white px-5 py-4 ${
                  unread
                    ? 'border-l-blue-500'
                    : 'border-l-slate-300'
                }`}
              >
                <div className="flex items-start justify-between gap-4">
                  <h3 className="pl-10 text-base font-semibold text-slate-900">
                    {n.title}
                  </h3>

                  <span
                    className={`whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium ${BADGE[n.tone]}`}
                  >
                    {n.typeLabel}
                  </span>
                </div>

                <div className="mt-2 flex items-center gap-4">
                  <span
                    aria-hidden
                    className="inline-block h-6 w-6 shrink-0 rounded-full shadow-sm"
                    style={{ background: DOT[n.tone] }}
                  />

                  <p className="text-[15px] text-slate-700">
                    {n.body}
                  </p>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pl-10">
                  <div className="flex items-center gap-4 text-sm text-slate-500">
                    <span className="inline-flex items-center gap-1.5">
                      <Clock className="h-4 w-4" aria-hidden />
                      {formatWhen(n.createdAt)}
                    </span>

                    <span className="inline-flex items-center gap-1.5">
                      <User className="h-4 w-4" aria-hidden />
                      {n.actorName}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 text-sm">
                    {unread && (
                      <>
                        <button
                          type="button"
                          onClick={() => markRead(n.id)}
                          className="text-blue-600 hover:underline"
                        >
                          Mark as read
                        </button>

                        <span className="text-slate-300">•</span>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => remove(n.id)}
                      className="text-rose-700 hover:underline"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
