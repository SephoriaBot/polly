import { useMemo } from 'react';

interface Props {
  moodValue?: number;
  trips?: number;
}

const THOUGHTS = [
  'Howdy, creature of the night. Tease that hair and wrangle your day.',
  'Sun’s up, which is rude. Grab your shades and your boots, sugar fangs.',
  'Yeehaw, my little bat. Those chores ain’t gonna lasso themselves.',
  'You’ve got rhinestones in your soul and a grocery list in your pocket. Ride.',
  'Hydrate, partner. Even the undead can’t live on coffee and eyeliner.',
  'One task down! Cue the fog machine and fire up the guitar solo.',
  'This ain’t my first rodeo. It is my four hundredth, and I still wear fringe.',
  'Saddle up, gorgeous. We ride at dusk, or after a snack. Probably the snack.',
  'Your to-do list is a wild bronco. Hang on for eight seconds and see.',
  'Rest up, midnight cowpoke. Even legends nap in a velvet-lined bunk.',
  'Spurs on, cape fluffed, bills paid. Nobody has ever been this powerful.',
  'Be kind out there. Real outlaws return the shopping cart.',
];

const LOW_MOOD = [
  'Rough night on the range, darlin’? Park your boots. I’ll keep the candles lit.',
  'No big solos today. A little water, a little food, and a soft place to land.',
  'Even glam vampires have flat-hair days. You’re still welcome at my campfire.',
  'Pick one tiny thing, partner. The rest of the herd can wait.',
];

export default function PollyThought({ moodValue = 50, trips = 0 }: Props) {
  const thought = useMemo(() => {
    const date = new Date();
    const day = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    const source = moodValue < 35 ? LOW_MOOD : THOUGHTS;
    const seed = [...day].reduce((total, char) => total + char.charCodeAt(0), trips * 7);
    return source[seed % source.length];
  }, [moodValue, trips]);

  return (
    <section className="polly-thought-card">
      <span className="polly-thought-star" aria-hidden="true">✧</span>
      <div>
        <span className="polly-eyebrow">A THOUGHT FROM POLLY</span>
        <p>{thought}</p>
      </div>
    </section>
  );
}