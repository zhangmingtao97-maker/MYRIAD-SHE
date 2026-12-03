import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Param, Patch, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { AdminAuthGuard } from '../auth/admin-auth.guard';
import { DatabaseService } from '../database/database.service';
import { DataEncryptionService, EncryptionPurpose } from '../security/data-encryption.service';
import { AuditService } from './audit.service';

type AdminRequest = Request & { user: { sub: string; role: string } };
type Carrier = 'jd' | 'sf';
type CarrierRow = {
  carrier: Carrier;
  enabled: boolean;
  fields: Record<string, string>;
  credentials: Record<string, unknown>;
  version: number;
};

const carrierFields = {
  jd: { fields: ['appKey', 'customerCode', 'trackingMethod', 'orderMethod'], credentials: ['appSecret', 'accessToken'] },
  sf: { fields: ['partnerId', 'authMode', 'trackingMethod', 'orderMethod'], credentials: ['checkword', 'accessToken'] },
};

function objectInput(input: unknown, message: string) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException(message);
  return input as Record<string, unknown>;
}

function parseSettings(input: unknown, carrier: Carrier) {
  const body = objectInput(input, '承运商配置无效');
  if (typeof body.enabled !== 'boolean') throw new BadRequestException('开关状态无效');
  if (typeof body.version !== 'number' || !Number.isSafeInteger(body.version) || body.version < 1 || body.version >= 2_147_483_647) {
    throw new BadRequestException('配置版本无效');
  }
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(objectInput(body.fields, '接入字段无效'))) {
    if (!carrierFields[carrier].fields.includes(key) || typeof value !== 'string' || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new BadRequestException('接入字段无效');
    }
    fields[key] = value.trim();
  }
  if (fields.authMode && !['signature', 'oauth2'].includes(fields.authMode)) throw new BadRequestException('顺丰鉴权方式无效');

  const credentials: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(objectInput(body.credentials, '凭据字段无效'))) {
    if (!carrierFields[carrier].credentials.includes(key) || (value !== null && (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)))) {
      throw new BadRequestException('凭据字段无效');
    }
    credentials[key] = value === null ? null : value.trim();
  }
  return { enabled: body.enabled, version: body.version, fields, credentials };
}

function carrierSettingsView(row: CarrierRow) {
  return {
    carrier: row.carrier,
    enabled: row.enabled,
    version: row.version,
    fields: row.fields,
    savedCredentials: carrierFields[row.carrier].credentials.filter(key => Object.hasOwn(row.credentials, key)),
  };
}

function requireSuperAdmin(request: AdminRequest) {
  if (request.user.role !== 'super_admin') throw new ForbiddenException('仅超级管理员可以管理物流接口配置');
}

@Controller('admin/store-carriers')
@UseGuards(AdminAuthGuard)
export class AdminStoreCarriersController {
  constructor(
    private readonly database: DatabaseService,
    private readonly encryption: DataEncryptionService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Req() request: AdminRequest) {
    requireSuperAdmin(request);
    const { rows } = await this.database.query<CarrierRow>(
      'select carrier, enabled, fields, credentials, version from store_carrier_settings order by carrier',
    );
    return { items: rows.map(carrierSettingsView) };
  }

  @Patch(':carrier')
  @Header('Cache-Control', 'no-store')
  async update(@Param('carrier') carrier: string, @Body() body: unknown, @Req() request: AdminRequest) {
    requireSuperAdmin(request);
    if (carrier !== 'jd' && carrier !== 'sf') throw new BadRequestException('承运商无效');
    const input = parseSettings(body, carrier);
    const purpose: EncryptionPurpose = carrier === 'jd' ? 'store.carrier.jd' : 'store.carrier.sf';
    const removed: string[] = [];
    const encrypted: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input.credentials)) {
      if (value === null) removed.push(key);
      else encrypted[key] = this.encryption.encryptJson(value, purpose);
    }
    return this.database.withTransaction(async client => {
      const result = await client.query<CarrierRow>(
        `update store_carrier_settings set enabled = $1, fields = fields || $2::jsonb,
            credentials = (credentials - $3::text[]) || $4::jsonb, version = version + 1
         where carrier = $5 and version = $6 returning carrier, enabled, fields, credentials, version`,
        [input.enabled, JSON.stringify(input.fields), removed, JSON.stringify(encrypted), carrier, input.version],
      );
      const saved = result.rows[0];
      if (!saved) throw new ConflictException('配置已被更新，请重新读取后再保存');
      await this.audit.record({
        actorType: 'admin', actorId: request.user.sub, action: 'store.carrier.updated',
        resourceType: 'store_carrier', resourceId: carrier, metadata: { enabled: saved.enabled },
      }, client);
      return carrierSettingsView(saved);
    });
  }
}
