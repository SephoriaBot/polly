// Adventures: each time the mood bar fills, Polly leaves for a few hours and
// brings back a postcard from somewhere new.
import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from './supabase';
import { groqFetch } from './apiClient';

const TRIP_HOURS = 3;

export interface Postcard {
  id: number;
  trip: number;
  returns_at: string;
  place: string | null;
  note: string | null;
  opened_at: string | null;
}

async function load(): Promise<Postcard[]> {
  const { data, error } = await supabase
    .from('postcards')
    .select('id,trip,returns_at,place,note,opened_at')
    .order('trip', { ascending: false });
  if (error) throw error;
  return (data ?? []) as Postcard[];
}

const isAway = (c: Postcard) => new Date(c.returns_at).getTime() > Date.now();

async function write(card: Postcard, visited: string[]) {
  const res = await groqFetch({
    temperature: 1.1,
    max_tokens: 250,
    messages: [{
      role: 'user',
      content:
        'You are Polly, a small cute creature, writing a postcard home from a little cozy, whimsical adventure. ' +
        'Invent a place you have never been. Do not use any of these places or close variations: ' +
        `${visited.slice(0, 200).join('; ') || 'none yet'}. ` +
        'Reply with only JSON: {"place": "short place name", "note": "2 or 3 warm sentences about one specific thing you saw or did"}',
    }],
  });
  if (!res.ok) return;
  const data = await res.json();
  const match = String(data.choices?.[0]?.message?.content ?? '').match(/\{[\s\S]*\}/);
  if (!match) return;
  const { place, note } = JSON.parse(match[0]);
  if (typeof place !== 'string' || typeof note !== 'string') return;
  // A repeated place is rejected by the table, and we try again next time.
  const { error } = await supabase.from('postcards').update({ place: place.trim(), note: note.trim() }).eq('id', card.id);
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
    await write(waiting, cards.flatMap(c => (c.place ? [c.place] : [])));
    cards = await load();
  }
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