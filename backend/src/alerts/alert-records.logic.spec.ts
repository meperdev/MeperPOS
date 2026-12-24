import { followFeed, isUnread } from './alert-records.logic';
import type { OrgAlert } from './alerts.types';

const low = (revision: string, members: string[]) =>
  ({ id: 'stock:low', category: 'stock', revision, members }) as OrgAlert;

describe('read marks of a set too large to send (S50.3)', () => {
  const mark = { alertId: 'stock:low', revision: 'r1', members: [] };

  it('compares the revision when the mark names no member', () => {
    expect(isUnread(low('r1', ['a', 'b']), mark)).toBe(false);
    expect(isUnread(low('r2', ['a', 'b', 'c']), mark)).toBe(true);
  });

  it('forgets a mark whose members all left, instead of leaving it empty', () => {
    const read = { alertId: 'stock:low', revision: 'r1', members: ['a'] };

    expect(followFeed([read], [low('r2', ['b'])], new Set())).toEqual({
      solved: [read],
      trimmed: [],
    });
  });
});
