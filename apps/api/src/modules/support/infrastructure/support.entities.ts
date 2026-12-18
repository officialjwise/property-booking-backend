import { SupportCaseEntryEntity } from './support-case-entry.entity';
import { SupportCaseEntity } from './support-case.entity';

/** Registered with the data source by name, never by glob. */
export const SUPPORT_ENTITIES = [SupportCaseEntity, SupportCaseEntryEntity] as const;
