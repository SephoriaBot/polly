// Companion mood bar. Every scoring moment is stored once in mood_events
// (unique per event_key), and the bar is replayed from that history.
import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from './supabase';

const CHORE_DONE = 10;
const TASK_DONE = 5;
const BILL_ON_TIME = 20;
const BILL_MISSED = -10;
const LATE = -3;
export const MOOD_FULL = 100;
// The mood bar started on this day. Older tasks never count.
const SINCE = '2026-12-25';

type Candidate = { key: string; delta: number };
type Row = Record<string, any>;

const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function monthDue(year: number, month: number, day: number): string {
  const last = new Date(year, month, 0).getDate();
  return `${year}-${pad(month)}-${pad(Math.min(day, last))}`;
}

async function rows(query: PromiseLike<{ data: Row[] | null; error: unknown }>): Promise<Row[]> {
  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}

// Supabase returns at most 1000 rows at a time, so read in pages.
async function since(table: string, columns: string, dateColumn: string): Promise<Row[]> {
  const all: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const page = await rows(
      supabase.from(table).select(columns).gte(dateColumn, SINCE).order('id').range(from, from + 999) as any
    );
    all.push(...page);
    if (page.length < 1000) return all;
  }
}

async function collect(): Promise<Candidate[]> {
  const now = new Date();
  const today = dayKey(now);
  const [chores, tasks, focuses, planItems, steps, lifeItems, appts, bills, payments] = await Promise.all([
    rows(supabase.from('chores').select('id,interval_days,last_done_at')),
    since('daily_tasks', 'id,done,task_date', 'task_date'),
    since('focuses', 'id,completed,date', 'date'),
    since('day_plan_items', 'id,kind,done,plan_date', 'plan_date'),
    rows(supabase.from('goal_steps').select('id').eq('done', true)),
    rows(supabase.from('life_event_items').select('id').eq('done', true)),
    rows(supabase.from('appointments').select('id').eq('attended', true)),
    rows(supabase.from('bills').select('*')),
    rows(supabase.from('bill_payments').select('*')),
  ]);

  const out: Candidate[] = [];
  const add = (key: string, delta: number) => out.push({ key, delta });

  for (const c of chores) {
    if (!c.last_done_at) continue;
    add(`chore:${c.id}:${c.last_done_at}`, CHORE_DONE);
    const due = new Date(c.last_done_at);
    due.setDate(due.getDate() + c.interval_days);
    if (dayKey(due) < today) add(`late-chore:${c.id}:${c.last_done_at}`, LATE);
  }

  for (const t of tasks) {
    if (t.done) add(`task:${t.id}`, TASK_DONE);
    else if (t.task_date < today) add(`late-task:${t.id}`, LATE);
  }
  for (const f of focuses) {
    if (f.completed) add(`focus:${f.id}`, TASK_DONE);
    else if (f.date < today) add(`late-focus:${f.id}`, LATE);
  }
  // Chores and appointments in a day plan are counted from their own tables.
  for (const p of planItems) {
    if (p.kind !== 'custom') continue;
    if (p.done) add(`plan:${p.id}`, TASK_DONE);
    else if (p.plan_date < today) add(`late-plan:${p.id}`, LATE);
  }
  for (const s of steps) add(`step:${s.id}`, TASK_DONE);
  for (const i of lifeItems) add(`life:${i.id}`, TASK_DONE);
  for (const a of appts) add(`appt:${a.id}`, TASK_DONE);

  const dueOf = (p: Row, bill?: Row): string | null => {
    if (p.due_date) return String(p.due_date).slice(0, 10);
    const day = p.due_day ?? bill?.due_day;
    return day ? monthDue(p.year, p.month, day) : null;
  };

  for (const p of payments) {
    const bill = bills.find(b => b.id === p.bill_id);
    const due = dueOf(p, bill);
    if (!due) continue;
    if (p.paid && p.paid_at) {
      if (dayKey(new Date(p.paid_at)) <= due) add(`bill-paid:${p.bill_id}:${due}`, BILL_ON_TIME);
    } else if (!p.paid && due < today) {
      add(`bill-missed:${p.bill_id}:${due}`, BILL_MISSED);
    }
  }

  // Monthly bills that were never touched have no payment row yet.
  const month = now.getMonth() + 1;
  const year = now.getFullYear();
  for (const b of bills) {
    if (b.frequency_unit === 'week') continue;
    if (!b.recurring && (b.bill_month !== month || b.bill_year !== year)) continue;
    if (payments.some(p => p.bill_id === b.id && p.month === month && p.year === year)) continue;
    const due = monthDue(year, month, b.due_day);
    if (due < today) add(`bill-missed:${b.id}:${due}`, BILL_MISSED);
  }

  return out;
}

async function history(): Promise<{ event_key: string; delta: number }[]> {
  const all: { event_key: string; delta: number }[] = [];
  for (let from = 0; ; from += 1000) {
    const page = await rows(
      supabase.from('mood_events').select('event_key,delta').order('id').range(from, from + 999)
    );
    all.push(...(page as { event_key: string; delta: number }[]));
    if (page.length < 1000) return all;
  }
}

async function sync() {
  const past = await history();
  const seen = new Set(past.map(e => e.event_key));
  const firstRun = !seen.has('start');
  const fresh = (await collect()).filter(c => !seen.has(c.key));

  // First run: remember what already happened, but give it no points.
  const insert = firstRun
    ? [{ key: 'start', delta: 0 }, ...fresh.map(c => ({ key: c.key, delta: 0 }))]
    : fresh;

  if (insert.length) {
    const { error } = await supabase.from('mood_events').upsert(
      insert.map(c => ({ event_key: c.key, delta: c.delta })),
      { onConflict: 'user_id,event_key', ignoreDuplicates: true }
    );
    if (error) throw error;
  }

  let value = 0;
  let trips = 0;
  for (const e of insert.length ? await history() : past) {
    value = Math.max(0, value + e.delta);
    if (value >= MOOD_FULL) {
      value = 0;
      trips += 1;
    }
  }
  return { value, trips };
}

export function useMood(refreshKey: unknown) {
  const [mood, setMood] = useState<{ value: number; trips: number } | null>(null);
  const busy = useRef(false);
  const again = useRef(false);

  const refresh = useCallback(async () => {
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    try {
      do {
        again.current = false;
        setMood(await sync());
      } while (again.current);
    } catch (err) {
      console.error('[useMood]', err);
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    // Short delay so the tick that changed refreshKey has time to save.
    const timer = setTimeout(refresh, 800);
    return () => clearTimeout(timer);
  }, [refresh, refreshKey]);

  // Some tick-offs on the home page don't announce themselves, so re-check
  // shortly after any tap.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const onTap = () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 1500);
    };
    document.addEventListener('click', onTap);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('click', onTap);
    };
  }, [refresh]);

  useEffect(() => {
    window.addEventListener('focus', refresh);
    window.addEventListener('polly-mood', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('polly-mood', refresh);
    };
  }, [refresh]);

  return mood;
}