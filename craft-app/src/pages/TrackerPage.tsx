import { useState, useEffect, useMemo } from 'react';
import Icon from '../components/Icon';

import SleepLogForm from '../components/tracker/SleepLogForm';
import PeriodLogForm from '../components/tracker/PeriodLogForm';
import WeightLogForm from '../components/tracker/WeightLogForm';
import CustomLogForm from '../components/tracker/CustomLogForm';
import TrackerChart from '../components/tracker/TrackerChart';
import TrackerOverlap from '../components/tracker/TrackerOverlap';
import HabitTracker from '../components/tracker/HabitTracker';
import CycleCard from '../components/tracker/CycleCard';
import CycleCalendar from '../components/tracker/CycleCalendar';

import { TRACKER_CONFIG } from '../data/trackerConfig';
import type {
  TrackerType,
  TrackerLog,
  CustomTrackerDef,
} from '../types/tracker';

import {
  getTrackerLogsInRange,
  listCustomTrackers,
  addCustomTracker,
  removeCustomTracker,
} from '../lib/trackerApi';

import {
  computeCycleSummary,
  makeDayMarker,
} from '../lib/cyclePredict';

import StitchDivider from '../components/StitchDivider';
import { localDateKey, localDaysAgoKey } from '../lib/dateKey';

function todayISO() {
  return localDateKey();
}

function daysAgoISO(days: number) {
  return localDaysAgoKey(days);
}

function currentMonthKey() {
  return todayISO().slice(0, 7);
}

function shiftMonthKey(monthKey: string, delta: number) {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);

  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function monthRange(monthKey: string) {
  const [y, m] = monthKey.split('-').map(Number);

  const start = `${monthKey}-01`;
  const lastDay = new Date(y, m, 0).getDate();
  const end = `${monthKey}-${String(lastDay).padStart(2, '0')}`;

  return { start, end };
}

function monthLabel(monthKey: string) {
  const [y, m] = monthKey.split('-').map(Number);

  return new Date(y, m - 1, 1).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });
}

type TabType = TrackerType | 'habits' | 'overlap';

export default function TrackerPage({
  initialTab,
}: {
  initialTab?: TabType;
} = {}) {
  const [activeType, setActiveType] = useState<TabType>(
    initialTab ?? 'habits'
  );

  const [date, setDate] = useState(todayISO());
  const [viewMonth, setViewMonth] = useState(currentMonthKey());
  const [refreshKey, setRefreshKey] = useState(0);

  const [periodLogs, setPeriodLogs] = useState<TrackerLog[]>([]);

  const [customTrackers, setCustomTrackers] = useState<CustomTrackerDef[]>(
    []
  );

  const [showAddTracker, setShowAddTracker] = useState(false);
  const [newTrackerLabel, setNewTrackerLabel] = useState('');
  const [newTrackerUnit, setNewTrackerUnit] = useState('');
  const [savingTracker, setSavingTracker] = useState(false);

  /*
   * Load custom trackers.
   */
  useEffect(() => {
    listCustomTrackers()
      .then(setCustomTrackers)
      .catch((e) =>
        console.error('failed to load custom trackers', e)
      );
  }, []);

  /*
   * Add custom tracker.
   */
  async function handleAddTracker() {
    const label = newTrackerLabel.trim();

    if (!label) return;

    setSavingTracker(true);

    try {
      const def = await addCustomTracker(
        label,
        newTrackerUnit.trim()
      );

      setCustomTrackers((prev) => [...prev, def]);
      setActiveType(def.id);

      setNewTrackerLabel('');
      setNewTrackerUnit('');
      setShowAddTracker(false);
    } catch (e) {
      console.error('failed to add custom tracker', e);
    } finally {
      setSavingTracker(false);
    }
  }

  /*
   * Remove custom tracker.
   */
  async function handleRemoveTracker(def: CustomTrackerDef) {
    if (
      !window.confirm(
        `Remove "${def.label}" and all its logged entries? This can't be undone.`
      )
    ) {
      return;
    }

    try {
      await removeCustomTracker(def.id);

      setCustomTrackers((prev) =>
        prev.filter((t) => t.id !== def.id)
      );

      if (activeType === def.id) {
        setActiveType('habits');
      }
    } catch (e) {
      console.error('failed to remove custom tracker', e);
    }
  }

  /*
   * Load a year of period logs — enough history for cycle averages,
   * predictions, and the calendar.
   */
  useEffect(() => {
    getTrackerLogsInRange(
      'period',
      daysAgoISO(365),
      todayISO()
    )
      .then(setPeriodLogs)
      .catch((e) => {
        console.error('failed to load period information', e);
      });
  }, [refreshKey]);

  const cycleSummary = useMemo(
    () => computeCycleSummary(periodLogs, todayISO()),
    [periodLogs]
  );

  const dayMarker = useMemo(
    () => makeDayMarker(cycleSummary, periodLogs, todayISO()),
    [cycleSummary, periodLogs]
  );

  function handleSaved() {
    setRefreshKey((k) => k + 1);
  }

  const activeCustomTracker = customTrackers.find(
    (t) => t.id === activeType
  );

  const isHabits = activeType === 'habits';
  const isOverlap = activeType === 'overlap';

  return (
    <div>
      {/* HABIT TRACKER GETS ITS OWN PAGE/TAB */}
      {isHabits ? (
        <>
          <div
            className="chip-row"
          >
            <button
              className="btn-primary"
              onClick={() => setActiveType('habits')}
            >
              <Icon name="clipboard-check" size={16} />
              Habits
            </button>

            {(Object.keys(TRACKER_CONFIG) as TrackerType[]).map(
              (type) => (
                <button
                  key={type}
                  className="btn-secondary"
                  onClick={() => setActiveType(type)}
                >
                  {TRACKER_CONFIG[type].icon ? (
                    <Icon
                      name={TRACKER_CONFIG[type].icon!}
                      size={16}
                    />
                  ) : (
                    TRACKER_CONFIG[type].emoji
                  )}{' '}
                  {TRACKER_CONFIG[type].label}
                </button>
              )
            )}

            {customTrackers.map((t) => (
              <button
                key={t.id}
                className="btn-secondary"
                onClick={() => setActiveType(t.id)}
              >
                {t.label}
              </button>
            ))}

            <button
              className="btn-secondary"
              onClick={() => setActiveType('overlap')}
            >
              <Icon name="calculator" size={24} />
              Overlap
            </button>

            <button
              className="btn-secondary"
              onClick={() =>
                setShowAddTracker((s) => !s)
              }
            >
              <Icon name="icon-plus" size={24} />
              Add Tracker
            </button>
          </div>

          <StitchDivider />

          {/* HABIT TRACKER */}
          <HabitTracker />
        </>
      ) : (
        <>
          {/* CYCLE CARD — day, phase, next-period prediction, insights */}
          
{activeType === 'period' && (
          <CycleCard
            summary={cycleSummary}
            showEmpty={activeType === 'period'}
          />
)}

          <StitchDivider />

          {/* SELECT TRACKER TYPE */}
          <div
            className="chip-row"
          >
            <button
              className="btn-secondary"
              onClick={() => setActiveType('habits')}
            >
              <Icon name="clipboard-check" size={16} />
              Habits
            </button>

            {(Object.keys(TRACKER_CONFIG) as TrackerType[]).map(
              (type) => (
                <button
                  key={type}
                  className={
                    activeType === type
                      ? 'btn-primary'
                      : 'btn-secondary'
                  }
                  onClick={() => setActiveType(type)}
                >
                  {TRACKER_CONFIG[type].icon ? (
                    <Icon
                      name={TRACKER_CONFIG[type].icon!}
                      size={16}
                    />
                  ) : (
                    TRACKER_CONFIG[type].emoji
                  )}{' '}
                  {TRACKER_CONFIG[type].label}
                </button>
              )
            )}

            {customTrackers.map((t) => (
              <button
                key={t.id}
                className={
                  activeType === t.id
                    ? 'btn-primary'
                    : 'btn-secondary'
                }
                onClick={() => setActiveType(t.id)}
              >
                {t.label}
              </button>
            ))}

            <button
              className={
                activeType === 'overlap'
                  ? 'btn-primary'
                  : 'btn-secondary'
              }
              onClick={() => setActiveType('overlap')}
            >
              <Icon name="calculator" size={24} />
              Overlap
            </button>

            <button
              className="btn-secondary"
              onClick={() =>
                setShowAddTracker((s) => !s)
              }
            >
              <Icon name="icon-plus" size={24} />
              Add Tracker
            </button>
          </div>

          {/* ADD CUSTOM TRACKER */}
          {showAddTracker && (
            <div
              className="card is-spaced"
            >
              <h4>New Custom Tracker</h4>

              <div
                className="hint-text"
              >
                Track anything with a single daily number — water
                intake, pages read, mood score, whatever's useful
                to you.
              </div>

              <div
                className="add-row"
              >
                <input
                  className="form-input w-md"
                  type="text"
                  placeholder="Name (e.g. Water Intake)"
                  value={newTrackerLabel}
                  onChange={(e) =>
                    setNewTrackerLabel(e.target.value)
                  }
                  
                />

                <input
                  className="form-input w-sm"
                  type="text"
                  placeholder="Unit (e.g. cups)"
                  value={newTrackerUnit}
                  onChange={(e) =>
                    setNewTrackerUnit(e.target.value)
                  }
                  
                />

                <button
                  className="btn-primary"
                  onClick={handleAddTracker}
                  disabled={
                    savingTracker ||
                    !newTrackerLabel.trim()
                  }
                >
                  {savingTracker ? 'Adding…' : 'Add'}
                </button>
              </div>
            </div>
          )}

          {/* REMOVE CUSTOM TRACKER */}
          {activeCustomTracker && (
            <div
              className="end-row"
            >
              <button
                className="btn-secondary"
                onClick={() =>
                  handleRemoveTracker(activeCustomTracker)
                }
              >
                <Icon name="icon-trash2" size={24} />
                Remove "{activeCustomTracker.label}"
              </button>
            </div>
          )}

          {/* NORMAL TRACKERS */}
          {!isOverlap && (
            <>
              {activeType === 'period' && (
                <CycleCalendar
                  marker={dayMarker}
                  today={todayISO()}
                  selectedDate={date}
                  onSelectDate={setDate}
                  moods={cycleSummary.moodByPhase}
                />
              )}

              <label className="form-label">Date</label>

              <input
                className="form-input"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                max={todayISO()}
              />

              {activeType === 'sleep' && (
                <SleepLogForm
                  date={date}
                  onSaved={handleSaved}
                />
              )}

              {activeType === 'period' && (
                <PeriodLogForm
                  date={date}
                  onSaved={handleSaved}
                />
              )}

              {activeType === 'weight' && (
                <WeightLogForm
                  date={date}
                  onSaved={handleSaved}
                />
              )}

              {activeCustomTracker && (
                <CustomLogForm
                  type={activeCustomTracker.id}
                  label={activeCustomTracker.label}
                  unit={activeCustomTracker.unit}
                  date={date}
                  onSaved={handleSaved}
                />
              )}

              {/* MONTH NAVIGATION */}
              <div
                className="month-nav"
              >
                <button
                  className="btn-secondary"
                  onClick={() =>
                    setViewMonth((m) =>
                      shiftMonthKey(m, -1)
                    )
                  }
                  aria-label="Previous month"
                >
                  <Icon
                    name="icon-arrowleft"
                    size={14}
                  />
                </button>

                <div
                  className="add-row"
                >
                  <strong>
                    {monthLabel(viewMonth)}
                  </strong>

                  {viewMonth !== currentMonthKey() && (
                    <button
                      className="btn-secondary"
                      onClick={() =>
                        setViewMonth(currentMonthKey())
                      }
                    >
                      This month
                    </button>
                  )}
                </div>

                <button
                  className="btn-secondary"
                  onClick={() =>
                    setViewMonth((m) =>
                      shiftMonthKey(m, 1)
                    )
                  }
                  disabled={
                    viewMonth >= currentMonthKey()
                  }
                  aria-label="Next month"
                >
                  <Icon
                    name="icon-arrowright"
                    size={14}
                  />
                </button>
              </div>

              {/* CHART */}
              <TrackerChart
                key={`${activeType}-${viewMonth}`}
                type={activeType}
                startDate={monthRange(viewMonth).start}
                endDate={monthRange(viewMonth).end}
                refreshKey={refreshKey}
                label={activeCustomTracker?.label}
                unit={activeCustomTracker?.unit}
              />
            </>
          )}

          {/* OVERLAP */}
          {isOverlap && (
            <TrackerOverlap
              refreshKey={refreshKey}
            />
          )}
        </>
      )}
    </div>
  );
}