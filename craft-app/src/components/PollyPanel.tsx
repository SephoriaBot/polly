// Polly's own corner of the app: mood, postcards, closet and keepsakes.
import Polly from './Polly';
import MoodBar from './MoodBar';
import Postcards from './Postcards';
import PollyThings from './PollyThings';
import { useMood } from '../lib/useMood';
import { usePostcards } from '../lib/usePostcards';

export default function PollyPanel() {
  const mood = useMood('panel');
  const postcards = usePostcards(mood?.trips);
  const happiness = !mood || mood.value < 35 ? 'neutral' : mood.value < 70 ? 'happy' : 'cheering';

  return (
    <div className="page-body">
      {!postcards.away && (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <Polly mood={happiness} size="large" />
        </div>
      )}
      {mood && <MoodBar value={mood.value} />}
      <Postcards {...postcards} />
      <PollyThings cards={postcards.cards} away={postcards.away} />
    </div>
  );
}
