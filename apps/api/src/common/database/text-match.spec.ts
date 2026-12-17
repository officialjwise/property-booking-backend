import { containing, startingWith } from './text-match';

describe('patterns for text a person typed', () => {
  it('takes the wildcards literally', () => {
    expect(containing('50%_a\\b')).toBe('%50\\%\\_a\\\\b%');
    expect(startingWith('VP2Z')).toBe('VP2Z%');
  });
});
