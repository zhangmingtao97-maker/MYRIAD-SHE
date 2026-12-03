import { BadRequestException, Body, ConflictException, Controller, Get, Header, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { AdminAuthGuard } from '../auth/admin-auth.guard';
import { DatabaseService } from '../database/database.service';
import { parseDatabaseCount, parsePagination } from '../pagination';
import { AuditService } from './audit.service';

type AdminRequest = Request & { user: { sub: string } };
const carriers = ['jd', 'sf'];
const statuses = ['registered', 'in_transit', 'delivered', 'exception', 'cancelled'];
const shipmentColumns = 'id, carrier, waybill, reference, status, version, created_at as "createdAt", updated_at as "updatedAt"';

function parseCarrier(value: unknown) {
  if (typeof value !== 'string' || !carriers.includes(value)) throw new BadRequestException('请选择京东物流或顺丰速运');
  return value;
}

function shipmentInput(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('运单信息无效');
  const input = value as Record<string, unknown>;
  const carrier = parseCarrier(input.carrier);
  const waybill = typeof input.waybill === 'string' ? input.waybill.trim().toUpperCase() : '';
  if (!/^[A-Z0-9-]{6,40}$/.test(waybill) || !/[0-9]/.test(waybill)) throw new BadRequestException('运单号须为 6–40 位字母、数字或短横线，且含数字');
  const reference = input.reference === undefined ? '' : typeof input.reference === 'string' ? input.reference.trim() : null;
  if (reference === null || !/^[A-Za-z0-9._-]{0,64}$/.test(reference)) throw new BadRequestException('业务编号仅支持字母、数字、点、下划线和短横线，最多 64 位');
  const status = input.status === undefined ? 'registered' : input.status;
  if (typeof status !== 'string' || !statuses.includes(status)) throw new BadRequestException('跟进状态无效');
  return { carrier, waybill, reference, status, version: input.version };
}

@Controller('admin/store-shipments')
@UseGuards(AdminAuthGuard)
export class AdminStoreShipmentsController {
  constructor(private readonly database: DatabaseService, private readonly audit: AuditService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @Query('carrier') carrierValue?: string,
    @Query('q') search?: string,
    @Query('limit') limitValue?: string,
    @Query('offset') offsetValue?: string,
  ) {
    const carrier = carrierValue === undefined ? null : parseCarrier(carrierValue);
    if (search !== undefined && (typeof search !== 'string' || !/^[A-Za-z0-9._-]{0,64}$/.test(search.trim()))) {
      throw new BadRequestException('请输入有效的运单号或业务编号');
    }
    const query = search?.trim().toUpperCase() || null;
    const { limit, offset } = parsePagination(limitValue, offsetValue, { defaultLimit: 20, maxLimit: 50, label: '运单分页' });
    const where = `where ($1::text is null or carrier = $1)
      and ($2::text is null or starts_with(waybill, $2) or starts_with(upper(reference), $2))`;
    return this.database.withTransaction(async (client) => {
      await client.query('set transaction isolation level repeatable read read only');
      const { rows } = await client.query(
        `select ${shipmentColumns} from store_shipments ${where} order by created_at desc, id desc limit $3 offset $4`,
        [carrier, query, limit, offset],
      );
      const count = await client.query<{ total: string }>(`select count(*)::text as total from store_shipments ${where}`, [carrier, query]);
      return { items: rows, total: parseDatabaseCount(count.rows[0]?.total), limit, offset };
    });
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  async create(@Body() body: unknown, @Req() request: AdminRequest) {
    const { carrier, waybill, reference, status } = shipmentInput(body);
    return this.database.withTransaction(async (client) => {
      const result = await client.query<{ id: string }>(
        `insert into store_shipments (carrier, waybill, reference, status) values ($1, $2, $3, $4)
         on conflict (carrier, waybill) do nothing returning ${shipmentColumns}`,
        [carrier, waybill, reference, status],
      );
      const shipment = result.rows[0];
      if (!shipment) throw new ConflictException('该承运商的运单已登记');
      await this.audit.record({ actorType: 'admin', actorId: request.user.sub, action: 'store.shipment.created', resourceType: 'store_shipment', resourceId: shipment.id, metadata: { carrier, status } }, client);
      return shipment;
    });
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() request: AdminRequest) {
    const { carrier, waybill, reference, status, version } = shipmentInput(body);
    if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1 || version >= 2_147_483_647) {
      throw new BadRequestException('运单版本无效');
    }
    return this.database.withTransaction(async (client) => {
      const result = await client.query<{ id: string }>(
        `update store_shipments set carrier = $1, waybill = $2, reference = $3, status = $4,
           updated_at = now(), version = version + 1
         where id = $5 and version = $6 returning ${shipmentColumns}`,
        [carrier, waybill, reference, status, id, version],
      ).catch((error: unknown) => {
        if ((error as { code?: string } | null)?.code === '23505') throw new ConflictException('该承运商的运单已登记');
        throw error;
      });
      const shipment = result.rows[0];
      if (!shipment) throw new ConflictException('运单已更新，请刷新后再编辑');
      await this.audit.record({ actorType: 'admin', actorId: request.user.sub, action: 'store.shipment.updated', resourceType: 'store_shipment', resourceId: id, metadata: { carrier, status } }, client);
      return shipment;
    });
  }
}
