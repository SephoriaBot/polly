
// Polly's own corner of the app: mood, daily moments, postcards, closet and keepsakes.
import Polly from './Polly';
import MoodBar from './MoodBar';
import Postcards from './Postcards';
import PollyThings from './PollyThings';
import './PollyPanel.css';
import { useMood } from '../lib/useMood';
import { usePostcards } from '../lib/usePostcards';

export default function PollyPanel() {
  const mood = useMood('panel');
  const postcards = usePostcards(mood?.trips);

  const happiness =
    !mood || mood.value < 35
      ? 'neutral'
      : mood.value < 70
        ? 'happy'
        : 'cheering';

  const greeting = !mood
    ? "I'm happy you're here!"
    : mood.value < 35
      ? "I've been having a quiet day. Want to spend some time together?"
      : mood.value < 70
        ? "It's nice having you around. What shall we do today?"
        : "I'm so happy you're here! Today feels like a wonderful day!";

  return (
    <div className="page-body polly-panel">

      {/* Page introduction */}
      <header className="polly-panel-header">
        <div>
          <span className="polly-eyebrow">YOUR LITTLE WORLD</span>
          <h1>Polly's Corner</h1>
          <p>A little place for the two of you.</p>
        </div>
      </header>

      {/* Polly's home */}
      <section className="polly-home">
        {!postcards.away && (
          <div className="polly-home-character">
            <Polly mood={happiness} size="large" />
          </div>
        )}

        <div className="polly-home-message">
          <span className="polly-eyebrow">A LITTLE HELLO</span>
          <h2>It's lovely to see you!</h2>
          <p>{greeting}</p>
        </div>

        {mood && (
          <div className="polly-home-mood">
            <MoodBar value={mood.value} />
          </div>
        )}
      </section>

      {/* Daily moments */}
      <section className="polly-daily">
        <div className="polly-section-heading">
          <div>
            <span className="polly-eyebrow">LITTLE MOMENTS</span>
            <h2>Spend some time together</h2>
          </div>
        </div>

        <div className="polly-daily-grid">
          <div className="polly-moment-card">
            <span className="polly-moment-icon">♡</span>
            <h3>Check in</h3>
            <p>See how Polly is feeling today.</p>
          </div>

          <div className="polly-moment-card">
            <span className="polly-moment-icon">✧</span>
            <h3>Little memories</h3>
            <p>Look back on your adventures together.</p>
          </div>
        </div>
      </section>

      {/* Adventures and memories */}
      <section className="polly-section">
        <div className="polly-section-heading">
          <div>
            <span className="polly-eyebrow">FROM THE JOURNEY</span>
            <h2>Postcards & memories</h2>
            <p>Little reminders of places Polly has been.</p>
          </div>
        </div>

        <Postcards {...postcards} />
      </section>

      {/* Closet and keepsakes */}
      <section className="polly-section">
        <div className="polly-section-heading">
          <div>
            <span className="polly-eyebrow">POLLY'S COLLECTION</span>
            <h2>Things Polly loves</h2>
            <p>Outfits, treasures and little keepsakes.</p>
          </div>
        </div>

        <PollyThings
          cards={postcards.cards}
          away={postcards.away}
        />
      </section>

    </div>
  );
}
