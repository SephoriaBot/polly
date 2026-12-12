import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildBillsByDate,
  buildMoneyCalendarRows,
  dateKey,
  loadPayProjectionData,
  type PayProjectionInputs,
  type ProjBill,
  type ProjPayment,
  SAFE_TO_SPEND_BUFFER,
  SAFE_TO_SPEND_LOOKAHEAD_DAYS,
} from '../../lib/payProjection';
import PollyLoading from '../PollyLoading';

/* ------------------------------------------------------------------
   Plan tab: one calm page that answers
   1) How much can I safely set aside THIS WEEK?
   2) Where does THIS MONTH land after pay and bills?
   3) What does each week of the month look like?

   It runs the exact same projection as the Money Calendar and
   "Can I afford this?" (lib/payProjection.ts), so the numbers match.
------------------------------------------------------------------- */

type Loaded = Awaited<ReturnType<typeof loadPayProjectionData>>;
type Row = ReturnType<typeof buildMoneyCalendarRows>['rows'][number];

interface SplitPreset {
  id: string;
  label: string;
  debt: number;
  fun: number;
  save: number;
}

const SPLITS: SplitPreset[] = [
  { id: 'debt', label: 'Debt focus', debt: 0.7, fun: 0.2, save: 0.1 },
  { id: 'balanced', label: 'Balanced', debt: 0.5, fun: 0.3, save: 0.2 },
  { id: 'fun', label: 'Fun focus', debt: 0.3, fun: 0.5, save: 0.2 },
];

const LS_SPLIT = 'polly.plan.split';
const LS_SETASIDE = 'polly.plan.setaside';

export interface PlanDebt {
  id: number;
  name: string;
  balance: number;
  apr: number;
  min_payment: number;
  deferred: boolean;
  paid_off?: boolean;
}

export interface PlanGoal {
  id: number;
  name: string;
  target: number;
  saved: number;
  position: number;
}

export interface PlanPayment {
  id: number;
  amount: number;
}

// The Money Calendar's own numbers, handed over by the Wallet page so this
// tab projects exactly what the calendar does (overtime split, hours already
// worked this week, unsaved edits and all).
export interface PlanLive {
  inputs: PayProjectionInputs;
  bills: ProjBill[];
  payments: ProjPayment[];
  currentBalance: number;
}

interface PlanTabProps {
  live?: PlanLive;
  debts: PlanDebt[];
  goals: PlanGoal[];
  debtStrategy: 'snowball' | 'avalanche';
  onSetAside: (debtPayments: PlanPayment[], goalDeposits: PlanPayment[]) => Promise<void>;
}

interface WeekRecord {
  planned: number;
  debt: number;
  save: number;
}

function readLS(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLS(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage can be unavailable; the setting just won't persist */
  }
}

function readRecords(): Record<string, WeekRecord> {
  try {
    const raw = readLS(LS_SETASIDE);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeRecord(weekKey: string, add: WeekRecord) {
  const all = readRecords();
  const prev = all[weekKey] ?? { planned: 0, debt: 0, save: 0 };
  all[weekKey] = {
    planned: Math.max(prev.planned, add.planned),
    debt: prev.debt + add.debt,
    save: prev.save + add.save,
  };
  const keys = Object.keys(all).sort().slice(-8);
  const trimmed: Record<string, WeekRecord> = {};
  keys.forEach(k => { trimmed[k] = all[k]; });
  writeLS(LS_SETASIDE, JSON.stringify(trimmed));
}

// Months left to pay a debt off at its minimum payment (Infinity if the
// minimum doesn't even cover interest).
function monthsToPayoff(balance: number, apr: number, payment: number) {
  if (balance <= 0) return 0;
  if (payment <= 0) return Infinity;
  const r = apr / 100 / 12;
  if (r === 0) return balance / payment;
  if (payment <= r * balance) return Infinity;
  return -Math.log(1 - (r * balance) / payment) / Math.log(1 + r);
}

function soonerLabel(months: number) {
  if (!isFinite(months) || months < 0.25) return '';
  if (months < 2) return `about ${Math.max(1, Math.round(months * 4.33))} weeks sooner`;
  return `about ${Math.round(months)} months sooner`;
}

function fmt(n: number) {
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(Math.round(n)).toLocaleString()}`;
}

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, n: number) {
  const next = new Date(d);
  next.setDate(next.getDate() + n);
  return next;
}

function shortDate(d: Date) {
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function tierFor(safe: number): { label: string; tone: 'tight' | 'ok' | 'good' } {
  if (safe <= 0) return { label: 'Tight', tone: 'tight' };
  if (safe < SAFE_TO_SPEND_BUFFER) return { label: 'OK', tone: 'ok' };
  return { label: 'Comfortable', tone: 'good' };
}

function Line({
  label,
  value,
  sign,
  bold,
  muted,
}: {
  label: string;
  value: number;
  sign?: '+' | '-';
  bold?: boolean;
  muted?: boolean;
}) {
  return (
    <div className={`plan-line${bold ? ' is-bold' : ''}${muted ? ' is-muted' : ''}`}>
      <span>{label}</span>
      <span>
        {sign === '-' || (!sign && value < 0) ? '−' : sign === '+' ? '+' : ''}
        {fmt(Math.abs(value))}
      </span>
    </div>
  );
}

export default function PlanTab({ live, debts, goals, debtStrategy, onSetAside }: PlanTabProps) {
  const [data, setData] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showMath, setShowMath] = useState(false);
  const [splitId, setSplitId] = useState<string>(() => readLS(LS_SPLIT) || 'balanced');
  const [busy, setBusy] = useState(false);
  const [records, setRecords] = useState<Record<string, WeekRecord>>(() => readRecords());

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await loadPayProjectionData());
    } catch (e) {
      console.error('PlanTab load failed:', e);
      setError('Could not load your numbers. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function pickSplit(id: string) {
    setSplitId(id);
    writeLS(LS_SPLIT, id);
  }

  const plan = useMemo(() => {
    const src = live ?? data;
    if (!src) return null;

    const today = startOfDay(new Date());
    const todayKey = dateKey(today);
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
    const monthEnd = new Date(today.getFullYear(), today.getMonth() + 1, 0);
    const daysLeftInMonth = Math.round((monthEnd.getTime() - today.getTime()) / 86400000);
    const windowDays = Math.max(daysLeftInMonth, SAFE_TO_SPEND_LOOKAHEAD_DAYS);

    const days: Date[] = [];
    for (let i = 0; i <= windowDays; i++) days.push(addDays(today, i));

    // Unpaid bills that were due earlier this month are overdue: they still
    // have to come out of your balance, so take them off the starting point.
    const wideDays: Date[] = [];
    for (let d = new Date(monthStart); d < today; d = addDays(d, 1)) wideDays.push(new Date(d));
    const pastMap = buildBillsByDate(src.bills, src.payments, [...wideDays, ...days]);
    const overdueBills = Object.entries(pastMap)
      .filter(([key]) => key < todayKey && key >= dateKey(monthStart))
      .flatMap(([key, list]) => list.map(b => ({ ...b, key })));
    const overdueTotal = overdueBills.reduce((s, b) => s + b.amount, 0);

    const billsMap = buildBillsByDate(src.bills, src.payments, days);
    const startBalance = src.currentBalance - overdueTotal;
    const { rows } = buildMoneyCalendarRows(src.inputs, days, startBalance, billsMap);

    const monthEndKey = dateKey(monthEnd);
    const monthRows = rows.filter(r => r.key <= monthEndKey);
    const incomeOf = (r: Row) => r.availableToday + r.releasedToday + r.extraToday;
    const outOf = (r: Row) => r.billsTotal + r.extraExpenseToday;

    // Lowest point over the lookahead window (same rule as Safe to Spend).
    const lookRows = rows.slice(0, SAFE_TO_SPEND_LOOKAHEAD_DAYS + 1);
    const low = lookRows.reduce((m, r) => (r.balance < m.balance ? r : m), lookRows[0]);

    const inHand = src.currentBalance - overdueTotal;
    const weekSafeRaw = Math.min(low.balance, inHand) - SAFE_TO_SPEND_BUFFER;

    const payIn = monthRows.reduce((s, r) => s + incomeOf(r), 0);
    const billsOut = monthRows.reduce((s, r) => s + r.billsTotal, 0);
    const otherOut = monthRows.reduce((s, r) => s + r.extraExpenseToday, 0);
    const monthEndBalance = monthRows[monthRows.length - 1].balance;
    const monthLanding = weekSafeRaw; // same rule as "safe to set aside"
    const windowEnd = addDays(today, SAFE_TO_SPEND_LOOKAHEAD_DAYS);
    const lowPoint = Math.min(low.balance, inHand);

    // Paid vs still-to-pay bills this month, for the progress bar.
    const paidThisMonth = src.payments
      .filter(p => p.paid && p.month === today.getMonth() + 1 && p.year === today.getFullYear())
      .reduce((s, p) => {
        const bill = src.bills.find(b => b.id === p.bill_id);
        return s + (p.amount ?? bill?.amount ?? 0);
      }, 0);
    const stillToPay = billsOut + overdueTotal;
    const monthBillsTotal = paidThisMonth + stillToPay;
    const paidPct = monthBillsTotal > 0 ? Math.min(100, Math.round((paidThisMonth / monthBillsTotal) * 100)) : 0;

    // Sunday-start weeks across the whole lookahead window (can run past month end).
    const weeks: {
      start: Date;
      end: Date;
      income: number;
      out: number;
      endBalance: number;
      lowBalance: number;
    }[] = [];
    rows.forEach(r => {
      const weekStart = addDays(r.date, -r.date.getDay());
      const last = weeks[weeks.length - 1];
      if (last && dateKey(last.start) === dateKey(weekStart)) {
        last.end = r.date;
        last.income += incomeOf(r);
        last.out += outOf(r);
        last.endBalance = r.balance;
        last.lowBalance = Math.min(last.lowBalance, r.balance);
      } else {
        weeks.push({
          start: weekStart,
          end: r.date,
          income: incomeOf(r),
          out: outOf(r),
          endBalance: r.balance,
          lowBalance: r.balance,
        });
      }
    });

    const upcomingBills = lookRows.flatMap(r => r.billsToday.map(b => ({ ...b, date: r.date })));

    return {
      today,
      monthEnd,
      low,
      inHand,
      overdueBills,
      overdueTotal,
      weekSafeRaw,
      payIn,
      billsOut,
      otherOut,
      monthEndBalance,
      monthLanding,
      windowEnd,
      lowPoint,
      paidThisMonth,
      stillToPay,
      paidPct,
      weeks,
      upcomingBills,
    };
  }, [data, live]);

  if (loading && !data && !live) {
    return (
      <div className="card">
        <div className="card-body">
          <PollyLoading message="Crunching your numbers…" />
        </div>
      </div>
    );
  }

  if (error || !plan) {
    return (
      <div className="card">
        <div className="card-body center-text">
          <div className="help-text is-danger">{error || 'Nothing to show yet.'}</div>
          <button type="button" className="btn btn-primary btn-sm" onClick={load}>Try again</button>
        </div>
      </div>
    );
  }

  const split = SPLITS.find(s => s.id === splitId) ?? SPLITS[1];
  const weekSafe = Math.max(0, plan.weekSafeRaw);
  const short = plan.weekSafeRaw < 0 ? Math.abs(plan.weekSafeRaw) : 0;
  const tier = tierFor(plan.weekSafeRaw);
  const monthTier = tierFor(plan.monthLanding);
  const thisWeek = plan.weeks[0];

  // ---- Turn the split into real money moves ----
  const weekKey = dateKey(addDays(plan.today, -plan.today.getDay()));
  const lastWeekKey = dateKey(addDays(plan.today, -plan.today.getDay() - 7));
  const thisRecord = records[weekKey];
  const lastRecord = records[lastWeekKey];

  const wholeSafe = Math.floor(weekSafe);
  const debtShare = Math.round(wholeSafe * split.debt);
  const saveShare = Math.round(wholeSafe * split.save);
  const funShare = wholeSafe - debtShare - saveShare;

  const orderedDebts = debts
    .filter(d => !d.deferred && !d.paid_off && Number(d.balance) > 0)
    .sort((a, b) => (debtStrategy === 'avalanche' ? b.apr - a.apr : a.balance - b.balance));
  const openGoals = [...goals]
    .sort((a, b) => a.position - b.position)
    .filter(g => g.target > 0 && g.saved < g.target);

  let debtLeft = debtShare;
  const debtMoves: { debt: PlanDebt; amount: number }[] = [];
  for (const d of orderedDebts) {
    if (debtLeft <= 0) break;
    const pay = Math.min(debtLeft, Number(d.balance));
    if (pay > 0.005) {
      debtMoves.push({ debt: d, amount: pay });
      debtLeft -= pay;
    }
  }

  // Anything the debt side can't use rolls over to savings goals.
  let saveLeft = saveShare + debtLeft;
  const goalMoves: { goal: PlanGoal; amount: number }[] = [];
  for (const g of openGoals) {
    if (saveLeft <= 0) break;
    const dep = Math.min(saveLeft, g.target - g.saved);
    if (dep > 0.005) {
      goalMoves.push({ goal: g, amount: dep });
      saveLeft -= dep;
    }
  }
  const unassigned = Math.max(0, saveLeft);
  const debtTotal = debtMoves.reduce((s2, m) => s2 + m.amount, 0);
  const goalTotal = goalMoves.reduce((s2, m) => s2 + m.amount, 0);
  const canSetAside = debtTotal + goalTotal >= 1;

  async function setAside() {
    if (busy || !canSetAside) return;
    setBusy(true);
    try {
      await onSetAside(
        debtMoves.map(m => ({ id: m.debt.id, amount: m.amount })),
        goalMoves.map(m => ({ id: m.goal.id, amount: m.amount })),
      );
      writeRecord(weekKey, { planned: wholeSafe, debt: debtTotal, save: goalTotal });
      setRecords(readRecords());
      if (live) {
        setBusy(false);
      } else {
        // Give the calendar's saved expense a moment to land, then refresh.
        setTimeout(async () => {
          await load();
          setBusy(false);
        }, 1600);
      }
    } catch (e) {
      console.error('Set aside failed:', e);
      setError('Could not set that aside. Nothing was changed; try again.');
      setBusy(false);
    }
  }

  return (
    <>
      {/* ---------- THIS WEEK ---------- */}
      <div className="card">
        <div className="card-body">
          <div className="section-head">
            <div className="section-label">Safe to set aside this week</div>
            <span className={`tier-pill is-${tier.tone}`}>{tier.label}</span>
          </div>

          <div className={`plan-hero is-${tier.tone}`}>
            {short > 0 ? `Short ${fmt(short)}` : fmt(weekSafe)}
          </div>
          <div className="help-text">
            {thisWeek ? `${shortDate(thisWeek.start < plan.today ? plan.today : thisWeek.start)} – ${shortDate(addDays(thisWeek.start, 6))}` : ''}
            {' · '}keeps you above {fmt(SAFE_TO_SPEND_BUFFER)} through {shortDate(addDays(plan.today, SAFE_TO_SPEND_LOOKAHEAD_DAYS))}
          </div>

          {short === 0 && weekSafe > 0 && (
            <>
              <div className="chip-row">
                {SPLITS.map(s => (
                  <button
                    key={s.id}
                    type="button"
                    className={`btn btn-sm ${s.id === split.id ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => pickSplit(s.id)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
              <div className="split-grid">
                {[
                  { name: 'Debt', amount: debtTotal, pct: split.debt },
                  { name: 'Fun', amount: funShare, pct: split.fun },
                  { name: 'Savings', amount: goalTotal, pct: split.save },
                ].map(b => (
                  <div key={b.name} className="split-tile">
                    <div className="split-amount">{fmt(b.amount)}</div>
                    <div className="help-text">
                      {b.name} · {Math.round(b.pct * 100)}%
                    </div>
                  </div>
                ))}
              </div>

              <div className="subsection">
                <div className="form-label">Where it goes</div>

                {debtMoves.map((m, i) => {
                  const after = Number(m.debt.balance) - m.amount;
                  const sooner = soonerLabel(
                    monthsToPayoff(Number(m.debt.balance), m.debt.apr, m.debt.min_payment) -
                      monthsToPayoff(after, m.debt.apr, m.debt.min_payment),
                  );
                  return (
                    <div key={`d-${m.debt.id}`} className="subsection">
                      <div className="mini-line">
                        <span>{i === 0 ? 'Debt: ' : 'Then: '}{m.debt.name}</span>
                        <span>{fmt(m.amount)}</span>
                      </div>
                      <div className="help-text">
                        {fmt(Number(m.debt.balance))} → {fmt(after)}
                        {sooner ? ` · ${sooner} at your minimum payments` : ''}
                        {after <= 0.005 ? ' · paid off!' : ''}
                      </div>
                    </div>
                  );
                })}
                {debtMoves.length === 0 && debtShare > 0 && (
                  <div className="help-text">No active debts to pay, so the debt share moves to savings.</div>
                )}

                {goalMoves.map(m => {
                  const before = Math.min(100, Math.round((m.goal.saved / m.goal.target) * 100));
                  const afterPct = Math.min(100, Math.round(((m.goal.saved + m.amount) / m.goal.target) * 100));
                  return (
                    <div key={`g-${m.goal.id}`} className="subsection">
                      <div className="mini-line">
                        <span>Savings: {m.goal.name}</span>
                        <span>{fmt(m.amount)}</span>
                      </div>
                      <div className="progress is-thick">
                        <div className="progress-fill is-green" style={{ width: `${afterPct}%` }} />
                      </div>
                      <div className="help-text">
                        {fmt(m.goal.saved)} → {fmt(m.goal.saved + m.amount)} of {fmt(m.goal.target)} · {before}% → {afterPct}%
                        {afterPct >= 100 ? ' · goal reached!' : ''}
                      </div>
                    </div>
                  );
                })}
                {goalMoves.length === 0 && saveShare + debtLeft > 0 && (
                  <div className="help-text">No open savings goals. Add one on the Home tab to give your savings a job.</div>
                )}
                {unassigned >= 1 && goalMoves.length > 0 && (
                  <div className="help-text">{fmt(unassigned)} has nowhere to go yet, so it stays in your balance.</div>
                )}

                <div className="mini-line">
                  <span>Fun money, yours to spend</span>
                  <span>{fmt(funShare)}</span>
                </div>
              </div>

              <button
                type="button"
                className="btn btn-primary btn-sm is-spaced"
                onClick={setAside}
                disabled={busy || !canSetAside}
              >
                {busy ? 'Setting aside…' : `Set aside ${fmt(debtTotal + goalTotal)}`}
              </button>
              <div className="help-text">
                This updates your debt and savings goal balances and logs the money as spent today, so next time
                “safe to set aside” shrinks by what you already moved.
              </div>
            </>
          )}

          {short > 0 && (
            <div className="help-text is-danger is-bold">
              Nothing is safe to set aside right now. Pay the bills coming up first, then check back.
            </div>
          )}

          {(thisRecord || lastRecord) && (
            <div className="subsection">
              {thisRecord && (
                <div className="help-text">
                  Set aside so far this week: {fmt(thisRecord.debt)} to debt, {fmt(thisRecord.save)} to savings.
                </div>
              )}
              {lastRecord && (
                <div className="help-text">
                  Last week: {fmt(lastRecord.debt + lastRecord.save)} set aside of the {fmt(lastRecord.planned)} that was safe.
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            className="btn btn-secondary btn-sm is-spaced"
            onClick={() => setShowMath(v => !v)}
          >
            {showMath ? 'Hide my math' : 'Show my math'}
          </button>

          {showMath && (
            <div className="subsection">
              <Line label="Money in hand now" value={(live ?? data)!.currentBalance} />
              {plan.overdueTotal > 0 && <Line label="Overdue bills" value={plan.overdueTotal} sign="-" />}
              <Line
                label={`Lowest point coming (${shortDate(plan.low.date)})`}
                value={plan.low.balance}
              />
              <Line label="Safety buffer" value={SAFE_TO_SPEND_BUFFER} sign="-" />
              <Line label="Safe to set aside" value={plan.weekSafeRaw} bold />
              <div className="help-text">
                We use the lower of your balance today and your lowest balance in the next {SAFE_TO_SPEND_LOOKAHEAD_DAYS} days,
                so rent a few weeks out is already counted.
              </div>
              {plan.upcomingBills.length > 0 && (
                <div className="subsection">
                  <div className="form-label">Bills in that window</div>
                  {plan.upcomingBills.map((b, i) => (
                    <div key={`${b.id}-${i}`} className="mini-line">
                      <span>{b.name} · {shortDate(b.date)}</span>
                      <span>{fmt(b.amount)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ---------- THIS MONTH ---------- */}
      <div className="card">
        <div className="card-body">
          <div className="section-head">
            <div className="section-label">
              {plan.today.toLocaleDateString(undefined, { month: 'long' })} at a glance
            </div>
            <span className={`tier-pill is-${monthTier.tone}`}>{monthTier.label}</span>
          </div>

          <div className="plan-lines">
            <Line label="In hand now" value={plan.inHand} />
            <Line label={`Lowest balance through ${shortDate(plan.windowEnd)}`} value={plan.lowPoint} />
            <Line label="Safety buffer" value={SAFE_TO_SPEND_BUFFER} sign="-" />
            <Line label="Left to plan" value={plan.monthLanding} bold />
          </div>
          <div className="help-text">
            Same math as "Safe to set aside": your lowest point over the next {SAFE_TO_SPEND_LOOKAHEAD_DAYS} days, so next month's bills are included.
          </div>

          <div className="subsection">
            <div className="help-text split-line">
              <span>Bills paid this month</span>
              <span>
                {fmt(plan.paidThisMonth)} of {fmt(plan.paidThisMonth + plan.stillToPay)}
              </span>
            </div>
            <div className="progress is-thick">
              <div className="progress-fill is-green" style={{ width: `${plan.paidPct}%` }} />
            </div>
          </div>

        </div>
      </div>

      {/* ---------- WEEK BY WEEK ---------- */}
      <div className="card">
        <div className="card-body">
          <div className="section-label">Week by week</div>
          <div className="row-list">
            {plan.weeks.map((w, i) => {
              const t = tierFor(w.lowBalance - SAFE_TO_SPEND_BUFFER);
              const from = w.start < plan.today ? plan.today : w.start;
              return (
                <div key={dateKey(w.start)} className={`week-card${i === 0 ? ' is-first' : ''}`}>
                  <div className="section-head">
                    <div className="week-card-title">
                      {i === 0 ? 'This week · ' : ''}
                      {shortDate(from)} – {shortDate(w.end)}
                    </div>
                    <span className={`tier-pill is-small is-${t.tone}`}>{t.label}</span>
                  </div>
                  <div className="week-card-nums">
                    <span className="is-in">+{fmt(w.income)} in</span>
                    <span className="is-out">−{fmt(w.out)} out</span>
                    <span className="is-end">{fmt(w.endBalance)} end</span>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="help-text">
            Week-by-week balances don't subtract the buffer; "Tight / OK / Comfortable" does include it.
          </div>
        </div>
      </div>

      <div className="center-text">
        <button type="button" className="btn btn-secondary btn-sm" onClick={load} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh numbers'}
        </button>
      </div>
    </>
  );
}