import { useEffect, useMemo, useState, useCallback } from 'react';
import { supabase } from '../../lib/supabase';
import './HabitTracker.css';
import PollyLoading from '../PollyLoading';

// ---------- types ----------

type HabitColor = 'blush' | 'lavender' | 'sage' | 'honey';
type HabitTarget = 'decrease' | 'increase';

interface Habit {
  id: string;
  name: string;
  color_key: HabitColor;
  target: HabitTarget;
  window_days: number;
  sort_order: number;
  cost_per_time?: number | null;
  archived?: boolean;
  created_at?: string;
}

interface HabitLog {
  habit_id: string;
  log_date: string;
  occurred: boolean;
}

// ---------- palette ----------

const PALETTE: Record<HabitColor, { struggling: string; thriving: string }> = {
  blush: {
    struggling: '#e8a0a8',
    thriving: '#a8d8b0',
  },
  lavender: {
    struggling: '#c3a6d9',
    thriving: '#a8d8b0',
  },
  sage: {
    struggling: '#c9c48f',
    thriving: '#7fb88a',
  },
  honey: {
    struggling: '#e6b877',
    thriving: '#a8d8b0',
  },
};

// ---------- date helpers ----------

function todayISO() {
  const d = new Date();

  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-');
}

function daysAgoISO(days: number) {
  const d = new Date();
  d.setDate(d.getDate() - days);

  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-');
}

// a day is "good" for a decrease habit if it didn't happen,
// and "good" for an increase habit if it did happen
function isGoodDay(habit: Habit, log: HabitLog) {
  return habit.target === 'increase' ? log.occurred : !log.occurred;
}

// ---------- cost helpers ----------

const PREDICT_SPANS: { label: string; days: number }[] = [
  { label: '1 week', days: 7 },
  { label: '1 month', days: 30 },
  { label: '3 months', days: 90 },
  { label: '6 months', days: 182 },
  { label: '1 year', days: 365 },
  { label: '5 years', days: 1825 },
];

const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 2,
});

// ---------- data hook ----------

export function useHabitTracker() {
  const [habits, setHabits] = useState<Habit[]>([]);
  const [logs, setLogs] = useState<HabitLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const [habitsResult, logsResult] = await Promise.all([
        supabase
          .from('habits')
          .select('*')
          .eq('archived', false)
          .order('sort_order', { ascending: true }),

        supabase
          .from('habit_logs')
          .select('habit_id, log_date, occurred')
          .gte('log_date', daysAgoISO(30)),
      ]);

      if (habitsResult.error) {
        throw new Error(habitsResult.error.message);
      }

      if (logsResult.error) {
        throw new Error(logsResult.error.message);
      }

      setHabits((habitsResult.data ?? []) as Habit[]);
      setLogs((logsResult.data ?? []) as HabitLog[]);
    } catch (err) {
      console.error('Habit tracker load error:', err);

      setHabits([]);
      setLogs([]);

      setError(err instanceof Error ? err.message : 'Unable to load your habits.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const addHabit = useCallback(
    async ({
      name,
      target,
      colorKey,
      windowDays,
    }: {
      name: string;
      target: HabitTarget;
      colorKey: HabitColor;
      windowDays: number;
    }) => {
      const trimmedName = name.trim();

      if (!trimmedName) {
        return { success: false, error: 'Please enter a habit name.' };
      }

      try {
        const nextSortOrder =
          habits.length > 0 ? Math.max(...habits.map((habit) => habit.sort_order)) + 1 : 0;

        const { data, error: insertError } = await supabase
          .from('habits')
          .insert({
            name: trimmedName,
            color_key: colorKey,
            target,
            window_days: windowDays,
            sort_order: nextSortOrder,
            archived: false,
          })
          .select()
          .single();

        if (insertError) {
          console.error('Add habit error:', insertError);
          return { success: false, error: insertError.message };
        }

        if (data) {
          setHabits((prev) => [...prev, data as Habit].sort((a, b) => a.sort_order - b.sort_order));
        }

        return { success: true, error: null };
      } catch (err) {
        console.error('Add habit error:', err);
        return {
          success: false,
          error: err instanceof Error ? err.message : 'Unable to create habit.',
        };
      }
    },
    [habits]
  );

  const deleteHabit = useCallback(
    async (habitId: string) => {
      const prevHabits = habits;
      setHabits((prev) => prev.filter((habit) => habit.id !== habitId));

      const { error: archiveError } = await supabase
        .from('habits')
        .update({ archived: true })
        .eq('id', habitId);

      if (archiveError) {
        console.error('Delete habit error:', archiveError);
        setHabits(prevHabits);
      }
    },
    [habits]
  );

  const setHabitCost = useCallback(
    async (habitId: string, cost: number | null) => {
      const prevHabits = habits;

      setHabits((prev) =>
        prev.map((habit) => (habit.id === habitId ? { ...habit, cost_per_time: cost } : habit))
      );

      const { error: updateError } = await supabase
        .from('habits')
        .update({ cost_per_time: cost })
        .eq('id', habitId);

      if (updateError) {
        console.error('Set habit cost error:', updateError);
        setHabits(prevHabits);
        return false;
      }

      return true;
    },
    [habits]
  );

  const checkIn = useCallback(
    async (habitId: string, occurred: boolean) => {
      const log_date = todayISO();

      setLogs((prev) => [
        ...prev.filter((log) => !(log.habit_id === habitId && log.log_date === log_date)),
        { habit_id: habitId, log_date, occurred },
      ]);

      const { error: upsertError } = await supabase
        .from('habit_logs')
        .upsert({ habit_id: habitId, log_date, occurred }, { onConflict: 'habit_id,log_date' });

      if (upsertError) {
        console.error('Habit check-in error:', upsertError);
        await load();
      }
    },
    [load]
  );

  const ratios = useMemo(() => {
    const map: Record<
      string,
      {
        yesCount: number;
        noCount: number;
        streak: number;
        todayLogged: boolean;
        todayOccurred: boolean;
      }
    > = {};

    const today = todayISO();

    for (const habit of habits) {
      const windowDays = Math.max(1, habit.window_days || 1);
      const cutoff = daysAgoISO(windowDays - 1);

      const windowLogs = logs.filter(
        (log) => log.habit_id === habit.id && log.log_date >= cutoff && log.log_date <= today
      );

      const yesCount = windowLogs.filter((log) => log.occurred).length;
      const noCount = windowLogs.filter((log) => !log.occurred).length;

      let streak = 0;

      for (let i = 0; i < windowDays; i++) {
        const day = daysAgoISO(i);
        const entry = logs.find((log) => log.habit_id === habit.id && log.log_date === day);

        if (!entry || !isGoodDay(habit, entry)) {
          break;
        }

        streak++;
      }

      const todayEntry = logs.find((log) => log.habit_id === habit.id && log.log_date === today);

      map[habit.id] = {
        yesCount,
        noCount,
        streak,
        todayLogged: Boolean(todayEntry),
        todayOccurred: todayEntry?.occurred ?? false,
      };
    }

    return map;
  }, [habits, logs]);

  return {
    habits,
    ratios,
    loading,
    error,
    addHabit,
    checkIn,
    deleteHabit,
    setHabitCost,
    refresh: load,
  };
}

// ---------- UI ----------

export default function HabitTracker() {
  const { habits, ratios, loading, error, addHabit, checkIn, deleteHabit, setHabitCost } =
    useHabitTracker();
  const [showAdd, setShowAdd] = useState(false);

  if (loading) {
    return (
      <div className="habit-tracker habit-tracker--loading">
        <PollyLoading message="Loading your habits…" />
      </div>
    );
  }

  return (
    <div className="habit-tracker">
      {error && (
        <div className="habit-tracker__error">
          <strong>We couldn't load your habits.</strong>
          <span>{error}</span>
        </div>
      )}

      <div className="habit-tracker__top">
        <div>
          <h2 className="habit-tracker__title">Habit Tracker</h2>
          <p className="habit-tracker__subtitle">Keep an eye on the habits you want to change.</p>
        </div>

        <button type="button" className="habit-add-btn" onClick={() => setShowAdd((prev) => !prev)}>
          {showAdd ? 'Cancel' : '+ Add Habit'}
        </button>
      </div>

      {showAdd && <AddHabitForm onAdd={addHabit} onClose={() => setShowAdd(false)} />}

      {habits.length === 0 && !showAdd && (
        <div className="habit-tracker__empty">
          <div className="habit-tracker__empty-title">No habits yet</div>
          <div className="habit-tracker__empty-text">Add your first habit above to start tracking it.</div>
        </div>
      )}

      {habits.length > 0 && (
        <div className="habit-tracker__list">
          {habits.map((habit) => {
            const stat = ratios[habit.id];
            if (!stat) return null;

            return (
              <HabitCard
                key={habit.id}
                habit={habit}
                yesCount={stat.yesCount}
                noCount={stat.noCount}
                streak={stat.streak}
                todayLogged={stat.todayLogged}
                todayOccurred={stat.todayOccurred}
                onCheckIn={(occurred) => checkIn(habit.id, occurred)}
                onDelete={() => deleteHabit(habit.id)}
                onSetCost={(cost) => setHabitCost(habit.id, cost)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------- add habit form ----------

function AddHabitForm({
  onAdd,
  onClose,
}: {
  onAdd: (args: {
    name: string;
    target: HabitTarget;
    colorKey: HabitColor;
    windowDays: number;
  }) => Promise<{ success: boolean; error: string | null }>;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [target, setTarget] = useState<HabitTarget>('decrease');
  const [windowDays, setWindowDays] = useState('30');
  const [colorKey, setColorKey] = useState<HabitColor>('lavender');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsedWindowDays = Number(windowDays);

    if (!name.trim()) {
      setFormError('Please enter a habit name.');
      return;
    }

    if (!Number.isFinite(parsedWindowDays) || parsedWindowDays < 1) {
      setFormError('Tracking window must be at least 1 day.');
      return;
    }

    setSaving(true);

    const result = await onAdd({
      name,
      target,
      colorKey,
      windowDays: parsedWindowDays,
    });

    setSaving(false);

    if (!result.success) {
      setFormError(result.error ?? 'Unable to create this habit.');
      return;
    }

    onClose();
  }

  return (
    <form className="habit-add-form" onSubmit={handleSubmit}>
      <div className="habit-add-form__heading">
        <h3>Create a habit</h3>
        <p>Add something you want to keep track of.</p>
      </div>

      <label className="habit-form-field">
        <span>Habit name</span>
        <input
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="e.g. Drink water"
          autoFocus
        />
      </label>

      <div className="habit-form-row">
        <label className="habit-form-field">
          <span>Direction</span>
          <div className="habit-target-toggle">
            <button
              type="button"
              className={`habit-target-option ${target === 'decrease' ? 'is-active' : ''}`}
              onClick={() => setTarget('decrease')}
            >
              Decrease
            </button>
            <button
              type="button"
              className={`habit-target-option ${target === 'increase' ? 'is-active' : ''}`}
              onClick={() => setTarget('increase')}
            >
              Increase
            </button>
          </div>
        </label>

        <label className="habit-form-field">
          <span>Window</span>
          <select value={windowDays} onChange={(event) => setWindowDays(event.target.value)}>
            <option value="7">7 days</option>
            <option value="14">14 days</option>
            <option value="30">30 days</option>
            <option value="60">60 days</option>
            <option value="90">90 days</option>
          </select>
        </label>
      </div>

      <div className="habit-form-field">
        <span>Color</span>

        <div className="habit-color-picker">
          {(['blush', 'lavender', 'sage', 'honey'] as HabitColor[]).map((color) => (
            <button
              key={color}
              type="button"
              className={`habit-color-option habit-color-option--${color} ${
                colorKey === color ? 'is-active' : ''
              }`}
              onClick={() => setColorKey(color)}
              aria-label={`Choose ${color}`}
              aria-pressed={colorKey === color}
            />
          ))}
        </div>
      </div>

      {formError && <div className="habit-add-form__error">{formError}</div>}

      <div className="habit-add-form__actions">
        <button type="button" className="habit-form-cancel" onClick={onClose} disabled={saving}>
          Cancel
        </button>

        <button type="submit" className="habit-form-save" disabled={saving}>
          {saving ? 'Saving…' : 'Save Habit'}
        </button>
      </div>
    </form>
  );
}

// ---------- habit card ----------

function HabitCard({
  habit,
  yesCount,
  noCount,
  streak,
  todayLogged,
  todayOccurred,
  onCheckIn,
  onDelete,
  onSetCost,
}: {
  habit: Habit;
  yesCount: number;
  noCount: number;
  streak: number;
  todayLogged: boolean;
  todayOccurred: boolean;
  onCheckIn: (occurred: boolean) => void;
  onDelete: () => void;
  onSetCost: (cost: number | null) => Promise<boolean>;
}) {
  const colors = PALETTE[habit.color_key] ?? PALETTE.lavender;
  const finish = Math.max(1, habit.window_days || 1);
  const yesPct = Math.min(100, (yesCount / finish) * 100);
  const noPct = Math.min(100, (noCount / finish) * 100);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [showPredict, setShowPredict] = useState(false);

  // for an "increase" habit, answering Yes is the good choice;
  // for a "decrease" habit, answering No is the good choice
  const goodChoiceIsYes = habit.target === 'increase';

  // the race: whichever answer has more check-ins in the window is leading
  const leader: 'yes' | 'no' | 'tie' =
    yesCount > noCount ? 'yes' : noCount > yesCount ? 'no' : 'tie';

  const yesColor = goodChoiceIsYes ? colors.thriving : colors.struggling;
  const noColor = goodChoiceIsYes ? colors.struggling : colors.thriving;

  const raceSummary =
    yesCount === 0 && noCount === 0
      ? 'No check-ins yet'
      : leader === 'tie'
        ? `Yes and No are tied at ${yesCount}`
        : leader === 'yes'
          ? `Yes is winning, ${yesCount} to ${noCount}`
          : `No is winning, ${noCount} to ${yesCount}`;

  return (
    <div className="habit-card">
      <div className="habit-card__header">
        <div>
          <span className="habit-card__name">{habit.name}</span>
        </div>

        <div className="habit-card__header-right">
          {streak > 0 && <span className="habit-card__streak">{streak}-day streak</span>}

          {confirmingDelete ? (
            <span className="habit-delete-confirm">
              <button type="button" className="habit-delete-confirm__yes" onClick={onDelete}>
                Delete
              </button>
              <button
                type="button"
                className="habit-delete-confirm__no"
                onClick={() => setConfirmingDelete(false)}
              >
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="habit-delete-btn"
              aria-label={`Delete ${habit.name}`}
              onClick={() => setConfirmingDelete(true)}
            >
              ×
            </button>
          )}
        </div>
      </div>

      <div
        className="habit-race"
        role="img"
        aria-label={`${raceSummary} over the last ${habit.window_days} days`}
      >
        {(
          [
            {
              key: 'yes',
              label: 'Yes',
              count: yesCount,
              pct: yesPct,
              color: yesColor,
              racer: '/assets/racingwereham.png',
            },
            {
              key: 'no',
              label: 'No',
              count: noCount,
              pct: noPct,
              color: noColor,
              racer: '/assets/racingnoodle.png',
            },
          ] as const
        ).map((lane) => (
          <div key={lane.key} className="habit-race__lane">
            <span className="habit-race__name">{lane.label}</span>

            <div className="habit-race__track">
              <div className="habit-race__road">
                <div
                  className="habit-race__fill"
                  style={{
                    width: `${lane.pct}%`,
                    background: `linear-gradient(90deg, ${colors.struggling}, ${lane.color})`,
                  }}
                />
                <span className="habit-race__flag" aria-hidden="true">
                  ⚑
                </span>
              </div>

              <img
                className="habit-race__racer"
                src={lane.racer}
                alt=""
                aria-hidden="true"
                draggable={false}
                style={{ left: `calc(${lane.pct}% - ${lane.pct / 100} * 2.9rem)` }}
              />
            </div>

            <span
              className={`habit-race__count ${leader === lane.key ? 'is-leading' : ''}`}
            >
              {lane.count}
            </span>
          </div>
        ))}

        <div className="habit-race__summary">
          {raceSummary} · first to {finish} wins
        </div>
      </div>

      <div className="habit-card__checkin">
        <span className="habit-card__prompt">Did it happen today?</span>

        <button
          type="button"
          className={`habit-btn ${
            todayLogged && !todayOccurred ? (goodChoiceIsYes ? 'is-bad' : 'is-good') : ''
          }`}
          onClick={() => onCheckIn(false)}
        >
          No
        </button>

        <button
          type="button"
          className={`habit-btn ${
            todayLogged && todayOccurred ? (goodChoiceIsYes ? 'is-good' : 'is-bad') : ''
          }`}
          onClick={() => onCheckIn(true)}
        >
          Yes
        </button>

        <button
          type="button"
          className={`habit-btn habit-predict-toggle ${showPredict ? 'is-open' : ''}`}
          aria-expanded={showPredict}
          onClick={() => setShowPredict((prev) => !prev)}
        >
          Predict
        </button>
      </div>

      {showPredict && (
        <PredictPanel
          cost={habit.cost_per_time ?? null}
          yesCount={yesCount}
          noCount={noCount}
          onSetCost={onSetCost}
        />
      )}
    </div>
  );
}

// ---------- predict panel ----------

function PredictPanel({
  cost,
  yesCount,
  noCount,
  onSetCost,
}: {
  cost: number | null;
  yesCount: number;
  noCount: number;
  onSetCost: (cost: number | null) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(cost !== null ? String(cost) : '');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const loggedDays = yesCount + noCount;
  const perDay = loggedDays > 0 ? yesCount / loggedDays : 0;

  async function handleSave() {
    setSaveError(null);

    const trimmed = draft.trim();
    const parsed = trimmed === '' ? null : Number(trimmed);

    if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0)) {
      setSaveError('Enter a cost of 0 or more.');
      return;
    }

    setSaving(true);
    const ok = await onSetCost(parsed);
    setSaving(false);

    if (!ok) {
      setSaveError('Could not save the cost. Try again.');
    }
  }

  return (
    <div className="habit-predict">
      <div className="habit-predict__input-row">
        <label className="habit-form-field habit-predict__field">
          <span>Cost each time it happens</span>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="e.g. 6.50"
          />
        </label>

        <button
          type="button"
          className="habit-form-save habit-predict__save"
          onClick={handleSave}
          disabled={saving}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>

      {saveError && <div className="habit-add-form__error">{saveError}</div>}

      {cost === null ? (
        <p className="habit-predict__note">Enter a cost to see what this habit adds up to.</p>
      ) : loggedDays === 0 ? (
        <p className="habit-predict__note">
          Check in for a few days first so there's a pace to predict from.
        </p>
      ) : (
        <>
          <p className="habit-predict__note">
            It happened on {yesCount} of your last {loggedDays} check-ins, so at this pace this
            habit costs:
          </p>

          <ul className="habit-predict__list">
            {PREDICT_SPANS.map((span) => (
              <li key={span.label} className="habit-predict__row">
                <span className="habit-predict__span">{span.label}</span>
                <span className="habit-predict__amount">
                  {money.format(cost * perDay * span.days)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}