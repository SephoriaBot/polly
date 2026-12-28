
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
    ? "Well, howdy, night creature! Pull up a velvet hay bale."
    : mood.value < 35
      ? "I'm runnin' on one candle and half a guitar solo. Sit with me a spell?"
      : mood.value < 70
        ? "Evenin', gorgeous. Boots are on, hair's halfway teased. What's the plan?"
        : "YEEHAW, my darling of darkness! Cue the fog machine, we're feelin' fabulous!";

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
      
          <h1>Polly's Corner</h1>
          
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
          
          <h2>You're here!</h2>
          <p>{greeting}</p>
        </div>

        {mood && (
          <div className="polly-home-mood">
            <MoodBar value={mood.value} />
          </div>
        )}
      </section>

      <section className="polly-daily">

        <PollyBondCard
          bond={bond.bond}
          loading={bond.loading}
        />
      </section>

      <section className="polly-daily">
       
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
            <span className="polly-eyebrow">POSTCARDS FROM ADVENTURES</span>
          </div>
        </div>

        <Postcards {...postcards} />
      </section>

      <section className="polly-section">
        <div className="polly-section-heading">
          <div>
            <span className="polly-eyebrow">POLLY'S COLLECTION</span>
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
