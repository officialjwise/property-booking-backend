import { ApiProperty } from '@nestjs/swagger';
import {
  PayoutMethod,
  type IsoDateTime,
  type PayoutBeneficiaryView,
  type SetPayoutBeneficiaryRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform } from 'class-transformer';
import { IsIn, IsString, Length, Matches } from 'class-validator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class SetPayoutBeneficiaryRequestDto implements SetPayoutBeneficiaryRequest {
  @ApiProperty({ enum: Object.values(PayoutMethod) })
  @IsIn(Object.values(PayoutMethod))
  method!: PayoutMethod;

  @ApiProperty({ minLength: 2, maxLength: 140, example: 'Coastline Stays Ltd' })
  @Transform(trim)
  @IsString()
  @Length(2, 140)
  accountHolder!: string;

  @ApiProperty({ pattern: '^[A-Za-z0-9_-]{2,32}$', example: 'GCB' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{2,32}$/)
  institutionCode!: string;

  @ApiProperty({
    pattern: '^[0-9]{6,34}$',
    example: '1234567890',
    description:
      'Digits only. Passed to the payment provider, which keeps it. Never returned, never stored here.',
    writeOnly: true,
  })
  @IsString()
  @Matches(/^[0-9]{6,34}$/)
  accountNumber!: string;
}

export class PayoutBeneficiaryViewDto implements PayoutBeneficiaryView {
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: Object.values(PayoutMethod) }) method!: PayoutMethod;
  @ApiProperty() accountHolder!: string;
  @ApiProperty() institutionCode!: string;
  @ApiProperty({ example: '7890', description: 'The account number’s last four digits.' })
  accountEnding!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
  @ApiProperty({
    description:
      'True until a payout verification, with evidence submitted after these details were set, is approved. Nothing is paid out while it is.',
  })
  payoutsSuspended!: boolean;
}
