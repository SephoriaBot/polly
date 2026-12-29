import { useState, useEffect } from 'react';
import { upsertTrackerLog, getTrackerLog } from '../../lib/trackerApi';
import type { SleepValue } from '../../types/tracker';

interface Props {
  date: string; // YYYY-MM-DD
  onSaved?: () => void;
}

export default function SleepLogForm({ date, onSaved }: Props) {
  const [hoursInput, setHoursInput] = useState<string>('7');
  const [quality, setQuality] = useState<number>(3);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    getTrackerLog('sleep', date).then((log) => {
      if (!active || !log) return;
      const v = log.value as SleepValue;
      setHoursInput(v.hours != null ? String(v.hours) : '');
      setQuality(v.quality);
    });
    return () => {
      active = false;
    };
  }, [date]);

  async function handleSave() {
    setSaving(true);
    try {
      const hours = hoursInput === '' ? 0 : Number(hoursInput);
      await upsertTrackerLog('sleep', date, { hours, quality });
      onSaved?.();
    } finally {
      setSaving(false);
    }
  }



  return (
    <div className="form-panel">
      <div className="card-heading">Sleep — {date}</div>

      <label className="form-label">Hours slept</label>
      <input
        className="form-input"
        type="number"
        step={0.5}
        min={0}
        max={24}
        value={hoursInput}
        onChange={(e) => setHoursInput(e.target.value)}
        onBlur={() => {
          if (hoursInput === '') return;
          const n = Number(hoursInput);
          if (Number.isNaN(n)) setHoursInput('0');
          else if (n < 0) setHoursInput('0');
          else if (n > 24) setHoursInput('24');
        }}
      />

      <label className="form-label">Quality</label>
      <div className="action-row">
        {[1, 2, 3, 4, 5].map((q) => (
          <button
            key={q}
            type="button"
            className={`pill-toggle chip${quality === q ? ' is-on' : ''}`}
            onClick={() => setQuality(q)}
          >
            {q}
          </button>
        ))}
      </div>

      <button
        className="btn btn-primary btn-block"
        onClick={handleSave}
        disabled={saving}
      >
        {saving ? 'Saving…' : 'Save'}
      </button>


    </div>
  );
}