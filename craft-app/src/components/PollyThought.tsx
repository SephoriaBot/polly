import { useMemo } from 'react';

interface Props {
  moodValue?: number;
  trips?: number;
}

const THOUGHTS = [
  'I wonder what little adventure is waiting around the corner.',
  'I found a particularly cozy spot today. I think you would like it.',
  'Even ordinary days can hold the nicest little moments.',
  'I hope we get to make a new memory together soon.',
  'I have been thinking about all the places I still want to see.',
  'Sometimes the best plan is to slow down and enjoy being here.',
  'I wish I could save every lovely little moment in a jar.',
  'I think today deserves a tiny celebration.',
  'I am glad we get to share this little corner of the world.',
  'I wonder what treasure we might find next.',
];

const LOW_MOOD = [
  'It has been a busy stretch. Maybe we can take things one little step at a time.',
  'I think a quiet moment together might be just the thing today.',
  'No need to do everything at once. I am happy just being here with you.',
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
