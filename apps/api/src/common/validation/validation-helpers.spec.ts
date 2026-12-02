import { ErrorCode } from '@officialjwise/property-booking-contracts';
import { enumParam } from './enum.pipe';
import { requireExactlyOne } from './exactly-one';

describe('requireExactlyOne', () => {
  interface Proof {
    code?: string;
    recoveryCode?: string;
  }
  const fields = ['code', 'recoveryCode'] as const;
  const check = (body: Proof) => () => requireExactlyOne(body, fields);

  it('accepts exactly one present field', () => {
    expect(check({ code: '123456' })).not.toThrow();
    expect(check({ recoveryCode: 'K7QM-2W9D-XH4C-9RTA-M3PZ-6VEN' })).not.toThrow();
  });

  it.each([{}, { code: '123456', recoveryCode: 'K7QM-2W9D-XH4C-9RTA-M3PZ-6VEN' }])(
    'refuses %j as a validation failure naming the alternatives',
    (body: Proof) => {
      expect(check(body)).toThrow(
        expect.objectContaining({
          code: ErrorCode.VALIDATION_FAILED,
          details: [expect.objectContaining({ field: 'code|recoveryCode', rule: 'exactlyOne' })],
        }),
      );
    },
  );
});

describe('enumParam', () => {
  const pipe = enumParam('role', ['moderator', 'analyst'] as const);

  it('passes a listed value through', () => {
    expect(pipe.transform('analyst', { type: 'param' })).toBe('analyst');
  });

  it.each(['superuser', '', 'Moderator'])('refuses %j', (value) => {
    expect(() => pipe.transform(value, { type: 'param' })).toThrow(
      expect.objectContaining({
        code: ErrorCode.VALIDATION_FAILED,
        details: [expect.objectContaining({ field: 'role', rule: 'enum' })],
      }),
    );
  });
});
