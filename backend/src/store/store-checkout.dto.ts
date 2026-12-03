import { IsBoolean, IsInt, IsString, IsUUID, Matches, Max, Min } from 'class-validator';

export const storeProductIdPattern = /^[a-z0-9][a-z0-9-]{1,31}$/;
export const storeOrderMaximumQuantity = 99;
export const storeOrderHoldMinutes = 15;

export class StoreQuoteDto {
  @IsString() @Matches(storeProductIdPattern) productId!: string;
  @IsInt() @Min(1) @Max(storeOrderMaximumQuantity) quantity!: number;
}

export class CreateStoreOrderDto extends StoreQuoteDto {
  @IsUUID('4') addressId!: string;
  @IsInt() @Min(0) @Max(2147483647) addressVersion!: number;
  @IsInt() @Min(1) @Max(1000000000) expectedTotalCents!: number;
  @IsString() @Matches(/^[A-Za-z0-9-]{16,80}$/) requestKey!: string;
}

export class SaveStoreInventoryDto {
  @IsInt() @Min(1) @Max(10000000) unitPriceCents!: number;
  @IsInt() @Min(0) @Max(1000000) stockOnHand!: number;
  @IsBoolean() enabled!: boolean;
  @IsInt() @Min(0) @Max(2147483646) version!: number;
}
