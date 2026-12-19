// All player-facing game vocabulary lives here so it can be renamed in one place.

export const TERMS = {
  title: (map: string) => `King of ${map}`,
  follower: 'follower',
  court: 'court',
  unrest: 'unrest',
  invasion: 'invasion',
  crowning: 'crowning',
  cards: {
    rally: (faction: string) => `Rally ${faction}`,
    gather: 'Place 3',
    bargain: 'Swap order',
    shift: 'Swap 1-for-1',
    scheme: 'Swap 1-for-2',
    // Advanced variant (names picked by Jimmy, 2026-12-19).
    mimic: 'Mimic',
    exodus: 'Exodus',
    wildcard: 'Wildcard',
    underdog: 'Underdog',
    raid: 'Raid',
    recruit: 'Recruit',
    backlash: 'Backlash',
    exchange: 'Exchange',
    purge: 'Purge',
    turncoat: 'Turncoat',
    sweep: 'Sweep',
    bribe: 'Bribe',
  },
};
