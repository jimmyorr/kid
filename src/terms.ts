// All player-facing game vocabulary lives here so it can be renamed in one place.
// These are placeholder labels until Jimmy picks the real names.

export const TERMS = {
  title: (map: string) => `King of ${map}`,
  follower: 'follower',
  followers: 'followers',
  court: 'court',
  control: 'control',
  unrest: 'unrest',
  seal: 'seal',
  invasion: 'invasion',
  crowning: 'crowning',
  cards: {
    rally: (faction: string) => `Rally ${faction}`,
    gather: 'Place 3',
    bargain: 'Swap order',
    shift: 'Swap 1-for-1',
    scheme: 'Swap 1-for-2',
  },
  /** One-line card text shown on the card; the full text is the hover title. */
  cardShort: {
    rally: (faction: string) => `Add 2 ${faction} next to ${faction}'s home or regions.`,
    gather: 'Add 1 of each faction anywhere.',
    bargain: 'Swap two regions in the order, seal one.',
    shift: 'Swap 1 follower for 1 elsewhere.',
    scheme: 'Swap 1 follower for 2 next door.',
  },
  cardHelp: {
    rally: (faction: string) =>
      `Put 2 ${faction} followers into an open region that borders a region ${faction} controls, or borders ${faction}'s home while the home is still open.`,
    gather: 'Put one follower of each faction from the supply into any open regions.',
    bargain: 'Swap two upcoming regions in the order, and seal one of them so it can’t be swapped again.',
    shift: 'Swap one follower in a region with one follower in another region.',
    scheme: 'Swap one follower in a region with two followers in a bordering region.',
  },
};
