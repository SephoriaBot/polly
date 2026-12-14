// TodaySnapshot.tsx
// Tier 1, Step 1 (part 2) + item 4: makes Dashboard pull live from the
// sections that used to be isolated from each other — Planner (tasks,
// interval-based chores, appointments) and Wallet (bills, balance, shifts) — so
// "Today" actually answers "what matters right now" instead of just
// holding a manually-typed focus list. Each row is read-only and
// tap-through only; editing still happens on the source page.
// Chores due status is computed with the same statusFor() logic the
// Chores planner card uses (see lib/chores.ts) so the two never disagree
// on what's overdue.
// Money reads from `bills` for the base name/amount/due_day, then applies
// this month's override from `bill_payments` when one exists (recurring
// bills only) — matching Wallet's own effectiveDueDay logic, so this card
// never shows an out-of-date due day for a bill you've adjusted this month.
// The balance card shows the saved Money Calendar balance plus the next
// upcoming shift and what the Money Calendar projects it will pay (Anytime
// Pay for that day). All of that comes from lib/walletSettle.ts, the same
// code Wallet uses. Loading the card also settles any finished days into the
// balance, so it stays current even if you never open Wallet.

import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import Icon from './Icon';
import { type Chore, statusFor } from '../lib/chores';
import { getUnpaidBillsThisMonth, pickNextBill, daySuffix } from '../lib/money';
import { listCustomTrackers } from '../lib/trackerApi';
import { TRACKER_CONFIG } from '../data/trackerConfig';
import { useAuth } from '../context/AuthContext';
import { ensureTodaysRecurringTasks } from '../lib/dailyTasks';
import { getBalanceCardData, timeToMin } from '../lib/walletSettle';

interface SnapshotRow {
  key: string;
  icon: Parameters<typeof Icon>[0]['name'];
  label: string;
  detail: string;
  page: string;
  tab?: string;
  empty?: boolean;
  count?: number; // items still needing action; drives the pulsing badge
}

function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Bills badge only counts what actually needs attention soon: overdue plus
// due within this many days. The shared bill list spans several months, so
// counting all of it would badge every future occurrence.
const BILL_BADGE_WINDOW_DAYS = 7;

function daysAgoISO(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ---- Balance + next shift ------------------------------------------------

// "6 PM" or "4:30 AM" from an HH:MM string.
function fmtClock(t: string): string {
  const mins = timeToMin(t);
  if (mins === null) return '';
  const h24 = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h24 < 12 ? 'AM' : 'PM'}`;
}

function fmtMoney(n: number): string {
  const abs = Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? '-' : ''}$${abs}`;
}

function dayWord(offset: number, d: Date): string {
  if (offset === 0) return 'Today';
  if (offset === 1) return 'Tomorrow';
  return d.toLocaleDateString(undefined, { weekday: 'short' });
}

async function buildBalanceRow(): Promise<SnapshotRow> {
  const base = { key: 'balance', icon: 'piggy-bank' as SnapshotRow['icon'], page: 'wallet', tab: 'calendar' };
  const data = await getBalanceCardData();
  if (!data) return { ...base, label: 'Money Calendar', detail: 'Tap to open' };

  const label = `${fmtMoney(data.balance)} balance`;
  const n = data.next;
  if (!n) return { ...base, label, detail: 'No upcoming shifts' };

  const incomeText = n.income !== null && n.income > 0 ? ` · ~${fmtMoney(n.income)}` : '';
  const detail = n.onNow
    ? `On shift until ${fmtClock(n.end)}${incomeText}`
    : `Next: ${dayWord(n.dayOffset, n.day)} ${fmtClock(n.start)}–${fmtClock(n.end)}${incomeText}`;
  return { ...base, label, detail };
}

export default function TodaySnapshot({ onNavigate }: { onNavigate?: (page: string, tab?: string) => void }) {
  const [rows, setRows] = useState<SnapshotRow[] | null>(null);
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id ?? null;

  useEffect(() => {
    // Wait for the session. Querying before auth is ready makes RLS return
    // empty lists, which used to render as "all caught up" until a remount.
    if (authLoading || !userId) return;
    let cancelled = false;

    const load = async () => {
      const today = todayISO();
      const now = new Date();

      // Today's recurring tasks are normally created when the Tasks tab opens;
      // make sure they exist first so the count is right before any click.
      await ensureTodaysRecurringTasks().catch(err => console.error('ensureTodaysRecurringTasks failed', err));
      if (cancelled) return;

      const [choresRes, dueChoresRes, apptRes, unpaidBills, recentLogsRes, customTrackers] = await Promise.all([
        supabase.from('daily_tasks').select('id,label,done').eq('task_date', today).eq('done', false).order('created_at'),
        supabase.from('chores').select('id,name,interval_days,last_done_at,icon,created_at'),
        supabase.from('appointments').select('id,title,date_time').order('date_time'),
        getUnpaidBillsThisMonth(),
        supabase.from('tracker_logs').select('type,log_date').gte('log_date', daysAgoISO(30)),
        listCustomTrackers().catch(() => []),
      ]);

      if (cancelled) return;

      // If a core query failed, keep what's on screen instead of claiming
      // everything is finished.
      if (choresRes.error || dueChoresRes.error || apptRes.error || recentLogsRes.error) {
        console.error('TodaySnapshot load failed', choresRes.error, dueChoresRes.error, apptRes.error, recentLogsRes.error);
        return;
      }

      const tasks = choresRes.data ?? [];

      // Due status is derived, not stored — same rule the Chores card uses.
      const dueChores = ((dueChoresRes.data ?? []) as Chore[])
        .map(c => ({ chore: c, status: statusFor(c, now) }))
        .filter(x => x.status.tone === 'due')
        .sort((a, b) => b.status.overdueDays - a.status.overdueDays);

      // Window is local-midnight-today through local-midnight-day-after-tomorrow,
      // so "today/tomorrow" respects the user's clock rather than UTC.
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const startOfTomorrow = new Date(startOfToday); startOfTomorrow.setDate(startOfTomorrow.getDate() + 1);
      const startOfDayAfter = new Date(startOfToday); startOfDayAfter.setDate(startOfDayAfter.getDate() + 2);

      const appointments = (apptRes.data ?? []).filter(a => {
        const t = new Date(a.date_time);
        return t >= startOfToday && t < startOfDayAfter;
      });

      const nextBill = pickNextBill(unpaidBills, now);
      const billCutoff = daysAgoISO(-BILL_BADGE_WINDOW_DAYS);
      const billsNeedingAttention = unpaidBills.filter(b => b.due_date <= billCutoff).length;

      // Only trackers with real recent history get a "log today" prompt —
      // per request, this deliberately excludes tracker types you've never
      // used or abandoned, rather than nagging about every built-in type.
      const recentLogs = recentLogsRes.data ?? [];
      const activeTypes = Array.from(new Set(recentLogs.map(l => l.type)));
      const loggedTodayTypes = new Set(recentLogs.filter(l => l.log_date === today).map(l => l.type));
      const dueTypes = activeTypes.filter(t => !loggedTodayTypes.has(t));

      const trackerLabel = (type: string): string =>
        TRACKER_CONFIG[type]?.label ?? customTrackers.find((c: any) => c.id === type)?.label ?? type;

      // Balance + next shift. A failure here shouldn't blank the other cards.
      const balanceRow: SnapshotRow = await buildBalanceRow().catch(err => {
        console.error('TodaySnapshot balance row failed', err);
        return { key: 'balance', icon: 'piggy-bank', label: 'Money Calendar', detail: 'Tap to open', page: 'wallet', tab: 'calendar' } as SnapshotRow;
      });
      if (cancelled) return;

      const next: SnapshotRow[] = [
        tasks.length > 0
          ? { key: 'tasks', icon: 'clipboard-check', label: `${tasks.length} quick task${tasks.length === 1 ? '' : 's'}`, detail: tasks.slice(0, 2).map(t => t.label).join(', '), page: 'dailyplanner', tab: 'tasks', count: tasks.length }
          : { key: 'tasks', icon: 'clipboard-check', label: 'No tasks left today', detail: 'All caught up', page: 'dailyplanner', tab: 'tasks', empty: true },

        dueChores.length > 0
          ? { key: 'chores', icon: 'cleaning-spray', label: `${dueChores.length} chore${dueChores.length === 1 ? '' : 's'} due`, detail: dueChores.slice(0, 2).map(x => x.chore.name).join(', '), page: 'dailyplanner', tab: 'chores', count: dueChores.length }
          : { key: 'chores', icon: 'cleaning-spray', label: 'Chores are caught up', detail: 'Nothing due yet', page: 'dailyplanner', tab: 'chores', empty: true },

        appointments.length > 0
          ? { key: 'appointments', icon: 'calendar', label: `${appointments.length} appointment${appointments.length === 1 ? '' : 's'} coming up`, detail: appointments.slice(0, 2).map(a => `${a.title} (${apptWhen(a.date_time, startOfTomorrow)})`).join(', '), page: 'dailyplanner', tab: 'appointments', count: appointments.length }
          : { key: 'appointments', icon: 'calendar', label: 'Nothing on the calendar', detail: 'Today or tomorrow is clear', page: 'dailyplanner', tab: 'appointments', empty: true },

        nextBill
          ? { key: 'money', icon: 'money-bag', label: `${nextBill.name} due ${nextBill.due_day ? `on the ${nextBill.due_day}${daySuffix(nextBill.due_day)}` : 'soon'}`, detail: nextBill.amount != null ? `$${Number(nextBill.amount).toFixed(2)}` : '', page: 'wallet', tab: 'bills', count: billsNeedingAttention }
          : { key: 'money', icon: 'money-bag', label: 'No bills waiting', detail: 'Nothing due this month', page: 'wallet', tab: 'bills', empty: true },

        balanceRow,
      ];

      if (activeTypes.length > 0) {
        next.push(
          dueTypes.length > 0
            ? { key: 'trackers', icon: 'icon-trackers', label: `${dueTypes.length} tracker${dueTypes.length === 1 ? '' : 's'} to log`, detail: dueTypes.slice(0, 3).map(trackerLabel).join(', '), page: 'dailyplanner', tab: 'trackers', count: dueTypes.length }
            : { key: 'trackers', icon: 'icon-trackers', label: 'Trackers logged today', detail: 'All caught up', page: 'dailyplanner', tab: 'trackers', empty: true }
        );
      }

      setRows(next);
    };

    load().catch(err => console.error('TodaySnapshot load failed', err));

    // Refresh when the app comes back to the foreground (PWA resume, tab switch).
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        load().catch(err => console.error('TodaySnapshot load failed', err));
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [authLoading, userId]);

  if (!rows) {
    return (
      <div className="card">
        <div className="card-body" style={{ textAlign: 'center', fontSize: 12, color: 'var(--ink-muted)' }}>
          gathering today...
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
        gap: 10,
      }}
    >
      <style>{BADGE_CSS}</style>
      {rows.map(row => (
        <button
          key={row.key}
          onClick={() => onNavigate?.(row.page, row.tab)}
          style={{
            aspectRatio: '1 / 1',
            display: 'flex', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center',
            gap: 8, textAlign: 'center',
            background: row.empty ? 'var(--blush)' : 'var(--white)',
            border: `1.5px solid ${row.empty ? 'var(--pink-light)' : 'var(--border)'}`,
            borderRadius: 22, padding: 12, cursor: onNavigate ? 'pointer' : 'default',
            width: '100%', fontFamily: 'inherit', position: 'relative',
            transition: 'transform 0.15s ease',
          }}
        >
          {!row.empty && row.count != null && row.count > 0 && (
            <span className="snapshot-badge" aria-label={`${row.count} to do`}>
              <span className="snapshot-badge-ring" />
              <span className="snapshot-badge-num">{row.count > 99 ? '99+' : row.count}</span>
            </span>
          )}
          <Icon name={row.icon} size={46} style={{ opacity: row.empty ? 0.55 : 1, flexShrink: 0 }} />
          <div style={{
            fontSize: '0.8rem', fontWeight: 700, lineHeight: 1.25,
            color: row.empty ? 'var(--ink-muted)' : 'var(--ink)',
            display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden',
          }}>
            {row.label}
          </div>
          {row.detail && (
            <div style={{
              fontSize: '0.7rem', lineHeight: 1.25, color: 'var(--ink-muted)',
              display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden',
              maxWidth: '100%',
            }}>
              {row.detail}
            </div>
          )}
        </button>
      ))}
    </div>
  );
}

const BADGE_CSS = `
.snapshot-badge {
  position: absolute; top: -7px; right: -7px;
  min-width: 24px; height: 24px;
  display: flex; align-items: center; justify-content: center;
}
.snapshot-badge-ring {
  position: absolute; inset: 0; border-radius: 999px;
  background: var(--primary);
  animation: snapshot-pulse 1.8s ease-out infinite;
}
.snapshot-badge-num {
  position: relative; box-sizing: border-box;
  min-width: 24px; height: 24px; padding: 0 6px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 999px;
  background: var(--primary); color: var(--btn-ink);
  border: 2px solid var(--white);
  font-size: 0.68rem; font-weight: 800; line-height: 1;
  font-family: 'IBM Plex Mono', monospace;
}
@keyframes snapshot-pulse {
  0%   { transform: scale(1);   opacity: 0.55; }
  70%  { transform: scale(1.9); opacity: 0; }
  100% { transform: scale(1.9); opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .snapshot-badge-ring { animation: none; opacity: 0; }
}
`;

function apptWhen(dateTime: string, startOfTomorrow: Date): string {
  const t = new Date(dateTime);
  const dayLabel = t >= startOfTomorrow ? 'Tomorrow' : 'Today';
  const timeLabel = t.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${dayLabel} ${timeLabel}`;
}