import { useState } from 'react';
import type { Postcard } from '../lib/usePostcards';

interface Props {
  cards: Postcard[];
  away?: Postcard;
  open: (card: Postcard) => void;
}

export default function Postcards({ cards, away, open }: Props) {
  const [showAll, setShowAll] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);

  const home = cards.filter(c => c.note && c !== away);
  const fresh = home.filter(c => !c.opened_at || c.id === openId);
  const shown = showAll ? home : fresh;

  if (!away && home.length === 0) return null;

  return (
    <section>
      <div className="section-head">
        <div className="section-label">Postcards</div>
        {home.length > 0 && (
          <button className="pill-btn" onClick={() => setShowAll(v => !v)}>
            {showAll ? 'Close' : `All (${home.length})`}
          </button>
        )}
      </div>

      {away && (
        <div className="row-meta">
          Polly is off adventuring. Back around{' '}
          {new Date(away.returns_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
        </div>
      )}

      {shown.length > 0 && (
        <div className="row-list">
          {shown.map(c => (
            <button
              key={c.id}
              className="row-item"
              style={{ width: '100%', textAlign: 'left', color: 'inherit', font: 'inherit' }}
              aria-expanded={openId === c.id}
              onClick={() => {
                setOpenId(openId === c.id ? null : c.id);
                open(c);
              }}
            >
              <div className="row-text">
                <div className="row-title">{c.opened_at ? c.place : 'A postcard for you ✉️'}</div>
                {openId === c.id && <div className="row-meta">{c.note}</div>}
                {openId === c.id && c.bonus_label && (
                  <div className="row-meta">Polly also brought you: {c.bonus_label} 🎁</div>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}