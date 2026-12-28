// Adventures: each time the mood bar fills, Polly leaves for a few hours and
// brings back a postcard from somewhere new.
import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from './supabase';
import { groqFetch } from './apiClient';
import { HABITAT_ITEMS } from './habitatItems';

const TRIP_HOURS = 3;
const BONUS_CHANCE = 0.5;

export interface Postcard {
  id: number;
  trip: number;
  returns_at: string;
  place: string | null;
  note: string | null;
  opened_at: string | null;
  bonus_key: string | null; // "outfit:<cosmetic id>" or "keepsake:<item key>"
  bonus_label: string | null;
}

async function load(): Promise<Postcard[]> {
  const { data, error } = await supabase
    .from('postcards')
    .select('id,trip,returns_at,place,note,opened_at,bonus_key,bonus_label')
    .order('trip', { ascending: false });
  if (error) throw error;
  return (data ?? []) as Postcard[];
}

const isAway = (c: Postcard) => new Date(c.returns_at).getTime() > Date.now();

// Picks something Polly has never brought home, or nothing.
async function pickBonus(cards: Postcard[]) {
  if (Math.random() > BONUS_CHANCE) return {};
  const had = new Set(cards.map(c => c.bonus_key));
  const [all, owned] = await Promise.all([
    supabase.from('cosmetics').select('id,name'),
    supabase.from('user_cosmetics').select('cosmetic_id'),
  ]);
  if (all.error || owned.error) return {};
  const ownedIds = new Set((owned.data ?? []).map(r => r.cosmetic_id));
  const pool = [
    ...(all.data ?? [])
      .filter(c => !ownedIds.has(c.id))
      .map(c => ({ bonus_key: `outfit:${c.id}`, bonus_label: c.name as string })),
    ...HABITAT_ITEMS.map(i => ({ bonus_key: `keepsake:${i.key}`, bonus_label: i.label })),
  ].filter(b => !had.has(b.bonus_key));
  return pool[Math.floor(Math.random() * pool.length)] ?? {};
}

// Makes sure every outfit that arrived on a postcard is in the closet.
async function stockCloset(cards: Postcard[]) {
  const ids = cards.flatMap(c => (c.bonus_key?.startsWith('outfit:') ? [c.bonus_key.slice(7)] : []));
  if (!ids.length) return;
  const { data: session } = await supabase.auth.getSession();
  const user_id = session.session?.user.id;
  if (!user_id) return;
  const { error } = await supabase.from('user_cosmetics').upsert(
    ids.map(cosmetic_id => ({ cosmetic_id, user_id })),
    { onConflict: 'user_id,cosmetic_id', ignoreDuplicates: true }
  );
  if (error) console.error('[usePostcards]', error);
}

async function write(card: Postcard, cards: Postcard[]) {
  const visited = cards.flatMap(c => (c.place ? [c.place] : []));
  const res = await groqFetch({
    temperature: 1.1,
    max_tokens: 250,
    messages: [{
      role: 'user',
      content:
        'You are Polly, a small creature with a big personality: part cowpoke, part 80s glam rock vampire. ' +
        'You are writing a postcard home from a moonlit adventure. ' +
        'Use a playful, grown-up sense of humor that stays warm and wholesome, never babyish. ' +
        'Invent a place you have never been. Do not use any of these places or close variations: ' +
        `${visited.slice(0, 200).join('; ') || 'none yet'}. ` +
        'Reply with only JSON: {"place": "short place name", "note": "2 or 3 warm, funny sentences about one specific thing you saw or did"}',
    }],
  });
  if (!res.ok) return;
  const data = await res.json();
  const match = String(data.choices?.[0]?.message?.content ?? '').match(/\{[\s\S]*\}/);
  if (!match) return;
  const { place, note } = JSON.parse(match[0]);
  if (typeof place !== 'string' || typeof note !== 'string') return;
  // A repeated place is rejected by the table, and we try again next time.
  const { error } = await supabase.from('postcards').update({ place: place.trim(), note: note.trim(), ...(await pickBonus(cards)) }).eq('id', card.id);
  if (error) console.error('[usePostcards]', error);
}

async function sync(trips: number): Promise<Postcard[]> {
  let cards = await load();
  const last = cards[0]?.trip ?? 0;

  // One trip at a time. Extra full bars wait until Polly is home.
  if (trips > last && !cards.some(isAway)) {
    const { error } = await supabase.from('postcards').upsert(
      { trip: last + 1, returns_at: new Date(Date.now() + TRIP_HOURS * 3_600_000).toISOString() },
      { onConflict: 'user_id,trip', ignoreDuplicates: true }
    );
    if (error) throw error;
    cards = await load();
  }

  const waiting = cards.find(c => !c.note && !isAway(c));
  if (waiting) {
    await write(waiting, cards);
    cards = await load();
  }
  await stockCloset(cards);
  return cards;
}

export function usePostcards(trips: number | undefined) {
  const [cards, setCards] = useState<Postcard[]>([]);
  const busy = useRef(false);

  const refresh = useCallback(async () => {
    if (trips === undefined || busy.current) return;
    busy.current = true;
    try {
      setCards(await sync(trips));
    } catch (err) {
      console.error('[usePostcards]', err);
    } finally {
      busy.current = false;
    }
  }, [trips]);

  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);

  const away = cards.find(isAway);

  // Bring Polly home on time if the app is left open.
  useEffect(() => {
    if (!away) return;
    const timer = setTimeout(refresh, new Date(away.returns_at).getTime() - Date.now() + 1000);
    return () => clearTimeout(timer);
  }, [away?.id, away?.returns_at, refresh]);

  const open = useCallback(async (card: Postcard) => {
    if (card.opened_at) return;
    const opened_at = new Date().toISOString();
    setCards(prev => prev.map(c => (c.id === card.id ? { ...c, opened_at } : c)));
    await supabase.from('postcards').update({ opened_at }).eq('id', card.id);
  }, []);

  return { cards, away, open };
}