import { useState } from 'react';
import Icon from '../Icon';
import { parseDay, SHOW_FERTILITY_ESTIMATES, type DayMark } from '../../lib/cyclePredict';
import './CycleCalendar.css';

interface Props {
  marker: (date: string) => DayMark;
  today: string;
  selectedDate: string;
  onSelectDate: (date: string) => void;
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

export default function CycleCalendar({ marker, today, selectedDate, onSelectDate }: Props) {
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
    </div>
  );
}
