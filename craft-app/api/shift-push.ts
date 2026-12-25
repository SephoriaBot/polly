/// <reference types="node" />
// Called every 5 minutes by Supabase (see the SQL). For each person with
// notifications on, it updates their balance and shift notices, then sends
// any "shift over" notification whose time has arrived.
import { createClient } from '@supabase/supabase-js';
import webpush from 'web-push';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { supabase } from '../src/lib/supabase.js';
import { syncShiftNotices } from '../src/lib/walletSettle.js';

// Pay days and shift times are Eastern, like on your phone.
process.env.TZ = 'America/New_York';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const publicKey = process.env.VITE_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!url || !serviceKey || !publicKey || !privateKey || !subject) {
    return res.status(500).json({ error: 'Not configured' });
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);
  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  // Run the app's own pay math, signed in as each person so they only ever
  // touch their own data. This creates a short session; no email is sent.
  const { data: subscribers } = await db.from('push_subscriptions').select('user_id');
  for (const userId of new Set((subscribers ?? []).map((s) => s.user_id as string))) {
    try {
      const { data: found } = await db.auth.admin.getUserById(userId);
      const email = found.user?.email;
      if (!email) continue;
      const { data: link, error: linkError } = await db.auth.admin.generateLink({ type: 'magiclink', email });
      if (linkError) throw linkError;
      const { error: signInError } = await supabase.auth.verifyOtp({
        token_hash: link.properties.hashed_token,
        type: 'email',
      });
      if (signInError) throw signInError;
      try {
        await syncShiftNotices();
      } finally {
        await supabase.auth.signOut({ scope: 'local' });
      }
    } catch (err) {
      console.error('shift-push: sync failed', err);
    }
  }

  // Mark as sent while fetching, so two runs can't send the same one.
  const now = new Date();
  const { data: due, error } = await db
    .from('shift_notices')
    .update({ sent_at: now.toISOString() })
    .is('sent_at', null)
    .lte('send_at', now.toISOString())
    .gt('send_at', new Date(now.getTime() - 6 * 3600 * 1000).toISOString())
    .select('user_id, day, body');
  if (error) {
    console.error('shift-push: load failed', error);
    return res.status(500).json({ error: 'Could not load notices' });
  }

  let sent = 0;
  for (const notice of due ?? []) {
    const { data: subs } = await db
      .from('push_subscriptions')
      .select('id, endpoint, p256dh, auth')
      .eq('user_id', notice.user_id);
    const payload = JSON.stringify({
      title: 'Shift over, good job! 🎉',
      body: notice.body,
      tag: `shift-${notice.day}`,
      url: '/',
    });
    for (const s of subs ?? []) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
        sent++;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) await db.from('push_subscriptions').delete().eq('id', s.id);
        else console.error('shift-push: send failed', status);
      }
    }
  }
  return res.status(200).json({ sent });
}
