// useCreatureGrowth.ts
// Fully self-contained — does NOT touch Wallet.tsx at all. Instead, it
// checks your existing tables (bill_payments, debts, daily_log) each time
// it loads and figures out what's new since the last check, then credits
// a single unified point bank (bank_points) for it.
//
// That bank is the ONE currency in the game now — earned from daily
// accomplishments (see addPoints below) and from battle wins (see
// awardBattleWin), spent on both habitat shelf decor (HabitatScene.tsx)
// and on adopting a specific baby from the breeder's daily litter (see
// buyFromBreeder below and CreatureBreeder.tsx). There used to be a
// separate nest/egg-hatch mechanic driven by a points/threshold pair
// (hamster_growth) that auto-hatched a random hamster once enough daily
// accomplishments piled up — that's gone. Creature acquisition is now
// entirely player-chosen via the breeder, never automatic.
//
// Evolution: no longer point/threshold-based. A hamster is eligible to
// evolve (baby -> teen -> final) once every one of its trained stats is
// maxed for its current stage (see isMaxedOut in battle.ts) — i.e. it has
// to actually win enough fights and spend the stat points on training
// before it can evolve. evolveCreature() below performs the evolution once
// eligible. Old traits/abilities are never removed — evolving only rolls a
// random teen/final form (1 of 20, independent of the starter and of each
// other) and appends 1-2 new combat abilities on top.
//
// Stat training ("TP"): earned only by winning battles, credited to the
// specific hamster that fought (see awardBattleWin). Spent permanently via
// allocateStat, clamped to the stage's cap (see STAT_CAPS in battle.ts).

import { useEffect, useState, useCallback, useRef } from "react";
import { supabase } from "../lib/supabase"; // match your actual client path
import type { IconName } from "../components/Icon";
import { evolvedFormFor, allBabiesFor, SPECIES } from "./creatures";
import type { Creature, Species, EvolutionStage } from "./creatures";
import { rollPersonality, rollAbilities, abilityPoolFor } from "./personalities";
import type { Personality } from "./personalities";
import { rollWildCreature, capFor, isMaxedOut, BATTLE_REWARDS } from "./battle";
import type { WildCreature, TrainedStats } from "./battle";
import { triggerActionEvent } from "../lib/questSystem";

// NOTE: this hook does real Supabase reads/writes and hatches/evolves
// hamsters as a side effect. It must only ever be instantiated ONCE in the
// component tree — use CreatureGrowthContext.tsx's <CreatureGrowthProvider>
// + useCreatureGrowth() everywhere instead of calling this directly. Two
// independent instances (e.g. one per component) race against the same
// "last checked" timestamp and can double-award points, which is what
// caused two hamsters to hatch from a single accomplishment.

const POINTS = {
  bill_paid_on_time: 20,
  debt_payment_logged: 10,
  debt_paid_off: 40,
  savings_contribution: 8,
  savings_goal_completed: 40,
  tracker_log_entry: 4,
  daily_task_list_complete: 3,
  daily_focuses_complete: 7,
  appointment_attended: 10,
  goal_step_completed: 2,
  chore_completed: 3,
  life_event_item_completed: 2,
  grocery_list_completed: 5,
} as const;

// Cost, in unified bank points, to adopt any one baby from the breeder's
// daily litter (see buyFromBreeder below) — same price point the old nest
// used to hatch a random hamster, now spent on a creature of your choice.
export const BREEDER_COST = 100;

// Stage multiplier applied to BREEDER_COST when selling a creature back —
// three stages only (baby/teen/final; "teen" is labeled "Middle" in the UI).
const STAGE_SELL_MULTIPLIER: Record<EvolutionStage, number> = {
  baby: 0.5,
  teen: 1,
  final: 1.5,
};

// Sell price = stage-scaled baseline (half at baby, full at middle, 1.5x at
// final) further scaled by how close the creature's trained stats are to
// that stage's caps — a freshly-hatched final-stage creature (if that ever
// happens) sells for the 50% floor, a fully maxed one sells for the full
// stage-scaled amount. Exported so the breeder UI can show the price before
// the player commits to selling.
export function computeSellPrice(stage: EvolutionStage, trainedStats: TrainedStats): number {
  const stats: (keyof TrainedStats)[] = ["hp", "attack", "defense", "speed"];
  let totalTrained = 0;
  let totalCap = 0;
  for (const s of stats) {
    totalTrained += trainedStats[s];
    totalCap += capFor(stage, s);
  }
  const statFraction = totalCap > 0 ? Math.min(1, totalTrained / totalCap) : 0;
  const price = BREEDER_COST * STAGE_SELL_MULTIPLIER[stage] * (0.5 + 0.5 * statFraction);
  return Math.round(price);
}



// Chance, per point-earning event, that a wild hamster shows up. Only rolls
// at all if you already have a teen/final hamster capable of fighting, and
// never stacks a second encounter on top of one you haven't dealt with yet.
const WILD_ENCOUNTER_CHANCE = 0.18;

const TRAINED_STAT_COLUMNS: Record<keyof TrainedStats, string> = {
  hp: "trained_hp",
  attack: "trained_attack",
  defense: "trained_defense",
  speed: "trained_speed",
};

interface CreatureCollectionEntry {
  id: number;
  hamsterId: string;
  species: Species;
  name: string | null;
  hatchedAt: string;
  source: string | null;
  personality: Personality | null;
  stage: EvolutionStage;
  evolutionPoints: number;
  teenFormId: string | null;
  finalFormId: string | null;
  abilities: string[];
  trainingPoints: number;
  trainedStats: TrainedStats;
}

export interface JustEvolved {
  entryId: number;
  hamsterId: string;
  species: Species;
  stage: EvolutionStage; // the stage it evolved INTO
  formId: string;
  newAbilities: string[];
}

export interface PointsLogEntry {
  id: number;
  source: string;
  amount: number;
  createdAt: string;
}

export interface AllocateStatResult {
  ok: boolean;
  reason?: string;
  spent?: number;
}

export const SOURCE_LABELS: Record<string, { text: string; icon: IconName }> = {
  bill_paid_on_time: { text: "Bill paid on time", icon: "house" },
  debt_payment_logged: { text: "Debt payment", icon: "calculator-hearts" },
  debt_paid_off: { text: "Debt paid off", icon: "trophy" },
  savings_contribution: { text: "Savings contribution", icon: "piggy-bank" },
  savings_goal_completed: { text: "Savings goal reached", icon: "piggy-bank" },
  tracker_log_entry: { text: "Tracker log", icon: "notebook-pen" },
  daily_task_list_complete: { text: "Full task list", icon: "clipboard-check" },
    daily_focuses_complete: { text: "All focuses completed", icon: "clipboard-check"},
  appointment_attended: { text: "Appointment attended", icon: "notebook-pen" },
  goal_step_completed: { text: "Goal step completed", icon: "clipboard-check" },
  chore_completed: { text: "Chore done", icon: "house" },
  life_event_item_completed: { text: "Life event step", icon: "clipboard-check" },
  grocery_list_completed: { text: "Grocery list finished", icon: "notebook-pen" },
  battle_win: { text: "Battle won", icon: "trophy" },
  breeder_adoption: { text: "Adopted from breeder", icon: "shopping-cart" },
  breeder_sale: { text: "Sold to breeder", icon: "shopping-cart" },

};

export function useCreatureGrowthState() {
  // The single unified currency — earned from daily accomplishments (see
  // addPoints) and battle wins (see awardBattleWin), spent on both habitat
  // shelf decor (spendBankPoints, used by HabitatScene) and breeder
  // adoptions (buyFromBreeder below, used by CreatureBreeder).
  const [bankPoints, setBankPoints] = useState(0);
  const [collection, setCollection] = useState<CreatureCollectionEntry[]>([]);
  const [recentPoints, setRecentPoints] = useState<PointsLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [justAdopted, setJustAdopted] = useState<Creature | null>(null);
const [justEvolved, setJustEvolved] = useState<JustEvolved | null>(null);
const [wildEncounter, setWildEncounter] = useState<WildCreature | null>(null);

// First-time breeder event.
// The candidates and completion flag are stored in Supabase auth metadata,
// so refreshing the page or returning later cannot reroll the litter or
// replay the event after the creature has been sold.
const [firstCreatureCandidates, setFirstCreatureCandidates] = useState<Creature[]>([]);
const [firstCreatureEventCompleted, setFirstCreatureEventCompleted] = useState(false);
const [firstCreatureEventReady, setFirstCreatureEventReady] = useState(false);
const [claimingFirstCreature, setClaimingFirstCreature] = useState(false);

  // Surfaced Supabase errors from the writes that guard against double
  // counting (credit flags, awarded flags, points/threshold persistence,
  // hatch inserts). These are the writes where a silent failure means "this
  // accomplishment looks new again next load" — i.e. the exact bug that
  // handed out 15 free hamsters from a column-name mismatch. Since there's
  // no console access on mobile, this state is the only way to see it: the
  // Habitat page should render a small banner when it's non-null.
  const [growthError, setGrowthError] = useState<string | null>(null);
  const clearGrowthError = useCallback(() => setGrowthError(null), []);

  // Logs + surfaces a Supabase error for a labeled write. Returns true if
  // there WAS an error (so callers can `if (reportError(...)) return/continue;`
  // to bail instead of proceeding as if the write succeeded).
  const reportError = useCallback((label: string, error: { message?: string } | null): error is { message?: string } => {
    if (!error) return false;
    console.error(`[useCreatureGrowth] ${label} failed:`, error);
    setGrowthError(`${label} failed: ${error.message || "unknown error"}`);
    return true;
  }, []);

  const refreshRecentPoints = useCallback(async () => {
    const { data } = await supabase
      .from("hamster_points_log")
      .select("id, source, amount, created_at")
      .order("created_at", { ascending: false })
      .limit(15);
    setRecentPoints(
      (data || []).map((r) => ({ id: r.id, source: r.source, amount: Number(r.amount), createdAt: r.created_at }))
    );
  }, []);

  const refreshCollection = useCallback(async () => {
  const { data, error } = await supabase
    .from("hamster_collection")
    .select(
      "id, hamster_id, species, name, hatched_at, source, personality, stage, evolution_points, teen_form_id, final_form_id, abilities, training_points, trained_hp, trained_attack, trained_defense, trained_speed"
    )
    .order("hatched_at", { ascending: false });

  if (error) {
    reportError("Load creature collection", error);
    return;
  }

  setCollection(
    (data || []).map((r) => ({
      id: r.id,
      hamsterId: r.hamster_id,
      species: (r.species as Species) || "wereham",
      name: r.name ?? null,
      hatchedAt: r.hatched_at,
      source: r.source,
      personality: r.personality,
      stage: (r.stage as EvolutionStage) || "baby",
      evolutionPoints: Number(r.evolution_points) || 0,
      teenFormId: r.teen_form_id,
      finalFormId: r.final_form_id,
      abilities: r.abilities || [],
      trainingPoints: Number(r.training_points) || 0,
      trainedStats: {
        hp: Number(r.trained_hp) || 0,
        attack: Number(r.trained_attack) || 0,
        defense: Number(r.trained_defense) || 0,
        speed: Number(r.trained_speed) || 0,
      },
    }))
  );
}, [reportError]);


  /*
   * FIRST-CREATURE BREEDER EVENT
   *
   * This event is intentionally stored in auth.user_metadata rather than
   * localStorage. That means:
   *
   * - refreshing does not reroll the five babies
   * - leaving and returning does not reroll them
   * - selling the first creature does not make the event return
   * - the event follows the user's account rather than one device/browser
   *
   * The five candidates are always exactly one random baby from each of the
   * five species, then shuffled into a random display order.
   */

  const saveFirstCreatureMetadata = useCallback(
    async (metadata: Record<string, unknown>) => {
      const { error } = await supabase.auth.updateUser({
        data: metadata,
      });

      if (error) {
        reportError("Save first-creature event", error);
        return false;
      }

      return true;
    },
    [reportError]
  );

  const initializeFirstCreatureEvent = useCallback(async () => {
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      setFirstCreatureEventReady(true);
      return;
    }

    const metadata = user.user_metadata || {};

    /*
     * Once completed, this event is permanently finished.
     * We intentionally check this BEFORE collection.length so that selling
     * every creature later can never cause the event to come back.
     */
    if (metadata.first_creature_event_completed === true) {
      setFirstCreatureEventCompleted(true);
      setFirstCreatureCandidates([]);
      setFirstCreatureEventReady(true);
      return;
    }

    /*
     * If this account already has creatures but somehow predates the event
     * flag, permanently mark the event complete. Existing users should never
     * suddenly receive the "first creature" event.
     */
    if (collection.length > 0) {
      setFirstCreatureEventCompleted(true);
      setFirstCreatureCandidates([]);

      await saveFirstCreatureMetadata({
        first_creature_event_completed: true,
      });

      setFirstCreatureEventReady(true);
      return;
    }

    /*
     * If candidates already exist in metadata, restore those exact babies.
     * This is what prevents a refresh from rerolling the litter.
     */
    const storedCandidates = metadata.first_creature_candidates;

    if (Array.isArray(storedCandidates) && storedCandidates.length === SPECIES.length) {
      const restored: Creature[] = [];

      for (const stored of storedCandidates) {
        if (
          !stored ||
          typeof stored !== "object" ||
          typeof (stored as { species?: unknown }).species !== "string" ||
          typeof (stored as { creatureId?: unknown }).creatureId !== "string"
        ) {
          continue;
        }

        const candidate = stored as {
          species: Species;
          creatureId: string;
        };

        if (!SPECIES.includes(candidate.species)) continue;

        const creature = allBabiesFor(candidate.species).find(
          (baby) => baby.id === candidate.creatureId
        );

        if (creature) {
          restored.push(creature);
        }
      }

      /*
       * Only use the stored litter if all five candidates can still be
       * reconstructed. This protects against an old/deleted art ID.
       */
      const restoredSpecies = new Set(restored.map((c) => c.species));

      if (restored.length === SPECIES.length && restoredSpecies.size === SPECIES.length) {
        setFirstCreatureCandidates(restored);
        setFirstCreatureEventCompleted(false);
        setFirstCreatureEventReady(true);
        return;
      }
    }

    /*
     * No saved litter exists yet.
     *
     * Pick exactly one random baby from every species, then shuffle the five
     * candidates so the species order itself is random.
     */
    const candidates = SPECIES.map((species) => {
      const roster = allBabiesFor(species);
      return roster[Math.floor(Math.random() * roster.length)];
    });

    for (let i = candidates.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }

    const candidateMetadata = candidates.map((creature) => ({
      species: creature.species,
      creatureId: creature.id,
    }));

    /*
     * Save the exact litter before showing it to the user.
     * Even if metadata saving fails, keep the local candidates visible so the
     * user isn't blocked. The error banner will surface the persistence issue.
     */
    await saveFirstCreatureMetadata({
      first_creature_event_completed: false,
      first_creature_candidates: candidateMetadata,
    });

    setFirstCreatureCandidates(candidates);
    setFirstCreatureEventCompleted(false);
    setFirstCreatureEventReady(true);
  }, [collection.length, reportError, saveFirstCreatureMetadata]);

  const firstCreatureEventActive =
    !loading &&
    firstCreatureEventReady &&
    !firstCreatureEventCompleted &&
    collection.length === 0 &&
    firstCreatureCandidates.length === SPECIES.length;

  // Rolls a chance to spawn a wild hamster whenever an accomplishment is
  // earned — battling is still tied to the same daily-activity trigger, it
  // just no longer hands out evolution/training/shop points directly.
  // Spawns as long as you have at least one hatched hamster to fight with
  // (babies included — see canBattle in battle.ts), and never stacks a
  // second encounter on top of one that's still sitting unresolved.
  const checkWildEncounterSpawn = useCallback(async () => {
    const { data: pending } = await supabase
      .from("wild_encounter_pending")
      .select("hamster_id, species, stage, form_id, personality, abilities")
      .maybeSingle();

    if (pending?.hamster_id) {
      // Already have one waiting — surface it locally if it's not already
      // in state (e.g. this is a fresh mount picking up where a previous
      // session left off) and stop, don't roll another.
      if (!wildEncounter) {
        setWildEncounter({
          creatureId: pending.hamster_id,
          species: (pending.species as Species) || "wereham",
          stage: pending.stage,
          formId: pending.form_id,
          image: "",
          personality: pending.personality,
          abilities: pending.abilities || [],
          stats: { hp: 0, attack: 0, defense: 0, speed: 0 }, // recomputed by battle.ts on use
        } as WildCreature);
      }
      return;
    }

    const { data: fighters } = await supabase.from("hamster_collection").select("stage").limit(1);
    if (!fighters || fighters.length === 0) return;

    if (Math.random() >= WILD_ENCOUNTER_CHANCE) return;

    const { data: allCreatures } = await supabase.from("hamster_collection").select("stage");
    const stages = (allCreatures || []).map((r) => r.stage as EvolutionStage);
    const playerMaxStage: EvolutionStage = stages.includes("final") ? "final" : stages.includes("teen") ? "teen" : "baby";

    // Species rolls independently of the player's own creatures — any of
    // the three can wander in regardless of what you've hatched so far.
    const wild = rollWildCreature(playerMaxStage);
    const { error } = await supabase.from("wild_encounter_pending").upsert(
      {
        hamster_id: wild.creatureId,
        species: wild.species,
        stage: wild.stage,
        form_id: wild.formId,
        personality: wild.personality,
        abilities: wild.abilities,
        spawned_at: new Date().toISOString(),
      },
      { onConflict: "user_id" }
    );
    if (reportError("Save wild encounter", error)) return;
    setWildEncounter(wild);
  }, [wildEncounter, reportError]);

  // Credits `amount` to the unified bank and persists everything. This is
  // now the ONLY thing daily accomplishments do — no more auto-hatching,
  // evolution growth, or training points from here. Creature acquisition
  // is entirely player-driven via buyFromBreeder below; battle wins are
  // the only other source of bank points (see awardBattleWin).
  const addPoints = useCallback(
    async (amount: number, source: string, currentBankPoints: number) => {
      const newBankPoints = currentBankPoints + amount;

      const { error: logError } = await supabase.from("hamster_points_log").insert({ source, amount });
      reportError("Log points", logError);

      // Still rolls a chance at a wild encounter on every accomplishment —
      // that trigger is about pacing/frequency, unrelated to the bank.
      await checkWildEncounterSpawn();

      const { error: bankSaveError } = await supabase
        .from("bank_points")
        .upsert({ points: newBankPoints }, { onConflict: "user_id" });

      // This is THE write that caused the original nest-era bug: if the
      // balance doesn't persist, the next load re-reads the old (lower)
      // balance and this accomplishment's credit effectively repeats
      // itself on the next check. Surface it loudly rather than pressing
      // on as if newBankPoints is safely saved.
      reportError("Save bank points", bankSaveError);

      await refreshRecentPoints();
      return newBankPoints;
    },
    [refreshRecentPoints, checkWildEncounterSpawn, reportError]
  );

  // Credits stat points (training_points) to the specific hamster that won
  // a battle, plus habitat shop currency to the shared decor pool — the
  // only two places evolution/shop progress can come from now. Losses
  // never call this. Rewards scale with how tough the opponent was (see
  // BATTLE_REWARDS in battle.ts).
  const awardBattleWin = useCallback(
    async (entryId: number, opponentStage: EvolutionStage) => {
      const reward = BATTLE_REWARDS[opponentStage];

      const { data: row } = await supabase
        .from("hamster_collection")
        .select("training_points")
        .eq("id", entryId)
        .maybeSingle();
      if (!row) return { ok: false as const, statPoints: 0, shopPoints: 0, reason: "Creature not found" };

      const newTP = (Number(row.training_points) || 0) + reward.statPoints;
      const { error: tpError } = await supabase
        .from("hamster_collection")
        .update({ training_points: newTP })
        .eq("id", entryId);
      if (reportError("Award battle stat points", tpError)) {
        return { ok: false as const, statPoints: 0, shopPoints: 0, reason: tpError.message || "Save failed" };
      }

      const { data: bankRow } = await supabase.from("bank_points").select("points").maybeSingle();
      const newBankPoints = (Number(bankRow?.points) || 0) + reward.shopPoints;
      const { error: bankError } = await supabase
        .from("bank_points")
        .upsert({ points: newBankPoints }, { onConflict: "user_id" });
      if (!reportError("Award battle bank points", bankError)) {
        setBankPoints(newBankPoints);
      }

      await supabase.from("hamster_points_log").insert({ source: "battle_win", amount: reward.statPoints });

      await refreshCollection();
      await refreshRecentPoints();
      return { ok: true as const, statPoints: reward.statPoints, shopPoints: reward.shopPoints };
    },
    [refreshCollection, refreshRecentPoints, reportError]
  );

  // Evolves a hamster (baby -> teen -> final) once every trained stat is
  // maxed for its current stage. Re-reads fresh from Supabase rather than
  // trusting local state so a stale `collection` entry can't slip an
  // ineligible hamster through. Old abilities are kept; evolving picks the
  // teen/final form matching this creature's numbered index (same
  // color/theme every stage) and appends 1-2 new combat abilities.
  const evolveCreature = useCallback(
    async (entryId: number) => {
      const { data: row } = await supabase
        .from("hamster_collection")
        .select("id, hamster_id, species, stage, teen_form_id, final_form_id, abilities, trained_hp, trained_attack, trained_defense, trained_speed")
        .eq("id", entryId)
        .maybeSingle();
      if (!row) return { ok: false, reason: "Creature not found" };

      const species = (row.species as Species) || "wereham";
      const stage = (row.stage as EvolutionStage) || "baby";
      if (stage === "final") return { ok: false, reason: "Already at final form" };

      const trained: TrainedStats = {
        hp: Number(row.trained_hp) || 0,
        attack: Number(row.trained_attack) || 0,
        defense: Number(row.trained_defense) || 0,
        speed: Number(row.trained_speed) || 0,
      };
      if (!isMaxedOut(stage, trained)) {
        return { ok: false, reason: "Stats aren't maxed out yet — win more battles and train" };
      }

      let newStage: EvolutionStage;
      let teenFormId: string | null = row.teen_form_id;
      let finalFormId: string | null = row.final_form_id;
      let newAbilities: string[];
      const existingAbilities: string[] = row.abilities || [];

      if (stage === "baby") {
        newStage = "teen";
        teenFormId = evolvedFormFor(species, "teen", row.hamster_id).id;
        newAbilities = rollAbilities(abilityPoolFor(species, "teen"), 2, existingAbilities);
      } else {
        newStage = "final";
        finalFormId = evolvedFormFor(species, "final", row.hamster_id).id;
        newAbilities = rollAbilities(abilityPoolFor(species, "final"), 2, existingAbilities);
      }
      const abilities = [...existingAbilities, ...newAbilities];

      const { error } = await supabase
        .from("hamster_collection")
        .update({ stage: newStage, teen_form_id: teenFormId, final_form_id: finalFormId, abilities })
        .eq("id", entryId);
      if (error) return { ok: false, reason: error.message || "Save failed" };

      setJustEvolved({
        entryId,
        hamsterId: row.hamster_id,
        species,
        stage: newStage,
        formId: newStage === "teen" ? teenFormId! : finalFormId!,
        newAbilities,
      });

      const { data: sessionData } = await supabase.auth.getSession();
      if (sessionData.session?.user) triggerActionEvent(sessionData.session.user.id, "creature_evolved");

      await refreshCollection();
      return { ok: true };
    },
    [refreshCollection]
  );

  // The core check — call this whenever the app loads. It looks at what's
  // changed in your real tables since the last check and awards growth.
  const runGrowthCheck = useCallback(async () => {
    let { data: lastCheck } = await supabase
      .from("hamster_last_check")
      .select(
        "last_bill_check, last_log_check, last_tracker_check, focus_all_done_awarded, debt_snapshot, tasks_all_done_awarded, last_chore_check, grocery_snapshot"
      )
      .maybeSingle();

    // If this row has never been created, every check silently no-ops
    // forever (bills, debts, savings, trackers — nothing ever gets
    // credited). Seed it with an old timestamp so already-paid-on-time
    // bills/logs since day one are picked up on this first run, instead
    // of only starting to count from whenever the row happens to exist.
    if (!lastCheck) {
      const seed = {
        last_bill_check: "2000-01-01T00:00:00.000Z",
        last_log_check: "2000-01-01T00:00:00.000Z",
        last_tracker_check: "2000-01-01T00:00:00.000Z",
        focus_all_done_awarded: false,
        debt_snapshot: {},
        tasks_all_done_awarded: false,
        last_chore_check: "2000-01-01T00:00:00.000Z",
        grocery_snapshot: {},
      };
      const { error: seedError } = await supabase
        .from("hamster_last_check")
        .upsert(seed, { onConflict: "user_id" });
      if (reportError("Seed hamster_last_check", seedError)) return;
      lastCheck = seed;
    }

    let runningPoints = bankPoints;
    const now = new Date().toISOString();

    // 1. Bills paid on time — tracked with a per-payment "hamster_credited"
    // flag instead of a timestamp cursor. A timestamp cursor (paid_at >
    // last_bill_check) means that once a payment is checked once, editing
    // its due date afterward can never trigger a re-check — paid_at never
    // changes, so it stays permanently behind the cursor. That's why fixing
    // a due date silently did nothing unless you deleted and re-added the
    // bill (which produces a brand new payment row with a fresh paid_at).
    //
    // Instead: only stop looking at a payment once it's actually been
    // credited with on-time points. If it currently reads as late, it stays
    // eligible, so correcting the due date later will pick it up on the
    // very next check using whatever due_day is current at that point.
    const { data: newPayments } = await supabase
      .from("bill_payments")
      .select("id, paid, paid_at, due_day, month, year, bill_id, hamster_credited")
      .eq("paid", true)
      .or("hamster_credited.is.null,hamster_credited.eq.false");

    for (const p of newPayments || []) {
      if (!p.paid_at) continue;
      let dueDay = p.due_day;
      if (dueDay == null) {
        const { data: bill } = await supabase.from("bills").select("due_day").eq("id", p.bill_id).maybeSingle();
        dueDay = bill?.due_day;
      }
      if (dueDay != null) {
        // End of the due day, not the start — otherwise anything paid
        // after midnight on the actual due date (i.e. any normal payment
        // made during the day) reads as late.
        const dueDate = new Date(p.year, p.month - 1, dueDay, 23, 59, 59, 999);
        if (new Date(p.paid_at) <= dueDate) {
          runningPoints = await addPoints(POINTS.bill_paid_on_time, "bill_paid_on_time", runningPoints);
          // Lock in credit so this exact payment can never be double-counted.
          // If THIS write fails, the payment still looks uncredited next
          // check even though points were just awarded for it — which is
          // exactly how a schema mismatch here mints duplicate hamsters. So
          // surface it loudly instead of moving on quietly.
          const { error: creditError } = await supabase
            .from("bill_payments")
            .update({ hamster_credited: true })
            .eq("id", p.id);
          reportError(`Lock credit for bill payment #${p.id}`, creditError);
        }
      }
    }

    // 2. Debt changes: payments (balance dropped) and payoffs, vs last snapshot
    const { data: debts } = await supabase.from("debts").select("id, balance, deferred, paid_off");
    const prevSnapshot: Record<string, { balance: number; paid_off: boolean }> = lastCheck.debt_snapshot || {};
    const newSnapshot: Record<string, { balance: number; paid_off: boolean }> = {};

    for (const d of debts || []) {
      const key = String(d.id);
      newSnapshot[key] = { balance: Number(d.balance) || 0, paid_off: !!d.paid_off };
      const prev = prevSnapshot[key];
      if (!prev) continue; // first time seeing this debt, no comparison yet

      if (!prev.paid_off && d.paid_off) {
        runningPoints = await addPoints(POINTS.debt_paid_off, "debt_paid_off", runningPoints);
      } else if (!d.deferred && !d.paid_off && Number(d.balance) < prev.balance) {
        runningPoints = await addPoints(POINTS.debt_payment_logged, "debt_payment_logged", runningPoints);
      }
    }

    // 3. Savings/buffer contributions logged since last check
    const { data: newLogs } = await supabase
      .from("daily_log")
      .select("buffer_allocation, created_at")
      .gt("created_at", lastCheck.last_log_check);

    for (const log of newLogs || []) {
      if ((Number(log.buffer_allocation) || 0) > 0) {
        runningPoints = await addPoints(POINTS.savings_contribution, "savings_contribution", runningPoints);
      }
    }

    // 4. New tracker log entries (sleep/mood/weight/etc) since last check.
    // Assumes tracker_logs has a created_at column (standard Supabase default) —
    // if your table doesn't, tell me and I'll switch this to compare on log_date instead.
    const { data: newTrackerLogs } = await supabase
      .from("tracker_logs")
      .select("id, created_at")
      .gt("created_at", lastCheck.last_tracker_check);

    for (const _ of newTrackerLogs || []) {
      runningPoints = await addPoints(POINTS.tracker_log_entry, "tracker_log_entry", runningPoints);
    }

    // 5. Full daily task list completed (daily_tasks table, no date column —
    // "done" just re-arms once a task gets unchecked or Reset is hit).
    const { data: dailyTasks } = await supabase.from("daily_tasks").select("done");
    const total = (dailyTasks || []).length;
    const doneCount = (dailyTasks || []).filter((t) => t.done).length;

    const allDone = total > 0 && doneCount === total;
    let tasksAllDoneAwarded = lastCheck.tasks_all_done_awarded;

    if (allDone && !tasksAllDoneAwarded) {
      runningPoints = await addPoints(POINTS.daily_task_list_complete, "daily_task_list_complete", runningPoints);
      tasksAllDoneAwarded = true;
    } else if (!allDone) {
      tasksAllDoneAwarded = false;
    }

    // 6. Full focus list for the day completed
    const { data: dailyFocuses } = await supabase.from("focuses").select("completed");

    const totalFocuses = (dailyFocuses || []).length;
    const doneFocuses = (dailyFocuses || []).filter((f) => f.completed).length;
    const allFinished = totalFocuses > 0 && doneFocuses === totalFocuses;
    let focusAllDoneAwarded = lastCheck.focus_all_done_awarded;

    if (allFinished && !focusAllDoneAwarded) {
      runningPoints = await addPoints(
        POINTS.daily_focuses_complete,
        "daily_focuses_complete",
        runningPoints
      );
      focusAllDoneAwarded = true;
    } else if (!allFinished) {
      focusAllDoneAwarded = false;
    }

        // 7. Appointments marked attended — credited flag works the same way
    // as bill_payments, so re-checking an appointment can't double-credit.
    const { data: attendedAppts } = await supabase
      .from("appointments")
      .select("id, hamster_credited")
      .eq("attended", true)
      .or("hamster_credited.is.null,hamster_credited.eq.false");

    for (const appt of attendedAppts || []) {
      runningPoints = await addPoints(POINTS.appointment_attended, "appointment_attended", runningPoints);
      const { error: creditError } = await supabase
        .from("appointments")
        .update({ hamster_credited: true })
        .eq("id", appt.id);
      reportError(`Lock credit for appointment #${appt.id}`, creditError);
    }

    // 8. Goal steps checked off — same credited-flag pattern as bills/
    // appointments so unchecking-then-rechecking the SAME step can't
    // double-award, but a genuinely new step always can.
    const { data: doneSteps } = await supabase
      .from("goal_steps")
      .select("id, hamster_credited")
      .eq("done", true)
      .or("hamster_credited.is.null,hamster_credited.eq.false");

    for (const step of doneSteps || []) {
      runningPoints = await addPoints(POINTS.goal_step_completed, "goal_step_completed", runningPoints);
      const { error: creditError } = await supabase
        .from("goal_steps")
        .update({ hamster_credited: true })
        .eq("id", step.id);
      reportError(`Lock credit for goal step #${step.id}`, creditError);
    }

    // 9. Life event checklist items checked off — same pattern.
    const { data: doneLifeItems } = await supabase
      .from("life_event_items")
      .select("id, hamster_credited")
      .eq("done", true)
      .or("hamster_credited.is.null,hamster_credited.eq.false");

    for (const item of doneLifeItems || []) {
      runningPoints = await addPoints(POINTS.life_event_item_completed, "life_event_item_completed", runningPoints);
      const { error: creditError } = await supabase
        .from("life_event_items")
        .update({ hamster_credited: true })
        .eq("id", item.id);
      reportError(`Lock credit for life event item #${item.id}`, creditError);
    }

    // 10. Chores marked done — chores don't have a settle-able "done" flag,
    // just a `last_done_at` that gets bumped every time you complete a
    // recurring chore, so this is a cursor comparison like the savings/
    // tracker checks above rather than a credited-flag pattern.
    const { data: doneChores } = await supabase
      .from("chores")
      .select("id, last_done_at")
      .gt("last_done_at", lastCheck.last_chore_check);

    for (const _ of doneChores || []) {
      runningPoints = await addPoints(POINTS.chore_completed, "chore_completed", runningPoints);
    }

    // 11. Grocery lists fully checked off — tracked as a per-list snapshot
    // keyed by list_id (a real FK now, added specifically so this can't be
    // fooled by deleting a finished list and creating a new one with the
    // same name — that new list gets a fresh id and starts with a clean
    // slate) like the debt balance snapshot above: award once when a list
    // flips from "not fully checked" to "fully checked", and re-arm if
    // it's no longer fully checked so finishing it again later can re-award.
    const { data: groceryItems } = await supabase.from("grocery_items").select("list_id, checked");
    const prevGrocery: Record<string, boolean> = lastCheck.grocery_snapshot || {};
    const newGrocery: Record<string, boolean> = {};
    const byList: Record<string, { total: number; checked: number }> = {};

    for (const item of groceryItems || []) {
      if (!item.list_id) continue; // pre-migration row that never got backfilled
      const key = item.list_id;
      if (!byList[key]) byList[key] = { total: 0, checked: 0 };
      byList[key].total += 1;
      if (item.checked) byList[key].checked += 1;
    }

    for (const [listId, counts] of Object.entries(byList)) {
      const fullyChecked = counts.total > 0 && counts.checked === counts.total;
      newGrocery[listId] = fullyChecked;
      if (fullyChecked && !prevGrocery[listId]) {
        runningPoints = await addPoints(POINTS.grocery_list_completed, "grocery_list_completed", runningPoints);
      }
    }

    // 12. Savings goals reached (Wallet -> Savings Goals card) — a goal
    // counts as complete once saved >= target. Same per-row credited-flag
    // pattern as bills/appointments/goal steps, so editing the saved amount
    // down and back up on the SAME goal can never award twice. The flag is
    // locked BEFORE points are added here (rather than after, like the
    // patterns above): if the lock write fails we skip the award entirely
    // and retry on the next check, so a failed lock can never mint
    // duplicate points. PostgREST can't compare two columns in a filter,
    // so the saved >= target test happens client-side.
    const { data: pendingGoals } = await supabase
      .from("savings_goals")
      .select("id, target, saved")
      .or("hamster_credited.is.null,hamster_credited.eq.false");

    for (const goal of pendingGoals || []) {
      const target = Number(goal.target) || 0;
      const saved = Number(goal.saved) || 0;
      if (target <= 0 || saved < target) continue;

      const { error: creditError } = await supabase
        .from("savings_goals")
        .update({ hamster_credited: true })
        .eq("id", goal.id);
      if (reportError(`Lock credit for savings goal #${goal.id}`, creditError)) continue;

      runningPoints = await addPoints(POINTS.savings_goal_completed, "savings_goal_completed", runningPoints);
    }

    setBankPoints(runningPoints);

    const { error: finalSaveError } = await supabase
      .from("hamster_last_check")
      .upsert(
        {
          last_bill_check: now,
          last_log_check: now,
          last_tracker_check: now,
          focus_all_done_awarded: focusAllDoneAwarded,
          debt_snapshot: newSnapshot,
          tasks_all_done_awarded: tasksAllDoneAwarded,
          last_chore_check: now,
          grocery_snapshot: newGrocery,
        },
        { onConflict: "user_id" }
      );

    // The other write that caused the original bug: if the awarded flags
    // and debt snapshot don't persist here, every "all done" state looks
    // fresh again on the next load and gets re-credited. Surface it.
    reportError("Save last-check state", finalSaveError);
  }, [bankPoints, addPoints, reportError]);

  // Guards against overlapping/duplicate calls (e.g. React StrictMode's
  // dev-mode double-invoke, or an accidental extra mount) so a single
  // accomplishment can never be counted — and therefore hatched/evolved —
  // twice. The structural fix is using CreatureGrowthContext so there's only
  // ever one instance of this hook; this ref is a cheap backstop on top.
  const checkingRef = useRef(false);
  const checkForNewGrowth = useCallback(async () => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    try {
      await runGrowthCheck();
    } finally {
      checkingRef.current = false;
    }
  }, [runGrowthCheck]);

  // Manual refresh for the button on the Habitat page. Does the same
  // real-table growth check as the auto-triggers (mount + focus), plus an
  // unconditional refetch of the collection/points log afterward — the
  // auto-triggers only refetch those when addPoints actually hatched or
  // evolved something, which is normally fine but would make a manual
  // "refresh" button feel like it did nothing if you were staring right at
  // slightly-stale numbers from another tab/device. checkingRef guards
  // against double-firing if you tap it while a check is already running.
  const refresh = useCallback(async () => {
    if (checkingRef.current) return;
    setRefreshing(true);
    try {
      await refreshCollection();
      await refreshRecentPoints();
    } finally {
      setRefreshing(false);
    }
  }, [checkForNewGrowth, refreshCollection, refreshRecentPoints]);

  useEffect(() => {
    (async () => {
      setLoading(true);
      const { data: bankRow } = await supabase.from("bank_points").select("points").maybeSingle();
      if (bankRow) {
        setBankPoints(Number(bankRow.points) || 0);
      } else {
        const { error } = await supabase.from("bank_points").upsert({ points: 0 }, { onConflict: "user_id" });
        reportError("Initialize bank_points", error);
      }

      await refreshCollection();
      await refreshRecentPoints();

      const { data: pending } = await supabase
        .from("wild_encounter_pending")
        .select("hamster_id, species, stage, form_id, personality, abilities")
        .maybeSingle();
      if (pending?.hamster_id) {
        setWildEncounter({
          creatureId: pending.hamster_id,
          species: (pending.species as Species) || "wereham",
          stage: pending.stage,
          formId: pending.form_id,
          image: "",
          personality: pending.personality,
          abilities: pending.abilities || [],
          stats: { hp: 0, attack: 0, defense: 0, speed: 0 },
        } as WildCreature);
      }

      setLoading(false);
    })();
  }, [refreshCollection, refreshRecentPoints, reportError]);

  /*
   * Initialize the first-creature event only after the collection has been
   * loaded. This prevents the event from briefly appearing while the
   * collection is still being fetched.
   */
  useEffect(() => {
    if (loading) return;

    let cancelled = false;

    const initialize = async () => {
      await initializeFirstCreatureEvent();

      if (cancelled) return;
    };

    initialize();

    return () => {
      cancelled = true;
    };
  }, [loading, initializeFirstCreatureEvent]);

    useEffect(() => {
    if (!loading) checkForNewGrowth();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  useEffect(() => {
    const onFocus = () => { if (!loading) checkForNewGrowth(); };
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener("focus", onFocus);
    };
  }, [loading, checkForNewGrowth]);

  // Safety net only — focus/visibilitychange above only fire on switching
  // tabs/apps and back, which never happens on plain in-app navigation
  // (e.g. Wallet -> Habitat via the router, same tab). That's why a manual
  // refresh used to be the only reliable way to see new points. The real
  // fix is notifyGrowth() below, called right after each point-earning
  // write; this interval just catches anything that writes to the DB
  // without going through notifyGrowth (another device/tab, a future page
  // that forgets to call it) so points never sit stale for long.
  useEffect(() => {
    if (loading) return;
    const id = setInterval(() => { checkForNewGrowth(); }, 45_000);
    return () => clearInterval(id);
  }, [loading, checkForNewGrowth]);

  // Call this immediately after any write that could earn points (paying a
  // bill, checking off a chore, finishing a grocery list, etc.) instead of
  // waiting for the next focus event or a manual refresh tap. Safe to call
  // from anywhere via useCreatureGrowth() — checkingRef already guards
  // against overlapping runs, so firing this from several pages in quick
  // succession just coalesces into whichever check is already in flight.
  const notifyGrowth = useCallback(() => { checkForNewGrowth(); }, [checkForNewGrowth]);

  const clearJustEvolved = useCallback(() => setJustEvolved(null), []);

  // Call once a wild encounter has been fought (win, loss, or tamed) so a
  // new one can spawn later instead of the same one sitting there forever.
  const clearWildEncounter = useCallback(async () => {
    const { error } = await supabase.from("wild_encounter_pending").upsert(
      {
        hamster_id: null,
        stage: null,
        form_id: null,
        personality: null,
        abilities: null,
        spawned_at: null,
      },
      { onConflict: "user_id" }
    );
    if (reportError("Clear wild encounter", error)) return;
    setWildEncounter(null);
  }, [reportError]);

  // Renames a hamster. Empty/whitespace-only clears the name back to null
  // (falls back to the default label in the UI). Capped at 24 chars to keep
  // it readable in the small habitat cards.
  const renameCreature = useCallback(
    async (entryId: number, name: string) => {
      const trimmed = name.trim().slice(0, 24);
      const { error } = await supabase.from("hamster_collection").update({ name: trimmed || null }).eq("id", entryId);
      reportError("Rename hamster", error);
      await refreshCollection();
    },
    [refreshCollection, reportError]
  );

  // Spends training points on one stat, permanently. `amount` defaults to 1
  // for backward compatibility; pass Infinity (or any large number) to mean
  // "max out this stat." Re-reads the row fresh from Supabase first (rather
  // than trusting local state) so a stat cap can never be exceeded by a
  // stale evolution stage. The actual amount spent is clamped to whichever
  // is smaller: unspent TP, or room left under the stage's cap — so a
  // "+10" tap with only 3 TP left, or with only 3 points of cap room left,
  // silently spends what it can rather than failing outright. Returns a
  // reason string only when NOTHING could be spent, for the UI to surface.
  const allocateStat = useCallback(
    async (entryId: number, stat: keyof TrainedStats, amount: number = 1): Promise<AllocateStatResult> => {
      const { data: row } = await supabase
        .from("hamster_collection")
        .select("stage, training_points, trained_hp, trained_attack, trained_defense, trained_speed")
        .eq("id", entryId)
        .maybeSingle();

      if (!row) return { ok: false, reason: "Creature not found" };

      const stage = (row.stage as EvolutionStage) || "baby";
      const unspent = Number(row.training_points) || 0;
      if (unspent <= 0) return { ok: false, reason: "No training points to spend yet" };

      const column = TRAINED_STAT_COLUMNS[stat];
      const current = Number((row as Record<string, unknown>)[column]) || 0;
      const cap = capFor(stage, stat);
      const room = cap - current;
      if (room <= 0) return { ok: false, reason: `Maxed out for ${stage} stage — evolve to raise the cap` };

      const requested = Math.max(1, Math.floor(amount));
      const spend = Math.min(requested, unspent, room);
      if (spend <= 0) return { ok: false, reason: "No training points to spend yet" };

      const { error } = await supabase
        .from("hamster_collection")
        .update({ [column]: current + spend, training_points: unspent - spend })
        .eq("id", entryId);

      if (error) return { ok: false, reason: error.message || "Save failed" };

      const { data: sessionData } = await supabase.auth.getSession();
      if (sessionData.session?.user) triggerActionEvent(sessionData.session.user.id, "stat_trained");

      await refreshCollection();
      return { ok: true, spent: spend };
    },
    [refreshCollection]
  );

  // Spends from the unified bank, e.g. for unlocking a habitat item.
  // Re-reads the row fresh from Supabase first (rather than trusting local
  // state) so two quick spends can't both succeed against a stale balance.
  // Returns a reason string when the spend can't happen at all; never
  // partially spends.
  const spendBankPoints = useCallback(
    async (amount: number): Promise<{ ok: boolean; reason?: string }> => {
      const { data: row } = await supabase
        .from("bank_points")
        .select("points")
        .maybeSingle();

      const current = Number(row?.points) || 0;
      if (current < amount) {
        return { ok: false, reason: "Not enough points yet" };
      }

      const newBankPoints = current - amount;
      const { error } = await supabase
        .from("bank_points")
        .upsert({ points: newBankPoints }, { onConflict: "user_id" });

      if (reportError("Spend bank points", error)) {
        return { ok: false, reason: error.message || "Save failed" };
      }

      setBankPoints(newBankPoints);
      return { ok: true };
    },
    [reportError]
  );

  /*
   * Claims the free first creature.
   *
   * This is deliberately separate from buyFromBreeder().
   * The normal breeder still costs BREEDER_COST (100 points).
   * This first creature costs ZERO points and is saved with
   * source = "first_creature".
   */
  const claimFirstCreature = useCallback(
    async (
      species: Species,
      creatureId: string
    ): Promise<{ ok: boolean; reason?: string; creature?: Creature }> => {
      if (claimingFirstCreature) {
        return { ok: false, reason: "Please wait..." };
      }

      if (firstCreatureEventCompleted) {
        return { ok: false, reason: "The first-creature event has already been completed" };
      }

      if (!firstCreatureEventActive) {
        return { ok: false, reason: "The first-creature event isn't available" };
      }

      const chosen = firstCreatureCandidates.find(
        (candidate) =>
          candidate.species === species &&
          candidate.id === creatureId
      );

      if (!chosen) {
        return { ok: false, reason: "That creature isn't one of the available babies" };
      }

      setClaimingFirstCreature(true);

      try {
        /*
         * Re-check the database immediately before inserting.
         *
         * This prevents a stale UI from giving another free creature if the
         * user already adopted one from another tab/device.
         */
        const { data: existingCreature, error: existingError } = await supabase
          .from("hamster_collection")
          .select("id")
          .limit(1);

        if (existingError) {
          reportError("Check first-creature collection", existingError);
          return {
            ok: false,
            reason: existingError.message || "Couldn't check your collection",
          };
        }

        if (existingCreature && existingCreature.length > 0) {
          setFirstCreatureEventCompleted(true);
          setFirstCreatureCandidates([]);

          await saveFirstCreatureMetadata({
            first_creature_event_completed: true,
          });

          await refreshCollection();

          return {
            ok: false,
            reason: "You already have a creature",
          };
        }

        const personality = rollPersonality();
        const abilities = rollAbilities(
          abilityPoolFor(species, "baby"),
          2
        );

        const { error: insertError } = await supabase
          .from("hamster_collection")
          .insert({
            hamster_id: chosen.id,
            species,
            source: "first_creature",
            personality,
            stage: "baby",
            evolution_points: 0,
            abilities,
            hatched_at: new Date().toISOString(),
            training_points: 0,
            trained_hp: 0,
            trained_attack: 0,
            trained_defense: 0,
            trained_speed: 0,
          });

        if (reportError("Claim first creature", insertError)) {
          return {
            ok: false,
            reason: insertError.message || "Couldn't save your creature",
          };
        }

        /*
         * No bank_points update happens here.
         * No breeder_adoption points log is created.
         *
         * The first creature is completely free.
         */

        setFirstCreatureEventCompleted(true);
        setFirstCreatureCandidates([]);

        /*
         * This is the permanent "you already completed this event" flag.
         * Even if the creature is sold later and collection becomes empty,
         * this stays true.
         */
        await saveFirstCreatureMetadata({
          first_creature_event_completed: true,
          first_creature_candidates: [],
        });

        setJustAdopted(chosen);

        await refreshCollection();
        await refreshRecentPoints();

        return {
          ok: true,
          creature: chosen,
        };
      } finally {
        setClaimingFirstCreature(false);
      }
    },
    [
      claimingFirstCreature,
      firstCreatureEventCompleted,
      firstCreatureEventActive,
      firstCreatureCandidates,
      reportError,
      refreshCollection,
      refreshRecentPoints,
      saveFirstCreatureMetadata,
    ]
  );

  // Adopts a specific baby from the breeder's daily litter (see
  // CreatureBreeder.tsx / todaysLitter there for how the 3 offered babies
  // are picked). Spends BREEDER_COST from the same unified bank that funds
  // the habitat shop, then inserts it into the collection exactly like the
  // old hatch insert used to. Re-reads the bank balance fresh first so two
  // quick taps can't both succeed against a stale balance, and refunds the
  // spend if the insert itself fails so a Supabase hiccup can't just eat
  // the player's points for nothing.
  const buyFromBreeder = useCallback(
    async (species: Species, creatureId: string): Promise<{ ok: boolean; reason?: string; creature?: Creature }> => {
      const roster = allBabiesFor(species);
      const chosen = roster.find((c) => c.id === creatureId);
      if (!chosen) return { ok: false, reason: "That creature isn't available" };

      const { data: row } = await supabase.from("bank_points").select("points").maybeSingle();
      const current = Number(row?.points) || 0;
      if (current < BREEDER_COST) {
        return { ok: false, reason: "Not enough points yet" };
      }

      const newBankPoints = current - BREEDER_COST;
      const { error: spendError } = await supabase
        .from("bank_points")
        .upsert({ points: newBankPoints }, { onConflict: "user_id" });
      if (reportError("Spend bank points on breeder", spendError)) {
        return { ok: false, reason: spendError.message || "Save failed" };
      }

      const personality = rollPersonality();
      const abilities = rollAbilities(abilityPoolFor(species, "baby"), 2);
      const { error: insertError } = await supabase.from("hamster_collection").insert({
        hamster_id: chosen.id,
        species,
        source: "breeder",
        personality,
        stage: "baby",
        evolution_points: 0,
        abilities,
        hatched_at: new Date().toISOString(),
        training_points: 0,
        trained_hp: 0,
        trained_attack: 0,
        trained_defense: 0,
        trained_speed: 0,
      });

      if (reportError("Adopt from breeder", insertError)) {
        // Refund — a failed insert means nothing was actually adopted, so
        // the points shouldn't have left the bank.
        await supabase.from("bank_points").upsert({ points: current }, { onConflict: "user_id" });
        return { ok: false, reason: insertError.message || "Save failed" };
      }

      await supabase.from("hamster_points_log").insert({ source: "breeder_adoption", amount: -BREEDER_COST });

      setBankPoints(newBankPoints);
      setJustAdopted(chosen);
      await refreshCollection();
      await refreshRecentPoints();
      return { ok: true, creature: chosen };
    },
    [reportError, refreshCollection, refreshRecentPoints]
  );

  const sellToBreeder = useCallback(
  async (
    entryId: number
  ): Promise<{ ok: boolean; reason?: string; price?: number }> => {
    // Always re-read the creature from Supabase.
    // This prevents selling a stale/deleted card from local state.
    const { data: row, error: fetchError } = await supabase
      .from("hamster_collection")
      .select(
        "id, stage, trained_hp, trained_attack, trained_defense, trained_speed"
      )
      .eq("id", entryId)
      .maybeSingle();

    if (fetchError) {
      reportError("Find creature to sell", fetchError);

      return {
        ok: false,
        reason: fetchError.message || "Couldn't find creature",
      };
    }

    if (!row) {
      return {
        ok: false,
        reason: "Creature not found",
      };
    }

    const stage = (row.stage as EvolutionStage) || "baby";

    const trained: TrainedStats = {
      hp: Number(row.trained_hp) || 0,
      attack: Number(row.trained_attack) || 0,
      defense: Number(row.trained_defense) || 0,
      speed: Number(row.trained_speed) || 0,
    };

    const price = computeSellPrice(stage, trained);

    // Read the current bank balance immediately before the sale.
    const { data: bankRow, error: bankReadError } = await supabase
      .from("bank_points")
      .select("points")
      .maybeSingle();

    if (bankReadError) {
      reportError("Read bank before sale", bankReadError);

      return {
        ok: false,
        reason: bankReadError.message || "Couldn't read bank",
      };
    }

    const current = Number(bankRow?.points) || 0;
    const newBankPoints = current + price;

    // Delete the creature first.
    // We don't want to pay for a creature that failed to delete.
    const { error: deleteError } = await supabase
      .from("hamster_collection")
      .delete()
      .eq("id", entryId);

    if (deleteError) {
      reportError("Remove sold creature", deleteError);

      return {
        ok: false,
        reason: deleteError.message || "Couldn't remove creature",
      };
    }

    // Now credit the bank.
    const { error: bankError } = await supabase
      .from("bank_points")
      .upsert(
        { points: newBankPoints },
        { onConflict: "user_id" }
      );

    if (bankError) {
      reportError("Credit bank points from sale", bankError);

      /*
       * The creature has already been deleted at this point.
       *
       * A completely atomic implementation should eventually move
       * delete + bank credit into a Supabase RPC/database transaction.
       *
       * We intentionally do NOT pretend the sale succeeded here.
       */
      return {
        ok: false,
        reason: bankError.message || "Couldn't credit sale",
      };
    }

    // Logging is secondary. Don't make a successful sale fail just
    // because the history log couldn't be written.
    const { error: logError } = await supabase
      .from("hamster_points_log")
      .insert({
        source: "breeder_sale",
        amount: price,
      });

    if (logError) {
      reportError("Log breeder sale", logError);
    }

    // Update local state only after the database writes succeeded.
    setBankPoints(newBankPoints);

    // Refresh both pieces of UI state.
    await refreshCollection();
    await refreshRecentPoints();

    return {
      ok: true,
      price,
    };
  },
  [reportError, refreshCollection, refreshRecentPoints]
);

  const clearJustAdopted = useCallback(() => setJustAdopted(null), []);

  return {
    loading,
    refreshing,
    refresh,
  firstCreatureCandidates,
  firstCreatureEventActive,
  firstCreatureEventCompleted,
  claimingFirstCreature,
  claimFirstCreature,
    notifyGrowth,
    bankPoints,
    spendBankPoints,
    buyFromBreeder,
    sellToBreeder,
    collection,
    recentPoints,
    justAdopted,
    clearJustAdopted,
    justEvolved,
    clearJustEvolved,
    wildEncounter,
    clearWildEncounter,
    renameCreature,
    allocateStat,
    awardBattleWin,
    evolveCreature,
    growthError,
    clearGrowthError,
  };
}