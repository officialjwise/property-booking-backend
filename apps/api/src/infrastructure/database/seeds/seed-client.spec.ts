import { SeedClient } from './seed-client';

describe('the seed client (PRT-031)', () => {
  it.each(['http://127.0.0.1:41234', 'http://localhost:3000', 'http://[::1]:3000/'])(
    'drives the application it serves itself, at %s',
    (url) => {
      expect(() => new SeedClient(url)).not.toThrow();
    },
  );

  it.each([
    'https://api.bytebeaconenterprise.com',
    'http://10.132.0.2:3000',
    'http://example.test',
  ])('refuses any other server, such as %s', (url) => {
    expect(() => new SeedClient(url)).toThrow(/only its own application on loopback/);
  });
});
