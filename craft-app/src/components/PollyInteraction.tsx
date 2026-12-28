import type { PollyInteractionType } from '../lib/usePollyBond';

interface Props {
  today: Record<PollyInteractionType, boolean>;
  saving: PollyInteractionType | null;
  onInteract: (type: PollyInteractionType) => Promise<boolean>;
  onReact: (mood: 'love' | 'happy' | 'cheering') => void;
}

const ACTIVITIES: {
  type: PollyInteractionType;
  title: string;
  reward: string;
  mood: 'love' | 'happy' | 'cheering';
  icon: string;
}[] = [
  {
    type: 'pet',
    title: 'Give Polly a pet',
    reward: '+2 bond',
    mood: 'love',
    icon: '♡',
  },
  {
    type: 'cuddle',
    title: 'Have a cuddle',
    reward: '+3 bond',
    mood: 'happy',
    icon: '☁',
  },
  {
    type: 'play',
    title: 'Play together',
    reward: '+5 bond',
    mood: 'cheering',
    icon: '✧',
  },
];

export default function PollyInteraction({ today, saving, onInteract, onReact }: Props) {
  const handle = async (activity: typeof ACTIVITIES[number]) => {
    const earned = await onInteract(activity.type);
    if (earned) onReact(activity.mood);
  };

  return (
    <section className="polly-feature">
      <div className="polly-feature-heading">
        
        <h2>Spend time with Polly</h2>
        <p>Choose a small gesture to improve your bond.</p>
      </div>

      <div className="polly-activity-list">
        {ACTIVITIES.map(activity => {
          const completed = today[activity.type];
          const busy = saving === activity.type;

          return (
            <button
              className={`polly-activity ${completed ? 'is-complete' : ''}`}
              key={activity.type}
              type="button"
              disabled={completed || saving !== null}
              onClick={() => void handle(activity)}
            >
              <span className="polly-activity-icon" aria-hidden="true">{activity.icon}</span>
              <span className="polly-activity-copy">
                <strong>{activity.title}</strong>
                <small>{completed ? 'Done today.' : activity.description}</small>
              </span>
              <span className="polly-activity-reward">
                {busy ? 'Saving…' : completed ? 'Done ✓' : activity.reward}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
