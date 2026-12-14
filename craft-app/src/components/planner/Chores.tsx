// Chores.tsx
// Tier 1, item 4 (second chain): "Wash bedding → every 2 weeks → due today."
// This is deliberately a different model from daily_task_templates — those
// fire on fixed weekdays; chores here are driven by *time since last done*,
// per the doc: "chores can be based on time since last done, not arbitrary
// recurring schedules." Marking a chore done just stamps last_done_at; due
// status is always derived from that plus interval_days, never stored.
//
// Layout: chores are grouped by category (House work, Cleaning, Shopping,
// Other). Inside each group, due chores come first (most overdue on top),
// then the rest by soonest due. The add form is collapsed behind an
// "Add a chore" button (it opens automatically when there are no chores),
// and Remove / Move-to-category live inside the expanded row.
//
// Needs a `category` text column on the chores table (see the SQL I sent).
// Chores with no category show up under Other.

import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useToast } from '../../hooks/useToast';
import Icon, { type IconName } from '../Icon';
import EmptyState from '../EmptyState';
import checklistImg from '../../assets/illustrations/checklist.png';
import { type Chore as ChoreBase, statusFor } from '../../lib/chores';
import { useCreatureGrowth } from '../../creatures/CreatureGrowthContext';
import ChoreCleaningPlan from './ChoreCleaningPlan';
import { useAuth } from '../../context/AuthContext';
import { completeChoreQuest } from '../../lib/questSystem';
import PollyLoading from '../PollyLoading';

type ChoreCategory = 'housework' | 'cleaning' | 'shopping' | 'other';

interface Chore extends ChoreBase {
  icon: IconName;
  category?: ChoreCategory | null;
}

const CHORE_ICONS: IconName[] = ['cleaning-spray', 'washing-machine', 'sparkle-single', 'icon-trash2', 'clipboard-check'];

const CATEGORIES: { key: ChoreCategory; label: string }[] = [
  { key: 'housework', label: 'House work' },
  { key: 'cleaning', label: 'Cleaning' },
  { key: 'shopping', label: 'Shopping' },
  { key: 'other', label: 'Other' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

function categoryOf(chore: Chore): ChoreCategory {
  return CATEGORIES.some(c => c.key === chore.category) ? (chore.category as ChoreCategory) : 'other';
}

// Timestamp of when a chore is next due. Never-done chores sort first.
function nextDueTime(chore: Chore): number {
  if (!chore.last_done_at) return 0;
  return new Date(chore.last_done_at).getTime() + chore.interval_days * DAY_MS;
}

export default function Chores() {
  const { showToast } = useToast();
  const { notifyGrowth } = useCreatureGrowth();
  const { user } = useAuth();
  const [chores, setChores] = useState<Chore[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [intervalDays, setIntervalDays] = useState('7');
  const [estimatedMinutes, setEstimatedMinutes] = useState('10');
  const [icon, setIcon] = useState<IconName>('cleaning-spray');
  const [category, setCategory] = useState<ChoreCategory>('housework');
  const [adding, setAdding] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [openChoreId, setOpenChoreId] = useState<string | null>(null);

  useEffect(() => { load(); }, []);

  async function load() {
    setLoading(true);
    const { data } = await supabase.from('chores').select('*').order('created_at');
    setChores((data as Chore[]) ?? []);
    setLoading(false);
  }

  async function addChore() {
    const trimmed = name.trim();
    const interval = parseInt(intervalDays, 10);
    const minutes = parseInt(estimatedMinutes, 10) || 10;
    if (!trimmed || !interval || interval < 1) return;
    setAdding(true);
    const { data, error } = await supabase
      .from('chores')
      .insert({ name: trimmed, interval_days: interval, icon, category, last_done_at: null, estimated_minutes: minutes })
      .select()
      .single();
    setAdding(false);
    if (error) { showToast("Couldn't add that chore — try again?", 'error'); return; }
    if (data) setChores(prev => [...prev, data as Chore]);
    setName('');
    setIntervalDays('7');
    setEstimatedMinutes('10');
    setShowAdd(false);
  }

  async function markDone(chore: Chore) {
    const nowIso = new Date().toISOString();
    setChores(prev => prev.map(c => c.id === chore.id ? { ...c, last_done_at: nowIso } : c));
    const { error } = await supabase.from('chores').update({ last_done_at: nowIso }).eq('id', chore.id);
    if (error) { showToast("Couldn't save that — try again?", 'error'); load(); return; }
    showToast(`${chore.name} — nice work! 🧺`);
    notifyGrowth();
    if (user) completeChoreQuest(user.id, chore.id);
  }

  async function changeCategory(chore: Chore, next: ChoreCategory) {
    if (categoryOf(chore) === next) return;
    const previous = chores;
    setChores(prev => prev.map(c => c.id === chore.id ? { ...c, category: next } : c));
    const { error } = await supabase.from('chores').update({ category: next }).eq('id', chore.id);
    if (error) { showToast("Couldn't move that chore — try again?", 'error'); setChores(previous); }
  }

  async function removeChore(id: string) {
    const previous = chores;
    setChores(prev => prev.filter(c => c.id !== id));
    if (openChoreId === id) setOpenChoreId(null);

    const { data, error } = await supabase
      .from('chores')
      .delete()
      .eq('id', id)
      .select();

    if (error) {
      showToast(`Delete error: ${error.message}`, 'error');
      setChores(previous);
      return;
    }
    if (!data || data.length === 0) {
      showToast('Delete matched 0 rows', 'error');
      setChores(previous);
    }
  }

  function toggleOpen(id: string) {
    setOpenChoreId(prev => (prev === id ? null : id));
  }

  const now = new Date();

  // Due chores first (most overdue on top), then the rest by soonest due.
  function sortChores(list: Chore[]): Chore[] {
    return [...list].sort((a, b) => {
      const sa = statusFor(a, now);
      const sb = statusFor(b, now);
      const aDue = sa.tone === 'due';
      const bDue = sb.tone === 'due';
      if (aDue !== bDue) return aDue ? -1 : 1;
      if (aDue && bDue) return sb.overdueDays - sa.overdueDays;
      return nextDueTime(a) - nextDueTime(b);
    });
  }

  function renderRow(chore: Chore) {
    const status = statusFor(chore, now);
    const isOpen = openChoreId === chore.id;
    const isDue = status.tone === 'due';
    const current = categoryOf(chore);
    return (
      <div key={chore.id}>
        <div
          className={`row-item is-clickable${isOpen ? ' is-open' : ''}${isDue ? ' is-due' : ''}`}
          onClick={() => toggleOpen(chore.id)}
        >
          <div className={`panel-icon${isDue ? ' is-due' : ''}`}>
            <Icon name={chore.icon} size={18} />
          </div>
          <div className="row-text">
            <div className="row-title">{chore.name}</div>
            <div className={`row-meta${isDue ? ' is-due' : ''}`}>
              {status.label} · every {chore.interval_days}d · ~{chore.estimated_minutes}min
            </div>
          </div>
          <button
            className="btn btn-primary btn-sm"
            onClick={(e) => { e.stopPropagation(); markDone(chore); }}
          >
            Done
          </button>
        </div>
        {isOpen && (
          <div className="stack">
            <div className="add-row">
              {CATEGORIES.map(c => (
                <button
                  key={c.key}
                  className={`btn btn-sm${current === c.key ? ' btn-primary' : ''}`}
                  onClick={() => changeCategory(chore, c.key)}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <div className="add-row">
              <button className="btn btn-sm" onClick={() => removeChore(chore.id)}>
                Remove chore
              </button>
            </div>
          </div>
        )}
        <ChoreCleaningPlan choreId={chore.id} choreName={chore.name} isOpen={isOpen} />
      </div>
    );
  }

  const formVisible = showAdd || (!loading && chores.length === 0);

  return (
    <div className="card">
      <div className="card-body">
        <div className="section-label">Chores</div>

        {loading ? (
          <PollyLoading message="Loading chores…" />
        ) : chores.length === 0 ? (
          <EmptyState image={checklistImg} message="No chores tracked yet. Add one below — Polly will remind you based on how long it's been, not a fixed schedule." />
        ) : (
          CATEGORIES.map(cat => {
            const inCat = sortChores(chores.filter(c => categoryOf(c) === cat.key));
            if (inCat.length === 0) return null;
            const dueCount = inCat.filter(c => statusFor(c, now).tone === 'due').length;
            return (
              <div key={cat.key}>
                <div className="section-label">
                  {cat.label} ({inCat.length}){dueCount > 0 ? ` · ${dueCount} due` : ''}
                </div>
                <div className="row-list subsection-end">
                  {inCat.map(renderRow)}
                </div>
              </div>
            );
          })
        )}

        {!formVisible ? (
          <button className="btn btn-primary" onClick={() => setShowAdd(true)}>
            Add a chore
          </button>
        ) : (
          <div className="stack">
            <div className="add-row">
              <input
                className="form-input grow"
                placeholder="Chore name (e.g. Wash bedding)…"
                value={name}
                onChange={e => setName(e.target.value)}
              />
              <button
                className="btn btn-primary btn-sm"
                onClick={addChore}
                disabled={adding || !name.trim()}
                aria-label="Add chore"
              >
                <Icon name="icon-plus" size={20} />
              </button>
            </div>
            <div className="add-row">
              {CATEGORIES.map(c => (
                <button
                  key={c.key}
                  className={`btn btn-sm${category === c.key ? ' btn-primary' : ''}`}
                  onClick={() => setCategory(c.key)}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <div className="add-row">
              <span className="inline-label">Every</span>
              <input
                className="form-input num-input"
                type="number"
                min={1}
                value={intervalDays}
                onChange={e => setIntervalDays(e.target.value)}
              />
              <span className="inline-label">days,</span>
              <input
                className="form-input num-input"
                type="number"
                min={1}
                value={estimatedMinutes}
                onChange={e => setEstimatedMinutes(e.target.value)}
              />
              <span className="inline-label">min</span>
            </div>
            <div className="icon-picker">
              {CHORE_ICONS.map(i => (
                <button
                  key={i}
                  className={`icon-choice${icon === i ? ' is-selected' : ''}`}
                  onClick={() => setIcon(i)}
                  aria-label={i}
                >
                  <Icon name={i} size={22} />
                </button>
              ))}
            </div>
            {chores.length > 0 && (
              <button className="btn btn-sm" onClick={() => setShowAdd(false)}>
                Cancel
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}