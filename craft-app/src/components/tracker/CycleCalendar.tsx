import { useState } from 'react';
import Icon from '../Icon';
import type { IconName } from '../Icon';
import { formatDay, parseDay, SHOW_FERTILITY_ESTIMATES, type DayMark, type MoodForecast, type PhaseMood } from '../../lib/cyclePredict';
import './CycleCalendar.css';

interface Props {
  marker: (date: string) => DayMark;
  today: string;
  selectedDate: string;
  onSelectDate: (date: string) => void;
  moods?: MoodForecast;
}

const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const MAX_MONTHS_AHEAD = 3; // predictions are only shown for the next few cycles

function monthKeyOf(date: string) {
  return date.slice(0, 7);
}

function shiftMonth(key: string, delta: number) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function labelFor(day: DayMark, date: string, isToday: boolean) {
  const bits: string[] = [date];
  if (isToday) bits.push('today');
  if (day.period) bits.push('period');
  else if (day.spotting) bits.push('spotting');
  if (day.predictedPeriod) bits.push('predicted period');
  if (day.ovulation) bits.push('estimated ovulation');
  else if (day.fertile) bits.push('estimated fertile window');
  else if (day.phase) bits.push(`${day.phase} phase`);
  return bits.join(', ');
}

const PHASE_NAME: Record<string, string> = {
  menstrual: 'period',
  follicular: 'follicular phase',
  fertile: 'fertile window',
  luteal: 'luteal phase',
};

function moodIcon(avg: number): IconName {
  if (avg >= 2.34) return 'mood-happy';
  if (avg >= 1.67) return 'mood-neutral';
  return 'mood-sad';
}

function windowText(p: PhaseMood, today: string) {
  if (!p.next) return null;
  const range = `${formatDay(p.next.from)} – ${formatDay(p.next.to)}`;
  return p.next.from <= today ? `happening now, through ${formatDay(p.next.to)}` : `next up ${range}`;
}

function MoodBlurb({ moods, today }: { moods: MoodForecast; today: string }) {
  if (moods.totalLogged === 0) {
    return (
      <div className="cyc-mood">
        <div className="cyc-mood-title">
          <Icon name="sparkle-single" size={14} /> Your mood by phase
        </div>
        <div className="hint-text">
          Log your mood each day and Polly will learn which parts of your cycle are your good and bad days.
        </div>
      </div>
    );
  }

  const rough = moods.phases.find((p) => p.group === moods.roughest) ?? null;
  const best = moods.phases.find((p) => p.group === moods.best) ?? null;
  const roughWhen = rough ? windowText(rough, today) : null;

  let summary: string;
  if (rough && best) {
    summary = `Your rougher days tend to land in your ${PHASE_NAME[rough.group]}, and you feel best in your ${PHASE_NAME[best.group]}.`;
  } else if (moods.steady) {
    summary = 'Your mood looks pretty steady across your cycle so far, with no phase standing out.';
  } else {
    summary = 'Keep logging your mood. Polly needs a few more days in each phase to spot a pattern.';
  }

  return (
    <div className="cyc-mood">
      <div className="cyc-mood-title">
        <Icon name="sparkle-single" size={14} /> Your mood by phase
      </div>
      <div className="hint-text">{summary}</div>

      {rough && roughWhen && (
        <div className="cyc-mood-heads-up">
          <Icon name="mood-sad" size={14} /> Heads up: your {PHASE_NAME[rough.group]} is {roughWhen}.
        </div>
      )}

      <div className="cyc-mood-rows">
        {moods.phases.map((p) => (
          <div key={p.group} className={`cyc-mood-row${p.group === moods.roughest ? ' is-rough' : ''}`}>
            <span className="cyc-mood-name">
              {p.avg !== null ? <Icon name={moodIcon(p.avg)} size={16} /> : <span className="cyc-mood-blank" />}
              {p.label}
            </span>
            <span className="cyc-mood-stat">
              {p.avg === null
                ? `need ${Math.max(1, 3 - p.count)} more log${3 - p.count === 1 ? '' : 's'}`
                : `avg ${p.avg.toFixed(1)}/3 · ${p.badCount} bad of ${p.count}`}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function CycleCalendar({ marker, today, selectedDate, onSelectDate, moods }: Props) {
  const thisMonth = monthKeyOf(today);
  const [month, setMonth] = useState(monthKeyOf(selectedDate));

  const [y, m] = month.split('-').map(Number);
  const first = `${month}-01`;
  const lead = parseDay(first).getDay(); // blanks before the 1st (Sunday-first)
  const daysInMonth = new Date(y, m, 0).getDate();

  const cells: (string | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
  ];

  const title = new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const canGoForward = month < shiftMonth(thisMonth, MAX_MONTHS_AHEAD);

  return (
    <div className="card cyc-cal">
      <div className="cyc-head">
        <button
          type="button"
          className="btn-secondary"
          onClick={() => setMonth((k) => shiftMonth(k, -1))}
          aria-label="Previous month"
        >
          <Icon name="icon-arrowleft" size={14} />
        </button>

        <div className="add-row">
          <strong>{title}</strong>
          {month !== thisMonth && (
            <button type="button" className="btn-secondary" onClick={() => setMonth(thisMonth)}>
              Today
            </button>
          )}
        </div>

        <button
          type="button"
          className="btn-secondary"
          onClick={() => setMonth((k) => shiftMonth(k, 1))}
          disabled={!canGoForward}
          aria-label="Next month"
        >
          <Icon name="icon-arrowright" size={14} />
        </button>
      </div>

      <div className="cyc-grid">
        {DOW.map((d, i) => (
          <div key={i} className="cyc-dow">
            {d}
          </div>
        ))}

        {cells.map((date, i) => {
          if (!date) return <div key={`blank-${i}`} />;
          const mark = marker(date);
          const isToday = date === today;
          const isFuture = date > today;
          const classes = [
            'cyc-day',
            mark.period && 'is-period',
            mark.spotting && 'is-spotting',
            mark.predictedPeriod && 'is-predicted',
            mark.ovulation && 'is-ovulation',
            mark.fertile && !mark.ovulation && 'is-fertile',
            mark.phase && !mark.fertile && !mark.ovulation && !mark.predictedPeriod && `is-${mark.phase}`,
            isToday && 'is-today',
            isFuture && 'is-future',
            date === selectedDate && 'is-selected',
          ]
            .filter(Boolean)
            .join(' ');

          return (
            <button
              key={date}
              type="button"
              className={classes}
              disabled={isFuture}
              onClick={() => onSelectDate(date)}
              aria-label={labelFor(mark, date, isToday)}
              aria-pressed={date === selectedDate}
            >
              {Number(date.slice(8))}
              {mark.logged && !mark.period && <span className="cyc-dot" />}
            </button>
          );
        })}
      </div>

      <div className="cyc-legend">
        <span>
          <i className="cyc-swatch is-period" /> Period
        </span>
        <span>
          <i className="cyc-swatch is-predicted" /> Predicted
        </span>
        {SHOW_FERTILITY_ESTIMATES && (
          <>
            <span>
              <i className="cyc-swatch is-fertile" /> Fertile window (est.)
            </span>
            <span>
              <i className="cyc-swatch is-ovulation" /> Ovulation (est.)
            </span>
          </>
        )}
        <span>
          <i className="cyc-swatch is-follicular" /> Follicular
        </span>
        <span>
          <i className="cyc-swatch is-luteal" /> Luteal
        </span>
        <span>
          <i className="cyc-dot" style={{ position: 'static' }} /> Logged
        </span>
      </div>

      {moods && <MoodBlurb moods={moods} today={today} />}
    </div>
  );
}
