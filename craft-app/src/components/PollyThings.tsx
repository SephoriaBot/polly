// The closet and the keepsake shelf, tucked behind two buttons on the home page.
import { useState } from 'react';
import Closet from './Closet';
import { HABITAT_ITEMS } from '../lib/habitatItems';
import type { Postcard } from '../lib/usePostcards';

export default function PollyThings({ cards, away }: { cards: Postcard[]; away?: Postcard }) {
  const [open, setOpen] = useState<'closet' | 'shelf' | null>(null);

  const keepsakes = cards
    .filter(c => c.note && c !== away && c.bonus_key?.startsWith('keepsake:'))
    .flatMap(c => HABITAT_ITEMS.filter(i => `keepsake:${i.key}` === c.bonus_key));

  return (
    <section>
      <div className="form-actions">
        <button className="pill-btn" aria-expanded={open === 'closet'} onClick={() => setOpen(open === 'closet' ? null : 'closet')}>
          Closet
        </button>
        <button className="pill-btn" aria-expanded={open === 'shelf'} onClick={() => setOpen(open === 'shelf' ? null : 'shelf')}>
          Keepsakes
        </button>
      </div>

      {open === 'closet' && <Closet />}

      {open === 'shelf' && (keepsakes.length === 0 ? (
        <div className="row-meta">The shelf is empty for now. Polly may bring something back.</div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(80px, 1fr))', gap: 12, marginTop: 12 }}>
          {keepsakes.map(k => (
            <figure key={k.key} style={{ margin: 0, textAlign: 'center' }}>
              <img src={k.image} alt="" style={{ width: '100%', aspectRatio: '1', objectFit: 'contain' }} />
              <figcaption className="row-meta">{k.label}</figcaption>
            </figure>
          ))}
        </div>
      ))}
    </section>
  );
}