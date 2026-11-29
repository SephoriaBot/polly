import Icon from '../Icon';
import type { IconName } from '../Icon';
import { getMoonPhase, MOON_ICON_BY_PHASE } from '../../lib/almanac';
import { formatDay, type CycleSummary } from '../../lib/cyclePredict';

interface Props {
  summary: CycleSummary;
  /** Show a "get started" card when nothing is logged yet (Cycle tab only). */
  showEmpty?: boolean;
}

function nextPeriodText(s: CycleSummary): string | null {
  if (s.nextStart === null || s.daysUntilNext === null) return null;
  const d = s.daysUntilNext;
  if (d > 1) return `Next period in about ${d} days (${formatDay(s.nextStart)})`;
  if (d === 1) return `Next period expected tomorrow (${formatDay(s.nextStart)})`;
  if (d === 0) return 'Period expected today';
  const late = -d;
  return `Period is ${late} day${late === 1 ? '' : 's'} late (expected ${formatDay(s.nextStart)})`;
}

export default function CycleCard({ summary, showEmpty }: Props) {
  if (summary.lastStart === null || summary.cycleDay === null) {
    if (!showEmpty) return null;
    return (
      <div className="card is-tinted">
        <div>
          <Icon name="flower" size={16} /> Start your cycle
        </div>
        <div className="hint-text">
          Log the first day of your period below (tap “Period started today”) and Polly will start learning your
          cycle and predicting the next one.
        </div>
      </div>
    );
  }

  if (summary.stale) {
    return (
      <div className="card is-tinted">
        <div>
          <Icon name="flower" size={16} /> It's been a while since your last logged period
        </div>
        <div className="hint-text">
          Your last logged start was {formatDay(summary.lastStart)}. If you've had a period since, log its first day
          below and predictions will pick back up.
        </div>
      </div>
    );
  }

  const lastSpan = summary.spans[summary.spans.length - 1];
  const moonStart = getMoonPhase(new Date(`${summary.lastStart}T12:00:00Z`));
  const moonEnd = lastSpan?.end ? getMoonPhase(new Date(`${lastSpan.end}T12:00:00Z`)) : null;
  const next = nextPeriodText(summary);

  return (
    <div className="card is-tinted">
      <div>
        <Icon name="flower" size={16} /> Day {summary.cycleDay} of your cycle
        {summary.periodEnded ? ' · period ended' : ''}
        {summary.phase ? ` · ${summary.phase.label}` : ''}
      </div>
      {summary.phase && <div className="hint-text">{summary.phase.blurb}</div>}

      {next && (
        <div className="meta-row" style={{ fontSize: '0.9rem', color: 'var(--text)' }}>
          <span className="meta-item">
            <Icon name="calendar" size={14} /> {next}
          </span>
        </div>
      )}

      {summary.nextRange && summary.daysUntilNext !== null && summary.daysUntilNext >= 0 && (
        <div className="meta-row">
          <span className="meta-item">
            Likely between {formatDay(summary.nextRange.from)} and {formatDay(summary.nextRange.to)}
          </span>
        </div>
      )}

      {summary.fertile && summary.cycleDay <= summary.cycleLength && (
        <div className="meta-row">
          <span className="meta-item">
            Estimated fertile window: {formatDay(summary.fertile.from)} – {formatDay(summary.fertile.to)}
          </span>
        </div>
      )}

      <div className="meta-row">
        <span className="meta-item">Avg cycle {summary.cycleLength}d</span>
        <span className="meta-item">Avg period {summary.periodLength}d</span>
        {summary.regularity !== 'unknown' && <span className="meta-item">Cycles are {summary.regularity}</span>}
      </div>

      <div className="meta-row">
        <span className="meta-item">
          {summary.cycleCount === 0
            ? 'Using a 28-day estimate until you log another period.'
            : `Based on ${summary.cycleCount} cycle${summary.cycleCount === 1 ? '' : 's'} · ${summary.confidence} confidence`}
        </span>
      </div>

      {summary.insights.length > 0 && (
        <div className="stack" style={{ marginTop: 10 }}>
          {summary.insights.map((line) => (
            <div key={line} className="hint-text">
              <Icon name="sparkle-single" size={14} /> {line}
            </div>
          ))}
        </div>
      )}

      <div className="meta-row">
        <span className="meta-item">
          <Icon name={(MOON_ICON_BY_PHASE[moonStart.phaseName] ?? 'moon-cloud') as IconName} size={14} />
          Started under {moonStart.phaseName} ({moonStart.illuminationPct}%)
        </span>
        {moonEnd && (
          <span className="meta-item">
            <Icon name={(MOON_ICON_BY_PHASE[moonEnd.phaseName] ?? 'moon-cloud') as IconName} size={14} />
            Ended under {moonEnd.phaseName} ({moonEnd.illuminationPct}%)
          </span>
        )}
      </div>

      <div className="hint-text" style={{ marginTop: 8, fontSize: '0.7rem' }}>
        Estimates only — not medical advice or birth control.
      </div>
    </div>
  );
}
