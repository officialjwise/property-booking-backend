import type { IsoDateTime, TimeZoneId, Uuid } from './common/branded';
import type { PropertyType } from './enums';

/**
 * Properties and units. PROP-001 to PROP-009.
 *
 * A property is the physical fact at an address, and it changes rarely. A
 * unit is what inventory and occupancy attach to: a single dwelling is a
 * property with exactly one unit, made with it, so inventory logic has no
 * special case. Nothing is ever hard-deleted through the API: `DELETE`
 * archives, and a property or unit that has carried a listing keeps its row
 * for good. Every path is relative to `/api/v1`.
 *
 * These are the owning organization's views. The precise address, the
 * coordinates and a land title reference appear here and in no public
 * response: the public listing types carry only what a listing's display
 * policy allows.
 */

export const UnitType = {
  Apartment: 'apartment',
  House: 'house',
  Room: 'room',
  Studio: 'studio',
  Shop: 'shop',
  OfficeSuite: 'office_suite',
  Warehouse: 'warehouse',
  Other: 'other',
} as const;
export type UnitType = (typeof UnitType)[keyof typeof UnitType];

/** The unit a floor area is stated in. */
export const AreaUnit = {
  SquareMetre: 'sqm',
  SquareFoot: 'sqft',
} as const;
export type AreaUnit = (typeof AreaUnit)[keyof typeof AreaUnit];

/** How land is held. PROP-008. */
export const LandTenure = {
  Freehold: 'freehold',
  Leasehold: 'leasehold',
  /** Customary land, held under a stool, skin or family. */
  Customary: 'customary',
  State: 'state',
} as const;
export type LandTenure = (typeof LandTenure)[keyof typeof LandTenure];

/** A structured address. PROP-001, PROP-003. */
export interface StructuredAddress {
  /**
   * The house or plot number, held apart from the street so a listing shown
   * "street only" leaves it out (PROP-034).
   */
  readonly houseNumber: string | null;
  /** The street's name, without the number. */
  readonly streetLine: string | null;
  readonly streetLine2: string | null;
  /** Town, city or district. */
  readonly locality: string;
  /** Region, state or province. */
  readonly administrativeArea: string;
  readonly postalCode: string | null;
  /** ISO 3166-1 alpha-2, upper case, for example `GH`. */
  readonly country: string;
  /**
   * The national addressing identifier, where the market uses one: Ghana's
   * digital address code, for example `GA-183-8164`. PROP-003.
   */
  readonly nationalAddressCode: string | null;
}

/**
 * WGS 84 latitude and longitude, at most six decimal places (about 11 cm).
 * Stored exactly as given: more precision than that is refused, never
 * rounded on the way in. PROP-004.
 */
export interface Coordinates {
  readonly latitude: number;
  readonly longitude: number;
}

/** Land only. PROP-008. */
export interface LandDetails {
  /** Square metres, two decimal places at most. */
  readonly parcelSizeSqm: number | null;
  readonly boundaryDescription: string | null;
  readonly tenure: LandTenure | null;
  /**
   * The registered title or deed reference. Shown to the owning
   * organization only: never in a public, partner, search or moderator
   * response (PROP-008, INV-D7).
   */
  readonly titleReference: string | null;
}

export interface FloorArea {
  /** Two decimal places at most. */
  readonly value: number;
  readonly unit: AreaUnit;
}

/** The address as a request gives it. */
export interface StructuredAddressInput {
  /** The house or plot number; needs a street. */
  readonly houseNumber?: string | null;
  /** The street's name, without the number. */
  readonly streetLine?: string | null;
  readonly streetLine2?: string | null;
  readonly locality: string;
  readonly administrativeArea: string;
  readonly postalCode?: string | null;
  readonly country: string;
  readonly nationalAddressCode?: string | null;
}

export interface LandDetailsInput {
  readonly parcelSizeSqm?: number | null;
  readonly boundaryDescription?: string | null;
  readonly tenure?: LandTenure | null;
  readonly titleReference?: string | null;
}

/**
 * `POST /organizations/{organizationId}/properties`. An administrator or
 * agent of the organization records a property it owns. A single dwelling
 * is made with its one unit. `land` is accepted for land only. The type
 * cannot change afterwards.
 */
export interface CreatePropertyRequest {
  readonly type: PropertyType;
  readonly address: StructuredAddressInput;
  readonly coordinates: Coordinates;
  /** IANA time zone of the property, for example `Africa/Accra`. */
  readonly timeZone: string;
  readonly land?: LandDetailsInput;
}

/** `PATCH /properties/{propertyId}`. Anything left out is unchanged. */
export interface UpdatePropertyRequest {
  readonly address?: StructuredAddressInput;
  readonly coordinates?: Coordinates;
  readonly timeZone?: string;
  readonly land?: LandDetailsInput;
}

export interface PropertyView {
  readonly id: Uuid;
  /** The owning organization. */
  readonly organizationId: Uuid;
  /**
   * Null only for a property recorded before the catalogue existed, with its
   * identity alone. Such a property can carry no listing.
   */
  readonly type: PropertyType | null;
  readonly address: StructuredAddress | null;
  readonly coordinates: Coordinates | null;
  readonly timeZone: TimeZoneId | null;
  /** Present for land only. */
  readonly land: LandDetails | null;
  readonly createdBy: Uuid;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime | null;
  /** Set once archived. An archived property takes no new unit or listing. */
  readonly archivedAt: IsoDateTime | null;
}

/**
 * `POST /properties/{propertyId}/units`. Refused for a single dwelling,
 * which has its one unit already, and for an archived property.
 */
export interface CreateUnitRequest {
  /** Unique within the property among units not archived, ignoring case. */
  readonly reference: string;
  readonly type: UnitType;
  readonly bedrooms?: number | null;
  readonly bathrooms?: number | null;
  readonly floorArea?: FloorArea | null;
  /** Ground floor is 0; basements are negative. */
  readonly floorLevel?: number | null;
  /** The most people who may occupy it at once. */
  readonly maxOccupancy?: number | null;
  /**
   * How many identical units this record pools, for example 12 identical
   * standard rooms. A real column, never inferred: inventory depends on it.
   * Defaults to 1. PROP-007.
   */
  readonly capacity?: number;
}

/** `PATCH /units/{unitId}`. Anything left out is unchanged. */
export interface UpdateUnitRequest {
  readonly reference?: string;
  readonly type?: UnitType;
  readonly bedrooms?: number | null;
  readonly bathrooms?: number | null;
  readonly floorArea?: FloorArea | null;
  readonly floorLevel?: number | null;
  readonly maxOccupancy?: number | null;
  readonly capacity?: number;
}

export interface UnitView {
  readonly id: Uuid;
  readonly propertyId: Uuid;
  readonly organizationId: Uuid;
  readonly reference: string;
  readonly type: UnitType;
  readonly bedrooms: number | null;
  readonly bathrooms: number | null;
  readonly floorArea: FloorArea | null;
  readonly floorLevel: number | null;
  readonly maxOccupancy: number | null;
  readonly capacity: number;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly archivedAt: IsoDateTime | null;
}
