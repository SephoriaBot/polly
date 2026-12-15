
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from './AuthContext';

export type PollySpecies = 'wereham' | 'noodle' | 'dragon' | 'bunt' | 'wrendel';

interface EquippedHeadwear {
  id: string;
  assetKey: string;
}

interface EquippedOutfit {
  id: string;
  assetKey: string;
}

interface PollyCompanionContextValue {
  species: PollySpecies;
  loaded: boolean;
  needsChoice: boolean;
  chooseSpecies: (species: PollySpecies) => Promise<void>;
  equippedHeadwear: EquippedHeadwear | null;
  setEquippedHeadwear: (cosmeticId: string | null) => Promise<{ error: string | null }>;
  equippedOutfit: EquippedOutfit | null;
  setEquippedOutfit: (cosmeticId: string | null) => Promise<{ error: string | null }>;
}

export const COMPANION_CACHE_KEY = 'polly:companion-species';

function cacheSpecies(species: PollySpecies) {
  try {
    localStorage.setItem(COMPANION_CACHE_KEY, species);
  } catch {
    /* storage unavailable */
  }
}

const PollyCompanionContext = createContext<PollyCompanionContextValue | undefined>(undefined);

export function PollyCompanionProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();

  const [species, setSpecies] = useState<PollySpecies>('wereham');
  const [loaded, setLoaded] = useState(false);
  const [needsChoice, setNeedsChoice] = useState(false);
  const [equippedHeadwear, setEquippedHeadwearState] = useState<EquippedHeadwear | null>(null);
  const [equippedOutfit, setEquippedOutfitState] = useState<EquippedOutfit | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadCompanion() {
      if (!user) {
        if (!cancelled) {
          setLoaded(false);
          setNeedsChoice(false);
          setEquippedHeadwearState(null);
          setEquippedOutfitState(null);
        }
        return;
      }

      setLoaded(false);

      const { data: rawData, error } = await supabase
        .from('polly_companion')
        .select(
          'species, equipped_headwear_id, equipped_outfit_id, ' +
          'headwear_cosmetic:cosmetics!polly_companion_equipped_headwear_id_fkey(id, asset_key), ' +
          'outfit_cosmetic:cosmetics!polly_companion_equipped_outfit_id_fkey(id, asset_key)'
        )
        .maybeSingle();

      type CosmeticEmbed = { id: string; asset_key: string };

      const data = rawData as unknown as {
        species: string | null;
        headwear_cosmetic: CosmeticEmbed | CosmeticEmbed[] | null;
        outfit_cosmetic: CosmeticEmbed | CosmeticEmbed[] | null;
      } | null;

      if (cancelled) return;

      if (!error && data?.species) {
        setSpecies(data.species as PollySpecies);
        cacheSpecies(data.species as PollySpecies);
        setNeedsChoice(false);

        const headwearCosmetic = Array.isArray(data.headwear_cosmetic)
          ? data.headwear_cosmetic[0]
          : data.headwear_cosmetic;

        const outfitCosmetic = Array.isArray(data.outfit_cosmetic)
          ? data.outfit_cosmetic[0]
          : data.outfit_cosmetic;

        // Enforce one equipped cosmetic when loading saved data.
        if (headwearCosmetic) {
          setEquippedHeadwearState({
            id: headwearCosmetic.id,
            assetKey: headwearCosmetic.asset_key,
          });
          setEquippedOutfitState(null);
        } else if (outfitCosmetic) {
          setEquippedOutfitState({
            id: outfitCosmetic.id,
            assetKey: outfitCosmetic.asset_key,
          });
          setEquippedHeadwearState(null);
        } else {
          setEquippedHeadwearState(null);
          setEquippedOutfitState(null);
        }
      } else {
        setNeedsChoice(true);
        setEquippedHeadwearState(null);
        setEquippedOutfitState(null);
      }

      setLoaded(true);
    }

    loadCompanion();

    return () => {
      cancelled = true;
    };
  }, [user]);

  async function chooseSpecies(next: PollySpecies) {
    setSpecies(next);
    cacheSpecies(next);
    setNeedsChoice(false);

    const { error } = await supabase
      .from('polly_companion')
      .upsert(
        { species: next, chosen_at: new Date().toISOString() },
        { onConflict: 'user_id' }
      );

    if (error) console.error('Failed to save Polly companion choice:', error);
  }

  // Equipping headwear automatically removes any equipped outfit.
  async function setEquippedHeadwear(
    cosmeticId: string | null
  ): Promise<{ error: string | null }> {
    if (!user) return { error: 'Not signed in' };

    const { data, error } = await supabase
      .from('polly_companion')
      .update({
        equipped_headwear_id: cosmeticId,
        equipped_outfit_id: null,
      })
      .eq('user_id', user.id)
      .select('cosmetics:cosmetics!polly_companion_equipped_headwear_id_fkey(id, asset_key)')
      .maybeSingle();

    if (error) {
      console.error('Failed to update equipped headwear:', error);
      return { error: error.message };
    }

    const cosmetic = Array.isArray(data?.cosmetics)
      ? data.cosmetics[0]
      : data?.cosmetics;

    setEquippedHeadwearState(
      cosmetic ? { id: cosmetic.id, assetKey: cosmetic.asset_key } : null
    );
    setEquippedOutfitState(null);

    return { error: null };
  }

  // Equipping an outfit automatically removes any equipped headwear.
  async function setEquippedOutfit(
    cosmeticId: string | null
  ): Promise<{ error: string | null }> {
    if (!user) return { error: 'Not signed in' };

    const { data, error } = await supabase
      .from('polly_companion')
      .update({
        equipped_outfit_id: cosmeticId,
        equipped_headwear_id: null,
      })
      .eq('user_id', user.id)
      .select('cosmetics:cosmetics!polly_companion_equipped_outfit_id_fkey(id, asset_key)')
      .maybeSingle();

    if (error) {
      console.error('Failed to update equipped outfit:', error);
      return { error: error.message };
    }

    const cosmetic = Array.isArray(data?.cosmetics)
      ? data.cosmetics[0]
      : data?.cosmetics;

    setEquippedOutfitState(
      cosmetic ? { id: cosmetic.id, assetKey: cosmetic.asset_key } : null
    );
    setEquippedHeadwearState(null);

    return { error: null };
  }

  return (
    <PollyCompanionContext.Provider
      value={{
        species,
        loaded,
        needsChoice,
        chooseSpecies,
        equippedHeadwear,
        setEquippedHeadwear,
        equippedOutfit,
        setEquippedOutfit,
      }}
    >
      {children}
    </PollyCompanionContext.Provider>
  );
}

export function usePollyCompanion() {
  const ctx = useContext(PollyCompanionContext);

  if (!ctx) {
    throw new Error('usePollyCompanion must be used within a PollyCompanionProvider');
  }

  return ctx;
}
