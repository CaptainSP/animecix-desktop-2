import { describe, expect, it } from 'vitest';
import { vidForEpisode } from '../../src/player-page/features/usePlayerBridge';
import { findActiveSong, safeSongLinks } from '../../src/player-page/features/skipSegments';

describe('vidForEpisode', () => {
  const initial = { id: 'tau-a', vid: '11' };

  it('uses the URL vid until an episode is swapped in', () => {
    expect(vidForEpisode('tau-a', initial, new Map())).toBe('11');
    expect(vidForEpisode(undefined, initial, new Map())).toBeUndefined();
  });

  it('uses the vid changeVideo carried for the episode on screen', () => {
    const switched = new Map<string, string | undefined>([['tau-b', '12']]);
    expect(vidForEpisode('tau-b', initial, switched)).toBe('12');
    // The previous episode keeps its own vid, never the new one.
    expect(vidForEpisode('tau-a', initial, switched)).toBe('11');
  });

  it('reports no vid for an episode it cannot place', () => {
    const switched = new Map<string, string | undefined>([['tau-b', '12']]);
    expect(vidForEpisode('tau-c', initial, switched)).toBeUndefined();
  });
});

describe('song links', () => {
  it('drops non-http(s) URLs', () => {
    const song = safeSongLinks({
      title: 't',
      artist: 'a',
      spotify_url: 'javascript:alert(1)',
      cover_art: 'https://i.scdn.co/image/x',
    });
    expect(song.spotify_url).toBeUndefined();
    expect(song.cover_art).toBe('https://i.scdn.co/image/x');
  });

  it('cleans songs[] entries too', () => {
    const meta = {
      songs: [{ start: 10, end: 20, music: { title: 't', artist: 'a', spotify_url: 'data:text/html,x' } }],
    };
    const song = findActiveSong(meta, 15);
    expect(song?.title).toBe('t');
    expect(song?.spotify_url).toBeUndefined();
  });
});
