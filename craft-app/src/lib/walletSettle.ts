// walletSettle.ts
// The ONE copy of how Polly turns shift times into hours, hours into the
// pay projection, and finished days into the saved balance.
//
// Wallet (Money Calendar) and the Dashboard balance card both use this, so
// the balance updates the same way no matter which page you open first:
//   - shift helpers (paid hours, when a shift ends, calendar start)
//   - the weekly OT split and the "worked this week" total that folds in
//     finished days
//   - settleBalance(): adds each finished day's projected Anytime Pay and any
//     Wednesday payout to budget.current_balance. It only goes through if
//     nobody else settled first, so a day is never added twice.
//   - getBalanceCardData(): settles, then returns the balance and the next
//     upcoming shift with its projected pay.
// If you change pay math, change it here (and in payProjection.ts).

import { supabase } from './supabase.js';
import {
  EARLY_PAY_PRESETS,
  buildMoneyCalendarRows,
  dateKey,
  type EarlyPayPreset,
  type EarlyPayPresetId,
  type PayProjectionInputs,
} from './payProjection.js';

/* ------------------------------------------------------------------
   Shift + hours helpers
   ------------------------------------------------------------------ */

// Paid hours = shift length minus an unpaid break. An end at or before the
// start means an overnight shift.
export const UNPAID_BREAK_MIN = 30;
export const MAX_SHIFT_MIN = 16 * 60;

// Hours past this many in a Sunday–Saturday week are paid at the OT wage.
export const OT_WEEKLY_THRESHOLD = 40;

export type Shift = { start: string; end: string };
export type WeekHoursLite = { weekStart: string; reg: string; ot: string };

export function round2(n: number) {
  return Math.round(n * 100) / 100;
}

// Older saves stored regular and OT hours separately. Merge them into one
// total ("" stays "" so a blank day still counts as an explicit zero).
export function joinHours(reg?: string | null, ot?: string | null): string {
  const r = parseFloat(reg || '');
  const o = parseFloat(ot || '');
  if (isNaN(r) && isNaN(o)) return '';
  return String(round2((r || 0) + (o || 0)));
}

export function timeToMin(t?: string | null): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(t || '');
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function minToTime(n: number): string {
  const m = ((n % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// Paid hours for a shift ("" until both times are filled in).
export function shiftHours(sh?: Shift | null): string {
  if (!sh) return '';
  const a = timeToMin(sh.start);
  const b = timeToMin(sh.end);
  if (a === null || b === null) return '';
  let len = b - a;
  if (len <= 0) len += 1440;
  // A "shift" over 16h is almost always a half-typed time (start edited past
  // the end), so it counts as nothing instead of inflating the week's hours.
  if (len > MAX_SHIFT_MIN) return '';
  return String(round2(Math.max(0, len - UNPAID_BREAK_MIN) / 60));
}

// The moment a day's shift ends (the next morning for an overnight shift).
export function shiftEndsAt(dayKey: string, sh?: Shift | null): Date | null {
  if (!sh) return null;
  const a = timeToMin(sh.start);
  const b = timeToMin(sh.end);
  if (a === null || b === null) return null;
  const [y, m, d] = dayKey.split('-').map(Number);
  const end = new Date(y, m - 1, d, 0, 0, 0);
  end.setMinutes(b);
  if (b <= a) end.setDate(end.getDate() + 1);
  if (shiftHours(sh) === '') return null;
  return end;
}

// The moment a day's shift starts.
export function shiftStartsAt(dayKey: string, sh?: Shift | null): Date | null {
  if (!sh || shiftHours(sh) === '') return null;
  const a = timeToMin(sh.start);
  if (a === null) return null;
  const [y, m, d] = dayKey.split('-').map(Number);
  const start = new Date(y, m - 1, d, 0, 0, 0);
  start.setMinutes(a);
  return start;
}

// First day the current month's calendar shows. Normally today; if some past
// days haven't been added to the balance yet (app was closed), it starts at
// the first of those so their pay gets counted. Never goes back over 14 days.
export function calendarStartFor(settledThrough: string | null | undefined, todayD: Date): Date {
  if (!settledThrough) return todayD;
  const [y, m, d] = settledThrough.split('-').map(Number);
  if (!y || !m || !d) return todayD;
  const next = new Date(y, m - 1, d + 1);
  const floor = new Date(todayD.getFullYear(), todayD.getMonth(), todayD.getDate() - 14);
  if (next >= todayD) return todayD;
  return next < floor ? floor : next;
}

// The shared pay projection still wants reg and OT hours for a week, so a
// single "hours worked" total is split at the weekly OT threshold.
export function splitWeekForPay(w: WeekHoursLite) {
  const total = (parseFloat(w.reg) || 0) + (parseFloat(w.ot) || 0);
  if (total <= 0) return { weekStart: w.weekStart, reg: '', ot: '' };
  const reg = Math.min(total, OT_WEEKLY_THRESHOLD);
  return { weekStart: w.weekStart, reg: String(round2(reg)), ot: String(round2(total - reg)) };
}

function weekSundayKey(d: Date) {
  return dateKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay()));
}

// Hours worked Sunday through yesterday that the pay projection uses: the
// typed number (if any) plus every finished day since its anchor, read from
// the day's own entry or the weekly template. A new week starts from zero
// and fills itself in as each day ends.
export function effectivePriorWeek(args: {
  now: Date;
  priorWeekHours: WeekHoursLite;
  priorAnchor: string;
  settledThrough: string | null | undefined;
  dailyHours: Record<string, string>;
  recurringHours: Record<number, string>;
}): WeekHoursLite {
  const { priorWeekHours, priorAnchor, settledThrough, dailyHours, recurringHours } = args;
  const now = args.now;
  const todayD = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const sundayD = new Date(todayD.getFullYear(), todayD.getMonth(), todayD.getDate() - todayD.getDay());
  const sundayKey = dateKey(sundayD);
  const sameWeek = priorWeekHours.weekStart === sundayKey;
  const base = sameWeek ? parseFloat(priorWeekHours.reg) || 0 : 0;
  let anchorKey = sameWeek && priorAnchor ? priorAnchor : sundayKey;
  if (anchorKey < sundayKey) anchorKey = sundayKey;
  const [ay, am, ad] = anchorKey.split('-').map(Number);
  let auto = 0;
  const endD = calendarStartFor(settledThrough, todayD);
  for (let day = new Date(ay, am - 1, ad); day < endD; day.setDate(day.getDate() + 1)) {
    auto += parseFloat(dailyHours[dateKey(day)] ?? recurringHours[day.getDay()] ?? '') || 0;
  }
  const raw = sameWeek ? priorWeekHours.reg : '';
  const total = round2(base + auto);
  return {
    weekStart: sundayKey,
    // Show exactly what was typed until a finished day gets added on top.
    reg: auto === 0 ? raw : String(total),
    ot: '',
  };
}

// You log total hours per day. Walking each Sunday–Saturday week in order,
// the first 40 hours (counting any hours already worked before the first day,
// passed as offsetWeek) are regular and everything after is OT. `split` is the
// reg/OT shape the shared pay projection expects; `otByDay` drives the
// on-screen OT notes.
export function computePayHoursSplit(args: {
  days: Date[];
  dailyHours: Record<string, string>;
  recurringHours: Record<number, string>;
  offsetWeek: WeekHoursLite;
}) {
  const { days, dailyHours, recurringHours, offsetWeek } = args;
  const split: Record<string, { reg: string; ot: string }> = {};
  const otByDay: Record<string, number> = {};
  const weekRunning: Record<string, number> = {};
  const offsets: Record<string, number> = {};
  const total = (parseFloat(offsetWeek.reg) || 0) + (parseFloat(offsetWeek.ot) || 0);
  if (offsetWeek.weekStart && total > 0) offsets[offsetWeek.weekStart] = total;
  days.forEach(d => {
    const key = dateKey(d);
    const dow = d.getDay();
    const weekKey = weekSundayKey(d);
    const worked = weekRunning[weekKey] ?? offsets[weekKey] ?? 0;
    const hours = parseFloat(dailyHours[key] ?? recurringHours[dow] ?? '') || 0;
    const regPart = Math.min(hours, Math.max(0, OT_WEEKLY_THRESHOLD - worked));
    const otPart = hours - regPart;
    weekRunning[weekKey] = worked + hours;
    split[key] = { reg: String(round2(regPart)), ot: String(round2(otPart)) };
    otByDay[key] = otPart;
  });
  return { split, otByDay };
}

/* ------------------------------------------------------------------
   Loading everything from Supabase (same tables Wallet reads)
   ------------------------------------------------------------------ */

interface WalletSnapshot {
  budget: any;
  hourlyWage: number;
  otWage: number;
  taxRate: number;
  earlyPayPreset: EarlyPayPreset;
  dailyHours: Record<string, string>;
  dailyShifts: Record<string, Shift>;
  recurringHours: Record<number, string>;
  recurringShifts: Record<number, Shift>;
  extraFunds: Record<string, string>;
  extraExpenses: Record<string, string>;
  priorWeekHours: WeekHoursLite;
  priorAnchor: string;
  closedWeekHours: WeekHoursLite;
}

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, n: number) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

async function loadSnapshot(): Promise<WalletSnapshot | null> {
  const [budgetRes, settingsRes, dailyRes, fundsRes, expensesRes, periodRes, recurringRes] = await Promise.all([
    supabase.from('budget').select('*').eq('id', 1).maybeSingle(),
    supabase.from('wallet_settings').select('*').eq('id', 1).maybeSingle(),
    supabase.from('daily_hours_log').select('*'),
    supabase.from('extra_funds_log').select('*'),
    supabase.from('extra_expenses_log').select('*'),
    supabase.from('wallet_pay_period').select('*').eq('id', 1).maybeSingle(),
    supabase.from('recurring_hours').select('*'),
  ]);

  // If the core reads failed, don't guess: settling on partial data could
  // add the wrong amount.
  const failed = [budgetRes, settingsRes, dailyRes, fundsRes, expensesRes, periodRes, recurringRes].find(r => r.error);
  if (failed) {
    console.error('walletSettle load failed:', failed.error);
    return null;
  }
  const budget: any = budgetRes.data;
  if (!budget) return null;

  const hourlyWage = Number(budget.hourly_wage) || 0;
  const taxRate = budget.tax_rate != null ? Number(budget.tax_rate) : 20;

  const settings: any = settingsRes.data;
  const otOverride = settings?.ot_wage_override || '';
  const presetId: EarlyPayPresetId = settings?.early_pay_preset_id === 'custom' ? 'custom' : 'amazon';
  const customPreset: EarlyPayPreset = settings?.custom_early_pay_preset
    ? { ...EARLY_PAY_PRESETS.custom, ...settings.custom_early_pay_preset }
    : EARLY_PAY_PRESETS.custom;
  const earlyPayPreset = presetId === 'custom' ? customPreset : EARLY_PAY_PRESETS[presetId];
  const otWage = parseFloat(otOverride) > 0 ? parseFloat(otOverride) : hourlyWage * 1.5;

  const dailyHours: Record<string, string> = {};
  const dailyShifts: Record<string, Shift> = {};
  (dailyRes.data ?? []).forEach((r: any) => {
    dailyHours[r.date] = joinHours(r.reg, r.ot);
    // Every saved day has its own shift entry (blank = off / legacy hours only).
    dailyShifts[r.date] = { start: (r.shift_start || '').slice(0, 5), end: (r.shift_end || '').slice(0, 5) };
  });

  const recurringHours: Record<number, string> = {};
  const recurringShifts: Record<number, Shift> = {};
  (recurringRes.data ?? []).forEach((r: any) => {
    recurringHours[r.weekday] = joinHours(r.reg, r.ot);
    if (r.shift_start && r.shift_end) {
      recurringShifts[r.weekday] = { start: r.shift_start.slice(0, 5), end: r.shift_end.slice(0, 5) };
    }
  });

  const extraFunds: Record<string, string> = {};
  (fundsRes.data ?? []).forEach((r: any) => { extraFunds[r.date] = r.amount || ''; });
  const extraExpenses: Record<string, string> = {};
  (expensesRes.data ?? []).forEach((r: any) => { extraExpenses[r.date] = r.amount || ''; });

  const thisSunday = weekSundayKey(new Date());
  const period: any = periodRes.data;
  let priorWeekHours: WeekHoursLite = { weekStart: thisSunday, reg: '', ot: '' };
  let priorAnchor = '';
  if (period?.prior_week_start === thisSunday) {
    priorWeekHours = { weekStart: thisSunday, reg: joinHours(period.prior_week_reg, period.prior_week_ot), ot: '' };
    priorAnchor = period.prior_week_anchor || '';
  }
  let closedWeekHours: WeekHoursLite = { weekStart: '', reg: '', ot: '' };
  if (period?.closed_week_start) {
    closedWeekHours = { weekStart: period.closed_week_start, reg: joinHours(period.closed_week_reg, period.closed_week_ot), ot: '' };
  }

  return {
    budget, hourlyWage, otWage, taxRate, earlyPayPreset,
    dailyHours, dailyShifts, recurringHours, recurringShifts,
    extraFunds, extraExpenses, priorWeekHours, priorAnchor, closedWeekHours,
  };
}

// The pay projection inputs for a run of days, built the way Wallet builds
// them: finished days folded into the week, 40 regular hours then OT.
function buildInputs(snap: WalletSnapshot, days: Date[], now: Date): PayProjectionInputs {
  const settled: string | null = snap.budget.balance_settled_through || null;
  const prior = effectivePriorWeek({
    now,
    priorWeekHours: snap.priorWeekHours,
    priorAnchor: snap.priorAnchor,
    settledThrough: settled,
    dailyHours: snap.dailyHours,
    recurringHours: snap.recurringHours,
  });
  const { split } = computePayHoursSplit({
    days,
    dailyHours: snap.dailyHours,
    recurringHours: snap.recurringHours,
    offsetWeek: prior,
  });
  return {
    hourlyWage: snap.hourlyWage,
    otWage: snap.otWage,
    netToGrossRatio: Number(snap.budget.net_to_gross_ratio) || 0,
    flatDeductionsPrev: Number(snap.budget.flat_deductions_prev) || 0,
    taxRate: snap.taxRate,
    earlyPayPreset: snap.earlyPayPreset,
    priorWeekHours: splitWeekForPay(prior),
    closedWeekHours: splitWeekForPay(snap.closedWeekHours),
    dailyHours: split,
    recurringHours: {},
    extraFunds: snap.extraFunds,
    extraExpenses: snap.extraExpenses,
    settledThrough: settled,
  };
}

function shiftFor(snap: WalletSnapshot, key: string, dow: number): Shift | null {
  // A day's own saved entry wins (blank means off); otherwise the weekly template.
  return key in snap.dailyShifts ? snap.dailyShifts[key] : (snap.recurringShifts[dow] ?? null);
}

// The latest day that counts as finished: today once its shift has ended,
// otherwise yesterday. Everything up to here belongs in the balance.
function lastCompleteKey(snap: WalletSnapshot, now: Date): string {
  const today = startOfDay(now);
  const todayKey = dateKey(today);
  const end = shiftEndsAt(todayKey, shiftFor(snap, todayKey, today.getDay()));
  if (end && now.getTime() >= end.getTime()) return todayKey;
  return dateKey(addDays(today, -1));
}

/* ------------------------------------------------------------------
   Settling the balance
   ------------------------------------------------------------------ */

export interface SettleResult {
  currentBalance: number;
  settledThrough: string | null;
  credited: number;
  changed: boolean;
}

let settleInFlight: Promise<SettleResult | null> | null = null;

// Each time a day finishes (its shift ends, or the date passes), that day's
// projected Anytime Pay and any Wednesday payout are added to the saved
// balance. The balance stays editable; typing a new number just replaces it.
// The update only goes through if nobody else (another device or page)
// settled first, so a day is never added twice.
export function settleBalance(): Promise<SettleResult | null> {
  if (settleInFlight) return settleInFlight;
  settleInFlight = doSettle().finally(() => { settleInFlight = null; });
  return settleInFlight;
}

async function doSettle(): Promise<SettleResult | null> {
  const snap = await loadSnapshot();
  if (!snap) return null;

  const now = new Date();
  const today = startOfDay(now);
  const last = lastCompleteKey(snap, now);
  const settled: string | null = snap.budget.balance_settled_through || null;
  const current = Number(snap.budget.current_balance) || 0;

  if (settled && settled >= last) {
    return { currentBalance: current, settledThrough: settled, credited: 0, changed: false };
  }

  // First run (or a very old stamp) just marks the day without adding
  // anything, because the balance you typed already reflects "now".
  let credit = 0;
  const floorKey = dateKey(addDays(today, -14));
  if (settled && settled >= floorKey) {
    const days: Date[] = [];
    for (let d = calendarStartFor(settled, today); d <= today; d = addDays(d, 1)) days.push(d);
    const inputs = buildInputs(snap, days, now);
    const { rows } = buildMoneyCalendarRows(inputs, days, current, {});
    credit = rows
      .filter(r => r.key > settled && r.key <= last)
      .reduce((sum, r) => sum + r.availableToday + r.releasedToday + r.extraToday - r.extraExpenseToday, 0);
  }
  const newBalance = round2(current + credit);

  let q = supabase
    .from('budget')
    .update({ current_balance: newBalance, balance_settled_through: last })
    .eq('id', 1);
  q = settled ? q.eq('balance_settled_through', settled) : q.is('balance_settled_through', null);
  const { data, error } = await q.select();
  if (error) {
    console.error('balance auto-update failed:', error);
    return null;
  }
  if (data && data.length > 0) {
    return { currentBalance: newBalance, settledThrough: last, credited: credit, changed: true };
  }
  // Someone else settled first: use what they saved.
  const { data: fresh } = await supabase.from('budget').select('*').eq('id', 1).maybeSingle();
  return {
    currentBalance: Number(fresh?.current_balance) || current,
    settledThrough: fresh?.balance_settled_through || settled,
    credited: 0,
    changed: false,
  };
}

/* ------------------------------------------------------------------
   Dashboard card: balance + next shift
   ------------------------------------------------------------------ */

export const NEXT_SHIFT_LOOKAHEAD_DAYS = 14;

export interface NextShift {
  dayOffset: number;       // 0 = today, 1 = tomorrow (-1 = an overnight shift from yesterday still running)
  day: Date;
  startAt: Date;
  endAt: Date;
  start: string;           // "HH:MM"
  end: string;             // "HH:MM"
  onNow: boolean;
  income: number | null;   // projected Anytime Pay for that day (null when unknown)
}

export interface BalanceCardData {
  balance: number;
  next: NextShift | null;
}

// Writes a "shift over" notification for every shift in the next two weeks.
// The server (api/shift-push.ts) sends each one when that shift ends.
async function scheduleShiftNotices(snap: WalletSnapshot) {
  const now = new Date();
  const today = startOfDay(now);
  const todayKey = dateKey(today);
  const settled: string | null = snap.budget.balance_settled_through || null;
  const balance = Number(snap.budget.current_balance) || 0;

  const days: Date[] = [];
  const last = addDays(today, NEXT_SHIFT_LOOKAHEAD_DAYS);
  for (let d = calendarStartFor(settled, today); d <= last; d = addDays(d, 1)) days.push(d);
  const { rows } = buildMoneyCalendarRows(buildInputs(snap, days, now), days, balance, {});

  const prior = effectivePriorWeek({
    now,
    priorWeekHours: snap.priorWeekHours,
    priorAnchor: snap.priorAnchor,
    settledThrough: settled,
    dailyHours: snap.dailyHours,
    recurringHours: snap.recurringHours,
  });

  const notices: { day: string; send_at: string; body: string }[] = [];
  let week = prior.weekStart;
  let weekHours = parseFloat(prior.reg) || 0;
  let newBalance = balance;

  for (const day of days.filter(d => d >= today)) {
    const key = dateKey(day);
    if (weekSundayKey(day) !== week) {
      week = weekSundayKey(day);
      weekHours = 0;
    }
    const hours = parseFloat(snap.dailyHours[key] ?? snap.recurringHours[day.getDay()] ?? '') || 0;
    weekHours = round2(weekHours + hours);

    const row = rows.find(r => r.key === key);
    if (row && (!settled || key > settled)) {
      newBalance += row.availableToday + row.releasedToday + row.extraToday - row.extraExpenseToday;
    }

    const endAt = shiftEndsAt(key, shiftFor(snap, key, day.getDay()));
    if (!endAt || endAt <= now) continue;
    notices.push({
      day: key,
      send_at: endAt.toISOString(),
      body: `+${hours} hrs today, ${weekHours} hrs this week. New balance: $${round2(newBalance).toFixed(2)}`,
    });
  }

  // Replace anything not sent yet, so edited or removed shifts stay accurate.
  const { error: clearError } = await supabase
    .from('shift_notices')
    .delete()
    .is('sent_at', null)
    .gte('day', todayKey)
    .gt('send_at', now.toISOString());
  if (clearError) throw clearError;
  if (notices.length === 0) return;
  const { error } = await supabase
    .from('shift_notices')
    .upsert(notices, { onConflict: 'user_id,day', ignoreDuplicates: true });
  if (error) throw error;
}

// Used by the server: settle finished days, then refresh the notices.
export async function syncShiftNotices() {
  await settleBalance();
  const snap = await loadSnapshot();
  if (snap) await scheduleShiftNotices(snap);
}

export async function getBalanceCardData(): Promise<BalanceCardData | null> {
  // Settle first so the balance shown includes every finished day.
  await settleBalance().catch(err => console.error('settleBalance failed:', err));

  const snap = await loadSnapshot();
  if (!snap) return null;

  const now = new Date();
  const today = startOfDay(now);
  const balance = Number(snap.budget.current_balance) || 0;

  let pick: Omit<NextShift, 'income' | 'onNow'> | null = null;
  // Offset -1 only matters for an overnight shift that's still running.
  for (let offset = -1; offset <= NEXT_SHIFT_LOOKAHEAD_DAYS; offset++) {
    const day = addDays(today, offset);
    const key = dateKey(day);
    const sh = shiftFor(snap, key, day.getDay());
    const endAt = shiftEndsAt(key, sh);
    const startAt = shiftStartsAt(key, sh);
    if (sh && endAt && startAt && endAt > now) {
      pick = { dayOffset: offset, day, startAt, endAt, start: sh.start, end: sh.end };
      break;
    }
  }
  if (!pick) return { balance, next: null };

  // Projected income for that day, same math as the Money Calendar.
  let income: number | null = null;
  if (pick.dayOffset >= 0) {
    const settled: string | null = snap.budget.balance_settled_through || null;
    const days: Date[] = [];
    const end = addDays(today, NEXT_SHIFT_LOOKAHEAD_DAYS);
    for (let d = calendarStartFor(settled, today); d <= end; d = addDays(d, 1)) days.push(d);
    const inputs = buildInputs(snap, days, now);
    const { rows } = buildMoneyCalendarRows(inputs, days, balance, {});
    const pickKey = dateKey(pick.day);
    const row = rows.find(r => r.key === pickKey);
    if (row) income = row.availableToday;
  }

  return { balance, next: { ...pick, onNow: pick.startAt <= now, income } };
}