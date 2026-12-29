import { useState, useEffect, useMemo } from 'react';
import Icon, { type IconName } from '../components/Icon';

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

  const tabs: { key: TabType; label: string; icon?: IconName }[] = [
    { key: 'habits', label: 'Habits', icon: 'clipboard-check' },
    ...(Object.keys(TRACKER_CONFIG) as TrackerType[]).map((type) => ({
      key: type as TabType,
      label: TRACKER_CONFIG[type].label,
      icon: TRACKER_CONFIG[type].icon,
    })),
    ...customTrackers.map((t) => ({ key: t.id as TabType, label: t.label })),
    { key: 'overlap', label: 'Overlap', icon: 'calculator' },
  ];

  return (
    <div className="page-body">
      {/* SELECT TRACKER TYPE */}
      <div className="chips tracker-chips">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            className={`pill-toggle chip${activeType === tab.key ? ' is-on' : ''}`}
            aria-pressed={activeType === tab.key}
            onClick={() => setActiveType(tab.key)}
          >
            {tab.icon && <Icon name={tab.icon} size={18} />}
            {tab.label}
          </button>
        ))}

        <button
          type="button"
          className="pill-btn chip"
          aria-expanded={showAddTracker}
          onClick={() => setShowAddTracker((s) => !s)}
        >
          <Icon name="icon-plus" size={18} />
          Add tracker
        </button>
      </div>

      {/* ADD CUSTOM TRACKER */}
      {showAddTracker && (
        <div className="form-panel">
          <div className="section-label">New custom tracker</div>
          <div className="muted-text">
            Track anything with a single daily number: water intake, pages read, mood score.
          </div>
          <input
            className="form-input"
            type="text"
            placeholder="Name (e.g. Water Intake)"
            value={newTrackerLabel}
            onChange={(e) => setNewTrackerLabel(e.target.value)}
          />
          <input
            className="form-input"
            type="text"
            placeholder="Unit (e.g. cups)"
            value={newTrackerUnit}
            onChange={(e) => setNewTrackerUnit(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary btn-block"
            onClick={handleAddTracker}
            disabled={savingTracker || !newTrackerLabel.trim()}
          >
            {savingTracker ? 'Adding…' : 'Add'}
          </button>
        </div>
      )}

      {isHabits ? (
        <HabitTracker />
      ) : (
        <>

          {/* REMOVE CUSTOM TRACKER */}
          {activeCustomTracker && (
            <div
              className="end-row"
            >
              <button
                className="text-btn chip"
                onClick={() =>
                  handleRemoveTracker(activeCustomTracker)
                }
              >
                <Icon name="icon-trash2" size={18} />
                Remove "{activeCustomTracker.label}"
              </button>
            </div>
          )}

          {/* NORMAL TRACKERS */}
          {!isOverlap && (
            <>
              

              <label className="stack">
                <span className="section-label">Date</span>
                <input
                className="form-input"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                max={todayISO()}
              />
              </label>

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

              {activeType === 'period' && (
                <CycleCalendar
                  marker={dayMarker}
                  today={todayISO()}
                  selectedDate={date}
                  onSelectDate={setDate}
                  moods={cycleSummary.moodByPhase}
                />
              )}

              {activeType === 'period' && <CycleCard summary={cycleSummary} showEmpty />}

              {/* MONTH NAVIGATION */}
              <div
                className="month-nav"
              >
                <button
                  className="pill-btn"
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
                      className="text-btn"
                      onClick={() =>
                        setViewMonth(currentMonthKey())
                      }
                    >
                      This month
                    </button>
                  )}
                </div>

                <button
                  className="pill-btn"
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