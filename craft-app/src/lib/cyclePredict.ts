// cyclePredict.ts
// Cycle math for Polly's period tracker. Pure functions only — no network,
// no React — so it's easy to reason about and test.
//
// Everything works on local calendar dates as YYYY-MM-DD strings (the same
// format as tracker_logs.log_date). We never parse them with `new Date('YYYY-MM-DD')`
// because that is UTC and can land on the wrong day in US timezones.
//
// All predictions are estimates, not medical advice or birth control.

import type { FlowLevel, PeriodValue } from '../types/tracker';
import { localDateKey } from './dateKey';

/* ───────────────────────── options shared with the log form ───────────────────────── */

export const FLOW_OPTIONS: { value: FlowLevel; label: string }[] = [
  { value: 'spotting', label: 'Spotting' },
  { value: 'light', label: 'Light' },
  { value: 'medium', label: 'Medium' },
  { value: 'heavy', label: 'Heavy' },
];

export const SYMPTOM_OPTIONS: { id: string; label: string }[] = [
  { id: 'cramps', label: 'Cramps' },
  { id: 'headache', label: 'Headache' },
  { id: 'bloating', label: 'Bloating' },
  { id: 'back_pain', label: 'Back pain' },
  { id: 'tender_breasts', label: 'Tender breasts' },
  { id: 'fatigue', label: 'Fatigue' },
  { id: 'acne', label: 'Acne' },
  { id: 'nausea', label: 'Nausea' },
  { id: 'cravings', label: 'Cravings' },
  { id: 'poor_sleep', label: 'Poor sleep' },
];

export function symptomLabel(id: string): string {
  return SYMPTOM_OPTIONS.find((s) => s.id === id)?.label ?? id.replace(/_/g, ' ');
}

/* ───────────────────────── tiny date helpers ───────────────────────── */

const DAY_MS = 86_400_000;

export function parseDay(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0); // noon dodges DST edge cases
}

export function addDays(s: string, n: number): string {
  const d = parseDay(s);
  d.setDate(d.getDate() + n);
  return localDateKey(d);
}

/** Whole days from a to b (b - a). Negative if b is before a. */
export function diffDays(a: string, b: string): number {
  return Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / DAY_MS);
}

export function formatDay(s: string): string {
  return parseDay(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/* ───────────────────────── tuning knobs ───────────────────────── */

const DEFAULT_CYCLE = 28;
const DEFAULT_PERIOD = 5;
const MIN_CYCLE = 15; // shorter gaps between starts are treated as logging mistakes
const MAX_CYCLE = 60; // longer gaps usually mean a missed log, so they skip the average
const STALE_AFTER = 60; // no new start for this many days → ask for a fresh log
const MERGE_STARTS_WITHIN = 10; // two "started" logs this close are the same period
const RECENT_CYCLES = 6; // averages use the most recent cycles only
const LUTEAL_LENGTH = 14; // typical days from ovulation to the next period

/** Set to false to hide fertile-window / ovulation estimates everywhere. */
export const SHOW_FERTILITY_ESTIMATES = true;

/* ───────────────────────── types ───────────────────────── */

export interface PeriodLogLike {
  log_date: string;
  value: unknown;
  note?: string | null;
}

export interface DayEntry {
  date: string;
  mood: PeriodValue['mood'] | null;
  symptoms: string[];
  flow: FlowLevel | null;
  start: boolean;
  end: boolean;
  /** Real bleeding (light/medium/heavy or a "period started" log) — spotting doesn't count. */
  flowing: boolean;
}

export interface PeriodSpan {
  start: string;
  /** Only set when the user tapped "Period ended today". */
  end: string | null;
  /** Last day of consecutive flow logs, used to estimate length when no end was logged. */
  inferredEnd: string | null;
  /** Period length in days, if we know it (1–14). */
  length: number | null;
}

export type PhaseKey = 'menstrual' | 'follicular' | 'fertile' | 'ovulation' | 'luteal' | 'late';

export interface PhaseInfo {
  key: PhaseKey;
  label: string;
  blurb: string;
}

export type MoodGroup = 'menstrual' | 'follicular' | 'fertile' | 'luteal';

export interface PhaseMood {
  group: MoodGroup;
  label: string;
  /** Average mood, 1 (bad) to 3 (good). Null until there are enough logs. */
  avg: number | null;
  count: number; // mood logs in this phase
  badCount: number;
  /** The current or next time this phase happens (dates), if we can predict it. */
  next: { from: string; to: string } | null;
}

export interface MoodForecast {
  phases: PhaseMood[];
  roughest: MoodGroup | null;
  best: MoodGroup | null;
  /** Enough data, but no phase stands out from the rest. */
  steady: boolean;
  totalLogged: number;
}

export type Regularity = 'regular' | 'fairly regular' | 'irregular' | 'unknown';
export type Confidence = 'low' | 'medium' | 'high';

export interface CycleSummary {
  spans: PeriodSpan[];
  lastStart: string | null;
  cycleDay: number | null;
  periodEnded: boolean;
  /** No new period logged for a long time — predictions are hidden. */
  stale: boolean;

  cycleCount: number; // how many full cycles we've measured
  cycleLength: number; // average (or 28 until we have data)
  periodLength: number; // average (or 5 until we have data)
  variability: number | null; // std deviation of cycle length, in days
  regularity: Regularity;
  confidence: Confidence;

  nextStart: string | null;
  nextRange: { from: string; to: string } | null;
  /** Days until the predicted start. Negative means the period is late. */
  daysUntilNext: number | null;
  predictedStarts: string[]; // next few predicted starts

  ovulation: string | null; // estimate for the current cycle
  fertile: { from: string; to: string } | null;

  phase: PhaseInfo | null;
  insights: string[];
  moodByPhase: MoodForecast;
}

/* ───────────────────────── parsing ───────────────────────── */

function parseValue(raw: unknown): Partial<PeriodValue> {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as Partial<PeriodValue>;
    } catch {
      return {};
    }
  }
  return (raw ?? {}) as Partial<PeriodValue>;
}

export function toEntries(logs: PeriodLogLike[]): DayEntry[] {
  return logs
    .map((l) => {
      const v = parseValue(l.value);
      const symptoms = new Set<string>(Array.isArray(v.symptoms) ? v.symptoms : []);
      if (v.cramping) symptoms.add('cramps'); // older entries only had the checkbox
      const flow = (v.flow ?? null) as FlowLevel | null;
      const start = !!v.bleeding_start;
      return {
        date: l.log_date,
        mood: (v.mood ?? null) as DayEntry['mood'],
        symptoms: [...symptoms],
        flow,
        start,
        end: !!v.bleeding_end,
        flowing: start || flow === 'light' || flow === 'medium' || flow === 'heavy',
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

/* ───────────────────────── stats helpers ───────────────────────── */

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}

/* ───────────────────────── periods ───────────────────────── */

function extractSpans(entries: DayEntry[], today: string): PeriodSpan[] {
  const starts: string[] = [];
  for (const e of entries) {
    if (!e.start) continue;
    const prev = starts[starts.length - 1];
    if (!prev || diffDays(prev, e.date) >= MERGE_STARTS_WITHIN) starts.push(e.date);
  }

  return starts.map((start, i) => {
    const next = starts[i + 1] ?? null;
    const within = (d: string) => d >= start && (next === null || d < next);

    const explicitEnd = entries.find((e) => e.end && within(e.date))?.date ?? null;

    // Walk consecutive flow days from the start (a 2-day gap is allowed).
    let last = start;
    for (const e of entries) {
      if (e.date <= last || !within(e.date) || !e.flowing) continue;
      if (diffDays(last, e.date) <= 2) last = e.date;
      else break;
    }
    const inferredEnd = last > start ? last : null;

    // Only trust an inferred end once the period is clearly over.
    const closed = explicitEnd !== null || next !== null || diffDays(last, today) > 3;
    const endForLength = explicitEnd ?? (inferredEnd && closed ? inferredEnd : null);
    const rawLength = endForLength ? diffDays(start, endForLength) + 1 : null;

    return {
      start,
      end: explicitEnd,
      inferredEnd,
      length: rawLength !== null && rawLength >= 1 && rawLength <= 14 ? rawLength : null,
    };
  });
}

/* ───────────────────────── phases ───────────────────────── */

function ovulationDay(cycleLength: number, periodLength: number): number {
  return Math.max(periodLength + 2, cycleLength - LUTEAL_LENGTH);
}

export function phaseForDay(day: number, cycleLength: number, periodLength: number): PhaseInfo {
  const ov = ovulationDay(cycleLength, periodLength);

  if (day <= periodLength) {
    return { key: 'menstrual', label: 'Period', blurb: 'Rest up and be gentle with yourself.' };
  }
  if (day > cycleLength) {
    return { key: 'late', label: 'Period late', blurb: 'Cycles shift sometimes — stress, travel and sleep all play a part.' };
  }
  if (SHOW_FERTILITY_ESTIMATES && day === ov) {
    return { key: 'ovulation', label: 'Ovulation (est.)', blurb: 'Likely your most fertile day, give or take a couple of days.' };
  }
  if (SHOW_FERTILITY_ESTIMATES && day >= ov - 5 && day <= ov + 1) {
    return { key: 'fertile', label: 'Fertile window (est.)', blurb: 'Energy is often high around now.' };
  }
  if (day < ov) {
    return { key: 'follicular', label: 'Follicular', blurb: 'Energy often climbs through this stretch.' };
  }
  return { key: 'luteal', label: 'Luteal', blurb: 'Energy and mood can dip as your next period gets closer.' };
}

/* ───────────────────────── insights ───────────────────────── */

const PHASE_GROUP_LABEL: Record<string, string> = {
  menstrual: 'period',
  follicular: 'follicular',
  fertile: 'fertile',
  luteal: 'luteal',
};

function startFor(date: string, starts: string[]): string | null {
  let found: string | null = null;
  for (const s of starts) {
    if (s <= date) found = s;
    else break;
  }
  return found;
}

function buildInsights(
  entries: DayEntry[],
  spans: PeriodSpan[],
  cycleLengths: number[],
  cycleDay: number | null,
  cycleLength: number,
  periodLength: number,
): string[] {
  const out: string[] = [];
  const starts = spans.map((s) => s.start);
  const lastStart = starts[starts.length - 1] ?? null;

  // 1) Symptoms that tend to show up around this point of the cycle.
  if (cycleDay !== null) {
    const bySymptom = new Map<string, Map<string, number[]>>();
    for (const e of entries) {
      if (!e.symptoms.length) continue;
      const cs = startFor(e.date, starts);
      if (!cs || cs === lastStart) continue; // past cycles only
      const cd = diffDays(cs, e.date) + 1;
      if (cd > MAX_CYCLE) continue;
      for (const s of e.symptoms) {
        const perCycle = bySymptom.get(s) ?? new Map<string, number[]>();
        perCycle.set(cs, [...(perCycle.get(cs) ?? []), cd]);
        bySymptom.set(s, perCycle);
      }
    }
    const hits: { id: string; cycles: number }[] = [];
    for (const [id, perCycle] of bySymptom) {
      let cycles = 0;
      for (const days of perCycle.values()) {
        if (days.some((d) => Math.abs(d - cycleDay) <= 2)) cycles++;
      }
      if (cycles >= 2) hits.push({ id, cycles });
    }
    hits.sort((a, b) => b.cycles - a.cycles);
    if (hits.length) {
      const list = hits.slice(0, 3).map((h) => symptomLabel(h.id).toLowerCase()).join(', ');
      out.push(`Around day ${cycleDay} in past cycles you often logged: ${list}.`);
    }
  }

  // 2) Mood by phase.
  const groups = new Map<string, number[]>();
  const all: number[] = [];
  for (const e of entries) {
    if (!e.mood) continue;
    const cs = startFor(e.date, starts);
    if (!cs) continue;
    const cd = diffDays(cs, e.date) + 1;
    if (cd > MAX_CYCLE) continue;
    const key = phaseForDay(cd, cycleLength, periodLength).key;
    if (key === 'late') continue;
    const group = key === 'ovulation' ? 'fertile' : key;
    const score = e.mood === 'good' ? 3 : e.mood === 'ok' ? 2 : 1;
    groups.set(group, [...(groups.get(group) ?? []), score]);
    all.push(score);
  }
  if (all.length >= 10) {
    const overall = mean(all);
    const rated = [...groups.entries()]
      .filter(([, xs]) => xs.length >= 3)
      .map(([k, xs]) => ({ k, avg: mean(xs) }))
      .sort((a, b) => a.avg - b.avg);
    if (rated.length >= 2) {
      const low = rated[0];
      const high = rated[rated.length - 1];
      const lowOk = overall - low.avg >= 0.3;
      const highOk = high.avg - overall >= 0.3;
      if (lowOk && highOk) {
        out.push(`Your mood tends to be best in your ${PHASE_GROUP_LABEL[high.k]} phase and lowest in your ${PHASE_GROUP_LABEL[low.k]} phase.`);
      } else if (lowOk) {
        out.push(`Your mood tends to be lowest in your ${PHASE_GROUP_LABEL[low.k]} phase.`);
      } else if (highOk) {
        out.push(`Your mood tends to be best in your ${PHASE_GROUP_LABEL[high.k]} phase.`);
      }
    }
  }

  // 3) Last cycle vs. usual.
  if (cycleLengths.length >= 3) {
    const last = cycleLengths[cycleLengths.length - 1];
    const before = mean(cycleLengths.slice(0, -1));
    const delta = Math.round(last - before);
    if (Math.abs(delta) >= 5) {
      out.push(`Your last cycle was ${last} days — ${Math.abs(delta)} days ${delta > 0 ? 'longer' : 'shorter'} than usual.`);
    }
  }

  return out;
}

/* ───────────────────────── mood by phase ───────────────────────── */

const MOOD_GROUPS: { group: MoodGroup; label: string }[] = [
  { group: 'menstrual', label: 'Period' },
  { group: 'follicular', label: 'Follicular' },
  ...(SHOW_FERTILITY_ESTIMATES ? [{ group: 'fertile' as MoodGroup, label: 'Fertile window' }] : []),
  { group: 'luteal', label: 'Luteal' },
];
const MIN_MOODS_PER_PHASE = 3;
const MIN_MOODS_TOTAL = 6;

function moodGroupOfDay(day: number, cycleLength: number, periodLength: number): MoodGroup | null {
  const key = phaseForDay(day, cycleLength, periodLength).key;
  if (key === 'late') return null;
  return key === 'ovulation' ? 'fertile' : key;
}

function nextPhaseWindow(
  group: MoodGroup,
  starts: string[],
  cycleLength: number,
  periodLength: number,
  today: string,
): { from: string; to: string } | null {
  let first: number | null = null;
  let last: number | null = null;
  for (let d = 1; d <= cycleLength; d++) {
    if (moodGroupOfDay(d, cycleLength, periodLength) === group) {
      if (first === null) first = d;
      last = d;
    }
  }
  if (first === null || last === null) return null;
  for (const cs of starts) {
    const to = addDays(cs, last - 1);
    if (to >= today) return { from: addDays(cs, first - 1), to };
  }
  return null;
}

function buildMoodForecast(
  entries: DayEntry[],
  starts: string[],
  cycleLength: number,
  periodLength: number,
  upcomingStarts: string[],
  today: string,
): MoodForecast {
  const scores = new Map<MoodGroup, number[]>();
  let totalLogged = 0;
  for (const e of entries) {
    if (!e.mood) continue;
    const cs = startFor(e.date, starts);
    if (!cs) continue;
    const cd = diffDays(cs, e.date) + 1;
    if (cd > MAX_CYCLE) continue;
    const group = moodGroupOfDay(cd, cycleLength, periodLength);
    if (!group) continue;
    const score = e.mood === 'good' ? 3 : e.mood === 'ok' ? 2 : 1;
    scores.set(group, [...(scores.get(group) ?? []), score]);
    totalLogged++;
  }

  const phases: PhaseMood[] = MOOD_GROUPS.map(({ group, label }) => {
    const xs = scores.get(group) ?? [];
    return {
      group,
      label,
      avg: xs.length >= MIN_MOODS_PER_PHASE ? mean(xs) : null,
      count: xs.length,
      badCount: xs.filter((x) => x === 1).length,
      next: nextPhaseWindow(group, upcomingStarts, cycleLength, periodLength, today),
    };
  });

  const rated = phases.filter((p) => p.avg !== null).sort((a, b) => (a.avg as number) - (b.avg as number));
  let roughest: MoodGroup | null = null;
  let best: MoodGroup | null = null;
  let steady = false;
  if (totalLogged >= MIN_MOODS_TOTAL && rated.length >= 2) {
    const low = rated[0];
    const high = rated[rated.length - 1];
    if ((high.avg as number) - (low.avg as number) >= 0.3) {
      roughest = low.group;
      best = high.group;
    } else {
      steady = true;
    }
  }
  return { phases, roughest, best, steady, totalLogged };
}

/* ───────────────────────── main summary ───────────────────────── */

export function computeCycleSummary(logs: PeriodLogLike[], today: string = localDateKey()): CycleSummary {
  const entries = toEntries(logs);
  const spans = extractSpans(entries, today);
  const starts = spans.map((s) => s.start);
  const lastSpan = spans[spans.length - 1] ?? null;
  const lastStart = lastSpan?.start ?? null;

  // Cycle lengths = gaps between consecutive starts, ignoring implausible ones.
  const cycleLengths: number[] = [];
  for (let i = 1; i < starts.length; i++) {
    const gap = diffDays(starts[i - 1], starts[i]);
    if (gap >= MIN_CYCLE && gap <= MAX_CYCLE) cycleLengths.push(gap);
  }
  const recentCycles = cycleLengths.slice(-RECENT_CYCLES);
  const periodLengths = spans.map((s) => s.length).filter((n): n is number => n !== null).slice(-RECENT_CYCLES);

  const cycleLength = recentCycles.length ? Math.round(mean(recentCycles)) : DEFAULT_CYCLE;
  const periodLength = periodLengths.length ? Math.round(mean(periodLengths)) : DEFAULT_PERIOD;
  const variability = recentCycles.length >= 2 ? stdev(recentCycles) : null;

  const regularity: Regularity =
    variability === null || recentCycles.length < 3
      ? 'unknown'
      : variability <= 2
        ? 'regular'
        : variability <= 4
          ? 'fairly regular'
          : 'irregular';

  const confidence: Confidence =
    recentCycles.length >= 4 && (variability ?? 99) <= 3 ? 'high' : recentCycles.length >= 2 ? 'medium' : 'low';

  const rawDay = lastStart ? diffDays(lastStart, today) + 1 : null;
  const cycleDay = rawDay !== null && rawDay >= 1 ? rawDay : null;
  const stale = cycleDay !== null && cycleDay > STALE_AFTER;
  const periodEnded = !!lastSpan?.end;

  // How long is *this* period? Use the real length if it's been ended.
  const currentPeriodLength = lastSpan?.end ? diffDays(lastSpan.start, lastSpan.end) + 1 : periodLength;

  // Predictions
  let nextStart: string | null = null;
  let nextRange: CycleSummary['nextRange'] = null;
  let daysUntilNext: number | null = null;
  let predictedStarts: string[] = [];
  let ovulation: string | null = null;
  let fertile: CycleSummary['fertile'] = null;

  if (lastStart && !stale) {
    nextStart = addDays(lastStart, cycleLength);
    const spread =
      recentCycles.length < 2 ? 3 : Math.min(7, Math.max(1, Math.round(variability ?? 1)));
    nextRange = { from: addDays(nextStart, -spread), to: addDays(nextStart, spread) };
    daysUntilNext = diffDays(today, nextStart);
    predictedStarts = [1, 2, 3].map((i) => addDays(lastStart, cycleLength * i));

    if (SHOW_FERTILITY_ESTIMATES) {
      const ovDay = ovulationDay(cycleLength, periodLength);
      ovulation = addDays(lastStart, ovDay - 1);
      fertile = { from: addDays(ovulation, -5), to: addDays(ovulation, 1) };
    }
  }

  const phase =
    cycleDay !== null && !stale ? phaseForDay(cycleDay, cycleLength, currentPeriodLength) : null;

  const insights = stale
    ? []
    : buildInsights(entries, spans, cycleLengths, cycleDay, cycleLength, periodLength);

  const moodByPhase = buildMoodForecast(
    entries,
    starts,
    cycleLength,
    periodLength,
    lastStart && !stale ? [lastStart, ...predictedStarts] : [],
    today,
  );

  return {
    spans,
    lastStart,
    cycleDay,
    periodEnded,
    stale,
    cycleCount: cycleLengths.length,
    cycleLength,
    periodLength,
    variability,
    regularity,
    confidence,
    nextStart,
    nextRange,
    daysUntilNext,
    predictedStarts,
    ovulation,
    fertile,
    phase,
    insights,
    moodByPhase,
  };
}

/* ───────────────────────── calendar marks ───────────────────────── */

export interface DayMark {
  period: boolean; // logged period day
  spotting: boolean;
  predictedPeriod: boolean;
  fertile: boolean;
  ovulation: boolean;
  /** Faint background phase for days that aren't period/fertile/ovulation. */
  phase: 'follicular' | 'luteal' | null;
  logged: boolean; // any entry exists for the day
  flow: FlowLevel | null;
}

export function makeDayMarker(
  summary: CycleSummary,
  logs: PeriodLogLike[],
  today: string = localDateKey(),
): (date: string) => DayMark {
  const entries = toEntries(logs);
  const byDate = new Map(entries.map((e) => [e.date, e]));

  const periodDays = new Set<string>();
  const predictedDays = new Set<string>();
  const fertileDays = new Set<string>();
  const ovulationDays = new Set<string>();

  summary.spans.forEach((span, i) => {
    const isLast = i === summary.spans.length - 1;
    let last = span.end ?? span.inferredEnd ?? span.start;
    const expectedEnd = addDays(span.start, summary.periodLength - 1);

    // A period that's still open runs through today (up to its expected length).
    if (isLast && !span.end) {
      const ongoingTo = expectedEnd < today ? expectedEnd : today;
      if (ongoingTo > last) last = ongoingTo;
    }
    for (let d = span.start; d <= last; d = addDays(d, 1)) periodDays.add(d);

    // Rest of the current period that hasn't happened yet.
    if (isLast && !span.end && !summary.stale) {
      for (let d = addDays(today, 1); d <= expectedEnd; d = addDays(d, 1)) predictedDays.add(d);
    }
  });

  for (const e of entries) if (e.flowing) periodDays.add(e.date);

  if (summary.lastStart && !summary.stale) {
    for (const ps of summary.predictedStarts) {
      for (let i = 0; i < summary.periodLength; i++) {
        const d = addDays(ps, i);
        if (d > today) predictedDays.add(d);
      }
    }

    if (SHOW_FERTILITY_ESTIMATES) {
      const ovDay = ovulationDay(summary.cycleLength, summary.periodLength);
      for (const cs of [summary.lastStart, ...summary.predictedStarts]) {
        const ov = addDays(cs, ovDay - 1);
        ovulationDays.add(ov);
        for (let k = -5; k <= 1; k++) fertileDays.add(addDays(ov, k));
      }
    }
  }

  // Cycle starts we can place days into: real ones, then predicted ones.
  const cycleStarts = summary.stale ? [] : [...summary.spans.map((s) => s.start), ...summary.predictedStarts];

  function phaseOf(date: string): 'follicular' | 'luteal' | null {
    let idx = -1;
    for (let i = 0; i < cycleStarts.length; i++) {
      if (cycleStarts[i] <= date) idx = i;
      else break;
    }
    if (idx < 0) return null;
    const cs = cycleStarts[idx];
    const next = cycleStarts[idx + 1] ?? null;
    const length = next ? diffDays(cs, next) : summary.cycleLength;
    const span = summary.spans.find((s) => s.start === cs);
    const periodLen = span?.end ? diffDays(span.start, span.end) + 1 : summary.periodLength;
    const key = phaseForDay(diffDays(cs, date) + 1, length, periodLen).key;
    return key === 'follicular' || key === 'luteal' ? key : null;
  }

  return (date: string): DayMark => {
    const e = byDate.get(date);
    const period = periodDays.has(date);
    return {
      period,
      spotting: !period && e?.flow === 'spotting',
      predictedPeriod: !period && predictedDays.has(date),
      fertile: fertileDays.has(date) && !period,
      ovulation: ovulationDays.has(date) && !period,
      phase: period ? null : phaseOf(date),
      logged: !!e,
      flow: e?.flow ?? null,
    };
  };
}
