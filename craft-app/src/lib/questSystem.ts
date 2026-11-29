// questSystem.ts
// Location: craft-app/src/lib/questSystem.ts
//
// Companion Quest System — core logic.
//
// userId is passed explicitly everywhere below (matches how Goals.tsx
// already does it via `const { user } = useAuth()`), rather than relying
// only on the RLS default the way Chores.tsx does — needed here because
// several functions read/write rows the RLS default alone can't target
// (e.g. checking polly_companion before granting an egg).
//
// Spawn model: at most one active quest exists at a time, enforced by a
// DB constraint (quests_one_active_per_user) as well as in application
// logic. Each calendar day rolls once — via maybeSpawnQuest, called from
// QuestBoard.tsx on mount, the single place that triggers spawning — for
// whether a new quest appears at all; there's no guaranteed daily/weekly
// quest anymore. A quest that isn't claimed by the end of the day it
// spawned on simply disappears (expires) with no carryover; the next
// quest, if any, comes from a fresh roll on a later day.
import { supabase } from './supabase';
import { publishToast } from './toastBus';
import { publishQuestChanged } from './questBus';
import { localDateKey } from './dateKey';

import { rollRandomSpecies, rollRandomCreature } from '../creatures/creatures';
import { rollPersonality, rollAbilities, abilityPoolFor } from '../creatures/personalities';

// How long a hatching egg takes to be ready. Tune as you like.
const EGG_HATCH_HOURS = 24;

// Chance, on any given day, that a quest spawns at all — only rolled when
// no quest is currently active. Tune as you like.
const DAILY_SPAWN_CHANCE = 0.4;

type RewardType = 'cosmetic' | 'egg';

// Relative odds each reward type is picked. Cosmetics are the bread and
// butter; eggs are the rare drop. Tune as you like.
const REWARD_WEIGHTS: Record<RewardType, number> = {
  cosmetic: 3,
  egg: 1,
};

function pickWeightedRewardType(weights: Record<RewardType, number>): RewardType {
  const entries = Object.entries(weights) as [RewardType, number][];
  const total = entries.reduce((sum, [, w]) => sum + w, 0);
  let roll = Math.random() * total;
  for (const [type, weight] of entries) {
    if (roll < weight) return type;
    roll -= weight;
  }
  return entries[entries.length - 1][0];
}

function todayDateKey(): string {
  return localDateKey(); // local YYYY-MM-DD, so the daily roll resets at local midnight
}

function endOfTodayIso(): string {
  const d = new Date();
  d.setHours(23, 59, 59, 999);
  return d.toISOString();
}

// ---------------------------------------------------------------------------
// 1. CANDIDATE POOL — every chore and every active action template is a
//    possible quest. One is drawn at random when a quest spawns (see
//    maybeSpawnQuest below), rather than each chore/template guaranteeing
//    its own quest on a fixed schedule.
// ---------------------------------------------------------------------------

interface QuestCandidate {
  source_type: 'chore' | 'action';
  chore_id?: string;
  template_id?: string;
  title: string;
  difficulty: number;
}

async function getCandidatePool(userId: string): Promise<QuestCandidate[]> {
  const [{ data: chores, error: choresErr }, { data: templates, error: templatesErr }] =
    await Promise.all([
      supabase.from('chores').select('id, name, estimated_minutes').eq('user_id', userId),
      supabase.from('quest_templates').select('id, title, difficulty').eq('active', true),
    ]);

  if (choresErr) console.error('getCandidatePool: failed to load chores', choresErr);
  if (templatesErr) console.error('getCandidatePool: failed to load templates', templatesErr);

  const choreCandidates: QuestCandidate[] = (chores ?? []).map((c) => ({
    source_type: 'chore' as const,
    chore_id: c.id,
    title: c.name,
    difficulty: c.estimated_minutes ?? 15,
  }));

  const actionCandidates: QuestCandidate[] = (templates ?? []).map((t) => ({
    source_type: 'action' as const,
    template_id: t.id,
    title: t.title,
    difficulty: t.difficulty ?? 1,
  }));

  return [...choreCandidates, ...actionCandidates];
}

// ---------------------------------------------------------------------------
// 2. REWARD ROLL — one reward, either a cosmetic or an egg, per spawned quest.
// ---------------------------------------------------------------------------

interface RewardRoll {
  reward_type: RewardType;
  reward_cosmetic_id: string | null;
}

// A random cosmetic the player doesn't own yet, or null if they own them all.
async function pickUnownedCosmeticId(userId: string): Promise<string | null> {
  const [{ data: cosmetics }, { data: ownedRows }] = await Promise.all([
    supabase.from('cosmetics').select('id'),
    supabase.from('user_cosmetics').select('cosmetic_id').eq('user_id', userId),
  ]);
  const owned = new Set((ownedRows ?? []).map((r) => r.cosmetic_id));
  const pool = (cosmetics ?? []).filter((c) => !owned.has(c.id));
  if (pool.length === 0) return null;
  return pool[Math.floor(Math.random() * pool.length)].id;
}

async function rollReward(userId: string): Promise<RewardRoll> {
  const type = pickWeightedRewardType(REWARD_WEIGHTS);

  if (type === 'egg') {
    return { reward_type: 'egg', reward_cosmetic_id: null };
  }

  // cosmetic — only ones the player doesn't already own
  const [{ data: cosmetics }, { data: ownedRows }] = await Promise.all([
    supabase.from('cosmetics').select('id'),
    supabase.from('user_cosmetics').select('cosmetic_id').eq('user_id', userId),
  ]);
  const ownedCosmeticIds = new Set((ownedRows ?? []).map((r) => r.cosmetic_id));
  const pool = (cosmetics ?? []).filter((c) => !ownedCosmeticIds.has(c.id));

  if (pool.length === 0) {
    // Every cosmetic is already owned — give an egg instead of a duplicate.
    return { reward_type: 'egg', reward_cosmetic_id: null };
  }

  const picked = pool[Math.floor(Math.random() * pool.length)];
  return { reward_type: 'cosmetic', reward_cosmetic_id: picked.id };
}

// ---------------------------------------------------------------------------
// 3. SPAWNING — call on app load (or on a timer). At most one active quest
//    at a time; each calendar day rolls once for whether a new one appears.
// ---------------------------------------------------------------------------

/**
 * Rolls today's spawn chance (once per calendar day) and, if it succeeds
 * and no quest is currently active, creates one from a random candidate.
 * A no-op if a quest is already active, or if today's roll already
 * happened (whether or not it succeeded).
 */
export async function maybeSpawnQuest(userId: string) {
  // limit(1) instead of maybeSingle(): if duplicate active quests ever
  // exist (e.g. from an old race before the DB-level unique constraint
  // below was added), this must not throw — it should just see "yes,
  // something's active" and stop, same as the single-quest case.
  const { data: activeQuests } = await supabase
    .from('quests')
    .select('id')
    .eq('user_id', userId)
    .eq('status', 'active')
    .limit(1);

  if (activeQuests && activeQuests.length > 0) return; // one active quest at a time — nothing to do

  const today = todayDateKey();
  const { data: spawnState } = await supabase
    .from('quest_spawn_state')
    .select('last_roll_date')
    .eq('user_id', userId)
    .maybeSingle();

  if (spawnState?.last_roll_date === today) return; // already rolled today

  // Record that today's roll happened regardless of outcome, so reopening
  // the app later today doesn't roll again.
  await supabase
    .from('quest_spawn_state')
    .upsert({ last_roll_date: today }, { onConflict: 'user_id' });

  if (Math.random() >= DAILY_SPAWN_CHANCE) return; // no quest today

  const pool = await getCandidatePool(userId);
  if (pool.length === 0) return;

  const candidate = pool[Math.floor(Math.random() * pool.length)];
  const reward = await rollReward(userId);

  const { error: insertError } = await supabase.from('quests').insert({
    source_type: candidate.source_type,
    chore_id: candidate.chore_id ?? null,
    template_id: candidate.template_id ?? null,
    title: candidate.title,
    reward_type: reward.reward_type,
    reward_cosmetic_id: reward.reward_cosmetic_id,
    reward_points: null,
    reward_shelf_item_key: null,
    // Missed = gone: expires at the end of the day it spawned on, with
    // no carryover into tomorrow.
    expires_at: endOfTodayIso(),
  });

  // If this loses a race against another spawn call, the DB's
  // quests_one_active_per_user constraint rejects the insert here
  // rather than throwing — nothing was actually created, so skip the
  // "something changed" broadcast.
  if (insertError) {
    console.error('maybeSpawnQuest: insert failed', insertError);
    return;
  }

  publishQuestChanged();
}

/**
 * Called when a chore is marked done elsewhere in the app. Finds the
 * matching active quest (if any) and claims it automatically.
 */
export async function completeChoreQuest(userId: string, choreId: string) {
  const { data: quests } = await supabase
    .from('quests')
    .select('id')
    .eq('user_id', userId)
    .eq('chore_id', choreId)
    .eq('status', 'active')
    .limit(1);

  const quest = quests?.[0];
  if (!quest) return null;
  return claimQuest(userId, quest.id);
}

/**
 * Call this wherever the corresponding in-app event happens, e.g.:
 *   await triggerActionEvent(userId, 'battle_won')
 * after a battle resolves, or 'creature_purchased' after a Breeder purchase.
 * Only claims — it does NOT backfill a new quest. The next quest (if any)
 * only shows up via the next daily spawn roll, same as any other quest.
 */
export async function triggerActionEvent(userId: string, eventKey: string) {
  const { data: quests } = await supabase
    .from('quests')
    .select('id, quest_templates!inner(event_key)')
    .eq('user_id', userId)
    .eq('source_type', 'action')
    .eq('status', 'active')
    .eq('quest_templates.event_key', eventKey)
    .limit(1);

  const quest = quests?.[0];
  if (!quest) return null;
  return claimQuest(userId, quest.id);
}

// ---------------------------------------------------------------------------
// 4. CLAIM / REWARD FLOW
// ---------------------------------------------------------------------------

type ClaimResult =
  | { ok: true; reward: 'cosmetic'; cosmeticId: string }
  | { ok: true; reward: 'egg'; hatchAt: string }
  | {
      ok: false;
      reason: 'egg_already_incubating' | 'not_found' | 'already_claimed';
    };

export async function claimQuest(
  userId: string,
  questId: string
): Promise<ClaimResult> {
  const { data: quest } = await supabase
    .from('quests')
    .select('*')
    .eq('id', questId)
    .eq('user_id', userId)
    .maybeSingle();

  if (!quest) return { ok: false, reason: 'not_found' };
  if (quest.status !== 'active') {
    return { ok: false, reason: 'already_claimed' };
  }

  // Quests spawned before points/shelf rewards were removed get re-rolled
  // into a cosmetic or an egg when claimed.
  if (quest.reward_type === 'points' || quest.reward_type === 'shelf_item') {
    const reroll = await rollReward(userId);
    quest.reward_type = reroll.reward_type;
    quest.reward_cosmetic_id = reroll.reward_cosmetic_id;
    await supabase
      .from('quests')
      .update({
        reward_type: reroll.reward_type,
        reward_cosmetic_id: reroll.reward_cosmetic_id,
        reward_points: null,
        reward_shelf_item_key: null,
      })
      .eq('id', questId);
  }

  // Only one egg can incubate at a time. If an egg is already in the
  // Incubator (even a finished one that hasn't been collected yet), swap
  // this quest's reward for a cosmetic so the quest still completes —
  // otherwise it would sit unclaimed with nothing telling the player why.
  if (quest.reward_type === 'egg') {
    const { data: companion } = await supabase
      .from('polly_companion')
      .select('active_egg_hatch_at')
      .eq('user_id', userId)
      .single();

    if (companion?.active_egg_hatch_at) {
      const cosmeticId = await pickUnownedCosmeticId(userId);

      if (!cosmeticId) {
        // Nothing left to swap in — tell the player what's blocking the quest.
        publishToast('Quest done! Collect the egg in your Incubator first, then it can be claimed.');
        return { ok: false, reason: 'egg_already_incubating' };
      }

      quest.reward_type = 'cosmetic';
      quest.reward_cosmetic_id = cosmeticId;
      await supabase
        .from('quests')
        .update({ reward_type: 'cosmetic', reward_cosmetic_id: cosmeticId })
        .eq('id', questId);
    }
  }

  if (quest.reward_type === 'egg') {
    const hatchAt = new Date(Date.now() + EGG_HATCH_HOURS * 60 * 60 * 1000).toISOString();
    await supabase
      .from('polly_companion')
      .update({
        active_egg_acquired_at: new Date().toISOString(),
        active_egg_hatch_at: hatchAt,
      })
      .eq('user_id', userId);

    await supabase
      .from('quests')
      .update({ status: 'claimed', claimed_at: new Date().toISOString() })
      .eq('id', questId);

    publishToast(`Quest complete: ${quest.title}! An egg is in the Incubator 🥚`);
    publishQuestChanged();
    return { ok: true, reward: 'egg', hatchAt };
  }

  // Cosmetic reward
  await supabase
    .from('user_cosmetics')
    .upsert(
      { cosmetic_id: quest.reward_cosmetic_id, user_id: userId },
      { onConflict: 'user_id,cosmetic_id', ignoreDuplicates: true },
    );

  await supabase
    .from('quests')
    .update({ status: 'claimed', claimed_at: new Date().toISOString() })
    .eq('id', questId);

  const { data: cosmetic } = await supabase
    .from('cosmetics')
    .select('name')
    .eq('id', quest.reward_cosmetic_id)
    .maybeSingle();

  publishToast(`Quest complete: ${quest.title}! You won ${cosmetic?.name ?? 'a new cosmetic'} 🎀`);
  publishQuestChanged();
  return { ok: true, reward: 'cosmetic', cosmeticId: quest.reward_cosmetic_id };
}

// ---------------------------------------------------------------------------
// 5. EGG COLLECTION — hatch a ready egg into a random new collection creature
// ---------------------------------------------------------------------------

export async function collectEgg(userId: string) {
  const { data: companion } = await supabase
    .from('polly_companion')
    .select('active_egg_hatch_at')
    .eq('user_id', userId)
    .single();

  if (!companion?.active_egg_hatch_at) return { ok: false as const, reason: 'no_egg' as const };

  if (new Date(companion.active_egg_hatch_at) > new Date()) {
    return { ok: false as const, reason: 'not_ready' as const };
  }

  // Pick a species, then a real roster baby of that species. The collection
  // looks up its art by hamster_id against the roster, so the id must be a
  // roster id (a random UUID matches nothing and renders no image).
  const species = rollRandomSpecies();
  const baby = rollRandomCreature(species);

  const { error } = await supabase
    .from('hamster_collection')
    .insert({
      hamster_id: baby.id,
      species,
      source: 'egg',
      personality: rollPersonality(),
      stage: 'baby',
      evolution_points: 0,
      abilities: rollAbilities(abilityPoolFor(species, 'baby'), 2),
      hatched_at: new Date().toISOString(),
      training_points: 0,
      trained_hp: 0,
      trained_attack: 0,
      trained_defense: 0,
      trained_speed: 0,
    });

  if (error) {
    console.error('collectEgg: failed to insert new creature', error);
    return { ok: false as const, reason: 'insert_failed' as const };
  }

  await supabase
    .from('polly_companion')
    .update({ active_egg_acquired_at: null, active_egg_hatch_at: null })
    .eq('user_id', userId);

  triggerActionEvent(userId, 'egg_collected');

  return { ok: true as const, creature: { species, image: baby.image } };
}

// ---------------------------------------------------------------------------
// 6. MISSED QUESTS — expiry sweep + sad companion line
// ---------------------------------------------------------------------------

/**
 * Marks any active-but-overdue quests as expired. Call on app load, before
 * checking for a sad-companion message. With expires_at now always set to
 * end-of-day-spawned, this is what makes a missed quest disappear for
 * good rather than carrying over.
 */
export async function expireOverdueQuests(userId: string) {
  const { data: expired } = await supabase
    .from('quests')
    .update({ status: 'expired' })
    .eq('user_id', userId)
    .eq('status', 'active')
    .lt('expires_at', new Date().toISOString())
    .select('id');

  return expired?.length ?? 0;
}

const SAD_LINES = [
  "I had a few things I was hoping we'd get to today...",
  "Some of our quests slipped away unfinished. That's okay, there's always tomorrow.",
  "I was looking forward to those. Maybe next time?",
];

/**
 * Returns a sad line if quests expired since the last check, or null.
 * Doesn't distinguish accidental vs. intentional misses, per design.
 */
export async function getMissedQuestMessage(userId: string): Promise<string | null> {
  const missedCount = await expireOverdueQuests(userId);
  if (missedCount === 0) return null;
  return SAD_LINES[Math.floor(Math.random() * SAD_LINES.length)];
}