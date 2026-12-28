// Shared horizontally scrollable tab bar for focused page sections.
import { useEffect } from 'react';
import Icon, { type IconName } from './Icon';
import { loadSavedTab, saveTab } from '../lib/navMemory';

export interface PageTab<T extends string> {
  key: T;
  label: string;
  icon: IconName;
}

interface PageTabsProps<T extends string> {
  tabs: PageTab<T>[];
  active: T;
  onChange: (key: T) => void;
}

export default function PageTabs<T extends string>({ tabs, active, onChange }: PageTabsProps<T>) {
  const tabKeys = tabs.map(t => t.key as string);
  const tabSetId = tabKeys.join('|');

  // On first mount, jump back to the tab you were last on.
  useEffect(() => {
    const saved = loadSavedTab(tabKeys);
    if (saved && saved !== active) onChange(saved as T);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Remember the tab whenever it changes.
  useEffect(() => {
    saveTab(tabKeys, active);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, tabSetId]);

  return (
    <div className="page-tabs" role="tablist" aria-label="Page sections">
      {tabs.map(tab => {
        const isActive = active === tab.key;
        return (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={isActive}
            className={`page-tab${isActive ? ' is-active' : ''}`}
            onClick={() => onChange(tab.key)}
          >
            <Icon name={tab.icon} size={14} />
            <span>{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}