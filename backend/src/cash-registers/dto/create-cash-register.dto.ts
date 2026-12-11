import {
  IsString,
  IsBoolean,
  IsOptional,
  IsNotEmpty,
  MaxLength,
} from 'class-validator';

export class CreateCashRegisterDto {
  @IsString()
  @MaxLength(100)
  name: string;

  /** S13: the site this register belongs to; must be a site of the organization. */
  @IsString()
  @MaxLength(64)
  @IsNotEmpty()
  locationId: string;

  @IsBoolean()
  @IsOptional()
  isDefault?: boolean;
}
