import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { CursorPage, PropertyView, UnitView } from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import {
  ArchivePropertyUseCase,
  CreatePropertyUseCase,
  GetPropertyUseCase,
  ListPropertiesUseCase,
  UpdatePropertyUseCase,
} from '../application/property.use-cases';
import {
  ArchiveUnitUseCase,
  CreateUnitUseCase,
  GetUnitUseCase,
  ListUnitsUseCase,
  UpdateUnitUseCase,
} from '../application/unit.use-cases';
import {
  CreatePropertyRequestDto,
  CreateUnitRequestDto,
  PropertyPageDto,
  PropertyViewDto,
  UnitPageDto,
  UnitViewDto,
  UpdatePropertyRequestDto,
  UpdateUnitRequestDto,
  OrganizationPropertiesQueryDto,
} from './property.dto';
import { presentProperty, presentUnit } from './presenters';

const NO_ORGANIZATION = [404, 'No such organization, or you are not a member of it'] as const;
const NO_PROPERTY = [404, 'No such property, or it is not your organization’s'] as const;
const NO_UNIT = [404, 'No such unit, or it is not your organization’s'] as const;
const NOT_EDITOR = [403, 'FORBIDDEN: a member, but not an administrator or agent'] as const;

/** Properties and units: the organization's stock. PROP-001 to PROP-009. */
@ApiTags('Properties')
@ApiSession()
@Controller()
export class PropertiesController {
  constructor(
    private readonly createProperty: CreatePropertyUseCase,
    private readonly updateProperty: UpdatePropertyUseCase,
    private readonly archiveProperty: ArchivePropertyUseCase,
    private readonly getProperty: GetPropertyUseCase,
    private readonly listProperties: ListPropertiesUseCase,
    private readonly createUnit: CreateUnitUseCase,
    private readonly updateUnit: UpdateUnitUseCase,
    private readonly archiveUnit: ArchiveUnitUseCase,
    private readonly getUnit: GetUnitUseCase,
    private readonly listUnits: ListUnitsUseCase,
  ) {}

  @Post('organizations/:organizationId/properties')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Record a property',
    description:
      'Administrators and agents. A single dwelling is made with its one unit. Land details are ' +
      'accepted for land only. Coordinates are stored exactly: more than six decimals is refused. ' +
      'The type cannot change afterwards.',
  })
  @ApiCreatedResponse({ type: PropertyViewDto })
  @ApiErrors(
    NO_ORGANIZATION,
    NOT_EDITOR,
    [409, 'ORGANIZATION_STATE_INVALID when the organization is closed'],
    [422, 'A malformed address, coordinates or time zone, or land details on anything but land'],
  )
  async create(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: CreatePropertyRequestDto,
  ): Promise<PropertyView> {
    return presentProperty(await this.createProperty.execute(subject, organizationId, body));
  }

  @Get('organizations/:organizationId/properties')
  @ApiOperation({
    summary: 'The properties',
    description: 'Not archived. Newest first. Search by any part of the address.',
  })
  @ApiOkResponse({ type: PropertyPageDto })
  @ApiErrors(NO_ORGANIZATION, [
    422,
    'organizationId is not a UUID, a query under two characters, or an invalid cursor or limit',
  ])
  async list(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: OrganizationPropertiesQueryDto,
  ): Promise<CursorPage<PropertyView>> {
    const page = await this.listProperties.execute(subject, organizationId, query);
    return { items: page.items.map(presentProperty), pageInfo: { ...page.pageInfo } };
  }

  @Get('properties/:propertyId')
  @ApiOperation({ summary: 'A property', description: 'Members of its organization, and support.' })
  @ApiOkResponse({ type: PropertyViewDto })
  @ApiErrors(NO_PROPERTY, [422, 'propertyId is not a UUID'])
  async get(
    @CurrentUser() subject: UserSubject,
    @Param('propertyId', uuidParam('propertyId')) propertyId: string,
  ): Promise<PropertyView> {
    return presentProperty(await this.getProperty.execute(subject, propertyId));
  }

  @Patch('properties/:propertyId')
  @ApiOperation({
    summary: 'Change a property',
    description:
      'Administrators and agents. An address change on a property with a published listing writes ' +
      'that listing a revision and returns it to review (PROP-014, PROP-015).',
  })
  @ApiOkResponse({ type: PropertyViewDto })
  @ApiErrors(
    NO_PROPERTY,
    NOT_EDITOR,
    [409, 'The property is archived, or was recorded with its identity only'],
    [422, 'A malformed address, coordinates or time zone, or land details on anything but land'],
  )
  async update(
    @CurrentUser() subject: UserSubject,
    @Param('propertyId', uuidParam('propertyId')) propertyId: string,
    @Body() body: UpdatePropertyRequestDto,
  ): Promise<PropertyView> {
    return presentProperty(await this.updateProperty.execute(subject, propertyId, body));
  }

  @Delete('properties/:propertyId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Archive a property',
    description:
      'Administrators only. Archives, never deletes: the row and its history stay. Its units are ' +
      'archived with it, and any listing it carries is withdrawn. Archiving again changes nothing.',
  })
  @ApiNoContentResponse({ description: 'Archived.' })
  @ApiErrors(NO_PROPERTY, [403, 'FORBIDDEN: a member, but not an administrator'])
  async archive(
    @CurrentUser() subject: UserSubject,
    @Param('propertyId', uuidParam('propertyId')) propertyId: string,
  ): Promise<void> {
    await this.archiveProperty.execute(subject, propertyId);
  }

  @Post('properties/:propertyId/units')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add a unit',
    description:
      'Administrators and agents. Not for a single dwelling, which has its one unit already. ' +
      '`capacity` pools identical units (PROP-007).',
  })
  @ApiCreatedResponse({ type: UnitViewDto })
  @ApiErrors(
    NO_PROPERTY,
    NOT_EDITOR,
    [
      409,
      'The property is archived, a single dwelling, or recorded with its identity only; or the ' +
        'reference is taken',
    ],
    [422, 'A malformed unit'],
  )
  async addUnit(
    @CurrentUser() subject: UserSubject,
    @Param('propertyId', uuidParam('propertyId')) propertyId: string,
    @Body() body: CreateUnitRequestDto,
  ): Promise<UnitView> {
    return presentUnit(await this.createUnit.execute(subject, propertyId, body));
  }

  @Get('properties/:propertyId/units')
  @ApiOperation({ summary: 'A property’s units', description: 'Not archived. Oldest first.' })
  @ApiOkResponse({ type: UnitPageDto })
  @ApiErrors(NO_PROPERTY, [422, 'propertyId is not a UUID, or an invalid cursor or limit'])
  async units(
    @CurrentUser() subject: UserSubject,
    @Param('propertyId', uuidParam('propertyId')) propertyId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<UnitView>> {
    const page = await this.listUnits.execute(subject, propertyId, query);
    return { items: page.items.map(presentUnit), pageInfo: { ...page.pageInfo } };
  }

  @Get('units/:unitId')
  @ApiOperation({ summary: 'A unit' })
  @ApiOkResponse({ type: UnitViewDto })
  @ApiErrors(NO_UNIT, [422, 'unitId is not a UUID'])
  async unit(
    @CurrentUser() subject: UserSubject,
    @Param('unitId', uuidParam('unitId')) unitId: string,
  ): Promise<UnitView> {
    return presentUnit(await this.getUnit.execute(subject, unitId));
  }

  @Patch('units/:unitId')
  @ApiOperation({ summary: 'Change a unit', description: 'Administrators and agents.' })
  @ApiOkResponse({ type: UnitViewDto })
  @ApiErrors(
    NO_UNIT,
    NOT_EDITOR,
    [409, 'The unit is archived, or the reference is taken'],
    [422, 'A malformed unit'],
  )
  async changeUnit(
    @CurrentUser() subject: UserSubject,
    @Param('unitId', uuidParam('unitId')) unitId: string,
    @Body() body: UpdateUnitRequestDto,
  ): Promise<UnitView> {
    return presentUnit(await this.updateUnit.execute(subject, unitId, body));
  }

  @Delete('units/:unitId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Archive a unit',
    description:
      'Administrators and agents. Archives, never deletes; any listing on it is withdrawn. A ' +
      'single dwelling’s unit goes only with the dwelling.',
  })
  @ApiNoContentResponse({ description: 'Archived.' })
  @ApiErrors(NO_UNIT, NOT_EDITOR, [409, 'The unit belongs to a single dwelling'])
  async removeUnit(
    @CurrentUser() subject: UserSubject,
    @Param('unitId', uuidParam('unitId')) unitId: string,
  ): Promise<void> {
    await this.archiveUnit.execute(subject, unitId);
  }
}
