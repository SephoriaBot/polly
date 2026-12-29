
import { useState, useEffect } from 'react';
import { upsertTrackerLog, getTrackerLog } from '../../lib/trackerApi';
import type { SleepValue } from '../../types/tracker';

interface Props {
  date: string;
  onSaved?: () => void;
}

export default function SleepLogForm({ date, onSaved }: Props) {
  const [quality, setQuality] = useState<number>(3);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;

    getTrackerLog('sleep', date).then((log) => {
      if (!active || !log) return;
      const v = log.value as SleepValue;
      setQuality(v.quality ?? 3);
    });

    return () => {
      active = false;
    };
  }, [date]);

  async function handleSave() {
    setSaving(true);
    try {
      await upsertTrackerLog('sleep', date, { hours: 0, quality });
      onSaved?.();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="form-panel">
      <div className="card-heading">Sleep — {date}</div>

      <label className="form-label">How was your sleep?</label>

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
        className="btn btn-primary compact-save-btn"
        onClick={handleSave}
        disabled={saving}
      >
        {saving ? 'Saving…' : 'Save'}
      </button>
    </div>
  );
}
