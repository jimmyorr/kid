// All player-facing game vocabulary lives here so it can be renamed in one place.
// These are placeholder labels until Jimmy picks the real names.

export const TERMS = {
  title: 'Untitled Long Island game',
  follower: 'follower',
  followers: 'followers',
  court: 'court',
  control: 'control',
  unrest: 'unrest',
  seal: 'seal',
  showdown: 'showdown',
  invasion: 'invasion',
  crowning: 'crowning',
  cards: {
    rally: (faction: string) => `Rally ${faction}`,
    gather: 'Place 3',
    bargain: 'Swap order',
    shift: 'Swap 1-for-1',
    scheme: 'Swap 1-for-2',
  },
  cardHelp: {
    rally: (faction: string) =>
      `Put 2 ${faction} followers into a region bordering ${faction} territory (or ${faction}'s home, while it's still open).`,
    gather: 'Put one follower of each faction from the supply into any open regions.',
    bargain: 'Swap two upcoming showdowns in the order, and seal one of them so it can’t be swapped again.',
    shift: 'Swap one follower in a region with one follower in another region.',
    scheme: 'Swap one follower in a region with two followers in a bordering region.',
  },
};
