export { AuditModule } from './audit.module';
export { AuditService, type RecordAuditInput } from './application/audit.service';
export { AuditTrail } from './application/audit-trail';
// The entity class is exported as a value, not only a type: the data source
// registry needs the constructor to build TypeORM's metadata.
export { AuditEventEntity } from './infrastructure/audit-event.entity';
export type { AuditActorType } from './infrastructure/audit-event.entity';
