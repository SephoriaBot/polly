
import { useState } from 'react';
import Polly from './Polly';
import MoodBar from './MoodBar';
import Postcards from './Postcards';
import PollyThings from './PollyThings';
import PollyInteraction from './PollyInteraction';
import PollyThought from './PollyThought';
import PollyBondCard from './PollyBondCard';
import './PollyPanel.css';

import { useMood } from '../lib/useMood';
import { usePostcards } from '../lib/usePostcards';
import { usePollyBond } from '../lib/usePollyBond';

export default function PollyPanel() {
  const mood = useMood('panel');
  const postcards = usePostcards(mood?.trips);
  const bond = usePollyBond();

  const [reaction, setReaction] = useState<{
    mood: 'love' | 'happy' | 'cheering';
    until: number;
  } | null>(null);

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

  const reactToPolly = (newMood: 'love' | 'happy' | 'cheering') => {
    const until = Date.now() + 2200;

    setReaction({ mood: newMood, until });

    window.setTimeout(() => {
      setReaction(current =>
        current && current.until === until ? null : current
      );
    }, 2300);
  };

  return (
    <div className="page-body polly-panel">
      <header className="polly-panel-header">
        <div>
          <span className="polly-eyebrow">YOUR LITTLE WORLD</span>
          <h1>Polly's Corner</h1>
          <p>A little place for the two of you.</p>
        </div>
      </header>

      <section className="polly-home">
        {!postcards.away && (
          <div className="polly-home-character">
            <Polly
              mood={reaction?.mood ?? happiness}
              size="large"
            />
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

      <section className="polly-daily">
        <div className="polly-section-heading">
          <div>
            <span className="polly-eyebrow">YOUR FRIENDSHIP</span>
            <h2>Growing closer</h2>
          </div>
        </div>

        <PollyBondCard
          bond={bond.bond}
          loading={bond.loading}
        />
      </section>

      <section className="polly-daily">
        <div className="polly-section-heading">
          <div>
            <span className="polly-eyebrow">LITTLE MOMENTS</span>
            <h2>Spend some time together</h2>
          </div>
        </div>

        <PollyThought
          moodValue={mood?.value}
          trips={mood?.trips}
        />

        <PollyInteraction
          today={bond.today}
          saving={bond.saving}
          onInteract={bond.interact}
          onReact={reactToPolly}
        />
      </section>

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
