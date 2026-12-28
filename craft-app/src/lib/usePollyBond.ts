// Polly friendship is separate from her activity-based mood.
// Each interaction can be completed once per local calendar day.
import { useCallback, useEffect, useState } from 'react';
import { supabase } from './supabase';

export type PollyInteractionType = 'pet' | 'cuddle' | 'play';

export interface PollyBond {
  points: number;
  level: number;
  levelName: string;
  progress: number;
  pointsToNext: number;
  maxLevel: boolean;
}

export interface PollyDailyInteractions {
  pet: boolean;
  cuddle: boolean;
  play: boolean;
}

const REWARDS: Record<PollyInteractionType, number> = {
  pet: 2,
  cuddle: 3,
  play: 5,
};

const LEVELS = [
  { name: 'Acquaintances', points: 0 },
  { name: 'Buddies', points: 100 },
  { name: 'Good Friends', points: 250 },
  { name: 'Best Friends', points: 450 },
  { name: 'Inseparable', points: 700 },
];

const localDate = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

function describeBond(points: number): PollyBond {
  const safePoints = Math.max(0, points);
  let index = 0;

  for (let i = 1; i < LEVELS.length; i += 1) {
    if (safePoints >= LEVELS[i].points) index = i;
  }

  const current = LEVELS[index];
  const next = LEVELS[index + 1];

  if (!next) {
    return {
      points: safePoints,
      level: index + 1,
      levelName: current.name,
      progress: 100,
      pointsToNext: 0,
      maxLevel: true,
    };
  }

  const span = next.points - current.points;
  const earned = safePoints - current.points;

  return {
    points: safePoints,
    level: index + 1,
    levelName: current.name,
    progress: Math.min(100, Math.round((earned / span) * 100)),
    pointsToNext: next.points - safePoints,
    maxLevel: false,
  };
}

export function usePollyBond() {
  const [bond, setBond] = useState<PollyBond>(() => describeBond(0));
  const [today, setToday] = useState<PollyDailyInteractions>({
    pet: false,
    cuddle: false,
    play: false,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<PollyInteractionType | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);

    const { data: userResult, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;

    const userId = userResult.user?.id;
    if (!userId) {
      setBond(describeBond(0));
      setToday({ pet: false, cuddle: false, play: false });
      setLoading(false);
      return;
    }

    const [{ data: bondRow, error: bondError }, { data: events, error: eventsError }] =
      await Promise.all([
        supabase
          .from('polly_bond')
          .select('points')
          .eq('user_id', userId)
          .maybeSingle(),
        supabase
          .from('polly_interactions')
          .select('interaction_type')
          .eq('user_id', userId)
          .eq('interaction_date', localDate()),
      ]);

    if (bondError) throw bondError;
    if (eventsError) throw eventsError;

    // Create the user's bond row on first visit. The unique user_id key makes
    // this safe if two tabs initialize at the same time.
    if (!bondRow) {
      const { error: createError } = await supabase
        .from('polly_bond')
        .upsert({ user_id: userId, points: 0 }, { onConflict: 'user_id', ignoreDuplicates: true });
      if (createError) throw createError;
    }

    const { data: latestBond, error: latestError } = await supabase
      .from('polly_bond')
      .select('points')
      .eq('user_id', userId)
      .single();

    if (latestError) throw latestError;

    const completed: PollyDailyInteractions = {
      pet: false,
      cuddle: false,
      play: false,
    };

    for (const event of events ?? []) {
      if (event.interaction_type in completed) {
        completed[event.interaction_type as PollyInteractionType] = true;
      }
    }

    setBond(describeBond(Number(latestBond.points) || 0));
    setToday(completed);
  }, []);

  useEffect(() => {
    let active = true;

    const run = async () => {
      try {
        await refresh();
      } catch (err) {
        console.error('[usePollyBond]', err);
        if (active) setError('Could not load Polly’s friendship right now.');
      } finally {
        if (active) setLoading(false);
      }
    };

    run();
    return () => {
      active = false;
    };
  }, [refresh]);

  const interact = useCallback(async (type: PollyInteractionType) => {
    if (saving || today[type]) return false;

    setSaving(type);
    setError(null);

    try {
      const { data: userResult, error: userError } = await supabase.auth.getUser();
      if (userError) throw userError;

      const userId = userResult.user?.id;
      if (!userId) throw new Error('Please sign in to spend time with Polly.');

      const points = REWARDS[type];

      // The unique index prevents duplicate rewards for the same interaction
      // on the same local date, including requests from another open tab.
      const { error: insertError } = await supabase
        .from('polly_interactions')
        .insert({
          user_id: userId,
          interaction_type: type,
          points,
          interaction_date: localDate(),
        });

      if (insertError) {
        if ((insertError as { code?: string }).code === '23505') {
          setToday(previous => ({ ...previous, [type]: true }));
          return false;
        }
        throw insertError;
      }

      const { data: current, error: readError } = await supabase
        .from('polly_bond')
        .select('points')
        .eq('user_id', userId)
        .single();

      if (readError) throw readError;

      const { error: updateError } = await supabase
        .from('polly_bond')
        .update({
          points: (Number(current.points) || 0) + points,
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', userId);

      if (updateError) throw updateError;

      setToday(previous => ({ ...previous, [type]: true }));
      await refresh();
      return true;
    } catch (err) {
      console.error('[usePollyBond interaction]', err);
      setError(err instanceof Error ? err.message : 'Polly could not hear you just now. Try again.');
      return false;
    } finally {
      setSaving(null);
    }
  }, [refresh, saving, today]);

  return { bond, today, loading, saving, error, interact, refresh };
}
