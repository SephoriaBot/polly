import type { PollyBond } from '../lib/usePollyBond';

interface Props {
  bond: PollyBond;
  loading?: boolean;
}

export default function PollyBondCard({ bond, loading = false }: Props) {
  return (
    <section className="polly-bond-card" aria-label="Polly friendship progress">
      <div className="polly-bond-top">
        <div>
          <span className="polly-eyebrow">YOUR FRIENDSHIP</span>
          <h2>{loading ? 'Getting things ready…' : bond.levelName}</h2>
        </div>
        <span className="polly-bond-level">Level {bond.level}</span>
      </div>

      <div
        className="polly-bond-track"
        role="progressbar"
        aria-label="Friendship progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={bond.progress}
      >
        <span style={{ width: `${bond.progress}%` }} />
      </div>

      <p className="polly-bond-caption">
        {loading
          ? 'Your shared moments are on their way.'
          : bond.maxLevel
            ? 'You and Polly are inseparable. What a lovely friendship!'
            : `${bond.pointsToNext} more points until your next friendship level.`}
      </p>
    </section>
  );
}
