import {
  IsString,
  IsBoolean,
  IsOptional,
  IsNotEmpty,
  MaxLength,
} from 'class-validator';

export class UpdateCashRegisterDto {
  @IsString()
  @MaxLength(100)
  @IsOptional()
  name?: string;

  /** S13: move the register to another site of the organization. */
  @IsString()
  @MaxLength(64)
  @IsNotEmpty()
  @IsOptional()
  locationId?: string;

  @IsBoolean()
  @IsOptional()
  isDefault?: boolean;

  @IsBoolean()
  @IsOptional()
  active?: boolean;
}
