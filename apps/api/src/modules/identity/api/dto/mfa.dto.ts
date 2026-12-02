import { ApiProperty } from '@nestjs/swagger';
import {
  MfaFactorStatus,
  MfaFactorType,
  type CursorPage,
  type IsoDateTime,
  type MfaFactorActivationRequest,
  type MfaFactorActivationResponse,
  type MfaFactorView,
  type RecoveryCodesResponse,
  type TotpEnrolmentResponse,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { PageInfoDto } from './account.dto';
import { IsTotpCode } from './validators';

export class MfaFactorViewDto implements MfaFactorView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ enum: Object.values(MfaFactorType) })
  type!: MfaFactorType;

  @ApiProperty({
    enum: [MfaFactorStatus.Pending, MfaFactorStatus.Active],
    description: 'Pending until confirmed with a first code.',
  })
  status!: MfaFactorStatus;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;

  @ApiProperty({ nullable: true, type: String, example: '2026-12-02T09:42:00.000Z' })
  activatedAt!: IsoDateTime | null;
}

export class MfaFactorPageDto implements CursorPage<MfaFactorView> {
  @ApiProperty({ type: [MfaFactorViewDto] })
  items!: MfaFactorViewDto[];

  @ApiProperty({ type: PageInfoDto })
  pageInfo!: PageInfoDto;
}

export class TotpEnrolmentResponseDto implements TotpEnrolmentResponse {
  @ApiProperty({ type: MfaFactorViewDto })
  factor!: MfaFactorViewDto;

  @ApiProperty({
    example: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
    description: 'Base32, for typing into an authenticator app. Shown this once.',
  })
  secret!: string;

  @ApiProperty({
    example:
      'otpauth://totp/PropertyBooking:ama.mensah%40example.test?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=PropertyBooking&algorithm=SHA1&digits=6&period=30',
    description: 'Render as a QR code for the authenticator app to scan. Shown this once.',
  })
  otpauthUri!: string;
}

export class MfaFactorActivationRequestDto implements MfaFactorActivationRequest {
  @ApiProperty({ example: '492039', description: 'The code the authenticator app shows now.' })
  @IsTotpCode()
  code!: string;
}

export class MfaFactorActivationResponseDto implements MfaFactorActivationResponse {
  @ApiProperty({ type: MfaFactorViewDto })
  factor!: MfaFactorViewDto;

  @ApiProperty({
    type: [String],
    example: ['K7QM-2W9D-XH4C-9RTA-M3PZ-6VEN', 'P3TZ-8RVA-0MNE-4KQW-T7HD-2XYB'],
    description:
      'Ten single-use codes, shown this once. Store them away from the device with the authenticator.',
  })
  recoveryCodes!: string[];
}

export class RecoveryCodesResponseDto implements RecoveryCodesResponse {
  @ApiProperty({
    type: [String],
    description: 'Shown this once. Every earlier code stops working.',
  })
  recoveryCodes!: string[];

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  generatedAt!: IsoDateTime;
}
