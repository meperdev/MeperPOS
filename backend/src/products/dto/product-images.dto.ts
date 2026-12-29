import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class MatchProductImagesDto {
  @ApiProperty({ type: [String], description: 'File names, 1 to 200.' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  names: string[];
}

export class UploadProductImagesDto {
  @ApiProperty({
    description: 'JSON array of product ids, one per file, in the same order.',
  })
  @IsString()
  @MaxLength(2048)
  productIds: string;

  @ApiPropertyOptional({ enum: ['true', 'false'], default: 'false' })
  @IsOptional()
  @IsIn(['true', 'false'])
  replace?: 'true' | 'false';
}
