import {
  ListingIntent,
  PropertyType,
  UnitType,
  type CreatePropertyRequest,
} from '@officialjwise/property-booking-contracts';
import type { SeedPhoto } from './seed-photos';

/**
 * What the seeded world offers: properties, their units, and a listing of
 * each. Addresses are invented, in real neighbourhoods, so the map has
 * somewhere to put them. Every description says the listing is synthetic.
 *
 * A property is found again by its house number and street, a unit by its
 * reference and a listing by its title. Changing one of those makes a new
 * one on the next run and leaves the old one published, so do not.
 */
export const SEED_ZONE = 'Africa/Accra';

export interface SeedUnit {
  readonly reference: string;
  readonly type: UnitType;
  readonly bedrooms: number;
  readonly bathrooms: number;
  readonly maxOccupancy: number;
  /** How many identical units this is: as many guests may book the same night. */
  readonly capacity: number;
}

export interface SeedOffer {
  readonly property: CreatePropertyRequest;
  /**
   * The unit listed. A single dwelling's one unit is made with it, and takes
   * these details. Null when the listing is of the whole property.
   */
  readonly unit: SeedUnit | null;
  readonly intent: ListingIntent;
  readonly title: string;
  readonly description: string;
  /** Minor units of the Ghana cedi. */
  readonly amountMinor: number;
  readonly basis: 'per_night' | 'per_month' | 'per_annum' | 'total_sale_price';
  /** Short stays only. */
  readonly cleaningMinor?: number;
  readonly photos: readonly SeedPhoto[];
}

const SYNTHETIC = 'Synthetic listing for testing.';

function at(
  type: PropertyType,
  houseNumber: string,
  streetLine: string,
  locality: string,
  administrativeArea: string,
  latitude: number,
  longitude: number,
): CreatePropertyRequest {
  return {
    type,
    address: { houseNumber, streetLine, locality, administrativeArea, country: 'GH' },
    coordinates: { latitude, longitude },
    timeZone: SEED_ZONE,
  };
}

function photo(file: string, caption: string): SeedPhoto {
  return { file, caption };
}

const ACCRA = 'Greater Accra';

const OSU_APARTMENTS = at(
  PropertyType.ApartmentBlock,
  '18',
  'Seed Oxford Crescent',
  'Osu',
  ACCRA,
  5.556,
  -0.182,
);

/** The host's own short stays. `cottage` is the one the guest's reservations are of. */
export const SHORT_STAYS = {
  cottage: {
    property: at(
      PropertyType.SingleDwelling,
      '7',
      'Seed Garden Close',
      'Airport Residential Area',
      ACCRA,
      5.6052,
      -0.1764,
    ),
    unit: {
      reference: 'main',
      type: UnitType.House,
      bedrooms: 2,
      bathrooms: 1,
      maxOccupancy: 4,
      capacity: 1,
    },
    intent: ListingIntent.ShortStay,
    title: 'Garden cottage in Airport Residential, by the night',
    description:
      'A quiet two-bedroom cottage with a shaded garden, ten minutes from the airport. ' +
      `Sleeps four. ${SYNTHETIC}`,
    amountMinor: 650_00,
    basis: 'per_night',
    cleaningMinor: 150_00,
    photos: [
      photo('bungalow-front', 'The cottage from the drive'),
      photo('covered-veranda', 'The covered veranda'),
      photo('bright-bedroom', 'The main bedroom'),
      photo('kitchen-bay-window', 'The kitchen'),
    ],
  },
  osuStudio: {
    property: OSU_APARTMENTS,
    unit: {
      reference: 'Studio',
      type: UnitType.Studio,
      bedrooms: 0,
      bathrooms: 1,
      maxOccupancy: 2,
      capacity: 6,
    },
    intent: ListingIntent.ShortStay,
    title: 'Serviced studio in Osu, near the restaurants',
    description:
      'One of six identical studios in a serviced block, with a desk, a kitchenette and fast ' +
      `internet. Sleeps two. ${SYNTHETIC}`,
    amountMinor: 480_00,
    basis: 'per_night',
    cleaningMinor: 80_00,
    photos: [
      photo('studio-desk-and-bed', 'The studio, with its desk'),
      photo('low-rise-balconies', 'The block from the street'),
      photo('bathroom-basin', 'The bathroom'),
    ],
  },
  osuOneBedroom: {
    property: OSU_APARTMENTS,
    unit: {
      reference: 'One-bedroom',
      type: UnitType.Apartment,
      bedrooms: 1,
      bathrooms: 1,
      maxOccupancy: 3,
      capacity: 2,
    },
    intent: ListingIntent.ShortStay,
    title: 'One-bedroom serviced apartment in Osu with a terrace',
    description:
      'One of two identical apartments on the top floor, each with a sitting room and its own ' +
      `terrace. Sleeps three. ${SYNTHETIC}`,
    amountMinor: 820_00,
    basis: 'per_night',
    cleaningMinor: 120_00,
    photos: [
      photo('suite-sitting-room', 'The sitting room'),
      photo('room-with-terrace', 'The bedroom, opening on the terrace'),
      photo('sunny-balcony', 'The terrace in the afternoon'),
    ],
  },
  labadiRoom: {
    property: at(
      PropertyType.ResidentialBuilding,
      '3',
      'Seed Beach Road',
      'Labadi',
      ACCRA,
      5.562,
      -0.144,
    ),
    unit: {
      reference: 'Garden room',
      type: UnitType.Room,
      bedrooms: 1,
      bathrooms: 1,
      maxOccupancy: 2,
      capacity: 8,
    },
    intent: ListingIntent.ShortStay,
    title: 'Garden room with a shared pool, close to Labadi beach',
    description:
      'One of eight garden rooms around a palm-lined pool, five minutes on foot from the sand. ' +
      `Sleeps two. ${SYNTHETIC}`,
    amountMinor: 560_00,
    basis: 'per_night',
    cleaningMinor: 60_00,
    photos: [
      photo('palm-lined-pool', 'The pool'),
      photo('white-linen-bed', 'A garden room'),
      photo('open-sea-lobby', 'The lobby, open to the sea'),
    ],
  },
  aburiVilla: {
    property: at(
      PropertyType.SingleDwelling,
      '12',
      'Seed Ridge Road',
      'Aburi',
      'Eastern',
      5.848,
      -0.1745,
    ),
    unit: {
      reference: 'main',
      type: UnitType.House,
      bedrooms: 4,
      bathrooms: 3,
      maxOccupancy: 8,
      capacity: 1,
    },
    intent: ListingIntent.ShortStay,
    title: 'Hillside villa in Aburi with a pool and a view',
    description:
      'A whole four-bedroom villa on the ridge, cooler than the city, with a pool deck looking ' +
      `over the valley. Sleeps eight. ${SYNTHETIC}`,
    amountMinor: 2_400_00,
    basis: 'per_night',
    cleaningMinor: 350_00,
    photos: [
      photo('hillside-pool-deck', 'The pool deck'),
      photo('open-kitchen', 'The kitchen'),
      photo('pale-bedroom', 'One of the four bedrooms'),
    ],
  },
  capeCoastRoom: {
    property: at(
      PropertyType.ResidentialBuilding,
      '9',
      'Seed Castle Lane',
      'Cape Coast',
      'Central',
      5.1053,
      -1.2466,
    ),
    unit: {
      reference: 'Courtyard room',
      type: UnitType.Room,
      bedrooms: 1,
      bathrooms: 1,
      maxOccupancy: 2,
      capacity: 4,
    },
    intent: ListingIntent.ShortStay,
    title: 'Courtyard room in Cape Coast, a walk from the castle',
    description:
      'One of four rooms around a walled courtyard with a plunge pool, in the old town. ' +
      `Breakfast on the terrace. Sleeps two. ${SYNTHETIC}`,
    amountMinor: 390_00,
    basis: 'per_night',
    cleaningMinor: 50_00,
    photos: [
      photo('courtyard-pool', 'The courtyard and its pool'),
      photo('timber-bedroom', 'A courtyard room'),
    ],
  },
  kumasiFlat: {
    property: at(
      PropertyType.ApartmentBlock,
      '40',
      'Seed Golden Stool Avenue',
      'Kumasi',
      'Ashanti',
      6.6885,
      -1.6244,
    ),
    unit: {
      reference: 'Two-bedroom',
      type: UnitType.Apartment,
      bedrooms: 2,
      bathrooms: 2,
      maxOccupancy: 5,
      capacity: 3,
    },
    intent: ListingIntent.ShortStay,
    title: 'Two-bedroom city apartment in Kumasi',
    description:
      'One of three identical apartments above the city centre, with parking and a lift. ' +
      `Sleeps five. ${SYNTHETIC}`,
    amountMinor: 700_00,
    basis: 'per_night',
    cleaningMinor: 100_00,
    photos: [
      photo('living-room-blue-sofa', 'The living room'),
      photo('bedroom-brown-wall', 'The main bedroom'),
      photo('apartment-tower', 'The building'),
    ],
  },
} as const satisfies Record<string, SeedOffer>;

/** Listed by the agency, under the host's mandates. */
export const AGENCY_OFFERS = {
  villa: {
    property: at(
      PropertyType.SingleDwelling,
      '21',
      'Seed Palm Avenue',
      'East Legon',
      ACCRA,
      5.6358,
      -0.1608,
    ),
    unit: {
      reference: 'main',
      type: UnitType.House,
      bedrooms: 4,
      bathrooms: 4,
      maxOccupancy: 8,
      capacity: 1,
    },
    intent: ListingIntent.Sale,
    title: 'Four-bedroom villa for sale in East Legon',
    description:
      'A detached four-bedroom villa with a pool and staff quarters, on a walled plot. ' +
      SYNTHETIC,
    amountMinor: 2_850_000_00,
    basis: 'total_sale_price',
    photos: [
      photo('two-storey-house', 'The villa at dusk'),
      photo('white-living-room', 'The living room'),
      photo('open-kitchen', 'The kitchen'),
    ],
  },
  townhouse: {
    property: at(
      PropertyType.SingleDwelling,
      '4',
      'Seed Embassy Lane',
      'Cantonments',
      ACCRA,
      5.5797,
      -0.1702,
    ),
    unit: {
      reference: 'main',
      type: UnitType.House,
      bedrooms: 3,
      bathrooms: 3,
      maxOccupancy: 6,
      capacity: 1,
    },
    intent: ListingIntent.LongTermRent,
    title: 'Three-bedroom townhouse to let in Cantonments',
    description:
      'A furnished three-bedroom townhouse in a gated compound, close to the embassies. ' +
      SYNTHETIC,
    amountMinor: 12_000_00,
    basis: 'per_month',
    photos: [
      photo('modern-block', 'The townhouse from the gate'),
      photo('living-room-blue-sofa', 'The living room'),
      photo('bright-bedroom', 'The main bedroom'),
    ],
  },
  airportPenthouse: {
    property: at(
      PropertyType.ApartmentBlock,
      '1',
      'Seed Runway Street',
      'Airport City',
      ACCRA,
      5.6,
      -0.1752,
    ),
    unit: {
      reference: 'Penthouse',
      type: UnitType.Apartment,
      bedrooms: 3,
      bathrooms: 3,
      maxOccupancy: 6,
      capacity: 1,
    },
    intent: ListingIntent.Sale,
    title: 'Three-bedroom penthouse for sale in Airport City',
    description:
      'The top floor of a managed block, with a lift, backup power and two parking spaces. ' +
      SYNTHETIC,
    amountMinor: 4_100_000_00,
    basis: 'total_sale_price',
    photos: [
      photo('apartment-tower', 'The building'),
      photo('brick-wall-loft', 'The living room'),
      photo('pale-bedroom', 'The main bedroom'),
    ],
  },
  teshieHouse: {
    property: at(
      PropertyType.SingleDwelling,
      '33',
      'Seed Lagoon Drive',
      'Teshie',
      ACCRA,
      5.5832,
      -0.1065,
    ),
    unit: {
      reference: 'main',
      type: UnitType.House,
      bedrooms: 3,
      bathrooms: 2,
      maxOccupancy: 6,
      capacity: 1,
    },
    intent: ListingIntent.Sale,
    title: 'New three-bedroom house for sale in Teshie',
    description:
      'A newly built house on a corner plot near the sea, with solar panels and a borehole. ' +
      SYNTHETIC,
    amountMinor: 1_350_000_00,
    basis: 'total_sale_price',
    photos: [
      photo('modern-roofline', 'The house in the evening'),
      photo('kitchen-bay-window', 'The kitchen'),
      photo('covered-veranda', 'The veranda'),
    ],
  },
  laboneFlat: {
    property: at(
      PropertyType.ApartmentBlock,
      '26',
      'Seed Mango Street',
      'Labone',
      ACCRA,
      5.565,
      -0.1721,
    ),
    unit: {
      reference: 'Flat 2B',
      type: UnitType.Apartment,
      bedrooms: 2,
      bathrooms: 2,
      maxOccupancy: 4,
      capacity: 1,
    },
    intent: ListingIntent.LongTermRent,
    title: 'Two-bedroom flat to let in Labone',
    description:
      'A second-floor flat with a balcony on a quiet street, a short walk from the cafes. ' +
      SYNTHETIC,
    amountMinor: 7_500_00,
    basis: 'per_month',
    photos: [
      photo('blue-balconies', 'The block and its balconies'),
      photo('loft-sitting-room', 'The sitting room'),
      photo('bedroom-brown-wall', 'The main bedroom'),
    ],
  },
  osuLoft: {
    property: at(
      PropertyType.ResidentialBuilding,
      '5',
      'Seed Gallery Walk',
      'Osu',
      ACCRA,
      5.5585,
      -0.1796,
    ),
    unit: {
      reference: 'Loft',
      type: UnitType.Studio,
      bedrooms: 1,
      bathrooms: 1,
      maxOccupancy: 2,
      capacity: 1,
    },
    intent: ListingIntent.LongTermRent,
    title: 'Studio loft to let in Osu',
    description: `A bright loft with tall windows above a gallery, let unfurnished by the year. ${SYNTHETIC}`,
    amountMinor: 54_000_00,
    basis: 'per_annum',
    photos: [photo('white-corner', 'The loft'), photo('brick-wall-loft', 'The living area')],
  },
  ridgeOffice: {
    property: at(PropertyType.Office, '60', 'Seed Ministries Road', 'Ridge', ACCRA, 5.564, -0.196),
    unit: null,
    intent: ListingIntent.CommercialLease,
    title: 'Office floor to lease in Ridge',
    description:
      'A whole fitted floor with glazed meeting rooms and a boardroom over the city, ready to ' +
      `move into. ${SYNTHETIC}`,
    amountMinor: 38_000_00,
    basis: 'per_month',
    photos: [
      photo('boardroom-view', 'The boardroom'),
      photo('office-corridor', 'The meeting rooms'),
      photo('warehouse-windows', 'A corner room'),
    ],
  },
  kumasiOffice: {
    property: at(
      PropertyType.Office,
      '8',
      'Seed Kejetia Road',
      'Kumasi',
      'Ashanti',
      6.6961,
      -1.6181,
    ),
    unit: null,
    intent: ListingIntent.CommercialLease,
    title: 'Open-plan office to lease in central Kumasi',
    description: `An open-plan office for up to twenty people, with a lounge and a meeting room. ${SYNTHETIC}`,
    amountMinor: 14_500_00,
    basis: 'per_month',
    photos: [
      photo('office-lounge', 'The open-plan floor'),
      photo('white-meeting-room', 'The meeting room'),
    ],
  },
} as const satisfies Record<string, SeedOffer>;
