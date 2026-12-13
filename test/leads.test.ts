import { describe, expect, it } from 'vitest';
import { courtLeads } from '../src/ui/leads';

describe('courtLeads', () => {
  it('marks outright and tied leads, and never zero', () => {
    const leads = courtLeads([
      [2, 1, 0],
      [2, 0, 0],
      [0, 3, 0],
    ]);
    expect(leads[0]).toEqual([{ faction: 0, tied: true }]);
    expect(leads[1]).toEqual([{ faction: 0, tied: true }]);
    expect(leads[2]).toEqual([{ faction: 1, tied: false }]);
  });
});
