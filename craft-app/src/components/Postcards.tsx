// Postcards from Polly's adventures, kept in a scrapbook you can flip through.
import { useState } from 'react';
import type { Postcard } from '../lib/usePostcards';
import { HABITAT_ITEMS } from '../lib/habitatItems';

interface Props {
  cards: Postcard[];
  away?: Postcard;
  open: (card: Postcard) => void;
}

const STAMPS = ['🍄', '🌷', '🌙', '🐚', '🍓', '🦋', '🍂', '⭐', '🐝', '🌈', '🫖', '❄️'];
const TILTS = [-1.5, 1, -0.5, 1.5];

export default function Postcards({ cards, away, open }: Props) {
  const [openId, setOpenId] = useState<number | null>(null);

  // Oldest first, so the book reads like a diary.
  const home = cards.filter(c => c.note && c !== away).sort((a, b) => a.trip - b.trip);
  const fresh = home.filter(c => !c.opened_at);
  const index = home.findIndex(c => c.id === openId);
  const card = index >= 0 ? home[index] : null;

  if (!away && home.length === 0) return null;

  function show(c: Postcard) {
    setOpenId(c.id);
    open(c);
  }

  const keepsake = card ? HABITAT_ITEMS.find(i => `keepsake:${i.key}` === card.bonus_key) : undefined;

  return (
    <section>
      <div className="section-head">
        <div className="section-label">Postcards</div>
        {home.length > 0 && (
          <button className="pill-btn" onClick={() => (card ? setOpenId(null) : show(home[home.length - 1]))}>
            {card ? 'Close' : `Scrapbook (${home.length})`}
          </button>
        )}
      </div>

      {away && (
        <div className="row-meta">
          Polly is off adventuring. Back around{' '}
          {new Date(away.returns_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
        </div>
      )}

      {!card && fresh.length > 0 && (
        <button
          className="row-item"
          style={{ width: '100%', color: 'inherit', font: 'inherit' }}
          onClick={() => show(fresh[0])}
        >
          <span className="row-title">
            {fresh.length === 1 ? 'A postcard for you ✉️' : `${fresh.length} postcards for you ✉️`}
          </span>
        </button>
      )}

      {card && (
        <>
          <article
            style={{
              background: 'var(--surface)',
              border: '1.5px solid var(--border)',
              borderRadius: 14,
              boxShadow: 'var(--shadow)',
              padding: 18,
              margin: '10px 4px',
              minHeight: 220,
              transform: `rotate(${TILTS[card.trip % TILTS.length]}deg)`,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <div style={{ minWidth: 0 }}>
                <div className="row-meta">
                  {new Date(card.returns_at).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })}
                </div>
                <h3 style={{ margin: '4px 0 0' }}>{card.place}</h3>
              </div>
              <div
                aria-hidden="true"
                style={{
                  flexShrink: 0,
                  width: 52,
                  height: 62,
                  display: 'grid',
                  placeItems: 'center',
                  fontSize: 28,
                  border: '3px dashed var(--border)',
                  background: 'var(--blush)',
                }}
              >
                {STAMPS[card.trip % STAMPS.length]}
              </div>
            </div>

            <p style={{ lineHeight: 1.6 }}>{card.note}</p>
            <p className="row-meta">Love, Polly</p>

            {card.bonus_label && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {keepsake && <img src={keepsake.image} alt="" style={{ width: 44, height: 44, objectFit: 'contain' }} />}
                <span className="row-meta">Tucked inside: {card.bonus_label} 🎁</span>
              </div>
            )}
          </article>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <button className="pill-btn" disabled={index === 0} onClick={() => show(home[index - 1])}>‹ Back</button>
            <span className="row-meta">{index + 1} of {home.length}</span>
            <button className="pill-btn" disabled={index === home.length - 1} onClick={() => show(home[index + 1])}>Next ›</button>
          </div>
        </>
      )}
    </section>
  );
}
