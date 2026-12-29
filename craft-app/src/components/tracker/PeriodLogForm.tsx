import { useState, useEffect } from 'react';
import { upsertTrackerLog, getTrackerLog, getTrackerLogsInRange } from '../../lib/trackerApi';
import { getMoonPhase, MOON_ICON_BY_PHASE } from '../../lib/almanac';
import { addDays, toEntries, FLOW_OPTIONS, SYMPTOM_OPTIONS } from '../../lib/cyclePredict';
import Icon, { type IconName } from '../Icon';
import type { PeriodValue, FlowLevel } from '../../types/tracker';

interface Props {
  date: string;
  onSaved?: () => void;
}

const MOODS: { value: PeriodValue['mood']; label: string; icon: IconName }[] = [
  { value: 'good', label: 'Good', icon: 'mood-happy' },
  { value: 'ok', label: 'Ok', icon: 'mood-neutral' },
  { value: 'bad', label: 'Bad', icon: 'mood-sad' },
];

export default function PeriodLogForm({ date, onSaved }: Props) {
  const [mood, setMood] = useState<PeriodValue['mood']>('ok');
  const [flow, setFlow] = useState<FlowLevel | null>(null);
  const [symptoms, setSymptoms] = useState<string[]>([]);
  const [bleedingStart, setBleedingStart] = useState(false);
  const [bleedingEnd, setBleedingEnd] = useState(false);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [looksLikeNewPeriod, setLooksLikeNewPeriod] = useState(false);

  const moon = getMoonPhase(new Date(`${date}T12:00:00Z`));

  // Load whatever was already logged for this day (and reset when there's nothing).
  useEffect(() => {
    let active = true;
    setMood('ok');
    setFlow(null);
    setSymptoms([]);
    setBleedingStart(false);
    setBleedingEnd(false);
    setNote('');

    getTrackerLog('period', date).then((log) => {
      if (!active || !log) return;
      const v = (typeof log.value === 'string' ? JSON.parse(log.value) : log.value) as PeriodValue;
      setMood(v.mood ?? 'ok');
      setFlow(v.flow ?? null);
      const loaded = new Set<string>(v.symptoms ?? []);
      if (v.cramping) loaded.add('cramps'); // older entries only had the checkbox
      setSymptoms([...loaded]);
      setBleedingStart(!!v.bleeding_start);
      setBleedingEnd(!!v.bleeding_end);
      setNote(log.note ?? '');
    });
    return () => {
      active = false;
    };
  }, [date]);

  // Smart hint: real flow on a day with no recent period around it probably means a new period.
  useEffect(() => {
    const realFlow = flow === 'light' || flow === 'medium' || flow === 'heavy';
    if (!realFlow || bleedingStart) {
      setLooksLikeNewPeriod(false);
      return;
    }
    let active = true;
    getTrackerLogsInRange('period', addDays(date, -12), addDays(date, -1))
      .then((logs) => {
        if (!active) return;
        const recent = toEntries(logs);
        setLooksLikeNewPeriod(!recent.some((e) => e.flowing));
      })
      .catch(() => {
        if (active) setLooksLikeNewPeriod(false);
      });
    return () => {
      active = false;
    };
  }, [date, flow, bleedingStart]);

  function toggleSymptom(id: string) {
    setSymptoms((prev) => (prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id]));
  }

  async function handleSave() {
    setSaving(true);
    try {
      await upsertTrackerLog(
        'period',
        date,
        {
          mood,
          cramping: symptoms.includes('cramps'),
          bleeding_start: bleedingStart,
          bleeding_end: bleedingEnd,
          flow,
          symptoms,
        },
        note.trim() || null,
      );
      onSaved?.();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="form-panel">
      <div className="card-heading">Cycle — {date}</div>

      <div className="section-label subsection">Mood</div>
      <div className="chip-row">
        {MOODS.map((m) => (
          <button
            key={m.value}
            type="button"
            className={`pill-toggle chip${mood === m.value ? ' is-on' : ''}`}
            onClick={() => setMood(m.value)}
          >
            <Icon name={m.icon} size={16} /> {m.label}
          </button>
        ))}
      </div>

      <div className="section-label subsection">Flow</div>
      <div className="chip-row">
        <button
          type="button"
          className={`pill-toggle chip${flow === null ? ' is-on' : ''}`}
          onClick={() => setFlow(null)}
        >
          None
        </button>
        {FLOW_OPTIONS.map((f) => (
          <button
            key={f.value}
            type="button"
            className={`pill-toggle chip${flow === f.value ? ' is-on' : ''}`}
            onClick={() => setFlow(f.value)}
          >
            {f.label}
          </button>
        ))}
      </div>

      {looksLikeNewPeriod && (
        <div className="hint-text" style={{ marginTop: '0.5rem' }}>
          No bleeding logged in the last couple of weeks — is this the first day of a new period?{' '}
          <button type="button" className="text-btn" onClick={() => setBleedingStart(true)}>
            Mark as period start
          </button>
        </div>
      )}

      <div className="section-label subsection">Symptoms</div>
      <div className="chip-row">
        {SYMPTOM_OPTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`pill-toggle chip${symptoms.includes(s.id) ? ' is-on' : ''}`}
            onClick={() => toggleSymptom(s.id)}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div className="chip-row subsection">
        <button
          type="button"
          className={`pill-toggle chip${bleedingStart ? ' is-on' : ''}`}
          onClick={() => setBleedingStart((v) => !v)}
        >
          <Icon name="heart-medical" size={16} /> Period started today
        </button>
        <button
          type="button"
          className={`pill-toggle chip${bleedingEnd ? ' is-on' : ''}`}
          onClick={() => setBleedingEnd((v) => !v)}
        >
          <Icon name="clipboard-check" size={16} /> Period ended today
        </button>
      </div>

      {(bleedingStart || bleedingEnd) && (
        <div
          style={{
            fontSize: 12,
            color: 'var(--ink-muted)',
            marginTop: '0.4rem',
            display: 'flex',
            alignItems: 'center',
            gap: 4,
          }}
        >
          <Icon name={(MOON_ICON_BY_PHASE[moon.phaseName] ?? 'moon-cloud') as IconName} size={16} />
          {moon.phaseName} · {moon.illuminationPct}% illuminated
        </div>
      )}

      <input
        className="form-input"
        type="text"
        placeholder="Note (optional)"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />

      <button
        className="btn btn-primary compact-save-btn"
        onClick={handleSave}
        disabled={saving}
      >
        {saving ? 'Saving…' : 'Save'}
      </button>
    </div>
  );
}