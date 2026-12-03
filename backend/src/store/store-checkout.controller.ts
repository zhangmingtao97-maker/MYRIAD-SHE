import { BadRequestException, Body, Controller, Get, Header, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { AdminAuthGuard } from '../auth/admin-auth.guard';
import { UserAuthGuard } from '../auth/user-auth.guard';
import { parsePagination } from '../pagination';
import { CreateStoreOrderDto, SaveStoreInventoryDto, StoreQuoteDto } from './store-checkout.dto';
import { StoreCheckoutService } from './store-checkout.service';

type AuthenticatedRequest = Request & { user: { sub: string } };

function orderPagination(limit?: string, offset?: string) {
  return parsePagination(limit, offset, { defaultLimit: 20, maxLimit: 50, label: '订单分页' });
}

@Controller('me/store')
@UseGuards(UserAuthGuard)
export class StoreCheckoutController {
  constructor(private readonly store: StoreCheckoutService) {}

  @Post('quote')
  @Header('Cache-Control', 'no-store')
  quote(@Body() body: StoreQuoteDto) {
    return this.store.quote(body);
  }

  @Post('orders')
  @Header('Cache-Control', 'no-store')
  create(@Req() request: AuthenticatedRequest, @Body() body: CreateStoreOrderDto) {
    return this.store.create(request.user.sub, body);
  }

  @Get('orders')
  @Header('Cache-Control', 'no-store')
  list(@Req() request: AuthenticatedRequest, @Query('limit') limit?: string, @Query('offset') offset?: string) {
    const page = orderPagination(limit, offset);
    return this.store.listOrders(page.limit, page.offset, { userId: request.user.sub });
  }

  @Post('orders/:id/cancel')
  @Header('Cache-Control', 'no-store')
  cancel(@Req() request: AuthenticatedRequest, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.store.cancel(request.user.sub, id);
  }
}

@Controller('admin/store')
@UseGuards(AdminAuthGuard)
export class AdminStoreCheckoutController {
  constructor(private readonly store: StoreCheckoutService) {}

  @Get('inventory')
  @Header('Cache-Control', 'no-store')
  inventory() {
    return this.store.inventory();
  }

  @Patch('inventory/:productId')
  @Header('Cache-Control', 'no-store')
  saveInventory(@Req() request: AuthenticatedRequest, @Param('productId') productId: string, @Body() body: SaveStoreInventoryDto) {
    return this.store.saveInventory(productId, body, request.user.sub);
  }

  @Get('orders')
  @Header('Cache-Control', 'no-store')
  list(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('orderNumber') orderNumber = '',
    @Query('status') status = '',
  ) {
    if (typeof orderNumber !== 'string' || (orderNumber && !/^MS[A-F0-9]{26}$/i.test(orderNumber))
      || !['', 'pending_payment', 'cancelled', 'expired'].includes(status)) {
      throw new BadRequestException('订单筛选条件无效');
    }
    const page = orderPagination(limit, offset);
    return this.store.listOrders(page.limit, page.offset, { orderNumber: orderNumber.toUpperCase(), status });
  }
}
