/// <reference types="node" />
// api/daily-push.ts
//
// Runs from Vercel Cron (see vercel.json) and sends ONE push per person,
// only when something happened today:
//   - a chore came due today
//   - you have an appointment today
// If none of those is true, nothing is sent.
//
// Two cron entries (10:00 and 11:00 UTC) cover daylight saving; the code
// only does its work when it is 5am Eastern.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import webpush from 'web-push';
import type { VercelRequest, VercelResponse } from '@vercel/node';

const TZ = 'America/New_York';
const SEND_HOUR = 5;

// ---------- time helpers (all in Eastern time) ----------

function tzParts(d: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return {
    y: get('year'),
    m: get('month'),
    d: get('day'),
    h: get('hour'),
    min: get('minute'),
    s: get('second'),
  };
}

function dateKey(d: Date): string {
  const p = tzParts(d);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

function dayNumber(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

function timeLabel(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
}

// ---------- chores due today / appointments today ----------

async function choresDueToday(db: SupabaseClient, userId: string, today: string): Promise<string[]> {
  const { data } = await db
    .from('chores')
    .select('name, interval_days, last_done_at')
    .eq('user_id', userId);
  const todayNum = dayNumber(today);
  const due: string[] = [];
  for (const c of data ?? []) {
    if (!c.last_done_at) continue;
    const since = todayNum - dayNumber(dateKey(new Date(c.last_done_at)));
    if (c.interval_days - since === 0) due.push(c.name);
  }
  return due;
}

async function appointmentsToday(db: SupabaseClient, userId: string, today: string): Promise<string[]> {
  const from = new Date(Date.now() - 36 * 3600 * 1000).toISOString();
  const to = new Date(Date.now() + 36 * 3600 * 1000).toISOString();
  const { data } = await db
    .from('appointments')
    .select('title, date_time')
    .eq('user_id', userId)
    .gte('date_time', from)
    .lte('date_time', to)
    .order('date_time', { ascending: true });
  return (data ?? [])
    .filter((a) => dateKey(new Date(a.date_time)) === today)
    .map((a) => `${a.title} at ${timeLabel(a.date_time)}`);
}

// ---------- handler ----------

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const vapidPublic = process.env.VITE_VAPID_PUBLIC_KEY;
  const vapidPrivate = process.env.VAPID_PRIVATE_KEY;
  const vapidSubject = process.env.VAPID_SUBJECT;
  if (!url || !serviceKey || !vapidPublic || !vapidPrivate || !vapidSubject) {
    console.error('daily-push: missing environment variables');
    return res.status(500).json({ error: 'Not configured' });
  }

  // Only act at 5am Eastern (?force=1 skips this, for testing).
  const now = new Date();
  if (tzParts(now).h !== SEND_HOUR && req.query.force !== '1') {
    return res.status(200).json({ skipped: 'not send hour' });
  }

  webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);
  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const today = dateKey(now);

  const { data: subs, error: subsError } = await db
    .from('push_subscriptions')
    .select('id, user_id, endpoint, p256dh, auth');
  if (subsError) {
    console.error('daily-push: could not load subscriptions', subsError);
    return res.status(500).json({ error: 'Could not load subscriptions' });
  }

  const byUser = new Map<string, typeof subs>();
  for (const s of subs ?? []) {
    byUser.set(s.user_id, [...(byUser.get(s.user_id) ?? []), s]);
  }

  let sent = 0;
  for (const [userId, userSubs] of byUser) {
    try {
      const lines: string[] = [];

      const chores = await choresDueToday(db, userId, today);
      if (chores.length > 0) lines.push(`Chores due: ${chores.join(', ')}`);

      const appts = await appointmentsToday(db, userId, today);
      if (appts.length > 0) lines.push(`Today: ${appts.join('; ')}`);

      if (lines.length === 0) continue;

      const payload = JSON.stringify({ title: 'Polly', body: lines.join('\n'), tag: `polly-${today}`, url: '/' });
      for (const s of userSubs ?? []) {
        try {
          await webpush.sendNotification(
            { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
            payload,
          );
          sent++;
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) {
            await db.from('push_subscriptions').delete().eq('id', s.id);
          } else {
            console.error('daily-push: send failed', status);
          }
        }
      }
    } catch (err) {
      console.error('daily-push: failed for a user', err);
    }
  }

  return res.status(200).json({ users: byUser.size, sent });
}