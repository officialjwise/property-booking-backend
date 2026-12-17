import { parseClientFrame } from './realtime-frames';

const ID = '7f1d4f7e-52f0-4d8e-9a6b-0c8f0f7a1b2c';

describe('parseClientFrame', () => {
  it('reads each documented frame', () => {
    expect(parseClientFrame('{"type":"authenticate","accessToken":"a.b.c"}')).toEqual({
      type: 'authenticate',
      accessToken: 'a.b.c',
    });
    expect(parseClientFrame(`{"type":"typing","conversationId":"${ID}"}`)).toEqual({
      type: 'typing',
      conversationId: ID,
    });
  });

  it.each([
    ['not JSON', 'hello'],
    ['an array', '[]'],
    ['null', 'null'],
    ['an unknown type', '{"type":"message","body":"hi"}'],
    ['an inherited name as the type', '{"type":"constructor"}'],
    ['a token that is not a token', '{"type":"authenticate","accessToken":"Bearer a.b.c"}'],
    ['a missing token', '{"type":"authenticate"}'],
    ['an id that is not a UUID', '{"type":"typing","conversationId":"1"}'],
    ['an unknown field', `{"type":"typing","conversationId":"${ID}","body":"hi"}`],
  ])('refuses %s', (_name, text) => {
    expect(parseClientFrame(text)).toBeNull();
  });
});
