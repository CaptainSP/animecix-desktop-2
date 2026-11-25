import React, { useRef, useEffect } from 'react';
import type { LibraryGroup } from '../types';
import { AnimePosterCard } from './AnimePosterCard';
import { EpisodeListExpand } from './EpisodeListExpand';

interface Props {
  groups: LibraryGroup[];
  expandedKey: string | null;
  onCardClick: (key: string) => void;
  onDeleteEpisode: (episodeId: string, source: 'download' | 'cache') => void;
}

export function AnimeGrid({ groups, expandedKey, onCardClick, onDeleteEpisode }: Props) {
  const gridRef = useRef<HTMLDivElement>(null);
  const colCount = useColumnCount(gridRef);
  const expanded = groups.find((g) => g.key === expandedKey) ?? null;

  const items: React.ReactNode[] = [];

  groups.forEach((group, idx) => {
    items.push(
      <AnimePosterCard
        key={group.key}
        group={group}
        isExpanded={expandedKey === group.key}
        onClick={() => onCardClick(group.key)}
      />
    );

    // Insert expand panel after the last card in the current row
    const isLastInRow = (idx + 1) % colCount === 0 || idx === groups.length - 1;
    const rowContainsExpanded = expanded != null && (() => {
      const rowStart = Math.floor(idx / colCount) * colCount;
      const rowEnd = Math.min(rowStart + colCount, groups.length);
      return groups.slice(rowStart, rowEnd).some((g) => g.key === expanded.key);
    })();

    if (isLastInRow && rowContainsExpanded && expanded) {
      items.push(
        <EpisodeListExpand
          key={`expand-${expanded.key}`}
          group={expanded}
          onDeleteEpisode={onDeleteEpisode}
        />
      );
    }
  });

  return (
    <div
      ref={gridRef}
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))',
        gap: 16,
      }}
    >
      {items}
    </div>
  );
}

function useColumnCount(ref: React.RefObject<HTMLDivElement | null>): number {
  const [cols, setCols] = React.useState(4);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const update = () => {
      const width = el.clientWidth;
      const minCol = 160 + 16; // minmax + gap
      setCols(Math.max(1, Math.floor((width + 16) / minCol)));
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return cols;
}
