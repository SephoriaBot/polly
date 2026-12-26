import { MOOD_FULL } from '../lib/useMood';

export default function MoodBar({ value }: { value: number }) {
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
        style={{ position: 'relative', height: 18, borderRadius: 999, border: '1.5px solid var(--border)', background: 'var(--surface)', overflow: 'hidden' }}
      >
        {/* The gradient spans the whole bar, so new colors appear as it fills. */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'linear-gradient(90deg, var(--primary), var(--secondary), var(--accent))',
            clipPath: `inset(0 ${100 - value}% 0 0 round 999px)`,
            transition: 'clip-path .4s',
          }}
        />
      </div>
      <div className="row-meta" style={{ textAlign: 'right', marginTop: 4 }}>
        {value} / {MOOD_FULL}
      </div>
    </section>
  );
}