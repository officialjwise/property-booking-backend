import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ListFilter, ListSort } from './list-filter';

class Query {
  @ListFilter(['requested', 'confirmed', 'declined'], { example: 'requested' })
  status?: string[];

  @ListSort(['newest', 'arrival_asc'], 'How to order it.')
  sort?: string;
}

const read = (plain: Record<string, unknown>) => {
  const query = plainToInstance(Query, plain);
  return { query, problems: validateSync(query).map((error) => error.property) };
};

describe('ListFilter', () => {
  it.each([
    ['comma-separated', { status: 'requested,confirmed' }, ['requested', 'confirmed']],
    ['repeated', { status: ['requested', 'confirmed'] }, ['requested', 'confirmed']],
    [
      'both at once',
      { status: ['requested,confirmed', 'declined'] },
      ['requested', 'confirmed', 'declined'],
    ],
    ['with spaces and blanks', { status: ' requested , ,confirmed,' }, ['requested', 'confirmed']],
    ['repeating a value', { status: 'requested,requested' }, ['requested']],
    ['one value', { status: 'declined' }, ['declined']],
  ])('reads a filter %s as any of its values', (_how, plain, values) => {
    const { query, problems } = read(plain);
    expect(problems).toEqual([]);
    expect(query.status).toEqual(values);
  });

  it.each([{}, { status: '' }, { status: ',' }, { status: [] }])(
    'reads %j as no filter, as a form with nothing ticked sends it',
    (plain) => {
      const { query, problems } = read(plain);
      expect(problems).toEqual([]);
      expect(query.status).toBeUndefined();
    },
  );

  it.each([{ status: 'requested,lost' }, { status: 'REQUESTED' }, { status: [7] }])(
    'refuses %j, naming the filter',
    (plain) => {
      expect(read(plain).problems).toEqual(['status']);
    },
  );
});

describe('ListSort', () => {
  it('takes one of the orders offered, or none', () => {
    expect(read({ sort: 'arrival_asc' }).problems).toEqual([]);
    expect(read({}).problems).toEqual([]);
  });

  it.each(['cheapest', 'newest,arrival_asc', ''])('refuses %j', (sort) => {
    expect(read({ sort }).problems).toEqual(['sort']);
  });
});
