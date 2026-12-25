import { MOOD_FULL } from '../lib/useMood';

export default function MoodBar({ value, trips }: { value: number; trips: number }) {
  const label = value >= 70 ? 'Super happy' : value >= 35 ? 'Happy' : 'Content';

  return (
    <section>
      <div className="section-label">
        Polly's mood
        <span className="section-count">{label}</span>
      </div>
      <div
        role="progressbar"
        aria-label="Polly's mood"
        aria-valuemin={0}
        aria-valuemax={MOOD_FULL}
        aria-valuenow={value}
        style={{ height: 18, borderRadius: 999, border: '2px solid currentColor', overflow: 'hidden' }}
      >
        <div style={{ height: '100%', width: `${value}%`, background: 'currentColor', opacity: 0.6, transition: 'width .4s' }} />
      </div>
      {trips > 0 && (
        <div className="row-meta">
          Bar filled {trips} {trips === 1 ? 'time' : 'times'}
        </div>
      )}
    </section>
  );
}