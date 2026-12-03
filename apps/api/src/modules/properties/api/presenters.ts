import {
  PropertyType,
  asIsoDateTime,
  type PropertyView,
  type TimeZoneId,
  type UnitView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { fromNumeric } from '../domain/property-model';
import type { PropertyEntity, UnitEntity } from '../infrastructure/property.entities';

const uuid = (value: string): Uuid => value as Uuid;

/**
 * The owning organization's view of a property: an explicit allowlist, never
 * the entity. The precise address, coordinates and the land title reference
 * leave the server only here, to the organization's own members and support
 * staff (PROP-008, INV-D7).
 */
export function presentProperty(property: PropertyEntity): PropertyView {
  const described =
    property.locality !== null && property.administrativeArea !== null && property.country !== null;
  return {
    id: uuid(property.id),
    organizationId: uuid(property.organizationId),
    type: property.type,
    address: described
      ? {
          houseNumber: property.houseNumber,
          streetLine: property.streetLine,
          streetLine2: property.streetLine2,
          locality: property.locality!,
          administrativeArea: property.administrativeArea!,
          postalCode: property.postalCode,
          country: property.country!,
          nationalAddressCode: property.nationalAddressCode,
        }
      : null,
    coordinates:
      property.latitude !== null && property.longitude !== null
        ? { latitude: Number(property.latitude), longitude: Number(property.longitude) }
        : null,
    timeZone: property.timeZone as TimeZoneId | null,
    land:
      property.type === PropertyType.Land
        ? {
            parcelSizeSqm: fromNumeric(property.landParcelSizeSqm),
            boundaryDescription: property.landBoundaryDescription,
            tenure: property.landTenure,
            titleReference: property.landTitleReference,
          }
        : null,
    createdBy: uuid(property.createdBy),
    createdAt: asIsoDateTime(property.createdAt),
    updatedAt: property.updatedAt ? asIsoDateTime(property.updatedAt) : null,
    archivedAt: property.archivedAt ? asIsoDateTime(property.archivedAt) : null,
  };
}

export function presentUnit(unit: UnitEntity): UnitView {
  return {
    id: uuid(unit.id),
    propertyId: uuid(unit.propertyId),
    organizationId: uuid(unit.organizationId),
    reference: unit.reference,
    type: unit.type,
    bedrooms: unit.bedrooms,
    bathrooms: unit.bathrooms,
    floorArea:
      unit.floorArea !== null && unit.floorAreaUnit !== null
        ? { value: Number(unit.floorArea), unit: unit.floorAreaUnit }
        : null,
    floorLevel: unit.floorLevel,
    maxOccupancy: unit.maxOccupancy,
    capacity: unit.capacity,
    createdAt: asIsoDateTime(unit.createdAt),
    updatedAt: asIsoDateTime(unit.updatedAt),
    archivedAt: unit.archivedAt ? asIsoDateTime(unit.archivedAt) : null,
  };
}
